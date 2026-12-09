import { describe, expect, it } from 'vitest'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'
import { averageDown, basisMonths, combineForecast, walletForecast } from './forecast'
import { buildWalletReport, combineReports, type CombinedReport, type ReportInputs, type ReportRow, type ReportSettlement, type ReportSplit, type ReportWallet } from './report'
import { fileText, reportFiles } from './reportCsv'
import { shareReport } from './share'

// My part in Budget performance (spec 13.1 report 17) and the Forecast (report 18). All amounts are made up.

const NOW = new Date(2026, 11, 5) // 5 Dec 2026: Sep, Oct and Nov are the full months before the current one
const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Trip', currency: 'PHP' }
const SEP = '2026-09-01'
const OCT = '2026-10-01'
const NOV = '2026-11-01'
const DEC = '2026-12-01'
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'groc', walletId: 'w1', parentId: 'food', name: 'Groceries', kind: 'expense' },
  { id: 'fun', walletId: 'w1', parentId: null, name: 'Fun', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const members = [
  { userId: 'A', displayName: 'Alice', role: 'owner' as const, joinedAt: '2026-01-01T00:00:00Z' },
  { userId: 'B', displayName: 'Bella', role: 'member' as const, joinedAt: '2026-01-02T00:00:00Z' },
]
const exp = (id: string, amount_minor: number, payer: string | null, date = '2026-10-05', o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id: payer, note: null, ...o,
})
const inc = (id: string, amount_minor: number, date: string, o: Partial<ReportRow> = {}): ReportRow => exp(id, amount_minor, 'A', date, { type: 'income', category_id: 'pay', ...o })
const xfer = (id: string, amount_minor: number, date: string): ReportRow => exp(id, amount_minor, null, date, { type: 'transfer', category_id: null, destination_account_id: 'card' })
const sp = (id: string, ...s: [string | null, number][]): ReportSplit => ({ id, type: 'expense', method: 'exact', shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const bud = (categoryId: string, amountMinor: number, month = OCT): Budget => ({ id: `${categoryId}-${month}`, walletId: 'w1', categoryId, month, amountMinor, rollover: false })
const ACCOUNTS = [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 }, { id: 'card', name: 'Card', type: 'credit_card', openingBalanceMinor: 0 }]
const inputs = (transactions: ReportRow[], o: Partial<ReportInputs> = {}): ReportInputs => ({ transactions, categories: cats, budgets: [], accounts: ACCOUNTS, members, splits: [], settlements: [], confirmed: [], ...o })
const outbox = (id: string, payload: Partial<NewTransaction>, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null,
  payload: { type: 'expense', account_id: 'cash', destination_account_id: null, category_id: 'food', amount_minor: 3000, date: '2026-10-07', note: null, ...payload }, ...o,
})
const wallet = (data: ReportInputs, w = W1, items: OutboxItem[] = [], months = [OCT, NOV]) =>
  buildWalletReport(w, projectReportRows(data, items, w.id), data.categories, data.budgets, months, data.accounts, data.members, projectReportSplits(data, items, w.id), 'A', data.settlements, NOW)
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const run = (data: ReportInputs, items: OutboxItem[] = [], months = [OCT, NOV]) => ok(combineReports([wallet(data, W1, items, months)], 'A', NOW))

