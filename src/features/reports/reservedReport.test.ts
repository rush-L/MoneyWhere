import { describe, expect, it } from 'vitest'
import { availableToSpend } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { buildFunds, linkedExpenses, type FundEntry, type FundsBaseline, type ReservedFund } from '../reserved/reserved'
import type { TransactionRow } from '../transactions/transaction'
import { buildCsv } from './csv'
import { buildReservedReport, reservedFundsFile, reservedOmittedNote, type ReservedWalletInput } from './reservedReport'

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const MONTHS = ['2026-10-01', '2026-11-01', '2026-12-01']

const fund = (o: Partial<ReservedFund> & { id: string }): ReservedFund => ({
  wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-09-01T00:00:00Z', ...o,
})
const entry = (id: string, fund_id: string, amount_minor: number, entry_date: string, kind: FundEntry['kind'] = 'reserve'): FundEntry => ({
  id, fund_id, wallet_id: 'w1', kind, amount_minor, entry_date, note: null, created_by: 'me', created_at: `${entry_date}T00:00:00Z`,
})
const linkedTx = (id: string, fundId: string, amount: number, date: string): TransactionRow => ({
  id, type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c1', amount_minor: amount, date, note: null, created_by: 'me', paid_by_user_id: 'me', version: 1, reserved_fund_id: fundId,
})
const pending = (id: string, fundId: string, amount: number, status: OutboxItem['status'] = 'PENDING'): OutboxItem => ({
  seq: 1, id, op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: 'me', wallet_id: 'w1', created_at: '2026-12-02T00:00:00Z', status, attempt_count: 0, last_error: null,
  payload: { type: 'expense', account_id: 'bpi', destination_account_id: null, category_id: 'c1', amount_minor: amount, date: '2026-12-02', note: null, reserved_fund_id: fundId },
})

const wallet = (baseline: FundsBaseline | null, o: Partial<ReservedWalletInput> = {}): ReservedWalletInput => ({
  walletId: 'w1', walletName: 'Personal', baseline, linked: baseline?.linked.filter((t) => !!t.reserved_fund_id) ?? [], totals: [500000, 500000, 500000], accountNames: { bpi: 'BPI', cash: 'Cash' }, ...o,
})
const base = (o: Partial<FundsBaseline> = {}): FundsBaseline => ({ funds: [fund({ id: 'f1' })], entries: [], linked: [], ...o })
const run = (...wallets: ReservedWalletInput[]) => buildReservedReport({ months: MONTHS, now: NOW, wallets })
const at = <T,>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`no item ${i}`); return v }

