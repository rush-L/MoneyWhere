import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'
import { buildWalletReport, combineReports, DEFAULT_VIEW, parseReportView, serializeReportView, type CombinedReport, type ReportInputs, type ReportMember, type ReportRow, type ReportSettlement, type ReportSplit, type ReportWallet } from './report'
import { fileText, reportFiles } from './reportCsv'
import { equalShare, shareReport, SPLIT_BALANCE_NOTE } from './share'

// My share in Income vs spending and the category reports (spec 13.1 report 13) and My share of Net Worth with split balances (report 14).

const NOW = new Date(2026, 11, 5) // 5 Dec 2026: October and November are past months, December is the current one
const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Trip', currency: 'PHP' }
const OCT = '2026-10-01'
const NOV = '2026-11-01'
const DEC = '2026-12-01'
const MONTHS = [OCT, NOV]
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'groc', walletId: 'w1', parentId: 'food', name: 'Groceries', kind: 'expense' },
  { id: 'fun', walletId: 'w1', parentId: null, name: 'Fun', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const people: ReportMember[] = [
  { userId: 'A', displayName: 'Alice', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' },
  { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' },
  { userId: 'C', displayName: 'Carlo', role: 'member', joinedAt: '2026-01-03T00:00:00Z' },
]
const row = (id: string, amount_minor: number, paid_by_user_id: string | null, date = '2026-10-05', o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id, note: null, ...o,
})
const inc = (id: string, amount_minor: number, receiver: string | null, date = '2026-10-05', o: Partial<ReportRow> = {}): ReportRow => row(id, amount_minor, receiver, date, { type: 'income', category_id: 'pay', ...o })
const sp = (id: string, ...s: [string | null, number][]): ReportSplit => ({ id, type: 'expense', method: 'exact', shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const spi = (id: string, ...s: [string | null, number][]): ReportSplit => ({ ...sp(id, ...s), type: 'income' })
const settle = (payer: string, receiver: string, amount_minor: number, date: string): ReportSettlement => ({ payer_user_id: payer, receiver_user_id: receiver, amount_minor, date })
const inputs = (transactions: ReportRow[], splits?: ReportSplit[], settlements?: ReportSettlement[], members: ReportMember[] = people): ReportInputs => ({
  transactions, categories: cats, budgets: [], accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 0 }], members,
  ...(splits ? { splits } : {}), ...(settlements ? { settlements } : {}), confirmed: [],
})
const outbox = (id: string, payload: Partial<NewTransaction>, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null,
  payload: { type: 'expense', account_id: 'cash', destination_account_id: null, category_id: 'food', amount_minor: 3000, date: '2026-10-07', note: null, ...payload }, ...o,
})
interface Opts { wallet?: ReportWallet; items?: OutboxItem[]; user?: string | undefined; months?: string[] }
const report = (data: ReportInputs, o: Opts = {}) => {
  const wallet = o.wallet ?? W1
  const items = o.items ?? []
  const user = 'user' in o ? o.user : 'A'
  return buildWalletReport(wallet, projectReportRows(data, items, wallet.id), data.categories, data.budgets, o.months ?? MONTHS, data.accounts, data.members, projectReportSplits(data, items, wallet.id), user, data.settlements, NOW)
}
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const run = (data: ReportInputs, o: Opts = {}) => ok(combineReports([report(data, o)], 'user' in o ? (o.user ?? '') : 'A'))
const at = <T,>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`no item ${i}`); return v }
const byLabel = (s: { label: string; byMonth: number[] }[]) => Object.fromEntries(s.map((x) => [x.label, x.byMonth]))
const spent = (r: CombinedReport) => r.mine.months.map((m) => m.spent)
const income = (r: CombinedReport) => r.mine.months.map((m) => m.income)