describe('Reports: My part in Budget performance (spec 13.1 report 17)', () => {
  const budgets = [bud('food', 50000), bud('fun', 10000)]
  it('counts the user\'s stored share in a budgeted category (subcategories roll up), unsplit spending only when the user paid, and leaves the whole figures alone', () => {
    const data = inputs([
      exp('t1', 10000, 'B', '2026-10-03', { category_id: 'groc' }), // split: A's share 4000, counts toward Food
      exp('t2', 2500, 'A'), // unsplit, A paid: counts fully
      exp('t3', 7000, 'B'), // unsplit, B paid: not A's
      exp('t4', 6000, 'A', '2026-10-09', { category_id: 'fun' }), // A paid Fun: counts against the Fun budget
    ], { budgets, splits: [sp('t1', ['A', 4000], ['B', 6000])] })
    const r = run(data)
    const oct = r.budgets[0] ?? []
    expect(oct.map((b) => [b.name, b.mine])).toEqual(expect.arrayContaining([['Food', 6500], ['Fun', 6000]]))
    expect(r.mine.budgeted).toEqual([12500, 0])
    // the whole-wallet figures are those of the budgets themselves
    expect(r.months[0]).toMatchObject({ totalBudgeted: 60000, budgetedSpent: 25500, totalRemaining: 34500, exceededCount: 0, budgetCount: 2 })
  })
  it('spending in a category without a budget is not in My part; a month without budgets has 0', () => {
    const r = run(inputs([exp('t1', 4000, 'A', '2026-10-04', { category_id: 'fun' }), exp('t2', 900, 'A', '2026-11-02')], { budgets: [bud('food', 50000)] }))
    expect(r.mine.budgeted).toEqual([0, 0])
    expect(r.budgets[0]?.[0]?.mine).toBe(0)
  })
  it('a user not in a split gets nothing even when they paid it; settlements never count', () => {
    const settlements: ReportSettlement[] = [{ payer_user_id: 'B', receiver_user_id: 'A', amount_minor: 3000, date: '2026-10-20' }]
    const r = run(inputs([exp('t1', 8000, 'A')], { budgets, splits: [sp('t1', ['B', 8000])], settlements }))
    expect(r.mine.budgeted).toEqual([0, 0])
    expect(r.months[0]?.budgetedSpent).toBe(8000)
  })
  it('a pending split expense counts with its split; blocked and conflicted items do not', () => {
    const split = { method: 'exact' as const, shares: [{ user_id: 'A', amount_minor: 1000 }, { user_id: 'B', amount_minor: 2000 }] }
    const items = [
      outbox('p1', { split, paid_by_user_id: 'B' } as Partial<NewTransaction>),
      outbox('p2', { amount_minor: 500, paid_by_user_id: 'A' } as Partial<NewTransaction>, { status: 'BLOCKED' }),
      outbox('p3', { amount_minor: 700, paid_by_user_id: 'A' } as Partial<NewTransaction>, { status: 'CONFLICT' }),
    ]
    const r = run(inputs([], { budgets }), items)
    expect(r.months[0]?.budgetedSpent).toBe(3000)
    expect(r.mine.budgeted[0]).toBe(1000)
  })
  it('a wallet whose saved data has no splits is named and left out of My part; its budgets still show with My part null', () => {
    const old = inputs([exp('t1', 4000, 'A')], { budgets })
    delete (old as { splits?: unknown }).splits
    const r = ok(combineReports([wallet(old), wallet(inputs([exp('u1', 300, 'A')], { budgets: [] }), W2)], 'A', NOW))
    expect(r.mine.omitted).toEqual(['Family'])
    expect(r.budgets[0]?.every((b) => b.mine === null)).toBe(true)
    expect(r.mine.budgeted).toEqual([0, 0])
  })
  it('several wallets sum their My part', () => {
    const w2data: ReportInputs = { ...inputs([exp('u1', 1500, 'A', '2026-10-02', { category_id: 'fun' })]), budgets: [{ ...bud('fun', 9000), walletId: 'w2' }] }
    const r = ok(combineReports([wallet(inputs([exp('t1', 2000, 'A')], { budgets })), wallet(w2data, W2)], 'A', NOW))
    expect(r.mine.budgeted).toEqual([3500, 0])
  })
  it('the CSV in My share adds My part after Budgeted spent; Whole wallets is unchanged', () => {
    const r = run(inputs([exp('t1', 2000, 'A'), exp('t2', 3000, 'B')], { budgets }))
    const whole = reportFiles(r, null)
    const mine = reportFiles(r, shareReport(r.netWorth, 0))
    expect(whole.budgetPerformance.header).toEqual(['Month', 'Budgeted', 'Budgeted spent', 'Remaining', 'Exceeded'])
    expect(mine.budgetPerformance.header).toEqual(['Month', 'Budgeted', 'Budgeted spent', 'My part', 'Remaining', 'Exceeded'])
    expect(fileText(mine.budgetPerformance)).toContain('October 2026,600.00,50.00,20.00,550.00,0 of 2 exceeded')
    expect(fileText(mine.budgetPerformance)).toContain('November 2026,,,,,No budgets')
  })
})

