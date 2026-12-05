import { describe, expect, it } from 'vitest'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { TransactionRow } from '../transactions/transaction'
import { isWishlistItemOpen, isWishlistPrefill, withItemFund, wishlistFundPrefill, wishlistPrefill, type WishlistItem } from '../wishlist/wishlist'
import {
  accountInUseMessage, buildFunds, canDeleteFund, canSpendFrom, capMessage, fundMarker, fundSpendError, fundSpendPrefill, fundToInput, isFundLocked, isFundPrefill, linkLabel, linkPrefill, parseEntry, parseFund,
  sortFunds, withFundLink, fundSchedule, handledReserveKeys, nextScheduledDate, NO_SCHEDULE, parseSchedule, scheduledReserves, scheduleText, skipsOfFund, suggestedAmount, type FundEntry, type FundInput, type FundSchedule, type FundsBaseline, type ReservedFund,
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
  const ok: FundInput = { name: '  Christmas  ', accountId: 'bpi', target: '25000', targetDate: '2026-12-20', note: ' gifts ', linkKind: 'none', linkId: '', scheduleOn: false, scheduleAmount: '', scheduleFrequency: 'monthly', scheduleInterval: '1', scheduleStart: '', scheduleEnd: '' }
  it('trims and converts to minor units', () => {
    expect(parseFund(ok)).toEqual({ ok: true, value: { account_id: 'bpi', name: 'Christmas', target_amount_minor: 2500000, target_date: '2026-12-20', note: 'gifts', wishlist_item_id: null, event_id: null, ...NO_SCHEDULE } })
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
    expect(fundToInput(f)).toEqual({ name: 'Christmas', accountId: 'bpi', target: '25000.00', targetDate: '2026-12-20', note: 'n', linkKind: 'wishlist', linkId: 'i1', scheduleOn: false, scheduleAmount: '', scheduleFrequency: 'monthly', scheduleInterval: '1', scheduleStart: '', scheduleEnd: '' })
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

// ---------------------------------------------------------------------------------------------------------
// Scheduled reserving (spec 12.3)
// ---------------------------------------------------------------------------------------------------------
describe('parseSchedule', () => {
  const on = { scheduleOn: true, scheduleAmount: '500', scheduleFrequency: 'monthly' as const, scheduleInterval: '1', scheduleStart: '2026-12-01', scheduleEnd: '' }
  it('off means no schedule at all (also removes an existing one)', () => {
    expect(parseSchedule({ ...on, scheduleOn: false })).toEqual({ ok: true, value: NO_SCHEDULE })
    expect(Object.values(NO_SCHEDULE).every((v) => v === null)).toBe(true)
  })
  it('on converts to minor units, all five fields set', () => {
    expect(parseSchedule(on)).toEqual({ ok: true, value: { schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null } })
    expect(parseSchedule({ ...on, scheduleAmount: '250.50', scheduleFrequency: 'weekly', scheduleInterval: '12', scheduleEnd: '2027-01-01' })).toEqual({ ok: true, value: { schedule_amount_minor: 25050, schedule_frequency: 'weekly', schedule_interval: 12, schedule_start_date: '2026-12-01', schedule_end_date: '2027-01-01' } })
  })
  it('the end date may equal the start but not precede it', () => {
    expect(parseSchedule({ ...on, scheduleEnd: '2026-12-01' })).toMatchObject({ ok: true })
    expect(parseSchedule({ ...on, scheduleEnd: '2026-11-30' })).toMatchObject({ ok: false })
  })
  it('refuses a missing or bad amount, interval, frequency and dates', () => {
    for (const bad of [{ scheduleAmount: '' }, { scheduleAmount: '0' }, { scheduleAmount: '-5' }, { scheduleAmount: 'abc' }, { scheduleAmount: '90071992547409.92' }, { scheduleInterval: '0' }, { scheduleInterval: '13' }, { scheduleInterval: '' }, { scheduleInterval: '1.5' }, { scheduleFrequency: 'yearly' as never }, { scheduleStart: '' }, { scheduleStart: '2026-02-30' }, { scheduleEnd: '2027-13-01' }]) {
      expect(parseSchedule({ ...on, ...bad })).toMatchObject({ ok: false })
    }
  })
  it('parseFund carries the schedule, and a bad one fails the whole form', () => {
    const f: FundInput = { name: 'Christmas', accountId: 'bpi', target: '', targetDate: '', note: '', linkKind: 'none', linkId: '', ...on }
    expect(parseFund(f)).toMatchObject({ ok: true, value: { schedule_amount_minor: 50000, schedule_frequency: 'monthly' } })
    expect(parseFund({ ...f, scheduleAmount: '0' })).toMatchObject({ ok: false })
  })
})

describe('fundSchedule and the form round trip', () => {
  const sched = { schedule_amount_minor: 50000, schedule_frequency: 'monthly' as const, schedule_interval: 2, schedule_start_date: '2026-12-01', schedule_end_date: '2027-06-30' }
  it('reads the schedule of a fund, or null for none, a partial row and a snapshot from before the feature', () => {
    expect(fundSchedule(fund({ id: 'f', ...sched }))).toEqual({ amountMinor: 50000, frequency: 'monthly', interval: 2, startDate: '2026-12-01', endDate: '2027-06-30' })
    expect(fundSchedule(fund({ id: 'f' }))).toBeNull() // fields absent (an old snapshot)
    expect(fundSchedule(fund({ id: 'f', schedule_amount_minor: 100 }))).toBeNull()
    expect(fundSchedule(fund({ id: 'f', ...sched, schedule_frequency: null }))).toBeNull()
  })
  it('fundToInput and parseFund round trip a schedule', () => {
    const f = fund({ id: 'f', ...sched })
    expect(fundToInput(f)).toMatchObject({ scheduleOn: true, scheduleAmount: '500.00', scheduleFrequency: 'monthly', scheduleInterval: '2', scheduleStart: '2026-12-01', scheduleEnd: '2027-06-30' })
    expect(parseFund(fundToInput(f))).toMatchObject({ ok: true, value: sched })
    expect(fundToInput(fund({ id: 'g' }))).toMatchObject({ scheduleOn: false })
  })
})

describe('scheduleText and suggestedAmount', () => {
  const s = (o: Partial<FundSchedule> = {}): FundSchedule => ({ amountMinor: 50000, frequency: 'monthly', interval: 1, startDate: '2026-12-01', endDate: null, ...o })
  it('reads like "₱500.00 monthly from 1 Dec"', () => {
    expect(scheduleText(s())).toBe('₱500.00 monthly from 1 Dec')
    expect(scheduleText(s({ frequency: 'weekly' }))).toBe('₱500.00 weekly from 1 Dec')
    expect(scheduleText(s({ interval: 2, frequency: 'weekly', endDate: '2027-02-28' }))).toBe('₱500.00 every 2 weeks from 1 Dec until 28 Feb')
    expect(scheduleText(s({ interval: 3 }))).toBe('₱500.00 every 3 months from 1 Dec')
  })
  it('suggests the amount, or Left to reserve when that is smaller', () => {
    expect(suggestedAmount(50000, null)).toBe(50000) // no target
    expect(suggestedAmount(50000, { left: 120000 })).toBe(50000)
    expect(suggestedAmount(50000, { left: 50000 })).toBe(50000)
    expect(suggestedAmount(50000, { left: 30000 })).toBe(30000)
    expect(suggestedAmount(50000, { left: 1 })).toBe(1)
  })
})

describe('scheduledReserves', () => {
  const MONTHLY = { schedule_amount_minor: 50000, schedule_frequency: 'monthly' as const, schedule_interval: 1, schedule_start_date: '2026-10-01', schedule_end_date: null }
  const figs = (funds: ReservedFund[], entries: FundEntry[] = [], linked: TransactionRow[] = []) => buildFunds(baseline({ funds, entries, linked }), [], 'w1').funds
  const dates = (r: { date: string }[]) => r.map((x) => x.date)

  it('lists due (oldest first) and upcoming (within 7 days), like a recurring rule', () => {
    const r = scheduledReserves(figs([fund({ id: 'f1', ...MONTHLY })]), [], '2026-12-01')
    expect(dates(r.due)).toEqual(['2026-10-01', '2026-11-01', '2026-12-01'])
    expect(r.due.map((d) => d.overdue)).toEqual([true, true, false])
    expect(dates(r.upcoming)).toEqual([]) // 1 Jan is 31 days away
    expect(dates(scheduledReserves(figs([fund({ id: 'f1', ...MONTHLY })]), [], '2026-12-25').upcoming)).toEqual(['2027-01-01'])
    expect(dates(scheduledReserves(figs([fund({ id: 'f1', ...MONTHLY })]), [], '2026-12-24').upcoming)).toEqual([]) // 8 days: not yet
  })
  it('a reserve entry for the occurrence or a skip handles it', () => {
    const f = [fund({ id: 'f1', ...MONTHLY })]
    const r = scheduledReserves(figs(f, [entry({ id: 'e1', fund_id: 'f1', occurrence_date: '2026-10-01' })]), [{ fund_id: 'f1', occurrence_date: '2026-11-01' }], '2026-12-01')
    expect(dates(r.due)).toEqual(['2026-12-01'])
    expect(handledReserveKeys([entry({ id: 'e', fund_id: 'f1', occurrence_date: '2026-10-01' }), entry({ id: 'x', fund_id: 'f1' })], [{ fund_id: 'f2', occurrence_date: '2026-11-01' }])).toEqual(new Set(['f1|2026-10-01', 'f2|2026-11-01']))
  })
  it('a saved snapshot without skips or without a schedule shows nothing stale and never throws', () => {
    expect(scheduledReserves(figs([fund({ id: 'f1' })]), undefined, '2026-12-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
    expect(dates(scheduledReserves(figs([fund({ id: 'f1', ...MONTHLY })]), undefined, '2026-10-01').due)).toEqual(['2026-10-01'])
    expect(handledReserveKeys([], undefined).size).toBe(0)
  })
  it('lists at most 12 due occurrences per fund, oldest of the recent ones first, and counts the earlier ones', () => {
    const weekly = { ...MONTHLY, schedule_frequency: 'weekly' as const, schedule_start_date: '2026-01-01' }
    const r = scheduledReserves(figs([fund({ id: 'f1', ...weekly })]), [], '2026-12-04')
    expect(r.due).toHaveLength(12)
    expect(r.earlierTotal).toBeGreaterThan(0)
    expect(r.due[11]!.date).toBe('2026-12-03')
    expect(r.due[0]!.date < r.due[11]!.date).toBe(true)
  })
  it('follows the month-end rule', () => {
    const m = { ...MONTHLY, schedule_start_date: '2026-01-31' }
    expect(dates(scheduledReserves(figs([fund({ id: 'f1', ...m })]), [], '2026-03-31').due)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31'])
  })
  it('no target follows the end date only; a target stops it while fully reserved', () => {
    const ended = fund({ id: 'f1', ...MONTHLY, schedule_end_date: '2026-11-15' })
    expect(dates(scheduledReserves(figs([ended]), [], '2026-12-01').due)).toEqual(['2026-10-01', '2026-11-01'])
    const withTarget = fund({ id: 'f1', ...MONTHLY, target_amount_minor: 100000 })
    const reserve = (amount: number, id = 'e1') => entry({ id, fund_id: 'f1', amount_minor: amount })
    expect(scheduledReserves(figs([withTarget], [reserve(100000)]), [], '2026-12-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 }) // exactly 100%: nothing due
    expect(dates(scheduledReserves(figs([withTarget], [reserve(99999)]), [], '2026-12-01').due)).toHaveLength(3) // 99.99%: still listed
    expect(dates(scheduledReserves(figs([withTarget], [reserve(100000), entry({ id: 'r', fund_id: 'f1', kind: 'release', amount_minor: 1 })]), [], '2026-12-01').due)).toHaveLength(3) // Reserved dropped: listed again
    expect(dates(scheduledReserves(figs([withTarget], [reserve(100000)], [linkedTx('t', 'f1', 40000)]), [], '2026-12-01').due)).toHaveLength(3) // a linked expense lowers Reserved too
  })
  it('suggests min(amount, Left to reserve) per occurrence, 0 left is never listed', () => {
    const f = fund({ id: 'f1', ...MONTHLY, target_amount_minor: 120000 })
    const r = scheduledReserves(figs([f], [entry({ id: 'e', fund_id: 'f1', amount_minor: 90000 })]), [], '2026-12-01')
    expect(r.due.every((d) => d.suggested === 30000)).toBe(true)
    expect(scheduledReserves(figs([fund({ id: 'f1', ...MONTHLY })]), [], '2026-12-01').due[0]!.suggested).toBe(50000)
  })
  it('lists the occurrences of several funds together, soonest first', () => {
    const a = fund({ id: 'a', name: 'A', ...MONTHLY, schedule_start_date: '2026-12-03' })
    const b = fund({ id: 'b', name: 'B', ...MONTHLY, schedule_start_date: '2026-12-02' })
    expect(scheduledReserves(figs([a, b]), [], '2026-12-01').upcoming.map((u) => u.view.fund.id)).toEqual(['b', 'a'])
  })
})

describe('nextScheduledDate and skipsOfFund', () => {
  const s: FundSchedule = { amountMinor: 100, frequency: 'monthly', interval: 1, startDate: '2026-10-01', endDate: '2027-01-31' }
  it('is the next unhandled occurrence on or after today, or null once the schedule has ended', () => {
    expect(nextScheduledDate(s, new Set(), 'f', '2026-12-01')).toBe('2026-12-01')
    expect(nextScheduledDate(s, new Set(['f|2026-12-01']), 'f', '2026-12-01')).toBe('2027-01-01')
    expect(nextScheduledDate(s, new Set(), 'f', '2027-02-01')).toBeNull()
  })
  it('lists the skipped dates of one fund, oldest first, and tolerates a missing list', () => {
    expect(skipsOfFund([{ fund_id: 'f', occurrence_date: '2026-12-01' }, { fund_id: 'g', occurrence_date: '2026-11-01' }, { fund_id: 'f', occurrence_date: '2026-11-01' }], 'f').map((k) => k.occurrence_date)).toEqual(['2026-11-01', '2026-12-01'])
    expect(skipsOfFund(undefined, 'f')).toEqual([])
  })
})

describe('parseEntry for an occurrence', () => {
  const input = { amount: '300', date: '2026-12-01', note: '' }
  it('carries the occurrence date on a reserve only, and keeps the Free cap', () => {
    expect(parseEntry('reserve', input, 50000, '2026-12-01')).toEqual({ ok: true, value: { kind: 'reserve', amount_minor: 30000, entry_date: '2026-12-01', note: null, occurrence_date: '2026-12-01' } })
    expect(parseEntry('reserve', input, 50000)).toEqual({ ok: true, value: { kind: 'reserve', amount_minor: 30000, entry_date: '2026-12-01', note: null } })
    expect(parseEntry('release', input, 50000, '2026-12-01')).toEqual({ ok: true, value: { kind: 'release', amount_minor: 30000, entry_date: '2026-12-01', note: null } })
    expect(parseEntry('reserve', input, 29999, '2026-12-01')).toEqual({ ok: false, error: capMessage('reserve', 29999) }) // still capped at Free
  })
})
