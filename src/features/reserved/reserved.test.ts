import { describe, expect, it } from 'vitest'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { TransactionRow } from '../transactions/transaction'
import { isWishlistItemOpen, isWishlistPrefill, withItemFund, wishlistFundPrefill, wishlistPrefill, type WishlistItem } from '../wishlist/wishlist'
import {
  accountInUseMessage, buildFunds, canDeleteFund, canSpendFrom, capMessage, fundMarker, fundSpendError, fundSpendPrefill, fundToInput, isFundLocked, isFundPrefill, linkLabel, linkPrefill, parseEntry, parseFund,
  sortFunds, withFundLink, type FundEntry, type FundInput, type FundsBaseline, type ReservedFund,
} from './reserved'

const fund = (o: Partial<ReservedFund> & { id: string }): ReservedFund => ({
  wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-11-01T00:00:00Z', ...o,
})
const entry = (o: Partial<FundEntry> & { id: string; fund_id: string }): FundEntry => ({
  wallet_id: 'w1', kind: 'reserve', amount_minor: 100000, entry_date: '2026-11-02', note: null, created_by: 'me', created_at: '2026-11-02T00:00:00Z', ...o,
})
const linkedTx = (id: string, fundId: string, amount: number, o: Partial<TransactionRow> = {}): TransactionRow => ({
  id, type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c1', amount_minor: amount, date: '2026-11-05', note: null, created_by: 'me', paid_by_user_id: 'me', version: 1, reserved_fund_id: fundId, ...o,
})
const pending = (id: string, fundId: string | null, amount: number, status: OutboxItem['status'] = 'PENDING'): OutboxItem => ({
  seq: 1, id, op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: 'me', wallet_id: 'w1', created_at: '2026-11-06T00:00:00Z', status, attempt_count: 0, last_error: null,
  payload: { type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c1', amount_minor: amount, date: '2026-11-06', note: null, reserved_fund_id: fundId },
})
const edit = (id: string, base: TransactionRow, amount: number): OutboxItem => ({
  ...pending(id, null, amount), op: 'UPDATE', expected_version: base.version ?? 1, mutation_id: 'm1', base,
  payload: { type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c1', amount_minor: amount, date: '2026-11-05', note: null },
})
const remove = (id: string, base: TransactionRow): OutboxItem => ({ ...pending(id, null, 1), op: 'DELETE', expected_version: base.version ?? 1, mutation_id: 'm2', base, payload: null })

const baseline = (o: Partial<FundsBaseline> = {}): FundsBaseline => ({
  funds: [fund({ id: 'f1' })],
  entries: [entry({ id: 'e1', fund_id: 'f1', amount_minor: 100000 })],
  linked: [],
  ...o,
})

describe('buildFunds: server rows + outbox', () => {
  it('Reserved = reserve - release - linked expenses', () => {
    const f = buildFunds(baseline({ entries: [entry({ id: 'e1', fund_id: 'f1' }), entry({ id: 'e2', fund_id: 'f1', kind: 'release', amount_minor: 10000 })], linked: [linkedTx('t1', 'f1', 30000)] }), [], 'w1')
    expect(f.funds[0]).toMatchObject({ reserved: 60000, overspent: 0, spent: 30000 })
    expect(f.reserved).toBe(60000)
    expect(f.byAccount.get('bpi')).toBe(60000)
  })
  it('a queued linked expense lowers Reserved at once', () => {
    const f = buildFunds(baseline(), [pending('p1', 'f1', 25000)], 'w1')
    expect(f.funds[0]!.reserved).toBe(75000)
    expect(f.funds[0]!.expenses.map((t) => t.id)).toEqual(['p1'])
  })
  it('a queued expense without the link, on another wallet, or BLOCKED / CONFLICT never counts', () => {
    const items = [pending('p1', null, 25000), { ...pending('p2', 'f1', 25000), wallet_id: 'w2' }, pending('p3', 'f1', 25000, 'BLOCKED'), pending('p4', 'f1', 25000, 'CONFLICT')]
    expect(buildFunds(baseline(), items, 'w1').funds[0]!.reserved).toBe(100000)
  })
  it('a synced row is counted once: a pending item the server already has is not added again', () => {
    const f = buildFunds(baseline({ linked: [linkedTx('t1', 'f1', 30000)] }), [pending('t1', 'f1', 30000)], 'w1')
    expect(f.funds[0]!.reserved).toBe(70000)
    const g = buildFunds(baseline(), [pending('t1', 'f1', 30000)], 'w1') // the baseline does not list it yet: it counts as pending, never lost
    expect(g.funds[0]!.reserved).toBe(70000)
  })
  it('a queued edit of the amount moves Reserved, keeping the link; a queued delete gives the amount back', () => {
    const t = linkedTx('t1', 'f1', 30000)
    expect(buildFunds(baseline({ linked: [t] }), [edit('t1', t, 50000)], 'w1').funds[0]!.reserved).toBe(50000)
    expect(buildFunds(baseline({ linked: [t] }), [remove('t1', t)], 'w1').funds[0]!.reserved).toBe(100000)
  })
  it('an edit whose base was saved before the link existed still counts against the fund', () => {
    const t = linkedTx('t1', 'f1', 30000)
    const oldBase = { ...t } as Partial<TransactionRow>
    delete oldBase.reserved_fund_id
    expect(buildFunds(baseline({ linked: [t] }), [edit('t1', oldBase as TransactionRow, 40000)], 'w1').funds[0]!.reserved).toBe(60000)
  })
  it('shows ₱0 and Overspent when linked expenses exceed what is reserved; the wallet figure counts the 0', () => {
    const f = buildFunds(baseline({ linked: [linkedTx('t1', 'f1', 130000)] }), [], 'w1')
    expect(f.funds[0]).toMatchObject({ reserved: 0, overspent: 30000 })
    expect(f.reserved).toBe(0)
  })
  it('progress only with a target; Fully reserved at or above it', () => {
    expect(buildFunds(baseline(), [], 'w1').funds[0]!.progress).toBeNull()
    const f = buildFunds(baseline({ funds: [fund({ id: 'f1', target_amount_minor: 100000 })] }), [], 'w1')
    expect(f.funds[0]!.progress).toEqual({ percent: 100, full: true, left: 0 })
  })
  it('sums Reserved per account across funds', () => {
    const f = buildFunds({ funds: [fund({ id: 'f1' }), fund({ id: 'f2', name: 'Laptop', account_id: 'cash' }), fund({ id: 'f3', name: 'Trip' })], entries: [entry({ id: 'a', fund_id: 'f1', amount_minor: 100 }), entry({ id: 'b', fund_id: 'f2', amount_minor: 40 }), entry({ id: 'c', fund_id: 'f3', amount_minor: 7 })], linked: [] }, [], 'w1')
    expect(f.byAccount.get('bpi')).toBe(107)
    expect(f.byAccount.get('cash')).toBe(40)
    expect(f.reserved).toBe(147)
  })
  it('lists entries newest first', () => {
    const f = buildFunds(baseline({ entries: [entry({ id: 'old', fund_id: 'f1', entry_date: '2026-10-01' }), entry({ id: 'new', fund_id: 'f1', entry_date: '2026-11-09' })] }), [], 'w1')
    expect(f.funds[0]!.entries.map((e) => e.id)).toEqual(['new', 'old'])
  })
})

describe('sortFunds', () => {
  it('sorts by target date (no date last), then name', () => {
    const list = [fund({ id: 'a', name: 'Zed' }), fund({ id: 'b', name: 'Beta', target_date: '2027-01-01' }), fund({ id: 'c', name: 'Alpha', target_date: '2027-01-01' }), fund({ id: 'd', name: 'Early', target_date: '2026-12-01' }), fund({ id: 'e', name: 'Abe' })]
    expect(sortFunds(list).map((f) => f.id)).toEqual(['d', 'c', 'b', 'e', 'a'])
  })
})

describe('parseFund', () => {
  const ok: FundInput = { name: '  Christmas  ', accountId: 'bpi', target: '25000', targetDate: '2026-12-20', note: ' gifts ', linkKind: 'none', linkId: '' }
  it('trims and converts to minor units', () => {
    expect(parseFund(ok)).toEqual({ ok: true, value: { account_id: 'bpi', name: 'Christmas', target_amount_minor: 2500000, target_date: '2026-12-20', note: 'gifts', wishlist_item_id: null, event_id: null } })
  })
  it('target and date are optional', () => {
    expect(parseFund({ ...ok, target: '', targetDate: '', note: '' })).toMatchObject({ ok: true, value: { target_amount_minor: null, target_date: null, note: null } })
  })
  it('rejects a bad name, account, target, date and note', () => {
    expect(parseFund({ ...ok, name: '   ' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, name: 'x'.repeat(61) })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, accountId: '' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, target: '0' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, target: '-5' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, target: 'abc' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, targetDate: '2026-02-31' })).toMatchObject({ ok: false })
    expect(parseFund({ ...ok, note: 'x'.repeat(501) })).toMatchObject({ ok: false })
  })
  it('links to one wishlist item or one event, never both, and needs the choice', () => {
    expect(parseFund({ ...ok, linkKind: 'wishlist', linkId: 'i1' })).toMatchObject({ ok: true, value: { wishlist_item_id: 'i1', event_id: null } })
    expect(parseFund({ ...ok, linkKind: 'event', linkId: 'e1' })).toMatchObject({ ok: true, value: { wishlist_item_id: null, event_id: 'e1' } })
    expect(parseFund({ ...ok, linkKind: 'event', linkId: '' })).toMatchObject({ ok: false })
  })
  it('round-trips through the edit form', () => {
    const f = fund({ id: 'f', target_amount_minor: 2500000, target_date: '2026-12-20', wishlist_item_id: 'i1', note: 'n' })
    expect(fundToInput(f)).toEqual({ name: 'Christmas', accountId: 'bpi', target: '25000.00', targetDate: '2026-12-20', note: 'n', linkKind: 'wishlist', linkId: 'i1' })
  })
  it('a link prefills the name and the target', () => {
    expect(linkPrefill('wishlist', { name: 'Laptop', target: 5000000 })).toEqual({ name: 'Laptop', target: '50000.00' })
    expect(linkPrefill('none', undefined)).toBeNull()
    expect(linkPrefill('event', { name: 'x'.repeat(80), target: 100 })!.name).toHaveLength(60)
  })
})

