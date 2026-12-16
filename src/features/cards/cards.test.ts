import { describe, expect, it } from 'vitest'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'
import { withoutLink } from '../transactions/transaction'
import {
  cardViews, defaultTrackFrom, handledInterest, interestLinkError, interestMarker, interestPrefill, interestText, isInterestLocked, isInterestPrefill,
  parseTermsForm, planStatementDay, projectCardRows, recentStatements, STATEMENT_DAY_REMOVE, statementLine, statusText, termsFormValues, withInterestLink, type CardSnapshot, type CardTx,
} from './cards'

const W = 'w1'
const CARD = 'card'
const BANK = 'bank'
const accounts = [
  { id: CARD, name: 'Visa', type: 'credit_card', openingBalanceMinor: 0, dueDay: 5 },
  { id: BANK, name: 'BPI', type: 'bank', openingBalanceMinor: 0, dueDay: null },
]
const terms = { account_id: CARD, statement_day: 15, track_from: '2026-10-15', rate_bps: 300, min_pct_bps: 300, min_amount_minor: 50000 }
const row = (id: string, t: Partial<CardTx>): CardTx => ({ id, type: 'expense', amount_minor: 0, account_id: CARD, destination_account_id: null, date: '2026-10-01', version: 1, interest_statement_date: null, ...t })
const item = (id: string, payload: Partial<NewTransaction>, extra: Partial<OutboxItem> = {}): OutboxItem =>
  ({ id, user_id: 'u', wallet_id: W, op: 'CREATE', payload: { type: 'expense', account_id: CARD, destination_account_id: null, category_id: 'food', amount_minor: 0, date: '2026-11-01', note: null, ...payload }, created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, ...extra }) as OutboxItem

describe('terms form', () => {
  it('parses percentages to basis points and amounts to minor units', () => {
    expect(parseTermsForm({ statementDay: '15', trackFrom: '2026-11-15', rate: '3', minPct: '2.5', minAmount: '500' }, '2026-12-09')).toEqual({
      ok: true, value: { statement_day: 15, track_from: '2026-11-15', rate_bps: 300, min_pct_bps: 250, min_amount_minor: 50000 },
    })
    expect(parseTermsForm({ statementDay: '31', trackFrom: '', rate: '', minPct: '', minAmount: '' }, '2026-03-10')).toEqual({
      ok: true, value: { statement_day: 31, track_from: '2026-02-28', rate_bps: null, min_pct_bps: null, min_amount_minor: null },
    })
  })
  it('refuses values out of range', () => {
    const base = { statementDay: '15', trackFrom: '2026-11-15', rate: '', minPct: '', minAmount: '' }
    for (const bad of [{ statementDay: '0' }, { statementDay: '32' }, { trackFrom: '1999-12-31' }, { rate: '0' }, { rate: '10.01' }, { rate: '3.001' }, { minPct: '0' }, { minPct: '100.01' }, { minAmount: '-1' }, { minAmount: 'abc' }])
      expect(parseTermsForm({ ...base, ...bad }, '2026-12-09').ok).toBe(false)
  })
  it('round-trips stored terms and resets Track from with the day', () => {
    expect(termsFormValues(terms)).toEqual({ statementDay: '15', trackFrom: '2026-10-15', rate: '3', minPct: '3', minAmount: '500.00' })
    expect(defaultTrackFrom('20', '2026-12-09')).toBe('2026-11-20')
    expect(defaultTrackFrom('x', '2026-12-09')).toBe('')
  })
})