describe('Reserved funds report: monthly figures', () => {
  it('Reserved and Released count by entry date month; before or after the month they do not', () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 100000, '2026-09-30'), entry('b', 'f1', 50000, '2026-10-01'), entry('c', 'f1', 20000, '2026-10-31', 'release'), entry('d', 'f1', 70000, '2026-11-01')] })))
    expect(at(r.months, 0)).toMatchObject({ month: '2026-10-01', reserved: 50000, released: 20000, spent: 0 })
    expect(at(r.months, 1)).toMatchObject({ reserved: 70000, released: 0 })
  })
  it('Spent from funds counts linked expenses dated in the month', () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 100000, '2026-09-01')], linked: [linkedTx('t1', 'f1', 30000, '2026-10-31'), linkedTx('t2', 'f1', 5000, '2026-11-01')] })))
    expect(at(r.months, 0).spent).toBe(30000)
    expect(at(r.months, 1).spent).toBe(5000)
  })
  it('a past month stops at its last day, the current month counts later-dated entries and expenses', () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 100000, '2026-10-10'), entry('b', 'f1', 40000, '2026-12-20')], linked: [linkedTx('t1', 'f1', 10000, '2026-11-15'), linkedTx('t2', 'f1', 2000, '2027-01-03')] })))
    expect(r.months.map((m) => m.reservedAtEnd)).toEqual([100000, 90000, 128000])
  })
  it('the current month rule also covers a month after it', () => {
    const r = buildReservedReport({ months: ['2026-12-01', '2027-01-01'], now: NOW, wallets: [wallet(base({ entries: [entry('a', 'f1', 100000, '2027-03-01')] }), { totals: [0, 0] })] })
    expect(r.months.map((m) => m.reservedAtEnd)).toEqual([100000, 100000])
  })
  it('each fund is clamped at zero: an overspent fund does not reduce another fund, and shows Overspent', () => {
    const r = run(wallet(base({
      funds: [fund({ id: 'f1' }), fund({ id: 'f2', name: 'Laptop', account_id: 'cash' })],
      entries: [entry('a', 'f1', 10000, '2026-10-01'), entry('b', 'f2', 60000, '2026-10-01')],
      linked: [linkedTx('t1', 'f1', 25000, '2026-10-05')],
    })))
    expect(at(r.months, 0).reservedAtEnd).toBe(60000)
    const lines = at(r.funds, 0)
    expect(lines.find((l) => l.fundId === 'f1')).toMatchObject({ atEnd: 0, overspent: 15000 })
    expect(lines.find((l) => l.fundId === 'f2')).toMatchObject({ atEnd: 60000, overspent: 0 })
  })
  it('Available to spend = Total Balance - Reserved at month end, negative when over-reserved', () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 600000, '2026-10-01')] }), { totals: [500000, 800000, 100000] }))
    expect(r.months.map((m) => m.available)).toEqual([-100000, 200000, -500000])
  })
  it('for one wallet in the current month it equals the Dashboard (Reserved and Available to spend)', () => {
    const b = base({
      funds: [fund({ id: 'f1' }), fund({ id: 'f2', name: 'Trip' })],
      entries: [entry('a', 'f1', 100000, '2026-10-01'), entry('b', 'f2', 30000, '2026-12-28'), entry('c', 'f1', 10000, '2026-11-01', 'release')],
      linked: [linkedTx('t1', 'f1', 15000, '2026-12-30'), linkedTx('t2', 'f2', 90000, '2026-11-02')],
    })
    const items = [pending('p1', 'f1', 5000)]
    const dash = buildFunds(b, items, 'w1')
    const r = run(wallet(b, { linked: linkedExpenses(b.linked, items, 'w1'), totals: [0, 0, 420000] }))
    const dec = at(r.months, 2)
    expect(dec.reservedAtEnd).toBe(dash.reserved)
    expect(dec.available).toBe(availableToSpend(420000, dash.reserved))
  })
  it("a deleted fund's linked expense (a fund not in the list) is not Spent from funds nor Reserved", () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 100000, '2026-10-01')], linked: [linkedTx('t1', 'gone', 40000, '2026-10-05')] })))
    expect(at(r.months, 0)).toMatchObject({ spent: 0, reservedAtEnd: 100000 })
  })
  it('a pending linked expense counts, BLOCKED and CONFLICT do not', () => {
    const b = base({ entries: [entry('a', 'f1', 100000, '2026-10-01')] })
    const dec = (items: OutboxItem[]) => at(run(wallet(b, { linked: linkedExpenses(b.linked, items, 'w1') })).months, 2)
    expect(dec([pending('p1', 'f1', 25000)])).toMatchObject({ spent: 25000, reservedAtEnd: 75000 })
    expect(dec([pending('p2', 'f1', 25000, 'BLOCKED'), pending('p3', 'f1', 25000, 'CONFLICT')])).toMatchObject({ spent: 0, reservedAtEnd: 100000 })
  })
  it('several wallets sum Reserved, Spent and Available', () => {
    const w1 = wallet(base({ entries: [entry('a', 'f1', 100000, '2026-10-01')] }), { totals: [300000, 300000, 300000] })
    const w2 = wallet(base({ funds: [fund({ id: 'g1', wallet_id: 'w2' })], entries: [entry('b', 'g1', 40000, '2026-10-02')] }), { walletId: 'w2', walletName: 'Family', totals: [200000, 200000, 200000] })
    const r = run(w1, w2)
    expect(at(r.months, 0)).toMatchObject({ reserved: 140000, reservedAtEnd: 140000, available: 360000 })
    expect(r.multiWallet).toBe(true)
  })
})