describe('entry caps (UI rules)', () => {
  const input = { amount: '500', date: '2026-11-02', note: '' }
  it('reserve is allowed up to Free, release up to Reserved', () => {
    expect(parseEntry('reserve', input, 50000)).toMatchObject({ ok: true, value: { kind: 'reserve', amount_minor: 50000 } })
    expect(parseEntry('reserve', input, 49999)).toEqual({ ok: false, error: capMessage('reserve', 49999) })
    expect(parseEntry('release', input, 50000)).toMatchObject({ ok: true })
    expect(parseEntry('release', input, 100)).toEqual({ ok: false, error: capMessage('release', 100) })
  })
  it('nothing free (or negative Free) says so', () => {
    expect(parseEntry('reserve', input, 0)).toEqual({ ok: false, error: 'This account has no free money to reserve.' })
    expect(parseEntry('reserve', input, -300)).toEqual({ ok: false, error: 'This account has no free money to reserve.' })
    expect(capMessage('release', 0)).toBe('This fund has nothing reserved to release.')
  })
  it('rejects zero, negative, junk, a bad date and a long note', () => {
    for (const amount of ['0', '-1', 'abc', '']) expect(parseEntry('reserve', { ...input, amount }, 1e9)).toMatchObject({ ok: false })
    expect(parseEntry('reserve', { ...input, date: '' }, 1e9)).toMatchObject({ ok: false })
    expect(parseEntry('reserve', { ...input, note: 'x'.repeat(501) }, 1e9)).toMatchObject({ ok: false })
  })
})