describe('projection and handled charges', () => {
  it('pending creates, edits and deletes move the card rows', () => {
    const server = [row('a', { amount_minor: 1000 }), row('b', { amount_minor: 2000 })]
    const items = [
      item('c', { amount_minor: 500 }),
      { ...item('a', { amount_minor: 1500, date: '2026-10-01' }), op: 'UPDATE', expected_version: 1, base: server[0] } as OutboxItem,
      { ...item('b', {}), op: 'DELETE', payload: null, expected_version: 1, base: server[1] } as OutboxItem,
      item('d', { amount_minor: 9 }, { status: 'BLOCKED' }),
    ]
    const rows = projectCardRows(server, items, W)
    expect(rows.map((r) => [r.id, r.amount_minor]).sort()).toEqual([['a', 1500], ['c', 500]])
  })
  it('a server link, an outbox create in any status and a Not charged mark handle a charge', () => {
    const keys = handledInterest(
      { txs: [row('a', { interest_statement_date: '2026-09-15' })], skips: [{ account_id: CARD, statement_date: '2026-10-15' }] },
      [item('x', { interest_statement_date: '2026-11-15' }, { status: 'BLOCKED' }), item('y', {})],
    )
    expect([...keys].sort()).toEqual([`${CARD}|2026-09-15`, `${CARD}|2026-10-15`, `${CARD}|2026-11-15`])
  })
})

describe('cardViews', () => {
  const snap = (txs: CardTx[], skips: CardSnapshot['skips'] = []): CardSnapshot => ({ terms: [terms], skips, txs })
  it('builds statements and charges; a pending payment changes the status at once', () => {
    const txs = [row('a', { amount_minor: 1000000, date: '2026-10-01' })]
    const v = cardViews(snap(txs), accounts, [], W, '2026-12-09')[0]!
    if (!v.ok) throw new Error('expected a view')
    expect(v.statements.map((s) => s.statementDate)).toEqual(['2026-10-15', '2026-11-15'])
    expect(v.interest.due.map((c) => c.statementDate)).toEqual(['2026-10-15'])
    expect(statementLine(v.latest!)).toBe('Statement 15 Nov · ₱10,000.00 · Minimum ₱500.00 · Due 5 Dec')
    expect(statusText(v.latest!)).toBe('Not paid in full · ₱10,000.00 left')
    const paid = cardViews(snap(txs), accounts, [item('p', { type: 'transfer', account_id: BANK, destination_account_id: CARD, category_id: null, amount_minor: 1000000, date: '2026-11-20' })], W, '2026-12-09')[0]!
    if (!paid.ok) throw new Error('expected a view')
    expect(statusText(paid.latest!)).toBe('Paid in full')
    expect(paid.interest.due.map((c) => c.statementDate)).toEqual(['2026-10-15'])
  })
  it('a queued confirmation or a Not charged mark removes the charge', () => {
    const txs = [row('a', { amount_minor: 1000000 })]
    const queued = cardViews(snap(txs), accounts, [item('i', { interest_statement_date: '2026-10-15' })], W, '2026-12-09')[0]!
    const marked = cardViews(snap(txs, [{ account_id: CARD, statement_date: '2026-10-15' }]), accounts, [], W, '2026-12-09')[0]!
    for (const v of [queued, marked]) expect(v.ok && v.interest.due).toEqual([])
    if (marked.ok) expect(interestText(marked.statements[0]!, marked.handled, marked.skipped, CARD, '2026-12-09')).toBe('Interest marked as not charged.')
  })
  it('ignores another wallet’s outbox items, cards without a due day and non-cards', () => {
    const txs = [row('a', { amount_minor: 1000000 })]
    const other = cardViews(snap(txs), accounts, [item('p', { type: 'transfer', account_id: BANK, destination_account_id: CARD, category_id: null, amount_minor: 1000000, date: '2026-10-20' }, { wallet_id: 'other' })], W, '2026-12-09')[0]!
    expect(other.ok && other.statements[0]!.paid).toBe(0)
    expect(cardViews(snap(txs), [{ ...accounts[0]!, dueDay: null }], [], W, '2026-12-09')).toEqual([])
    expect(cardViews(snap(txs), [{ ...accounts[0]!, type: 'loan' }], [], W, '2026-12-09')).toEqual([])
  })
  it("shows Can't compute instead of a wrong figure", () => {
    const v = cardViews(snap([row('a', { amount_minor: Number.MAX_SAFE_INTEGER })]), [{ ...accounts[0]!, openingBalanceMinor: -10 }], [], W, '2026-12-09')[0]!
    expect(v).toMatchObject({ ok: false, error: "Can't compute" })
  })
  it('lists at most 12 statements, newest first', () => {
    const v = cardViews({ terms: [{ ...terms, track_from: '2025-01-15' }], skips: [], txs: [] }, accounts, [], W, '2026-12-20')[0]!
    if (!v.ok) throw new Error('expected a view')
    const list = recentStatements(v.statements)
    expect(list).toHaveLength(12)
    expect(list[0]!.statementDate).toBe('2026-12-15')
  })
  it('the estimate before the due date', () => {
    const v = cardViews(snap([row('a', { amount_minor: 1000000, date: '2026-11-01' })]), accounts, [], W, '2026-11-20')[0]!
    if (!v.ok) throw new Error('expected a view')
    expect(interestText(v.latest!, v.handled, v.skipped, CARD, '2026-11-20')).toBe('If not paid in full by 5 Dec, interest of about ₱300.00 will be charged on 15 Dec.')
  })
})