describe('Reserved funds report: wallets left out and empty', () => {
  it('a wallet without a baseline, or left out of Net Worth, is named and not counted as zero', () => {
    const ok = wallet(base({ entries: [entry('a', 'f1', 100000, '2026-10-01')] }))
    const noBaseline = wallet(null, { walletId: 'w2', walletName: 'Family' })
    const noNetWorth = wallet(base(), { walletId: 'w3', walletName: 'Old', totals: null })
    const r = run(ok, noBaseline, noNetWorth)
    expect(r.omitted).toEqual(['Family', 'Old'])
    expect(at(r.months, 0)).toMatchObject({ reservedAtEnd: 100000, available: 400000 })
    expect(reservedOmittedNote(r.omitted)).toContain('Family, Old')
  })
  it('a wallet still loading is left out silently', () => {
    const r = run(wallet(base()), wallet(null, { walletId: 'w2', walletName: 'Family', loading: true }))
    expect(r.omitted).toEqual([])
  })
  it('without any fund there is nothing to show', () => {
    expect(run(wallet(base({ funds: [] }))).hasFunds).toBe(false)
    expect(run().hasFunds).toBe(false)
    expect(run(wallet(null)).hasFunds).toBe(false)
  })
})

describe('Reserved funds report: detail list', () => {
  it('lists a fund with an entry or expense in the month, money held at its end, or overspent; not an idle empty one', () => {
    const r = run(wallet(base({
      funds: [fund({ id: 'held', name: 'Held' }), fund({ id: 'idle', name: 'Idle' }), fund({ id: 'over', name: 'Over' }), fund({ id: 'busy', name: 'Busy' }), fund({ id: 'later', name: 'Later' })],
      entries: [entry('a', 'held', 5000, '2026-09-01'), entry('b', 'over', 1000, '2026-09-01'), entry('c', 'busy', 3000, '2026-10-10'), entry('d', 'busy', 3000, '2026-10-11', 'release'), entry('e', 'later', 9000, '2026-11-20')],
      linked: [linkedTx('t1', 'over', 4000, '2026-09-15')],
    })))
    const names = (i: number) => at(r.funds, i).map((l) => l.name)
    expect(names(0)).toEqual(['Busy', 'Held', 'Over']) // sorted by target date (none), then name; Idle and Later are not there yet
    expect(at(at(r.funds, 0), 2)).toMatchObject({ atEnd: 0, overspent: 3000, accountName: 'BPI' })
    expect(names(1)).toEqual(['Held', 'Later', 'Over']) // Busy ended at zero with nothing in November
  })
  it('keeps each fund with its wallet and sorts by target date first', () => {
    const r = run(
      wallet(base({ funds: [fund({ id: 'a', name: 'Zed', target_date: '2027-01-01' }), fund({ id: 'b', name: 'Amy', target_date: '2027-06-01' })], entries: [entry('x', 'a', 10, '2026-10-01'), entry('y', 'b', 10, '2026-10-01')] })),
      wallet(base({ funds: [fund({ id: 'c', name: 'Bob', wallet_id: 'w2' })], entries: [entry('z', 'c', 10, '2026-10-01')] }), { walletId: 'w2', walletName: 'Family' }),
    )
    expect(at(r.funds, 0).map((l) => `${l.name}@${l.walletName}`)).toEqual(['Zed@Personal', 'Amy@Personal', 'Bob@Family'])
  })
})

describe('Reserved funds report: CSV', () => {
  it('has the table header and rows, amounts as plain numbers, and no fund names', () => {
    const r = run(wallet(base({ entries: [entry('a', 'f1', 123450, '2026-10-02'), entry('b', 'f1', 1000, '2026-11-02', 'release')], linked: [linkedTx('t1', 'f1', 500, '2026-11-03')] }), { totals: [500000, 500000, 400000] }))
    const file = reservedFundsFile(r)
    expect(file.slug).toBe('reserved-funds')
    expect(file.header).toEqual(['Month', 'Reserved', 'Released', 'Spent from funds', 'Reserved at month end', 'Available to spend'])
    expect(file.rows).toHaveLength(3)
    expect(at(file.rows, 0)).toEqual(['October 2026', { number: '1234.50' }, { number: '0.00' }, { number: '0.00' }, { number: '1234.50' }, { number: '3765.50' }])
    expect(at(file.rows, 1)).toEqual(['November 2026', { number: '0.00' }, { number: '10.00' }, { number: '5.00' }, { number: '1219.50' }, { number: '3780.50' }])
    const text = buildCsv(file.header, file.rows)
    expect(text).not.toContain('Christmas')
    expect(text).toContain('1234.50')
  })
})