describe('Reports: Forecast (spec 13.1 report 18)', () => {
  it('basis = the last three full months, none before the first transaction', () => {
    expect(basisMonths('2025-01-01', NOW)).toEqual([SEP, OCT, NOV])
    expect(basisMonths(OCT, NOW)).toEqual([OCT, NOV])
    expect(basisMonths(DEC, NOW)).toEqual([])
    expect(basisMonths(null, NOW)).toEqual([])
    expect(basisMonths('2026-01-01', new Date(2027, 0, 10))).toEqual([OCT, NOV, DEC]) // across a year change
  })
  it('averages are rounded down to the centavo without floating point', () => {
    expect(averageDown([1000, 1000, 1001])).toBe(1000)
    expect(averageDown([2, 1])).toBe(1)
    expect(averageDown([])).toBe(0)
    expect(averageDown([Number.MAX_SAFE_INTEGER - 2, 1, 1])).toBe(Math.floor(Number.MAX_SAFE_INTEGER / 3))
  })
  it('expected figures equal the average Monthly Income and Total Spent of Sep–Nov; transfers never count; Projected Net Worth builds on today\'s', () => {
    const r = run(inputs([
      inc('i1', 30000, '2026-09-10'), inc('i2', 30000, '2026-10-10'), inc('i3', 30001, '2026-11-10'),
      exp('e1', 10000, 'A', '2026-09-12'), exp('e2', 20000, 'A', '2026-10-12'), exp('e3', 30000, 'A', '2026-11-12'),
      xfer('x1', 99999, '2026-10-20'),
      inc('i4', 10000, '2026-12-02'), exp('e4', 25000, 'A', '2026-12-03'),
      exp('old', 77777, 'A', '2026-08-01'), // before the basis: not averaged
    ]))
    const f = r.forecast
    expect(f.basis).toEqual([SEP, OCT, NOV])
    expect(f.months.map((m) => m.month)).toEqual([DEC, '2027-01-01', '2027-02-01'])
    expect(f.months[0]).toMatchObject({ income: 30000, spent: 20000, net: 10000 })
    expect(f.soFar).toEqual({ income: 10000, spent: 25000 })
    // still expected: income 30000-10000 = 20000; spending 20000-25000 -> never below zero
    expect(f.remaining).toEqual({ income: 20000, spent: 0 })
    // today's Net Worth: opening 100000 + income 100001 - expenses 162777 (transfers net out)
    const today = 100000 + 100001 - 162777
    expect(f.todayNetWorth).toBe(today)
    expect(f.months.map((m) => m.netWorth)).toEqual([today + 20000, today + 30000, today + 40000])
  })
  it('a newer wallet averages only the months since its first transaction; several wallets sum per-wallet figures', () => {
    const w1 = inputs([inc('i1', 6000, '2026-09-01'), inc('i2', 0, '2026-10-01'), inc('i3', 0, '2026-11-01')])
    const w2 = inputs([exp('u1', 900, 'A', '2026-11-04')])
    const r = ok(combineReports([wallet(w1), wallet(w2, W2)], 'A', NOW))
    expect(r.forecast.basis).toEqual([SEP, OCT, NOV])
    expect(r.forecast.months[0]).toMatchObject({ income: 2000, spent: 900, net: 1100 })
  })
  it('without a full month of history the basis is empty (the empty state)', () => {
    const r = run(inputs([inc('i1', 5000, '2026-12-01')]))
    expect(r.forecast.basis).toEqual([])
    expect(r.forecast.months[0]).toMatchObject({ income: 0, spent: 0 })
  })
  it('does not depend on the period on screen', () => {
    const data = inputs([inc('i1', 30000, '2026-09-10'), exp('e1', 5000, 'A', '2026-11-12')])
    expect(run(data, [], ['2025-01-01', '2025-02-01']).forecast).toEqual(run(data).forecast)
  })
  it('pending items count; blocked and conflicted do not', () => {
    const items = [
      outbox('p1', { amount_minor: 3000, date: '2026-11-07' }),
      outbox('p2', { amount_minor: 9000, date: '2026-11-08' }, { status: 'BLOCKED' }),
      outbox('p3', { amount_minor: 9000, date: '2026-11-09' }, { status: 'CONFLICT' }),
    ]
    const r = run(inputs([inc('i1', 100, '2026-11-01')]), items)
    expect(r.forecast.basis).toEqual([NOV])
    expect(r.forecast.months[0]).toMatchObject({ spent: 3000 })
  })
  it('a wallet left out of Net Worth is named and left out of the whole forecast, never counted as zero', () => {
    const old = inputs([inc('i1', 9000, '2026-10-01')])
    delete (old as { accounts?: unknown }).accounts
    const r = ok(combineReports([wallet(old), wallet(inputs([inc('u1', 300, '2026-11-01')]), W2)], 'A', NOW))
    expect(r.forecast.omitted).toEqual(['Family'])
    expect(r.forecast.months[0]?.income).toBe(300)
  })
  it('combineForecast with nothing included is empty and names every wallet', () => {
    const f = combineForecast([{ name: 'Family', forecast: null }], NOW)
    expect(f.basis).toEqual([])
    expect(f.omitted).toEqual(['Family'])
    expect(walletForecast(null, () => ({ income: 0, spent: 0 }), 500, NOW)).toMatchObject({ basis: [], income: 0, spent: 0, netWorth: 500 })
  })
  it('the CSV equals the forecast table', () => {
    const r = run(inputs([inc('i1', 30000, '2026-11-10'), exp('e1', 10000, 'A', '2026-11-12')]))
    const file = reportFiles(r, null).forecast
    expect(file.slug).toBe('forecast')
    expect(file.header).toEqual(['Month', 'Expected income', 'Expected spending', 'Expected net', 'Projected Net Worth'])
    expect(fileText(file)).toContain('December 2026,300.00,100.00,200.00,1400.00')
    expect(fileText(file)).toContain('February 2027,300.00,100.00,200.00,1800.00')
  })
})