describe('confirm', () => {
  it('prefills an expense on the card, links it and guards the card and type', () => {
    const p = interestPrefill({ accountId: CARD, statementDate: '2026-10-15', date: '2026-11-15', amount: 30000, overdue: true }, 'Visa')
    expect(p).toMatchObject({ type: 'expense', accountId: CARD, amount: '300.00', date: '2026-11-15', categoryId: '', note: 'Interest · Visa · 15 Oct statement' })
    expect(isInterestPrefill(p)).toBe(true)
    const t: NewTransaction = { type: 'expense', account_id: CARD, destination_account_id: null, category_id: 'food', amount_minor: 29000, date: '2026-11-15', note: null }
    expect(withInterestLink(t, p).interest_statement_date).toBe('2026-10-15')
    expect(withoutLink(withInterestLink(t, p)).interest_statement_date).toBeUndefined() // edits never carry the link
    expect(interestLinkError(p, t)).toBeNull()
    expect(interestLinkError(p, { ...t, account_id: BANK })).not.toBeNull()
    expect(interestMarker({ interest_statement_date: '2026-10-15' })).toBe('Interest · 15 Oct statement')
    expect(isInterestLocked({ interest_statement_date: '2026-10-15' })).toBe(true)
    expect(isInterestLocked({})).toBe(false)
  })
})

describe('statement day in the account form (spec 7.2)', () => {
  const T = '2026-12-05'
  const terms = { account_id: 'visa', statement_day: 20, track_from: '2026-10-20', rate_bps: 300, min_pct_bps: 500, min_amount_minor: 50000 }
  it('blank with no terms changes nothing; other types change nothing', () => {
    expect(planStatementDay('', 'credit_card', 5, undefined, T)).toEqual({ ok: true, action: 'none' })
    expect(planStatementDay('15', 'loan', 5, undefined, T)).toEqual({ ok: true, action: 'none' })
  })
  it('a day with no terms creates terms with only that day and the default Track from', () => {
    expect(planStatementDay(' 15 ', 'credit_card', 5, undefined, T)).toEqual({ ok: true, action: 'insert', value: { statement_day: 15, track_from: '2026-11-15', rate_bps: null, min_pct_bps: null, min_amount_minor: null } })
  })
  it('a changed day keeps rate and minimum and resets Track from; the same day changes nothing', () => {
    expect(planStatementDay('1', 'credit_card', 5, terms, T)).toEqual({ ok: true, action: 'update', value: { statement_day: 1, track_from: '2026-12-01', rate_bps: 300, min_pct_bps: 500, min_amount_minor: 50000 } })
    expect(planStatementDay('20', 'credit_card', 5, terms, T)).toEqual({ ok: true, action: 'none' })
  })
  it('refused: blank while terms exist, out of range, no due day', () => {
    expect(planStatementDay('', 'credit_card', 5, terms, T)).toEqual({ ok: false, error: STATEMENT_DAY_REMOVE })
    for (const bad of ['0', '32', '1.5', 'x']) expect(planStatementDay(bad, 'credit_card', 5, undefined, T).ok).toBe(false)
    expect(planStatementDay('15', 'credit_card', null, undefined, T)).toEqual({ ok: false, error: 'A statement day needs a due day. Set the due day too.' })
  })
})