describe('Reports: My share in Income vs spending and the categories (spec 13.1 report 13)', () => {
  it('counts a split expense by the user\'s stored share, leftover centavos exactly as stored, and leaves the whole-wallet figures alone', () => {
    const r = run(inputs([row('t1', 10000, 'A')], [sp('t1', ['A', 3334], ['B', 3333], ['C', 3333])], []))
    expect(r.mine.months.map((m) => [m.income, m.spent, m.net])).toEqual([[0, 3334, -3334], [0, 0, 0]])
    expect(r.months.map((m) => m.spent)).toEqual([10000, 0])
    expect(byLabel(r.mine.expense)).toEqual({ Food: [3334, 0] })
  })
  it('a user who is not in the split gets nothing, even when they paid it', () => {
    const r = run(inputs([row('t1', 9000, 'A'), inc('i1', 4000, 'A')], [sp('t1', ['B', 4500], ['C', 4500]), spi('i1', ['B', 2000], ['C', 2000])], []))
    expect(spent(r)).toEqual([0, 0])
    expect(income(r)).toEqual([0, 0])
    expect(r.mine.expense).toEqual([])
    expect(r.mine.income).toEqual([])
  })
  it('a zero share counts nothing', () => {
    const r = run(inputs([row('t1', 3000, 'B')], [sp('t1', ['A', 0], ['B', 3000])], []))
    expect(r.mine.expense).toEqual([])
  })
  it('an unsplit expense or income counts fully only when the user paid or received it', () => {
    const r = run(inputs([row('t1', 2500, 'A'), row('t2', 700, 'B'), row('t3', 100, null), inc('i1', 8000, 'A'), inc('i2', 900, 'B')], [], []))
    expect(spent(r)).toEqual([2500, 0])
    expect(income(r)).toEqual([8000, 0])
  })
  it('equals the You line of Whose share for spending and income, month by month', () => {
    const data = inputs(
      [
        row('t1', 10001, 'A'), row('t2', 700, 'C', '2026-10-20', { category_id: 'fun' }), row('t3', 5555, 'B', '2026-11-03', { category_id: 'groc' }), row('t4', 1234, 'A', '2026-11-09', { category_id: 'fun' }),
        inc('i1', 99999, 'A', '2026-10-02'), inc('i2', 4000, 'B', '2026-11-04'), inc('i3', 500, 'A', '2026-11-06', { category_id: null }),
        row('x1', 5000, 'A', '2026-10-05', { type: 'transfer', category_id: null, destination_account_id: 'bank' }),
      ],
      [sp('t1', ['A', 3334], ['B', 3334], ['C', 3333]), sp('t3', ['A', 1], ['C', 5554]), spi('i2', ['A', 1000], ['B', 3000])],
      [],
    )
    const r = run(data)
    expect(spent(r)).toEqual([3334, 1235])
    expect(income(r)).toEqual([99999, 1500])
    expect(spent(r)).toEqual(byLabel(r.members.expenseByShare).You)
    expect(income(r)).toEqual(byLabel(r.members.incomeByShare).You)
    expect(r.mine.months.map((m) => m.net)).toEqual([99999 - 3334, 1500 - 1235])
  })
  it('the categories add up to My spending and My income every month; a subcategory counts toward its parent; income without a category is Uncategorized income', () => {
    const data = inputs(
      [row('t1', 6000, 'A'), row('t2', 900, 'A', '2026-10-09', { category_id: 'groc' }), row('t3', 500, 'A', '2026-11-03', { category_id: 'fun' }), row('t4', 4000, 'B', '2026-11-03', { category_id: 'groc' }), inc('i1', 7000, 'A'), inc('i2', 300, 'A', '2026-11-02', { category_id: null })],
      [sp('t1', ['A', 2000], ['B', 4000]), sp('t4', ['A', 1000], ['B', 3000])],
      [],
    )
    const r = run(data)
    expect(byLabel(r.mine.expense)).toEqual({ Food: [2900, 1000], Fun: [0, 500] })
    expect(byLabel(r.mine.income)).toEqual({ Pay: [7000, 0], 'Uncategorized income': [0, 300] })
    for (const i of [0, 1]) {
      expect(r.mine.expense.reduce((t, s) => t + (s.byMonth[i] ?? 0), 0)).toBe(at(r.mine.months, i).spent)
      expect(r.mine.income.reduce((t, s) => t + (s.byMonth[i] ?? 0), 0)).toBe(at(r.mine.months, i).income)
    }
    expect(r.mine.expense.every((s) => s.total === s.byMonth.reduce((t, v) => t + v, 0))).toBe(true)
  })
  it('the same month last year uses the same rule, and a month before the first transaction is still No data', () => {
    const data = inputs(
      [row('o1', 6000, 'B', '2025-10-05'), inc('o2', 1000, 'A', '2025-10-20'), row('o3', 800, 'B', '2025-10-21'), row('t1', 3000, 'A', '2026-10-05')],
      [sp('o1', ['A', 2000], ['B', 4000])],
      [],
    )
    const r = run(data)
    expect(at(r.mine.lastYear, 0)).toEqual({ month: '2025-10-01', income: 1000, spent: 2000, net: -1000, noData: false })
    expect(at(r.mine.lastYear, 1)).toMatchObject({ month: '2025-11-01', income: 0, spent: 0, noData: false })
    const later = run(inputs([row('t1', 3000, 'A', '2026-10-05')], [], []))
    expect(at(later.mine.lastYear, 0).noData).toBe(true)
  })
  it('transfers are never counted', () => {
    const r = run(inputs([row('x1', 5000, 'A', '2026-10-05', { type: 'transfer', category_id: null, destination_account_id: 'bank' })], [], []))
    expect(spent(r)).toEqual([0, 0])
    expect(income(r)).toEqual([0, 0])
  })
  it('settlements are never counted as spending or income', () => {
    const rows = [row('t1', 4000, 'A')]
    const splits = [sp('t1', ['A', 2000], ['B', 2000])]
    const without = run(inputs(rows, splits, []))
    const withSettlements = run(inputs(rows, splits, [settle('B', 'A', 1500, '2026-10-20'), settle('A', 'C', 700, '2026-11-02')]))
    expect(withSettlements.mine).toEqual(without.mine)
    expect(spent(withSettlements)).toEqual([2000, 0])
  })
  it('a pending, syncing or failed item counts with its split; a blocked or conflicted one does not', () => {
    const create = (status: OutboxStatus) => outbox('n1', { amount_minor: 3000, split: { method: 'exact', shares: [{ user_id: 'A', amount_minor: 1000 }, { user_id: 'B', amount_minor: 2000 }] } }, { status })
    const data = inputs([row('t1', 100, 'A')], [], [])
    for (const s of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(spent(run(data, { items: [create(s)] })), s).toEqual([1100, 0])
    for (const s of ['BLOCKED', 'CONFLICT'] as const) expect(spent(run(data, { items: [create(s)] })), s).toEqual([100, 0])
  })
  it('a pending edit replaces the stored split', () => {
    const data = inputs([row('t1', 3000, 'A')], [sp('t1', ['A', 1000], ['B', 2000])], [])
    const base = { ...row('t1', 3000, 'A'), created_by: 'A', version: 1 } as never
    const edit = outbox('t1', { amount_minor: 3000, split: { method: 'exact', shares: [{ user_id: 'A', amount_minor: 2500 }, { user_id: 'B', amount_minor: 500 }] } }, { op: 'UPDATE', expected_version: 1, mutation_id: 'm1', base })
    expect(spent(run(data, { items: [edit] }))).toEqual([2500, 0])
  })
  it('sums several wallets, labelling each category with its wallet', () => {
    const a = report(inputs([row('t1', 2000, 'B')], [sp('t1', ['A', 700], ['B', 1300])], []))
    const b = report(inputs([row('t2', 900, 'A'), inc('i2', 500, 'A')], [], []), { wallet: W2 })
    const r = ok(combineReports([a, b], 'A'))
    expect(r.mine.months.map((m) => [m.income, m.spent])).toEqual([[500, 1600], [0, 0]])
    expect(r.mine.expense.map((s) => [s.label, s.byMonth[0]])).toEqual([['Food · Family', 700], ['Food · Trip', 900]])
    expect(r.mine.omitted).toEqual([])
  })
  it('a wallet without payers or without splits is named and left out, never counted as unsplit or as the user\'s', () => {
    const good = report(inputs([row('t1', 1000, 'A')], [], []))
    const noSplits = report(inputs([row('t2', 7000, 'A')], undefined, []), { wallet: W2 })
    const noPayers = report({ ...inputs([row('t3', 6000, 'A')], [], []), members: undefined }, { wallet: { id: 'w3', name: 'Old', currency: 'PHP' } })
    const oldRows = report(inputs([{ ...row('t4', 5000, 'A'), paid_by_user_id: undefined }], [], []), { wallet: { id: 'w4', name: 'Older', currency: 'PHP' } })
    const r = ok(combineReports([good, noSplits, noPayers, oldRows], 'A'))
    expect(r.mine.omitted).toEqual(['Trip', 'Old', 'Older'])
    expect(spent(r)).toEqual([1000, 0])
    expect(r.months.map((m) => m.spent)).toEqual([19000, 0]) // Whole wallets still counts them all
    expect(r.mine.expense.map((s) => s.walletName)).toEqual(['Family'])
  })
  it('a snapshot whose splits have no type is treated as one without splits', () => {
    const untyped = { id: 't1', method: 'exact', shares: [{ user_id: 'A', amount_minor: 1000 }] } as ReportSplit
    const r = run(inputs([row('t1', 1000, 'A')], [untyped], []))
    expect(r.mine.omitted).toEqual(['Family'])
    expect(r.mine.expense).toEqual([])
  })
  it('without a signed-in user there is no My share (the whole-wallet figures are unchanged)', () => {
    const data = inputs([row('t1', 1000, 'A')], [], [])
    const none = run(data, { user: undefined })
    expect(none.mine.omitted).toEqual(['Family'])
    expect(none.months).toEqual(run(data).months)
  })
  it('the CSVs of the three reports follow the toggle with My income, My spending and Net; Budget performance adds My part; the other files do not', () => {
    const r = run(inputs([row('t1', 6000, 'B'), inc('i1', 9000, 'A')], [sp('t1', ['A', 2000], ['B', 4000])], []))
    const whole = reportFiles(r, null)
    const mine = reportFiles(r, shareReport(r.netWorth, 0))
    expect(whole.incomeVsSpending.slug).toBe('income-vs-spending')
    expect(mine.incomeVsSpending.slug).toBe('income-vs-spending-my-share')
    expect(mine.incomeVsSpending.header).toEqual(['Month', 'My income', 'My spending', 'Net'])
    expect(fileText(mine.incomeVsSpending)).toContain('October 2026,90.00,20.00,70.00')
    expect(fileText(whole.incomeVsSpending)).toContain('October 2026,90.00,60.00,30.00')
    expect(mine.spendingByCategory.slug).toBe('spending-by-category-my-share')
    expect(fileText(mine.spendingByCategory)).toContain('Family,Food,October 2026,20.00')
    expect(mine.incomeByCategory.slug).toBe('income-by-category-my-share')
    expect(fileText(mine.incomeByCategory)).toContain('Family,Pay,October 2026,90.00')
    expect(fileText(whole.spendingByCategory)).toContain('Family,Food,October 2026,60.00')
    expect(mine.budgetPerformance.slug).toBe('budget-performance-my-share') // report 17 adds My part
    expect(whole.budgetPerformance.slug).toBe('budget-performance')
    expect(mine.accountAnalysis).toEqual(whole.accountAnalysis)
    expect(mine.spendingByMember).toEqual(whole.spendingByMember)
  })
  it('the one stored setting is the existing share flag: an old stored view with share on now drives all four reports', () => {
    expect(parseReportView(JSON.stringify({ period: '6m', share: true }), NOW)).toEqual({ period: '6m', range: null, share: true, whoseShare: false, forecastHorizon: 3, forecastBudgets: false, affordBuffer: 'month' })
    expect(parseReportView(serializeReportView({ ...DEFAULT_VIEW, share: true }), NOW).share).toBe(true)
  })
})

describe('Reports: My share of Net Worth with split balances (spec 13.1 report 14)', () => {
  const splitNet = (data: ReportInputs, o: Opts = {}) => run(data, o).netWorth.wallets[0]?.splitNet
  const detail = (data: ReportInputs, index = 0, o: Opts = {}) => {
    const r = run(data, o)
    return { r, s: shareReport(r.netWorth, index) }
  }

  it('adds what the user is owed and subtracts what they owe, on top of the equal share', () => {
    const data = inputs(
      [row('t1', 9000, 'A', '2026-10-10'), row('t2', 6000, 'B', '2026-10-11')],
      [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000]), sp('t2', ['A', 2000], ['B', 2000], ['C', 2000])],
      [],
    )
    expect(splitNet(data)).toEqual([4000, 4000]) // +6000 owed by B and C, -2000 owed to B
    const { r, s } = detail(data)
    expect(r.netWorth.months[0]?.netWorth).toBe(-15000)
    expect(at(s.wallets, 0)).toMatchObject({ memberCount: 3, splitBalance: 4000 })
    expect(at(s.wallets, 0).share).toEqual({ totalBalance: -5000, owed: 0, netWorth: -1000 }) // -15000 / 3 + 4000; Total Balance stays the equal share
    expect(at(s.months, 0)).toMatchObject({ netWorth: -1000, totalBalance: -5000, splitBalance: 4000 })
    expect(s.leftovers).toEqual([])
    expect(splitNet(inputs([row('t2', 6000, 'B', '2026-10-11')], [sp('t2', ['A', 2000], ['B', 2000], ['C', 2000])], []))).toEqual([-2000, -2000]) // owes: subtracts
  })
  it('a split dated after a past month-end is not counted in it, and is in the months from its date', () => {
    const data = inputs([row('t1', 9000, 'A', '2026-11-05')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], [])
    expect(splitNet(data)).toEqual([0, 6000])
    expect(splitNet(data, { months: [OCT, NOV, DEC] })).toEqual([0, 6000, 6000])
    const lastDay = inputs([row('t1', 9000, 'A', '2026-10-31')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], [])
    expect(splitNet(lastDay)).toEqual([6000, 6000]) // the last day of the month is included
  })
  it('a settlement dated after a past month-end is not counted in it', () => {
    const data = inputs([row('t1', 9000, 'A', '2026-10-10')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], [settle('B', 'A', 2000, '2026-11-02'), settle('C', 'A', 500, '2026-10-31')])
    expect(splitNet(data)).toEqual([5500, 3500])
  })
  it('the current month counts every split and settlement, including one dated later', () => {
    const data = inputs(
      [row('t1', 9000, 'A', '2026-12-20'), row('t2', 3000, 'A', '2027-01-15')],
      [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000]), sp('t2', ['A', 1000], ['B', 1000], ['C', 1000])],
      [settle('C', 'A', 500, '2027-02-01')],
    )
    expect(splitNet(data, { months: [OCT, NOV, DEC] })).toEqual([0, 0, 7500])
  })
  it('a wallet without splits or settlements has a zero split balance and its My share is the old equal share', () => {
    const data = inputs([row('t1', 10001, 'A', '2026-10-10'), inc('i1', 50000, 'B', '2026-10-12')], [], [])
    expect(splitNet(data)).toEqual([0, 0])
    const { r, s } = detail(data)
    for (const [i, m] of r.netWorth.months.entries()) expect(at(s.months, i).netWorth).toBe(equalShare(m.netWorth, 3).share)
    expect(at(s.months, 0).splitBalance).toBe(0)
  })
  it('a personal wallet (one member) stays 100%', () => {
    const { r, s } = detail(inputs([row('t1', 5000, 'A', '2026-10-10')], [], [], [people[0]!]))
    expect(at(s.wallets, 0)).toMatchObject({ memberCount: 1, splitBalance: 0 })
    expect(at(s.months, 0).netWorth).toBe(r.netWorth.months[0]?.netWorth)
  })
  it('the leftover notes still refer to the equal division only, never to the split balance', () => {
    const data = inputs([row('t1', 10000, 'A', '2026-10-10')], [sp('t1', ['A', 3334], ['B', 3333], ['C', 3333])], [])
    const { s } = detail(data)
    expect(s.leftovers).toEqual([{ walletName: 'Family', figure: 'Total Balance', amount: 1 }, { walletName: 'Family', figure: 'Net Worth', amount: 1 }])
    expect(at(s.wallets, 0).splitBalance).toBe(6666)
    expect(at(s.wallets, 0).share.netWorth).toBe(-3333 + 6666)
  })
  it('a former member\'s open balance stays theirs: the current members\' balances no longer add up to zero and nothing is redistributed', () => {
    const data = inputs([row('t1', 9000, 'A', '2026-10-10')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], [], people.slice(0, 2)) // C left
    const a = at(splitNet(data, { user: 'A' }) ?? [], 0)
    const b = at(splitNet(data, { user: 'B' }) ?? [], 0)
    expect([a, b]).toEqual([6000, -3000])
    expect(a + b).toBe(3000) // the other 3000 is still C's
    expect(at(detail(data).s.wallets, 0).memberCount).toBe(2)
  })
  it('respects the direction of a split income: the receiver owes the others their shares', () => {
    const own = inputs([inc('i1', 9000, 'A', '2026-10-10')], [spi('i1', ['A', 3000], ['B', 3000], ['C', 3000])], [])
    expect(splitNet(own)).toEqual([-6000, -6000])
    const other = inputs([inc('i1', 9000, 'B', '2026-10-10')], [spi('i1', ['A', 3000], ['B', 3000], ['C', 3000])], [])
    expect(splitNet(other)).toEqual([3000, 3000])
    expect(splitNet(inputs([inc('i1', 9000, 'B', '2026-10-10')], [spi('i1', ['A', 3000], ['B', 3000], ['C', 3000])], []), { user: 'B' })).toEqual([-6000, -6000]) // the receiver owes both
  })
  it('a pending split counts; blocked and conflicted ones do not; a split without its transaction is ignored', () => {
    const create = (status: OutboxStatus) => outbox('n1', { amount_minor: 9000, split: { method: 'exact', shares: [{ user_id: 'A', amount_minor: 3000 }, { user_id: 'B', amount_minor: 6000 }] } }, { status })
    const data = inputs([], [sp('ghost', ['A', 100], ['B', 900])], [])
    for (const s of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(splitNet(data, { items: [create(s)] }), s).toEqual([6000, 6000])
    for (const s of ['BLOCKED', 'CONFLICT'] as const) expect(splitNet(data, { items: [create(s)] }), s).toEqual([0, 0])
  })
  it('a snapshot without settlements is named and left out of My share of Net Worth only; Whole wallets is unchanged', () => {
    const old = report(inputs([row('t1', 9000, 'A', '2026-10-10')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], undefined), { wallet: W2 })
    const fresh = report(inputs([row('t2', 3000, 'A', '2026-10-10')], [], []))
    expect(old.splitNet).toBeNull()
    expect(old.mine).not.toBeNull() // Income vs spending needs no settlements
    const r = ok(combineReports([fresh, old], 'A'))
    const s = shareReport(r.netWorth, 0)
    expect(s.splitOmitted).toEqual(['Trip'])
    expect(s.omitted).toEqual([])
    expect(s.wallets.map((w) => w.walletName)).toEqual(['Family'])
    expect(at(s.months, 0).netWorth).toBe(-1000) // Trip's money is not in the share
    expect(r.netWorth.months[0]?.netWorth).toBe(-12000) // Whole wallets still counts both
    expect(r.mine.omitted).toEqual([])
  })
  it('a wallet without usable splits is named and left out of My share of Net Worth too', () => {
    const noSplits = report(inputs([row('t1', 9000, 'A', '2026-10-10')], undefined, []), { wallet: W2 })
    const untyped = report(inputs([row('t1', 9000, 'A', '2026-10-10')], [{ id: 't1', method: 'exact', shares: [{ user_id: 'A', amount_minor: 9000 }] } as ReportSplit], []), { wallet: { id: 'w3', name: 'Old', currency: 'PHP' } })
    const s = shareReport(ok(combineReports([noSplits, untyped], 'A')).netWorth, 0)
    expect(s.splitOmitted).toEqual(['Trip', 'Old'])
    expect(s.wallets).toEqual([])
  })
  it('a wallet without a member list is in the member-list note only, not also in the split note', () => {
    const w = report({ ...inputs([row('t1', 9000, 'A', '2026-10-10')], [], []), members: undefined }, { wallet: W2 })
    const s = shareReport(ok(combineReports([w], 'A')).netWorth, 0)
    expect(s.omitted).toEqual(['Trip'])
    expect(s.splitOmitted).toEqual([])
  })
  it('sums the wallets: each wallet\'s equal share plus its own split balance', () => {
    const a = report(inputs([row('t1', 9000, 'A', '2026-10-10')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], []))
    const b = report(inputs([row('t2', 4000, 'B', '2026-10-10')], [sp('t2', ['A', 1000], ['B', 3000])], [], people.slice(0, 2)), { wallet: W2 })
    const r = ok(combineReports([a, b], 'A'))
    const s = shareReport(r.netWorth, 0)
    expect(s.wallets.map((w) => [w.walletName, w.splitBalance, w.share.netWorth])).toEqual([['Family', 6000, -3000 + 6000], ['Trip', -1000, -2000 - 1000]])
    expect(at(s.months, 0)).toMatchObject({ netWorth: 3000 - 3000, splitBalance: 5000 })
  })
  it('the Net Worth CSV in My share adds a Split balance column; the whole-wallet file does not', () => {
    const data = inputs([row('t1', 9000, 'A', '2026-10-10')], [sp('t1', ['A', 3000], ['B', 3000], ['C', 3000])], [])
    const r = run(data)
    const mine = reportFiles(r, shareReport(r.netWorth, 0)).netWorth
    expect(mine.slug).toBe('net-worth-my-share')
    expect(mine.header).toEqual(['Month end', 'Total Balance', 'Net Worth', 'Split balance'])
    expect(fileText(mine)).toContain('October 2026,-30.00,30.00,60.00')
    expect(reportFiles(r, null).netWorth.header).toEqual(['Month end', 'Total Balance', 'Net Worth'])
    expect(SPLIT_BALANCE_NOTE).toBe('My share of Net Worth adds what you are owed and subtracts what you owe in split wallets.')
  })
  it('with a credit account the CSV keeps Owed before Net Worth and Split balance last', () => {
    const data = { ...inputs([row('t1', 3000, 'A', '2026-10-10')], [], []), accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 0 }, { id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 }] }
    const r = run(data)
    expect(reportFiles(r, shareReport(r.netWorth, 0)).netWorth.header).toEqual(['Month end', 'Total Balance', 'Owed', 'Net Worth', 'Split balance'])
  })
})
