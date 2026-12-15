import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import type { IncomePlan } from '../incomePlans/incomePlans'
import type { InstallmentPlan } from '../installments/installments'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { RecurringRule } from '../recurring/recurring'
import type { WalletMode } from '../wallets/wallet'
import { affordability, affordabilityMine, freeSeries, type AffordAnswer, type AffordResult } from './affordability'
import { combineForecast, forecastMonths } from './forecast'
import { myWalletSchedule, walletSchedule, type ScheduleInput } from './forecastSchedule'
import { combineMyForecast, shareStatus } from './forecastShare'
import { buildWalletReport, combineReports, type CombinedReport, type ReportInputs, type ReportMember, type ReportRow, type ReportSettlement, type ReportSplit, type ReportWallet, type WalletReport } from './report'
import { fileText, forecastCategoryFile, forecastFile, reportFiles } from './reportCsv'
import { equalShare, shareMap, shareReport } from './share'

// My share of the Forecast (spec 13.1 report 18) and Can I afford this? My share (report 20). All amounts are made up; today is 5 Dec 2026.

const NOW = new Date(2026, 11, 5)
const MONTHS = forecastMonths(NOW) // Dec 2026, Jan 2027, Feb 2027
const [DEC, JAN] = MONTHS as [string, string, string]
const WINDOW = ['2026-11-01', '2026-12-01']

// ---- shareMap: the largest-remainder equal share ----------------------------------------------------------------------

describe('shareMap (largest remainder)', () => {
  const sum = (m: Map<unknown, number>) => [...m.values()].reduce((t, v) => t + v, 0)
  it('adds up exactly to the equal share of the total, keeping zero entries', () => {
    const m = new Map<string, number>([['a', 10001], ['b', 10001], ['c', 0]])
    const s = shareMap(m, 3)
    expect(sum(s)).toBe(equalShare(20002, 3).share) // 6,667
    expect([...s.keys()]).toEqual(['a', 'b', 'c'])
    expect(s.get('c')).toBe(0)
  })
  it('hands leftover centavos to the largest remainders, ties by key ascending', () => {
    // 10001 / 3 = 3333 rem 2 for both: one leftover centavo, the tie goes to "a".
    expect([...shareMap(new Map([['b', 10001], ['a', 10001]]), 3)]).toEqual([['b', 3333], ['a', 3334]])
    // 5 / 3 = 1 rem 2 and 4 / 3 = 1 rem 1: the total 9 / 3 = 3, so one leftover goes to the larger remainder.
    expect(shareMap(new Map([['x', 5], ['y', 4]]), 3)).toEqual(new Map([['x', 2], ['y', 1]]))
  })
  it('several leftover centavos each go to a different entry', () => {
    // 2 / 3, 2 / 3, 2 / 3 -> floors 0, total 6 / 3 = 2: two of the three get one centavo (ties a, b).
    expect(shareMap(new Map([['a', 2], ['b', 2], ['c', 2]]), 3)).toEqual(new Map([['a', 1], ['b', 1], ['c', 0]]))
  })
  it('one member is the map itself; an empty map is empty', () => {
    const m = new Map([['a', 7], ['b', 9]])
    expect(shareMap(m, 1)).toEqual(m)
    expect(shareMap(new Map(), 4).size).toBe(0)
  })
  it('never loses or invents a centavo for uneven divisions', () => {
    for (const n of [2, 3, 4, 7]) {
      const m = new Map([['a', 101], ['b', 103], ['c', 1], ['d', 99999]])
      expect(sum(shareMap(m, n))).toBe(equalShare(101 + 103 + 1 + 99999, n).share)
    }
  })
  it('a negative value is refused, and so is a bad member count', () => {
    expect(() => shareMap(new Map([['a', -1]]), 2)).toThrow(RangeError)
    expect(() => shareMap(new Map([['a', 1]]), 0)).toThrow(RangeError)
  })
})

// ---- a wallet's report ---------------------------------------------------------------------------------------------------