describe('Spend from fund', () => {
  const f = fund({ id: 'f1', name: 'Laptop fund' })
  it('opens the expense form with the fund account, the name as the note and Reserved as the suggested amount', () => {
    const p = fundSpendPrefill(f, 75050, '2026-11-10')
    expect(p).toMatchObject({ reservedFundId: 'f1', type: 'expense', accountId: 'bpi', note: 'Laptop fund', amount: '750.50', capMinor: 75050, date: '2026-11-10' })
    expect(isFundPrefill(p)).toBe(true)
    expect(isFundPrefill({ ...p, wishlistItemId: 'i' })).toBe(false)
    expect(fundSpendPrefill(f, 0, '2026-11-10').amount).toBe('')
  })
  it('the amount cannot exceed Reserved; the account and type must be the fund\'s', () => {
    const p = fundSpendPrefill(f, 50000, '2026-11-10')
    const t = { type: 'expense' as const, account_id: 'bpi', amount_minor: 50000 }
    expect(fundSpendError(p, t)).toBeNull()
    expect(fundSpendError(p, { ...t, amount_minor: 50001 })).toBe(capMessage('spend', 50000))
    expect(fundSpendError(p, { ...t, account_id: 'cash' })).toMatch(/fund's account/)
    expect(fundSpendError(p, { ...t, type: 'transfer' })).toMatch(/expense/)
  })
  it('the recorded expense carries the immutable link', () => {
    expect(withFundLink({ type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c', amount_minor: 1, date: '2026-11-10', note: null }, 'f1').reserved_fund_id).toBe('f1')
  })
  it('is offered only with something reserved, and never in an archived wallet', () => {
    expect(canSpendFrom(false, 1)).toBe(true)
    expect(canSpendFrom(false, 0)).toBe(false)
    expect(canSpendFrom(true, 100)).toBe(false)
  })
})

describe('labels, locks and permissions', () => {
  it('marks a linked expense Fund · name, From a deleted fund when the fund is gone, and plain Fund before names are known', () => {
    expect(fundMarker({ reserved_fund_id: 'f1' }, { f1: 'Christmas' })).toBe('Fund · Christmas')
    expect(fundMarker({ reserved_fund_id: 'gone' }, { f1: 'Christmas' })).toBe('From a deleted fund')
    expect(fundMarker({ reserved_fund_id: 'f1' }, undefined)).toBe('Fund')
    expect(fundMarker({ reserved_fund_id: null }, {})).toBeNull()
    expect(fundMarker({}, {})).toBeNull()
  })
  it('locks type and account for a linked expense, also after its fund was deleted', () => {
    expect(isFundLocked({ reserved_fund_id: 'f1' })).toBe(true)
    expect(isFundLocked({ reserved_fund_id: null })).toBe(false)
    expect(isFundLocked(null)).toBe(false)
  })
  it('only the creator or the owner deletes; an anonymized fund is the owner\'s', () => {
    expect(canDeleteFund({ created_by: 'me' }, 'me', false)).toBe(true)
    expect(canDeleteFund({ created_by: 'bella' }, 'me', false)).toBe(false)
    expect(canDeleteFund({ created_by: null }, 'me', false)).toBe(false)
    expect(canDeleteFund({ created_by: null }, 'me', true)).toBe(true)
  })
  it('names the fund that blocks an account delete', () => {
    expect(accountInUseMessage([{ name: 'Christmas' }])).toContain('"Christmas"')
    expect(accountInUseMessage([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }])).toContain('and 1 more')
  })
  it('labels the link to a wishlist item or event, and nothing for one deleted meanwhile', () => {
    const items = new Map([['i1', 'Laptop']])
    const events = new Map([['e1', 'Trip']])
    expect(linkLabel({ wishlist_item_id: 'i1', event_id: null }, items, events)).toBe('Wishlist · Laptop')
    expect(linkLabel({ wishlist_item_id: null, event_id: 'e1' }, items, events)).toBe('Event · Trip')
    expect(linkLabel({ wishlist_item_id: null, event_id: null }, items, events)).toBeNull()
    expect(linkLabel({ wishlist_item_id: 'x', event_id: null }, items, events)).toBeNull()
  })
})

describe('a fund linked to a wishlist item (spec 12.3 and 9.4)', () => {
  const item: WishlistItem = { id: 'i1', wallet_id: 'w1', created_by: 'me', name: 'Laptop', target_minor: 5000000, funding_account_id: 'cash', category_id: 'tech', target_date: null, wait_until: null, note: null, decision: 'planned', created_at: '2026-11-01T00:00:00Z' }
  const f = fund({ id: 'f1', name: 'Laptop fund', wishlist_item_id: 'i1' })
  it('Spend from fund opens Mark bought from the fund\'s account with both links, Reserved as the amount and the cap', () => {
    const p = wishlistFundPrefill(item, f, 1234500, '2026-11-10')
    expect(p).toMatchObject({ mode: 'buy', type: 'expense', wishlistItemId: 'i1', reservedFundId: 'f1', fundAccountId: 'bpi', accountId: 'bpi', categoryId: 'tech', amount: '12345.00', note: 'Laptop', capMinor: 1234500 })
    expect(isFundPrefill(p)).toBe(false) // it is a wishlist prefill; the form reads both links from it
    expect(isWishlistPrefill(p)).toBe(true)
  })
  it('Mark bought on an item with a fund carries the fund for the form to link when the account matches, without a cap', () => {
    const p = withItemFund(wishlistPrefill(item, 'buy', { funded: 0, left: 0, percent: 0, complete: false }, '2026-11-10'), f)
    expect(p).toMatchObject({ reservedFundId: 'f1', fundAccountId: 'bpi', fundName: 'Laptop fund' })
    expect(p.capMinor).toBeUndefined()
    expect(withItemFund(wishlistPrefill(item, 'buy', { funded: 0, left: 0, percent: 0, complete: false }, '2026-11-10'), undefined)).not.toHaveProperty('reservedFundId')
  })
  it('funding transfers and withdrawals never carry a fund', () => {
    const fig = { funded: 100, left: 100, percent: 50, complete: false }
    expect(withItemFund(wishlistPrefill(item, 'fund', fig, '2026-11-10'), f)).not.toHaveProperty('reservedFundId')
    expect(withItemFund(wishlistPrefill(item, 'withdraw', fig, '2026-11-10'), f)).not.toHaveProperty('reservedFundId')
  })
  it('a cancelled item is not bought from a fund', () => {
    expect(isWishlistItemOpen(item)).toBe(true)
    expect(isWishlistItemOpen({ decision: 'cancelled' })).toBe(false)
  })
})