const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'fun', walletId: 'w1', parentId: null, name: 'Fun', kind: 'expense' },
  { id: 'int', walletId: 'w1', parentId: null, name: 'Interest', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const ALICE: ReportMember = { userId: 'A', displayName: 'Alice', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }
const BELLA: ReportMember = { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' }
const CARLO: ReportMember = { userId: 'C', displayName: 'Carlo', role: 'member', joinedAt: '2026-01-03T00:00:00Z' }
const ACCOUNTS = [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 0 }]
const wallet = (id: string, name: string, mode?: WalletMode): ReportWallet => ({ id, name, currency: 'PHP', ...(mode ? { mode } : {}) })

const tx = (id: string, type: 'expense' | 'income', amount_minor: number, category_id: string, date: string, paid_by_user_id: string | null = 'A', o: Partial<ReportRow> = {}): ReportRow => ({
  id, type, amount_minor, category_id, date, account_id: 'cash', destination_account_id: null, paid_by_user_id, note: null, recurring_rule_id: null, interest_for_transaction_id: null, ...o,
})
const exp = (id: string, amount: number, category: string, date: string, by: string | null = 'A', o: Partial<ReportRow> = {}) => tx(id, 'expense', amount, category, date, by, o)
const inc = (id: string, amount: number, date: string, by: string | null = 'A', o: Partial<ReportRow> = {}) => tx(id, 'income', amount, 'pay', date, by, o)
const split = (id: string, type: 'expense' | 'income', ...s: [string | null, number][]): ReportSplit => ({ id, type, method: 'exact', shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const settle = (payer: string, receiver: string, amount_minor: number, date: string): ReportSettlement => ({ payer_user_id: payer, receiver_user_id: receiver, amount_minor, date })

interface Data { rows: ReportRow[]; members?: ReportMember[]; splits?: ReportSplit[] | null; settlements?: ReportSettlement[] | null; accounts?: typeof ACCOUNTS | null; budgets?: ReportInputs['budgets'] }
const inputsOf = (d: Data): ReportInputs => ({
  transactions: d.rows, categories: cats, budgets: d.budgets ?? [],
  ...(d.accounts === null ? {} : { accounts: d.accounts ?? ACCOUNTS }),
  ...(d.members ? { members: d.members } : {}),
  ...(d.splits === null ? {} : { splits: d.splits ?? [] }),
  ...(d.settlements === null ? {} : { settlements: d.settlements ?? [] }),
  confirmed: [],
})
const report = (w: ReportWallet, d: Data, user = 'A'): WalletReport => {
  const data = inputsOf(d)
  return buildWalletReport(w, projectReportRows(data, [], w.id), cats, data.budgets, WINDOW, data.accounts, data.members, projectReportSplits(data, [], w.id), user, data.settlements, NOW)
}
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const run = (reports: WalletReport[], mySchedules: Parameters<typeof combineReports>[6] = {}, forecast: Parameters<typeof combineReports>[5] = {}) => ok(combineReports(reports, 'A', NOW, {}, {}, forecast, mySchedules))

// Shared Log dataset: Family history over Sep-Dec 2026 (the basis months are Sep, Oct and Nov).
const sharedRows = (): ReportRow[] => [
  exp('s1', 10001, 'food', '2026-09-10'), exp('s2', 10001, 'fun', '2026-09-12'), inc('s3', 30001, '2026-09-01'),
  exp('o1', 10000, 'food', '2026-10-10'), inc('o2', 30001, '2026-10-01'),
  exp('n1', 6000, 'food', '2026-11-10'), inc('n2', 30001, '2026-11-01'),
  exp('d1', 4001, 'food', '2026-12-02'), inc('d2', 1001, '2026-12-03'),
]
const MEMBERS = { 1: [ALICE], 2: [ALICE, BELLA], 3: [ALICE, BELLA, CARLO] }
const shared = (n: 1 | 2 | 3, o: Partial<Data> = {}) => report(wallet('w1', 'Family'), { rows: sharedRows(), members: MEMBERS[n], ...o })
const mineOf = (r: WalletReport) => { if (!r.forecastMine) throw new Error('no forecastMine'); return r.forecastMine }
/** The row without one of its fields (a snapshot saved before the field was kept). */
const without = (r: ReportRow, key: keyof ReportRow): ReportRow => { const c = { ...r }; delete c[key]; return c }
const sumMap = (m: ReadonlyMap<unknown, number>) => [...m.values()].reduce((t, v) => t + v, 0)

describe('My share of the Forecast: Shared Log wallets', () => {
  it('one member: the equal share is the whole wallet, figure for figure', () => {
    const r = shared(1)
    const f = mineOf(r).forecast
    const whole = r.forecast!
    expect(f).toEqual({ ...whole, splitToday: 0, byCategory: { ...whole.byCategory, budgets: [], spentOf: f.byCategory.spentOf }, assets: [] })
    const mine = run([r])
    expect(mine.forecastMine.forecast).toEqual(mine.forecast)
    expect(mine.forecastMine.equal).toEqual([]) // one member: nothing was divided
  })
  it('two members: each month, So far and the average is divided by two toward zero', () => {
    const f = mineOf(shared(2)).forecast
    expect(f.basis).toEqual(['2026-09-01', '2026-10-01', '2026-11-01'])
    expect(f.income).toBe(15000) // 30,001 / 2 = 15,000 each month
    expect(f.spent).toBe(6000) // (10,001 + 5,000 + 3,000) / 3
    expect([f.soFarIncome, f.soFarSpent]).toEqual([500, 2000]) // 1,001 / 2 and 4,001 / 2
    expect(f.netWorth).toBe(25500) // 51,001 / 2
    expect(f.totalBalance).toBe(25500)
  })
  it('three members: the figures, with the categories adding up exactly to each month', () => {
    const f = mineOf(shared(3)).forecast
    expect([f.income, f.spent, f.usualIncome, f.usualSpent]).toEqual([10000, 4000, 10000, 4000])
    expect([f.soFarIncome, f.soFarSpent]).toEqual([333, 1333])
    expect(f.netWorth).toBe(17000)
    const [sep, oct, nov] = f.byCategory.allByMonth
    // September: Food and Fun both leave 2 centavos over 3 members; the one leftover centavo goes to Food (tie by id).
    expect([...sep!]).toEqual([['food', 3334], ['fun', 3333]])
    expect(sumMap(sep!)).toBe(equalShare(20002, 3).share)
    expect([...oct!]).toEqual([['food', 3333]])
    expect([...nov!]).toEqual([['food', 2000]])
    expect(f.byCategory.usualByMonth).toEqual(f.byCategory.allByMonth)
    expect(sumMap(f.byCategory.soFar)).toBe(f.soFarSpent)
    expect(f.byCategory.budgets).toEqual([])
    expect(f.byCategory.spentOf('2026-10-01', 'food')).toBe(0)
  })
  it('the table: the month figures from the history, and the categories add up to Expected spending', () => {
    const mine = run([shared(3)])
    const f = mine.forecastMine.forecast
    expect(f.months.map((m) => [m.month, m.income, m.spent, m.net, m.netWorth])).toEqual([
      [DEC, 10000, 4000, 6000, 24000], // So far 333 + 9,667 still expected; 17,000 + 9,667 - 2,667
      [JAN, 10000, 4000, 6000, 30000],
      ['2027-02-01', 10000, 4000, 6000, 36000],
    ])
    f.months.forEach((m, i) => expect(f.categories.reduce((t, c) => t + c.months[i]!, 0)).toBe(m.spent))
    expect(mine.forecastMine.equal).toEqual([{ name: 'Family', members: 3 }])
    expect(mine.forecastMine.omitted).toEqual([])
    expect(mine.forecastMine.none).toBe(false)
    // The whole forecast is untouched.
    expect(mine.forecast.months[0]?.income).toBe(30001)
    expect(mine.forecast.splitToday).toBe(0)
  })
  it('uneven centavos round toward zero: a negative Net Worth is -5 / 2 = -2', () => {
    const r = report(wallet('w1', 'Family'), { rows: [inc('i1', 100, '2026-11-02'), exp('e1', 105, 'food', '2026-11-03')], members: MEMBERS[2] })
    expect(mineOf(r).forecast.netWorth).toBe(-2)
  })
  it("Projected Net Worth starts from the equal share plus the split balance, the same as My share of Net Worth today", () => {
    const d: Data = { rows: sharedRows(), members: MEMBERS[3], splits: [split('d1', 'expense', ['A', 3001], ['B', 1000])], settlements: [] }
    const r = report(wallet('w1', 'Family'), d)
    expect(r.splitToday).toBe(1000)
    const f = mineOf(r).forecast
    expect(f.splitToday).toBe(1000)
    expect(f.netWorth).toBe(17000 + 1000)
    const c = run([r])
    expect(c.forecastMine.forecast.todayNetWorth).toBe(18000)
    expect(c.forecastMine.forecast.splitToday).toBe(1000)
    expect(c.forecastMine.forecast.months.map((m) => m.netWorth)).toEqual([25000, 31000, 37000])
    // Net Worth report 14, current month: the equal share of Net Worth + the split balance.
    expect(shareReport(c.netWorth, 1).wallets[0]?.share.netWorth).toBe(c.forecastMine.forecast.todayNetWorth)
    // A split never changes a Shared Log wallet's figures: they are the equal share of the whole.
    expect(f.soFarSpent).toBe(1333)
  })
  it("a settlement is never income or spending: it changes only today's Net Worth", () => {
    const d: Data = { rows: sharedRows(), members: MEMBERS[3], splits: [split('d1', 'expense', ['A', 3001], ['B', 1000])], settlements: [settle('B', 'A', 400, '2026-12-04')] }
    const f = mineOf(report(wallet('w1', 'Family'), d)).forecast
    expect(f.splitToday).toBe(600)
    expect(f.netWorth).toBe(17600)
    expect([f.income, f.spent, f.soFarIncome, f.soFarSpent]).toEqual([10000, 4000, 333, 1333])
  })
  it('a wallet without a mode is Shared Log; a personal wallet (one member) too', () => {
    expect(mineOf(report(wallet('w1', 'Me'), { rows: sharedRows(), members: MEMBERS[1] })).mode).toBe('shared_log')
    expect(mineOf(shared(2)).memberCount).toBe(2)
    expect(mineOf(shared(2)).people).toEqual([{ id: 'A', name: 'Alice' }, { id: 'B', name: 'Bella' }])
  })
  it('a member without a display name is a Member', () => {
    const r = shared(2, { members: [ALICE, { ...BELLA, displayName: '  ' }] })
    expect(mineOf(r).people.map((p) => p.name)).toEqual(['Alice', 'Member'])
  })
  it('today\'s card balances are shared by largest remainder, loan accounts stay, asset accounts are not listed', () => {
    const accounts = [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 }, { id: 'c1', name: 'Visa', type: 'credit_card', openingBalanceMinor: -10001 }, { id: 'c2', name: 'Amex', type: 'credit_card', openingBalanceMinor: -10001 }, { id: 'l1', name: 'Loan', type: 'loan', openingBalanceMinor: 0 }]
    const f = mineOf(shared(3, { accounts, rows: [exp('e1', 1000, 'food', '2026-11-02', 'A', { account_id: 'cash' })] })).forecast
    expect(f.cards.map((c) => [c.id, c.owed])).toEqual([['c1', 3334], ['c2', 3333]]) // 20,002 / 3 = 6,667
    expect(f.loanAccountIds).toEqual(['l1'])
    expect(f.assets).toEqual([])
    expect(f.totalBalance).toBe(equalShare(100000 - 1000, 3).share)
  })
})

// ---- Split wallets ----------------------------------------------------------------------------------------------------------

const splitRows = (): { rows: ReportRow[]; splits: ReportSplit[] } => ({
  rows: [
    exp('p1', 9000, 'food', '2026-09-05'), exp('p2', 6000, 'fun', '2026-09-06', 'B'), exp('p3', 2000, 'food', '2026-09-07'),
    inc('p4', 30000, '2026-09-01'), inc('p5', 9000, '2026-09-02', 'B'),
    exp('p6', 4000, 'food', '2026-10-05', 'B'), exp('p7', 800, 'fun', '2026-10-20', 'A', { recurring_rule_id: 'r1' }),
    exp('p8', 1500, 'food', '2026-12-02'), exp('p9', 700, 'fun', '2026-12-03', 'A', { recurring_rule_id: 'r1' }), exp('p10', 5000, 'food', '2026-12-03', 'B'),
  ],
  splits: [
    split('p1', 'expense', ['A', 3000], ['B', 3000], ['C', 3000]),
    split('p5', 'income', ['A', 3000], ['B', 3000], ['C', 3000]),
    split('p6', 'expense', ['A', 1000], ['B', 3000]),
  ],
})
const splitWallet = (o: Partial<Data> = {}, user = 'A') => report(wallet('w1', 'Family', 'split'), { ...splitRows(), members: MEMBERS[3], settlements: [settle('B', 'A', 500, '2026-12-04')], ...o }, user)

describe('My share of the Forecast: Split wallets', () => {
  it("usual income and spending come from the user's stored shares (report 13); basis months are the wallet's", () => {
    const r = splitWallet()
    const f = mineOf(r).forecast
    expect(f.basis).toEqual(['2026-09-01', '2026-10-01', '2026-11-01']) // November counts as zero for the user
    // September: split 3,000 + unsplit 2,000 (the 6,000 paid by Bella is not the user's); October: 1,000 share + 800 scheduled.
    expect(f.spent).toBe(2266) // (5,000 + 1,800 + 0) / 3
    expect(f.usualSpent).toBe(2000) // the scheduled 800 is left out: (5,000 + 1,000 + 0) / 3
    expect(f.income).toBe(11000) // 30,000 unsplit + 3,000 share of the income Bella received, / 3
    expect([f.soFarSpent, f.usualSoFarSpent]).toEqual([2200, 1500]) // So far this month: 1,500 + 700 scheduled; Bella's 5,000 isn't the user's
    expect([f.soFarIncome, f.usualSoFarIncome]).toEqual([0, 0])
    expect(f.links).toBe(true)
    expect(f.byCategory.usualByMonth.map((m) => Object.fromEntries(m))).toEqual([{ food: 5000 }, { food: 1000 }, {}])
    expect(f.byCategory.allByMonth.map((m) => Object.fromEntries(m))).toEqual([{ food: 5000 }, { food: 1000, fun: 800 }, {}])
    expect(Object.fromEntries(f.byCategory.soFar)).toEqual({ food: 1500, fun: 700 })
    expect(Object.fromEntries(f.byCategory.usualSoFar)).toEqual({ food: 1500 })
  })
  it("a split the user isn't in counts nothing even when they paid it; an unsplit one counts fully when they paid it", () => {
    const f = mineOf(splitWallet({ rows: [exp('a', 9000, 'food', '2026-11-05'), exp('b', 700, 'food', '2026-11-06'), exp('c', 800, 'food', '2026-11-07', 'B')], splits: [split('a', 'expense', ['B', 4500], ['C', 4500])] })).forecast
    expect(f.spent).toBe(700) // only the unsplit 700, over the one basis month: November
    expect(f.basis).toEqual(['2026-11-01'])
  })
  it('an income the user received counts fully when unsplit, by the stored share when split; one another received counts the share', () => {
    const f = mineOf(splitWallet({ rows: [inc('i1', 6000, '2026-11-02'), inc('i2', 8000, '2026-11-03', 'A'), inc('i3', 9000, '2026-11-04', 'B'), inc('i4', 1000, '2026-11-05', 'B')], splits: [split('i2', 'income', ['A', 2000], ['B', 6000]), split('i3', 'income', ['A', 3000], ['B', 3000], ['C', 3000])] })).forecast
    expect(f.income).toBe(11000) // 6,000 unsplit by the user + 2,000 + 3,000 shares; Bella's unsplit 1,000 isn't theirs
  })
  it('Net Worth today is the equal share plus the split balance, equal to My share of Net Worth', () => {
    const r = splitWallet()
    expect(r.splitToday).toBe(7500) // +6,000 and +3,000 owed, -1,000 owed to Bella, -500 settled
    const c = run([r])
    expect(c.forecastMine.forecast.todayNetWorth).toBe(equalShare(10000, 3).share + 7500)
    expect(shareReport(c.netWorth, 1).wallets[0]?.share.netWorth).toBe(c.forecastMine.forecast.todayNetWorth)
    expect(c.forecastMine.forecast.splitToday).toBe(7500)
  })
  it('Use my budgets never applies: no budgets, nothing spent, never a budget row', () => {
    const budgets = [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: '2026-12-01', amountMinor: 50000, rollover: false }] as unknown as ReportInputs['budgets']
    const r = splitWallet({ budgets })
    const c = run([r], {}, { useBudgets: true })
    expect(c.forecast.useBudgets).toBe(true)
    expect(c.forecastMine.forecast.useBudgets).toBe(false)
    expect(c.forecastMine.forecast.categories.every((x) => !x.budget)).toBe(true)
    expect(mineOf(r).forecast.byCategory.budgets).toEqual([])
    expect(c.forecastMine.forecast.months[0]?.spent).toBe(run([splitWallet()]).forecastMine.forecast.months[0]?.spent)
  })
  it('a former member never gets what they paid or were assigned: only the user shares count', () => {
    const f = mineOf(splitWallet({ rows: [exp('a', 5000, 'food', '2026-11-05', 'Z'), exp('b', 2000, 'food', '2026-11-06', null), exp('c', 1200, 'food', '2026-11-07', 'A')], splits: [split('c', 'expense', ['A', 600], ['Z', 600])] })).forecast
    expect(f.spent).toBe(600) // only the user's own share of c; Z's unsplit and null-payer rows are nobody else's
  })
})

// ---- the recurring items of My share -------------------------------------------------------------------------------------

const rule = (id: string, o: Partial<RecurringRule> = {}): RecurringRule => ({
  id, wallet_id: 'w1', type: 'expense', amount_minor: 1000, account_id: 'cash', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: null,
  frequency: 'monthly', interval_count: 1, start_date: '2026-01-15', end_date: null, paused_at: null, created_by: 'A', income_plan_id: null, split_template: null, ...o,
})
const plan = (id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id: 'card', pay_from_account_id: 'cash', principal_minor: 30000, fee_minor: 0, payment_count: 3, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', ...o,
})
const input = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })
const PEOPLE = [{ id: 'A', name: 'Alice' }, { id: 'B', name: 'Bella' }, { id: 'C', name: 'Carlo' }]
const mySched = (o: Partial<ScheduleInput>, mode: WalletMode, n = 3, people = PEOPLE) => {
  const r = myWalletSchedule(input(o), MONTHS, { mode, n, userId: 'A', people })
  if (!r) throw new Error('no schedule')
  return r
}
const tpl = (method: 'equal' | 'exact' | 'percentage', ...s: [string | null, number, number?][]) => ({ method, shares: s.map(([user_id, amount_minor, bp]) => ({ user_id, amount_minor, ...(bp === undefined ? {} : { percentage_bp: bp }) })) })
const decSpent = (o: Partial<ScheduleInput>, mode: WalletMode = 'split') => mySched(o, mode).schedule.months[0]!.spent

describe('My share of the Forecast: recurring items', () => {
  it('null where the whole schedule is null (a snapshot without installment plans)', () => {
    const noPlans = { ...input(), plans: undefined, planLinks: undefined } as ScheduleInput
    expect(walletSchedule(noPlans, MONTHS)).toBeNull()
    expect(myWalletSchedule(noPlans, MONTHS, { mode: 'split', n: 3, userId: 'A', people: PEOPLE })).toBeNull()
    expect(myWalletSchedule(noPlans, MONTHS, { mode: 'shared_log', n: 3, userId: 'A', people: PEOPLE })).toBeNull()
  })
  it('Shared Log: every occurrence is the equal share by largest remainder, a template is ignored', () => {
    const s = mySched({ rules: [rule('r1', { amount_minor: 1001, split_template: tpl('exact', ['A', 1001, undefined]) }), rule('r2', { amount_minor: 1001, category_id: 'fun' }), rule('r3', { type: 'income', amount_minor: 5000, category_id: null })] }, 'shared_log')
    const m = s.schedule.months[0]!
    expect([...m.spentByCategory]).toEqual([['food', 334], ['fun', 333]]) // 2,002 / 3 = 667: the tie goes to Food
    expect([m.spent, m.income]).toEqual([667, 1666])
    expect(s.needsUpdate).toBe(false)
    expect(s.templateUnknown).toBe(false)
  })
  it('Shared Log: a rule with an unknown template is still the equal share and is not named', () => {
    const s = mySched({ rules: [{ ...rule('r1'), split_template: undefined }] }, 'shared_log')
    expect(s.schedule.months[0]?.spent).toBe(333)
    expect(s.templateUnknown).toBe(false)
  })
  it('Split: an Equal template gives the user their share, the leftover centavo to the payer when they take part', () => {
    const t = tpl('equal', ['A', 333], ['B', 333], ['C', 333])
    expect(decSpent({ rules: [rule('r', { split_template: t, paid_by_user_id: 'A' })] })).toBe(334)
    expect(decSpent({ rules: [rule('r', { split_template: t, paid_by_user_id: 'B' })] })).toBe(333)
  })
  it('Split: Exact and Percentage templates give the user their stored amount / percentage of the rule amount', () => {
    expect(decSpent({ rules: [rule('r', { split_template: tpl('exact', ['A', 600], ['B', 400]) })] })).toBe(600)
    expect(decSpent({ rules: [rule('r', { amount_minor: 1001, split_template: tpl('percentage', ['A', 0, 2500], ['B', 0, 7500]) })] })).toBe(251) // 25% of 1,001 is 250, plus the leftover centavo: the payer is anyone, so the first participant by name (Alice)
    // A template that doesn't include the user counts nothing for them.
    expect(decSpent({ rules: [rule('r', { split_template: tpl('exact', ['B', 600], ['C', 400]) })] })).toBe(0)
  })
  it("Split: a rule without a template counts fully when it's the user's, nothing when another member's, an equal share when left to whoever confirms", () => {
    expect(decSpent({ rules: [rule('r', { paid_by_user_id: 'A' })] })).toBe(1000)
    expect(decSpent({ rules: [rule('r', { paid_by_user_id: 'B' })] })).toBe(0)
    expect(decSpent({ rules: [rule('r', { paid_by_user_id: null })] })).toBe(333)
    const income = mySched({ rules: [rule('i1', { type: 'income', amount_minor: 2000, paid_by_user_id: 'A', category_id: null }), rule('i2', { type: 'income', amount_minor: 900, paid_by_user_id: 'B', category_id: null }), rule('i3', { type: 'income', amount_minor: 900, paid_by_user_id: null, category_id: null })] }, 'split')
    expect(income.schedule.months[0]?.income).toBe(2000 + 0 + 300)
  })
  it('Split: a template that is not saved on this device counts as an equal share and the wallet is named', () => {
    const s = mySched({ rules: [{ ...rule('r', { paid_by_user_id: 'A' }), split_template: undefined }] }, 'split')
    expect(s.schedule.months[0]?.spent).toBe(333)
    expect(s.templateUnknown).toBe(true)
    expect(s.needsUpdate).toBe(false)
  })
  it('Split: a former member is dropped and Equal is recomputed among the rest, the leftover to the payer or else the first by name', () => {
    const t = tpl('equal', ['A', 333], ['B', 333], ['Z', 334])
    const people = [PEOPLE[0]!, PEOPLE[1]!]
    const withPayer = (payer: string | null, amount = 1001) => mySched({ rules: [rule('r', { amount_minor: amount, split_template: t, paid_by_user_id: payer })] }, 'split', 2, people)
    expect(withPayer('A').schedule.months[0]?.spent).toBe(501) // 1,001 / 2 and the centavo to the payer
    expect(withPayer('B').schedule.months[0]?.spent).toBe(500)
    expect(withPayer(null).schedule.months[0]?.spent).toBe(501) // the first participant by name: Alice
    expect(withPayer('A').needsUpdate).toBe(false)
  })
  it('Split: an Exact template that no longer adds up counts the share as saved and names the wallet', () => {
    const people = [PEOPLE[0]!, PEOPLE[1]!]
    const s = mySched({ rules: [rule('r', { split_template: tpl('exact', ['A', 500], ['Z', 500]) })] }, 'split', 2, people)
    expect(s.schedule.months[0]?.spent).toBe(500)
    expect(s.needsUpdate).toBe(true)
    // A dropped member who held nothing keeps the template adding up: nothing to update.
    const fine = mySched({ rules: [rule('r', { split_template: tpl('exact', ['A', 600], ['B', 400], ['Z', 0]) })] }, 'split', 2, people)
    expect(fine.schedule.months[0]?.spent).toBe(600)
    expect(fine.needsUpdate).toBe(false)
    // A Percentage template that no longer reaches 100% as well; the user not in it gets nothing.
    const pct = mySched({ rules: [rule('r', { split_template: tpl('percentage', ['A', 0, 4000], ['Z', 0, 6000]) })] }, 'split', 2, people)
    expect(pct.needsUpdate).toBe(true)
  })
  it("Split: a template whose people are all gone is treated as no template (the rule's payer decides)", () => {
    expect(decSpent({ rules: [rule('r', { split_template: tpl('equal', ['Z', 1000]), paid_by_user_id: 'A' })] })).toBe(1000)
    expect(decSpent({ rules: [rule('r', { split_template: tpl('equal', ['Z', 1000]), paid_by_user_id: 'B' })] })).toBe(0)
  })
  it('Split: an expense rule whose template amount changed needs updating (Exact for another amount)', () => {
    const s = mySched({ rules: [rule('r', { amount_minor: 1200, split_template: tpl('exact', ['A', 600], ['B', 400]) })] }, 'split')
    expect(s.needsUpdate).toBe(true)
    expect(s.schedule.months[0]?.spent).toBe(600)
  })
  it('loan interest, installment and loan payments and what is left to pay are equal shares by largest remainder, in both modes', () => {
    const plans = [
      plan('p1', { account_id: 'card', principal_minor: 10001, payment_count: 1 }),
      plan('p2', { account_id: 'card2', principal_minor: 10001, payment_count: 1 }),
      plan('l1', { account_id: 'loanacct', principal_minor: 120000, annual_rate_bp: 1200, interest_category_id: 'int', payment_count: 3 }),
    ]
    const whole = walletSchedule(input({ plans }), MONTHS)!
    for (const mode of ['shared_log', 'split'] as const) {
      const s = mySched({ plans }, mode)
      const w = whole.months[0]!
      const m = s.schedule.months[0]!
      expect(m.interest).toBeGreaterThan(0)
      expect(m.interest).toBe(equalShare(w.interest, 3).share)
      expect(sumMap(m.paymentsByAccount)).toBe(m.payments)
      expect(m.payments).toBe(equalShare(w.payments, 3).share)
      expect(m.paymentsByAccount.get('card')).toBe(3334) // 10,001 and 10,001 and the loan payment: ties by id
      expect(m.spent + m.interest).toBe(sumMap(m.spentByCategory))
      expect(m.spent).toBe(0)
      expect(m.spentByCategory.get('int')).toBe(m.interest)
      expect(sumMap(s.schedule.leftByAccount)).toBe(equalShare(sumMap(whole.leftByAccount), 3).share)
    }
  })
  it('the payments of a wallet add up exactly: 10,001 + 10,001 over 3 members is 6,667 with the extra centavo to the first id', () => {
    const plans = [plan('p1', { account_id: 'card', principal_minor: 10001, payment_count: 1 }), plan('p2', { account_id: 'card2', principal_minor: 10001, payment_count: 1 })]
    const m = mySched({ plans }, 'shared_log').schedule.months[0]!
    expect([...m.paymentsByAccount]).toEqual([['card', 3334], ['card2', 3333]])
    expect(m.payments).toBe(6667)
  })
  it('the planned income stays the whole wallet\'s in My share', () => {
    const line = { dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Save', pct_bp: 5000, fixed_minor: null } as const
    const incomePlan: IncomePlan = { id: 'ip', wallet_id: 'w1', name: 'Salary', created_by: 'A', created_at: '2026-01-01T00:00:00Z', lines: [line] }
    const o = { rules: [rule('i', { type: 'income', amount_minor: 10000, category_id: null, income_plan_id: 'ip', paid_by_user_id: 'A' })], incomePlans: [incomePlan] }
    const whole = walletSchedule(input(o), MONTHS)!
    for (const mode of ['shared_log', 'split'] as const) expect(mySched(o, mode).schedule.planned).toEqual(whole.planned)
    expect(whole.planned?.occurrences).toBeGreaterThan(0)
  })
  it('a paused rule and a handled occurrence add nothing, as for whole wallets', () => {
    const s = mySched({ rules: [rule('p', { paused_at: '2026-11-01T00:00:00Z', paid_by_user_id: 'A' }), rule('h', { paid_by_user_id: 'A' })], links: [{ recurring_rule_id: 'h', occurrence_date: '2026-12-15' }] }, 'split')
    expect(s.schedule.months.map((m) => m.spent)).toEqual([0, 1000, 1000])
  })
  it('the whole wallet schedule is unchanged by the refactor', () => {
    const w = walletSchedule(input({ rules: [rule('r1'), rule('r2', { type: 'income', amount_minor: 5000, category_id: null })], plans: [plan('l', { principal_minor: 120000, annual_rate_bp: 1200, interest_category_id: 'int' })] }), MONTHS)!
    const m = w.months[0]!
    expect([m.income, m.spent]).toEqual([5000, 1000])
    expect(m.spent + m.interest).toBe(sumMap(m.spentByCategory))
  })
})

// ---- the status: funds and card minimums -----------------------------------------------------------------------------------

describe('shareStatus', () => {
  it('reserving, planned, Reserved today and card minimums become equal shares; flags and unknowns stay', () => {
    const s = shareStatus({
      scheduleLoading: true, plansLoading: false, fundsLoading: true,
      funds: { months: [{ month: DEC, reserving: 1001, planned: 5 }, { month: JAN, reserving: -3, planned: 0 }], any: true, reservedNow: 2001 },
      cardMinimums: new Map([['c1', 1001], ['c2', 0]]),
    }, 2)
    expect(s.scheduleLoading).toBe(true)
    expect(s.fundsLoading).toBe(true)
    expect(s.funds?.any).toBe(true)
    expect(s.funds?.reservedNow).toBe(1000)
    expect(s.funds?.months.map((m) => [m.reserving, m.planned])).toEqual([[500, 2], [-1, 0]])
    expect([...(s.cardMinimums ?? [])]).toEqual([['c1', 500], ['c2', 0]])
    expect(shareStatus({ funds: null, cardMinimums: null }, 3)).toEqual({ funds: null, cardMinimums: null })
    expect(shareStatus(undefined, 3)).toEqual({})
  })
})

// ---- several wallets ---------------------------------------------------------------------------------------------------

describe('combineMyForecast', () => {
  const noMembers = () => report(wallet('w2', 'Old'), { rows: sharedRows() })
  it("sums the wallets' own forecasts, a Shared Log and a Split wallet together", () => {
    const a = shared(3)
    const b = report(wallet('w3', 'Trip', 'split'), { ...splitRows(), members: MEMBERS[3], settlements: [] })
    const both = combineMyForecast([a, b], {}, {}, NOW).forecast
    const one = combineMyForecast([a], {}, {}, NOW).forecast
    const two = combineMyForecast([b], {}, {}, NOW).forecast
    expect(both.todayNetWorth).toBe(one.todayNetWorth + two.todayNetWorth)
    both.months.forEach((m, i) => {
      expect(m.income).toBe(one.months[i]!.income + two.months[i]!.income)
      expect(m.spent).toBe(one.months[i]!.spent + two.months[i]!.spent)
      expect(m.netWorth).toBe(one.months[i]!.netWorth + two.months[i]!.netWorth)
    })
    expect(both.splitToday).toBe(two.splitToday)
    expect(combineMyForecast([a, b], {}, {}, NOW).equal).toEqual([{ name: 'Family', members: 3 }])
  })
  it('a wallet without a member list, split balance, or (Split mode) payers or splits is named and left out, never counted in full', () => {
    const good = shared(2)
    const noSettlements = report(wallet('w4', 'NoSettle'), { rows: sharedRows(), members: MEMBERS[2], settlements: null })
    const splitNoSplits = report(wallet('w5', 'NoSplits', 'split'), { rows: splitRows().rows, members: MEMBERS[2], splits: null, settlements: [] })
    const splitNoPayers = report(wallet('w6', 'NoPayers', 'split'), { rows: sharedRows().map((r) => without(r, 'paid_by_user_id')), members: MEMBERS[2], splits: [], settlements: [] })
    const sharedNoPayers = report(wallet('w7', 'SharedNoPayers'), { rows: sharedRows().map((r) => without(r, 'paid_by_user_id')), members: MEMBERS[2], splits: [], settlements: [] })
    const mine = combineMyForecast([good, noMembers(), noSettlements, splitNoSplits, splitNoPayers, sharedNoPayers], {}, {}, NOW)
    expect(mine.omitted).toEqual(['Old', 'NoSettle', 'NoSplits', 'NoPayers'])
    expect(mine.forecast.todayNetWorth).toBe(equalShare(51001, 2).share + equalShare(51001, 2).share) // Family and SharedNoPayers (a Shared Log wallet needs no payers)
    expect(mine.included).toBe(2)
    expect(mine.none).toBe(false)
  })
  it('none left is `none`, with the omitted wallets named, and never the whole wallets', () => {
    const mine = combineMyForecast([noMembers()], {}, {}, NOW)
    expect(mine.none).toBe(true)
    expect(mine.omitted).toEqual(['Old'])
    expect(mine.forecast.months.every((m) => m.income === 0 && m.spent === 0)).toBe(true)
    expect(mine.forecast.basis).toEqual([])
    expect(mine.forecast.todayNetWorth).toBe(0)
  })
  it('a wallet left out of the whole forecast (no accounts) is named by the forecast, not as a My share omission', () => {
    const noAccounts = report(wallet('w8', 'Bare'), { rows: sharedRows().map((r) => without(r, 'account_id')), members: MEMBERS[2], accounts: null })
    const mine = combineMyForecast([shared(2), noAccounts], {}, {}, NOW)
    expect(mine.forecast.omitted).toEqual(['Bare'])
    expect(mine.omitted).toEqual([])
    expect(combineMyForecast([noAccounts], {}, {}, NOW).none).toBe(false)
  })
  it('no history at all is an empty basis (the empty state)', () => {
    const empty = report(wallet('w9', 'Empty'), { rows: [], members: MEMBERS[2] })
    const mine = combineMyForecast([empty], {}, {}, NOW)
    expect(mine.forecast.basis).toEqual([])
    expect(mine.none).toBe(false)
    expect(mine.included).toBe(1)
  })
  it("the user's schedules and shares of funds are used; needsUpdate and templateUnknown name the wallet", () => {
    const r = splitWallet()
    const sched = mySched({ rules: [{ ...rule('r1', { paid_by_user_id: 'A' }), split_template: undefined }, rule('r2', { amount_minor: 1200, split_template: tpl('exact', ['A', 600], ['B', 400]) })] }, 'split')
    const funds = { months: MONTHS.map((month) => ({ month, reserving: 3001, planned: 0 })), any: true, reservedNow: 6001 }
    const mine = combineMyForecast([r], { w1: sched }, { w1: { funds } }, NOW)
    expect(mine.needsUpdate).toEqual(['Family'])
    expect(mine.templateUnknown).toEqual(['Family'])
    expect(mine.forecast.hasScheduled).toBe(true)
    expect(mine.forecast.scheduled[0]?.spent).toBe(sched.schedule.months[0]!.spent)
    expect(mine.forecast.funds.map((f) => f.reserving)).toEqual([1000, 1000, 1000]) // 3,001 / 3
    expect(mine.forecast.reservedNow).toBe(2000) // 6,001 / 3
    expect(mine.forecast.historyOnly).toEqual([])
    const without = combineMyForecast([r], {}, {}, NOW)
    expect(without.forecast.historyOnly).toEqual(['Family'])
    expect(without.needsUpdate).toEqual([])
  })
  it('the schedule counts only in scheduled mode (the wallet needs its schedule links)', () => {
    const r = report(wallet('w1', 'Family'), { rows: sharedRows().map((r) => without(r, 'recurring_rule_id')), members: MEMBERS[2] })
    const sched = mySched({ rules: [rule('r1', { amount_minor: 2000 })] }, 'shared_log', 2)
    const mine = combineMyForecast([r], { w1: sched }, {}, NOW)
    expect(mine.forecast.hasScheduled).toBe(false)
    expect(mine.forecast.historyOnly).toEqual(['Family'])
  })
  it('the horizon is passed on; Use my budgets never is', () => {
    const mine = combineMyForecast([shared(2)], {}, {}, NOW, { horizon: 6 })
    expect(mine.forecast.months).toHaveLength(6)
    expect(mine.forecast.useBudgets).toBe(false)
  })
  it('combineReports carries it with the same now and horizon', () => {
    const o = { rules: [rule('r1', { amount_minor: 3000 })] }
    const months = forecastMonths(NOW, 6)
    const c = ok(combineReports([shared(3)], 'A', NOW, { w1: walletSchedule(input(o), months) }, {}, { horizon: 6 }, { w1: myWalletSchedule(input(o), months, { mode: 'shared_log', n: 3, userId: 'A', people: PEOPLE }) }))
    expect(c.forecastMine.forecast.months).toHaveLength(6)
    expect(c.forecastMine.forecast.scheduled[0]?.spent).toBe(1000) // 3,000 / 3
    expect(c.forecast.scheduled[0]?.spent).toBe(3000)
  })
  it('the whole forecast is the same as before for a whole wallet', () => {
    const r = shared(3)
    const c = run([r])
    expect(c.forecast).toEqual(combineForecast([{ id: 'w1', name: 'Family', forecast: r.forecast, schedule: null }], NOW))
    expect(c.forecast.splitToday).toBe(0)
    expect(freeSeries(c.forecast, 'full').base).toBe(51001)
  })
})

// ---- the CSV files -------------------------------------------------------------------------------------------------------------

describe('My share CSV files', () => {
  const cents = (n: number) => (n / 100).toFixed(2)
  const build = () => {
    const r = shared(3, { splits: [split('d1', 'expense', ['A', 3001], ['B', 1000])] })
    const o = { rules: [rule('r1', { amount_minor: 1500 }), rule('r2', { type: 'income', amount_minor: 3000, category_id: null })], plans: [plan('l1', { principal_minor: 120000, annual_rate_bp: 1200, interest_category_id: 'int' })] }
    return ok(combineReports([r], 'A', NOW, { w1: walletSchedule(input(o), MONTHS) }, {}, {}, { w1: myWalletSchedule(input(o), MONTHS, { mode: 'shared_log', n: 3, userId: 'A', people: PEOPLE }) }))
  }
  it('forecast-my-share has the same columns and equals the My share table', () => {
    const r = build()
    const file = forecastFile(r, true)
    const whole = forecastFile(r)
    expect(file.slug).toBe('forecast-my-share')
    expect(whole.slug).toBe('forecast')
    expect(file.header).toEqual(whole.header)
    expect(file.rows).toHaveLength(r.forecastMine.forecast.months.length)
    const f = r.forecastMine.forecast
    f.months.forEach((m, i) => {
      const s = f.scheduled[i]!
      expect(fileText({ ...file, rows: [file.rows[i]!] })).toContain(`${cents(m.income)},${cents(m.spent)},${cents(m.net)},${cents(m.netWorth)},${cents(s.income)},${cents(s.spent)},${cents(s.interest)},${cents(s.payments)}`)
    })
    expect(fileText(file)).not.toBe(fileText(whole))
  })
  it('forecast-by-category-my-share lists the categories of My share with a final Total row', () => {
    const r = build()
    const file = forecastCategoryFile(r, true)
    expect(file.slug).toBe('forecast-by-category-my-share')
    expect(file.header).toEqual(forecastCategoryFile(r).header)
    const f = r.forecastMine.forecast
    const text = fileText(file).split(/\r?\n/)
    f.categories.forEach((c, i) => expect(text[i + 1]).toBe(`${c.name},${c.months.map(cents).join(',')},${cents(c.total)}`))
    const grand = f.months.reduce((t, m) => t + m.spent, 0)
    expect(text[f.categories.length + 1]).toBe(`Total,${f.months.map((m) => cents(m.spent)).join(',')},${cents(grand)}`)
  })
  it('reportFiles follows the one toggle: My share gives the My share forecast files', () => {
    const r = build()
    const s = shareReport(r.netWorth, 1)
    expect(reportFiles(r, s).forecast).toEqual(forecastFile(r, true))
    expect(reportFiles(r, s).forecastByCategory).toEqual(forecastCategoryFile(r, true))
    expect(reportFiles(r, null).forecast).toEqual(forecastFile(r))
  })
})

// ---- Can I afford this? My share -----------------------------------------------------------------------------------------------

const answer = (r: AffordResult): AffordAnswer => { if (r.kind !== 'answer') throw new Error(r.kind); return r }

describe('Can I afford this? My share = the formula over My share of the Forecast', () => {
  const family = () => shared(3, { splits: [split('d1', 'expense', ['A', 3001], ['B', 1000])] }) // the user is owed 1,000
  const mineAsk = (c: CombinedReport, amount: number, buffer: 'none' | 'month' = 'none', i = 0) => affordabilityMine(c.forecastMine, { amount, monthIndex: i, buffer })

  it('free money = share of Total Balance + split balance + each month\'s expected net, by hand', () => {
    const c = run([family()])
    const a = answer(mineAsk(c, 20000))
    expect(a.mode).toBe('share')
    expect(a.free).toEqual([25000, 31000, 37000]) // 17,000 + 1,000, then + 7,000 (still expected) and 6,000 a month
    expect(a.left).toBe(5000)
    expect(a.verdict).toBe('fits')
    expect(a.breakdown).toMatchObject({ kind: 'wallets', spendableNow: 17000, totalBalance: 17000, reserved: 0, cardsToPay: 0, income: 9667, spending: 2667, free: 25000, share: { split: 1000 } })
    expect(a.shareOmitted).toEqual([])
    expect(a.shareLeftovers).toEqual([])
  })
  it("it agrees with the Forecast's My share figures: free = Projected Net Worth when there are no cards or reserves", () => {
    const c = run([family()])
    expect(answer(mineAsk(c, 1)).free).toEqual(c.forecastMine.forecast.months.map((m) => m.netWorth))
  })
  it("the buffer is the user's Expected spending of next month, and the purchase is the user's own amount", () => {
    const c = run([family()])
    const a = answer(mineAsk(c, 22000, 'month'))
    expect(a.buffer).toBe(4000)
    expect(a.left).toBe(3000)
    expect(a.verdict).toBe('tight') // 3,000 < 4,000
    expect(answer(mineAsk(c, 21000, 'month')).verdict).toBe('fits') // left 4,000 = buffer
    expect(answer(mineAsk(c, 26000, 'month')).verdict).toBe('short')
  })
  it('the split balance is part of the start: owed to the user, or owed by them', () => {
    const owed = run([shared(3, { splits: [split('d1', 'expense', ['A', 1001], ['B', 3000])] })]) // Alice paid 4,001 and is owed 3,000
    expect(answer(mineAsk(owed, 1)).breakdown).toMatchObject({ share: { split: 3000 } })
    const owes = report(wallet('w1', 'Family'), { rows: sharedRows(), members: MEMBERS[3], splits: [split('d1', 'expense', ['A', 3001], ['B', 1000])], settlements: [] }, 'B')
    expect(owes.splitToday).toBe(-1000)
    expect(answer(affordabilityMine(run([owes]).forecastMine, { amount: 1, monthIndex: 0, buffer: 'none' })).free[0]).toBe(17000 - 1000 + 7000) // share of Total Balance, owing 1,000, 7,000 still expected
  })
  it('no wallet left is noShare, naming the wallets left out', () => {
    const c = run([report(wallet('w2', 'Old'), { rows: sharedRows() })])
    expect(mineAsk(c, 1)).toEqual({ kind: 'noShare', omitted: ['Old'] })
  })
  it('a wallet left out is named while the others are answered; never counted in full', () => {
    const c = run([family(), report(wallet('w2', 'Old'), { rows: sharedRows() })])
    const a = answer(mineAsk(c, 1))
    expect(a.shareOmitted).toEqual(['Old'])
    expect(a.free[0]).toBe(25000)
  })
  it('the whole-wallet answer is unchanged by the split balance', () => {
    const c = run([family()])
    const a = answer(affordability(c.forecast, { amount: 1, monthIndex: 0, buffer: 'none' }))
    expect(a.mode).toBe('wallets')
    expect(a.breakdown).not.toHaveProperty('share')
    expect(a.free[0]).toBe(51001 + 29000 - 7999) // Net Worth today + remaining income - remaining spending of the whole wallet
  })
  it('overflow is an error, never a wrong number', () => {
    const c = run([family()])
    expect(affordabilityMine(c.forecastMine, { amount: Number.MAX_SAFE_INTEGER + 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
  })
})
