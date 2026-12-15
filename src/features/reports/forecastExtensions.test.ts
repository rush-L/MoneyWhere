import { describe, expect, it } from 'vitest'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import { planAmounts, planSchedule, type InstallmentPlan } from '../installments/installments'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { RecurringRule } from '../recurring/recurring'
import { combineForecast, DEFAULT_HORIZON, FORECAST_HORIZONS, forecastMonths, walletForecast, type ForecastHorizon, type ForecastReport, type ForecastStatus } from './forecast'
import { distributeAverage } from './forecastCategories'
import type { FundsForecast } from './forecastFunds'
import { walletSchedule, type ScheduleInput } from './forecastSchedule'
import { buildWalletReport, combineReports, DEFAULT_VIEW, parseReportView, serializeReportView, type CombinedReport, type ReportInputs, type ReportRow, type ReportSplit, type ReportWallet } from './report'
import { fileText, forecastCategoryFile, forecastFile, reportFiles } from './reportCsv'

// Forecast extensions (spec 13.1 report 18: horizon, per category, Use my budgets, reserved funds). All amounts are made up.

const NOW = new Date(2026, 11, 5) // 5 Dec 2026: Sep, Oct and Nov are the full months before the current one
const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Trip', currency: 'PHP' }
const SEP = '2026-09-01'
const OCT = '2026-10-01'
const NOV = '2026-11-01'
const DEC = '2026-12-01'
const JAN = '2027-01-01'
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'groc', walletId: 'w1', parentId: 'food', name: 'Groceries', kind: 'expense' },
  { id: 'fun', walletId: 'w1', parentId: null, name: 'Fun', kind: 'expense' },
  { id: 'misc', walletId: 'w1', parentId: null, name: 'Misc', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const ACCOUNTS = [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 }, { id: 'card', name: 'Card', type: 'credit_card', openingBalanceMinor: 0 }]
const exp = (id: string, amount_minor: number, date: string, category_id = 'food', o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id, date, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'A', note: null, recurring_rule_id: null, interest_for_transaction_id: null, ...o,
})
const inc = (id: string, amount_minor: number, date: string): ReportRow => exp(id, amount_minor, date, 'pay', { type: 'income' })
const bud = (categoryId: string, amountMinor: number, month: string, rollover = false): Budget => ({ id: `${categoryId}-${month}`, walletId: 'w1', categoryId, month, amountMinor, rollover })
const inputs = (transactions: ReportRow[], o: Partial<ReportInputs> = {}): ReportInputs => ({ transactions, categories: cats, budgets: [], accounts: ACCOUNTS, members: [], splits: [], settlements: [], confirmed: [], ...o })
const wallet = (data: ReportInputs, w = W1) =>
  buildWalletReport(w, projectReportRows(data, [], w.id), data.categories, data.budgets, [OCT, NOV], data.accounts, data.members, projectReportSplits(data, [], w.id), 'A', data.settlements, NOW)
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }

const rule = (id: string, o: Partial<RecurringRule> = {}): RecurringRule => ({
  id, wallet_id: 'w1', type: 'expense', amount_minor: 5000, account_id: 'cash', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: null,
  frequency: 'monthly', interval_count: 1, start_date: '2026-12-12', end_date: null, paused_at: null, created_by: 'A', income_plan_id: null, ...o,
})
const loanPlan = (id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id: 'card', pay_from_account_id: 'cash', principal_minor: 120000, fee_minor: 0, payment_count: 12, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', annual_rate_bp: 1200, interest_category_id: 'fun', ...o,
})
const snap = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })

interface Opts {
  budgets?: Budget[]
  /** null = the wallet's schedules aren't known (history only). */
  snapshot?: Partial<ScheduleInput> | null
  horizon?: ForecastHorizon
  useBudgets?: boolean
  status?: ForecastStatus
}
/** Usual figures: 30000 income a month; Food and Fun spending (default 10000 and 6000 a month) in each of Sep, Oct and Nov. */
const history = (food: [number, number, number] = [10000, 10000, 10000], fun = 6000): ReportRow[] => [
  inc('i1', 30000, '2026-09-10'), inc('i2', 30000, '2026-10-10'), inc('i3', 30000, '2026-11-10'),
  exp('f1', food[0], '2026-09-15'), exp('f2', food[1], '2026-10-15'), exp('f3', food[2], '2026-11-15'),
  exp('n1', fun, '2026-09-16', 'fun'), exp('n2', fun, '2026-10-16', 'fun'), exp('n3', fun, '2026-11-16', 'fun'),
]
const run = (rows: ReportRow[], o: Opts = {}): ForecastReport => {
  const horizon = o.horizon ?? DEFAULT_HORIZON
  const data = inputs(rows, { budgets: o.budgets ?? [] })
  const schedule = o.snapshot === null ? null : walletSchedule(snap(o.snapshot ?? {}), forecastMonths(NOW, horizon))
  return ok(combineReports([wallet(data)], 'A', NOW, { w1: schedule }, { w1: o.status ?? {} }, { horizon, useBudgets: o.useBudgets })).forecast
}
const cat = (f: ForecastReport, name: string) => f.categories.find((c) => c.name === name)

/** Every check that ties the per-category table to the figures. */
const expectAddsUp = (f: ForecastReport) => {
  f.months.forEach((m, i) => {
    expect(f.categories.reduce((t, c) => t + (c.months[i] ?? 0), 0)).toBe(m.spent)
    expect(f.categoryTotals[i]).toBe(m.spent)
  })
  f.categories.forEach((c) => expect(c.total).toBe(c.months.reduce((t, v) => t + v, 0)))
}

describe('Forecast horizon', () => {
  it('forecastMonths follows the horizon and crosses a year end', () => {
    expect(FORECAST_HORIZONS).toEqual([3, 6, 12])
    expect(forecastMonths(NOW)).toEqual([DEC, JAN, '2027-02-01'])
    const twelve = forecastMonths(NOW, 12)
    expect(twelve).toHaveLength(12)
    expect(twelve[0]).toBe(DEC)
    expect(twelve[1]).toBe(JAN)
    expect(twelve[11]).toBe('2027-11-01')
  })
  it.each([3, 6, 12] as const)('every per-month array has %i entries and Projected Net Worth is cumulative to the last month', (horizon) => {
    const f = run([...history(), exp('d1', 2000, '2026-12-02')], { horizon })
    expect(f.horizon).toBe(horizon)
    expect(f.months).toHaveLength(horizon)
    expect(f.scheduled).toHaveLength(horizon)
    expect(f.funds).toHaveLength(horizon)
    expect(f.categoryTotals).toHaveLength(horizon)
    f.categories.forEach((c) => expect(c.months).toHaveLength(horizon))
    expect(f.months[0]?.netWorth).toBe(f.todayNetWorth + f.remaining.income - f.remaining.spent)
    for (let i = 1; i < horizon; i++) expect(f.months[i]?.netWorth).toBe((f.months[i - 1]?.netWorth ?? 0) + (f.months[i]?.net ?? 0))
    // later months equal the usual figures (30000 income, 16000 spending)
    expect(f.months.slice(1).every((m) => m.income === 30000 && m.spent === 16000)).toBe(true)
    expectAddsUp(f)
  })
  it('a 12-month Projected Net Worth is today plus still expected plus eleven later nets', () => {
    const f = run(history(), { horizon: 12 })
    expect(f.months[11]?.netWorth).toBe(f.todayNetWorth + (30000 - 16000) * 12)
    expect(f.months.map((m) => m.month).slice(-2)).toEqual(['2027-10-01', '2027-11-01'])
  })
  it('an empty history has no basis at any horizon', () => {
    for (const horizon of FORECAST_HORIZONS) {
      const f = run([inc('i1', 5000, '2026-12-01')], { horizon })
      expect(f.basis).toEqual([])
      expect(f.months).toHaveLength(horizon)
      expect(f.months[1]).toMatchObject({ income: 0, spent: 0 })
      expect(f.categories).toEqual([])
    }
    expect(run([], { horizon: 12 }).basis).toEqual([])
  })
  it('the defaults are 3 months and the usual spending', () => {
    const data = inputs(history())
    const w = wallet(data)
    const plain = ok(combineReports([w], 'A', NOW)).forecast
    expect(plain.horizon).toBe(3)
    expect(plain.useBudgets).toBe(false)
    expect(plain.months).toHaveLength(3)
    expect(combineForecast([{ name: 'Family', forecast: null }], NOW, { horizon: 6 }).months).toHaveLength(6)
  })
})

describe('Remembered view', () => {
  it('reads and writes the horizon and Use my budgets; a view of defaults stays the bare period', () => {
    expect(DEFAULT_VIEW).toMatchObject({ forecastHorizon: 3, forecastBudgets: false })
    expect(serializeReportView(DEFAULT_VIEW)).toBe('6m')
    expect(serializeReportView({ ...DEFAULT_VIEW, period: 'year' })).toBe('year')
    const v = { ...DEFAULT_VIEW, forecastHorizon: 12 as const, forecastBudgets: true }
    expect(parseReportView(serializeReportView(v), NOW)).toEqual(v)
    expect(serializeReportView({ ...DEFAULT_VIEW, forecastHorizon: 6 })).toBe(JSON.stringify({ period: '6m', share: false, forecastHorizon: 6 }))
    expect(serializeReportView({ ...DEFAULT_VIEW, forecastBudgets: true })).toBe(JSON.stringify({ period: '6m', share: false, forecastBudgets: true }))
    expect(parseReportView(serializeReportView({ ...DEFAULT_VIEW, forecastHorizon: 6 }), NOW)).toEqual({ ...DEFAULT_VIEW, forecastHorizon: 6 })
  })
  it('an invalid horizon or budgets flag reads as the default and an old stored view has the defaults', () => {
    const read = (o: object) => parseReportView(JSON.stringify({ period: '12m', ...o }), NOW)
    expect(read({ forecastHorizon: 5 }).forecastHorizon).toBe(3)
    expect(read({ forecastHorizon: '12' }).forecastHorizon).toBe(3)
    expect(read({ forecastHorizon: null }).forecastHorizon).toBe(3)
    expect(read({ forecastBudgets: 'yes' }).forecastBudgets).toBe(false)
    expect(read({ forecastHorizon: 12, forecastBudgets: true })).toMatchObject({ period: '12m', forecastHorizon: 12, forecastBudgets: true })
    expect(parseReportView('12m', NOW)).toEqual({ ...DEFAULT_VIEW, period: '12m' })
    expect(parseReportView(JSON.stringify({ period: '6m', share: true }), NOW)).toEqual({ ...DEFAULT_VIEW, share: true })
    expect(parseReportView(null, NOW)).toEqual(DEFAULT_VIEW)
  })
})

describe('Scheduled items by category and over 12 months', () => {
  it('spentByCategory adds up to spent + interest every month, keyed by the raw category id', () => {
    const months = forecastMonths(NOW, 12)
    const s = walletSchedule(snap({ rules: [rule('r1'), rule('r2', { category_id: null, amount_minor: 700 }), rule('r3', { category_id: 'groc', amount_minor: 300 })], plans: [loanPlan('l1'), loanPlan('l2', { interest_category_id: null, annual_rate_bp: 600 })] }), months)!
    expect(s.months).toHaveLength(12)
    for (const m of s.months) {
      expect([...m.spentByCategory.values()].reduce((t, v) => t + v, 0)).toBe(m.spent + m.interest)
    }
    const dec = s.months[0]!
    expect(dec.spentByCategory.get('food')).toBe(5000)
    expect(dec.spentByCategory.get('groc')).toBe(300)
    expect(dec.spentByCategory.get(null)).toBeGreaterThan(700) // rule without a category + the loan without an interest category
    expect(dec.spentByCategory.get('fun')).toBe(dec.interest - ((dec.spentByCategory.get(null) ?? 0) - 700))
  })
  it('recurring spending, loan interest and payments run to the 12th month', () => {
    const f = run(history(), { horizon: 12, snapshot: { rules: [rule('r1')], plans: [loanPlan('l1')] } })
    expect(f.scheduled).toHaveLength(12)
    expect(f.scheduled.every((m) => m.spent === 5000)).toBe(true)
    expect(f.scheduled.every((m) => m.interest > 0 && m.payments > 0)).toBe(true) // 12 payments from Dec to Nov
    expect(f.scheduled[11]?.month).toBe('2027-11-01')
    f.months.slice(1).forEach((m, i) => expect(m.spent).toBe(16000 + 5000 + (f.scheduled[i + 1]?.interest ?? 0)))
    // payments are shown only
    expect(f.months[11]?.net).toBe(30000 - (16000 + 5000 + (f.scheduled[11]?.interest ?? 0)))
    expectAddsUp(f)
  })
  it.each([
    ['a shortened term', [{ id: 'x1', transaction_id: 't', after_payment: 1, amount_minor: 60000, term_mode: 'shorten' as const, created_at: '2026-12-01T00:00:00Z', created_by: 'A' }]],
    ['a paid-off loan (the extra clears the balance left after payment 1)', [{ id: 'x1', transaction_id: 't', after_payment: 1, amount_minor: 110538, term_mode: 'shorten' as const, created_at: '2026-12-01T00:00:00Z', created_by: 'A' }]],
  ])('%s adds no interest and no payment for the Not needed rows over 12 months', (_name, extras) => {
    const p = loanPlan('l1', { extras })
    const sched = planSchedule(p)
    expect(sched.lastNumber).toBeLessThan(12)
    expect(sched.notNeededRows.some(Boolean)).toBe(true)
    const f = run(history(), { horizon: 12, snapshot: { plans: [p] } })
    f.scheduled.forEach((m, i) => {
      if (i + 1 > sched.lastNumber) expect(m).toMatchObject({ interest: 0, payments: 0 })
      else expect(m.payments).toBeGreaterThan(0)
    })
    expect(f.scheduled.reduce((t, m) => t + m.payments, 0)).toBe(planAmounts(p).reduce((t, v) => t + v, 0))
    expect(f.scheduled.slice(sched.lastNumber).every((m) => m.spent === 0)).toBe(true)
  })
})

describe('Spending by category', () => {
  it('the categories add up exactly to the usual spending (largest remainders first, then name, then id)', () => {
    const rows = [
      inc('i1', 30000, '2026-09-10'),
      exp('a1', 100, '2026-09-02'), exp('a2', 100, '2026-10-02'), exp('a3', 101, '2026-11-02'), // Food 301: 100 rem 1
      exp('b1', 50, '2026-09-03', 'fun'), exp('b2', 51, '2026-10-03', 'fun'), exp('b3', 51, '2026-11-03', 'fun'), // Fun 152: 50 rem 2
      exp('c1', 33, '2026-09-04', 'misc'), exp('c2', 33, '2026-10-04', 'misc'), exp('c3', 34, '2026-11-04', 'misc'), // Misc 100: 33 rem 1
    ]
    const w = wallet(inputs(rows)).forecast!
    expect(w.usualSpent).toBe(184) // 553 / 3 rounded down
    const f = run(rows)
    // 184 - (100 + 50 + 33) = 1 left over: Fun has the largest remainder
    expect([cat(f, 'Food')?.months[1], cat(f, 'Fun')?.months[1], cat(f, 'Misc')?.months[1]]).toEqual([100, 51, 33])
    expect(f.months[1]?.spent).toBe(184)
    expectAddsUp(f)
  })
  it('equal remainders go by category name and several centavos are handed out one each', () => {
    const names = new Map([['a', 'Zeta'], ['b', 'Alpha'], ['c', 'Mid']])
    const month = (a: number, b: number, c: number) => new Map([['a', a], ['b', b], ['c', c]])
    // sums 302 / 152 / 101 over 3 months: floors 100 / 50 / 33, each remainder 2, total 555 / 3 = 185: two centavos left
    const r = distributeAverage([month(100, 50, 33), month(101, 51, 34), month(101, 51, 34)], 185, names)
    expect(r.get('b')).toBe(51) // Alpha
    expect(r.get('c')).toBe(34) // Mid
    expect(r.get('a')).toBe(100) // Zeta
    expect([...r.values()].reduce((t, v) => t + v, 0)).toBe(185)
    expect(distributeAverage([], 0, names).size).toBe(0)
    // same remainder and name: the id decides
    const same = new Map([['y', 'Same'], ['x', 'Same']])
    const r2 = distributeAverage([new Map([['x', 2], ['y', 2]]), new Map([['x', 2], ['y', 2]]), new Map([['x', 1], ['y', 1]])], 3, same) // sums 5 / 5: floors 1 / 1, one centavo left, equal remainder and name
    expect([r2.get('x'), r2.get('y')]).toEqual([2, 1])
  })
  it('subcategories roll up into their parent', () => {
    const f = run([...history(), exp('g1', 1000, '2026-12-02', 'groc')])
    expect(cat(f, 'Groceries')).toBeUndefined()
    expect(cat(f, 'Food')?.months[0]).toBe(10000) // So far 1000 + still 9000 (usual 10000 less the 1000 already spent)
    expectAddsUp(f)
  })
  it('scheduled spending lands in its rule\'s category (subcategory at its parent) and the plan\'s interest category; unknown or none is Other scheduled', () => {
    const f = run(history(), {
      snapshot: { rules: [rule('r1', { category_id: 'groc' }), rule('r2', { category_id: 'gone', amount_minor: 700 }), rule('r3', { category_id: null, amount_minor: 100 })], plans: [loanPlan('l1', { interest_category_id: 'misc' }), loanPlan('l2', { interest_category_id: 'deleted', annual_rate_bp: 600 })] },
    })
    const interest = (i: number) => f.scheduled[i]?.interest ?? 0
    expect(cat(f, 'Other scheduled')?.categoryId).toBeNull()
    expect(cat(f, 'Food')?.months[1]).toBe(10000 + 5000)
    expect(cat(f, 'Misc')?.months[1]).toBeGreaterThan(0)
    expect((cat(f, 'Other scheduled')?.months[1] ?? 0) + (cat(f, 'Misc')?.months[1] ?? 0)).toBe(800 + interest(1))
    expect(f.months[1]?.spent).toBe(16000 + 5000 + 800 + interest(1))
    expectAddsUp(f)
  })
  it('later months equal the old wallet figure; this month is clamped per category (one over usual does not lower another)', () => {
    // usual: Food 10000, Fun 6000. This month Food is over its usual (12000), Fun is under (1000).
    const f = run([...history(), exp('d1', 12000, '2026-12-02'), exp('d2', 1000, '2026-12-03', 'fun')])
    expect(f.months[1]?.spent).toBe(16000)
    expect(f.soFar.spent).toBe(13000)
    expect(f.remaining.spent).toBe(5000) // Food 0 + Fun 5000 (the wallet total alone would give 16000 - 13000 = 3000)
    expect(f.months[0]?.spent).toBe(18000)
    expect([cat(f, 'Food')?.months[0], cat(f, 'Fun')?.months[0]]).toEqual([12000, 6000])
    expect(f.months[0]?.netWorth).toBe(f.todayNetWorth + f.remaining.income - 5000)
    expectAddsUp(f)
  })
  it('the usual part of So far is what counts (a scheduled row this month does not use up the usual); a history-only wallet clamps per category too', () => {
    const rows = [...history(), exp('d1', 5000, '2026-12-03', 'food', { recurring_rule_id: 'r1' }), exp('d2', 1000, '2026-12-03', 'fun')]
    const f = run(rows, { snapshot: { rules: [rule('r1', { start_date: '2026-12-03' })], links: [{ recurring_rule_id: 'r1', occurrence_date: '2026-12-03' }] } })
    expect(cat(f, 'Food')?.months[0]).toBe(5000 + 10000) // usual part of So far is 0
    const h = run([...history(), exp('d3', 12000, '2026-12-02'), exp('d4', 1000, '2026-12-03', 'fun')], { snapshot: null })
    expect(h.remaining.spent).toBe(5000)
    expect(h.categories.map((c) => c.name)).not.toContain('Other scheduled')
    expectAddsUp(h)
  })
  it('categories are sorted by total, then name, labelled by wallet, and empty ones are left out', () => {
    const rows = [...history([8000, 8000, 8000], 8000)]
    const f = run(rows)
    expect(f.categories.map((c) => c.name)).toEqual(['Food', 'Fun']) // equal totals: by name
    expect(f.categories.every((c) => c.walletName === 'Family' && c.walletId === 'w1')).toBe(true)
    expect(run([...history(), exp('big', 90000, '2026-10-20', 'misc')]).categories.map((c) => c.name)[0]).toBe('Misc')
    expect(f.categories.every((c) => c.total > 0)).toBe(true)
  })
  it('several wallets list their own categories and sum into the totals', () => {
    const a = wallet(inputs(history()))
    const w2cats: Category[] = [{ id: 'food', walletId: 'w2', parentId: null, name: 'Food', kind: 'expense' }]
    const b = wallet(inputs([inc('v1', 1000, '2026-11-02'), exp('v2', 3000, '2026-11-03')], { categories: w2cats }), W2)
    const f = ok(combineReports([a, b], 'A', NOW, { w1: walletSchedule(snap(), forecastMonths(NOW)), w2: walletSchedule(snap(), forecastMonths(NOW)) })).forecast
    expect(f.categories.filter((c) => c.name === 'Food').map((c) => c.walletName).sort()).toEqual(['Family', 'Trip'])
    expect(f.months[1]?.spent).toBe(16000 + 3000)
    expectAddsUp(f)
  })
  it('walletForecast without category data still works (no categories listed)', () => {
    const w = walletForecast(null, () => ({ income: 0, spent: 0 }), 500, NOW)
    expect(w.byCategory.categories).toEqual([])
    expect(combineForecast([{ name: 'X', forecast: w }], NOW).categories).toEqual([])
  })
})

describe('Use my budgets', () => {
  const food = (f: ForecastReport) => cat(f, 'Food')
  it('without any budget from the basis months on, the figures are the usual ones', () => {
    const base = run(history())
    const withBudgets = run(history(), { useBudgets: true })
    expect(withBudgets.months).toEqual(base.months)
    expect(withBudgets.categories.every((c) => !c.budget)).toBe(true)
    expect(withBudgets.useBudgets).toBe(true)
    // a budget older than three months before the current month is not used, nor is one of a category that is unknown
    const old = run(history(), { useBudgets: true, budgets: [bud('food', 1000, '2026-08-01'), bud('ghost', 1000, DEC)] })
    expect(old.months).toEqual(base.months)
    expect(food(old)?.budget).toBe(false)
  })
  it('a budget of this month is the limit; later months repeat the latest earlier budget; others stay usual; income is unchanged', () => {
    const rows = [...history(), exp('d1', 2000, '2026-12-02')]
    const base = run(rows)
    const f = run(rows, { useBudgets: true, budgets: [bud('food', 15000, DEC)] })
    expect(food(f)?.months.slice(0, 3)).toEqual([15000, 15000, 15000]) // this month: So far 2000 + 13000
    expect(cat(f, 'Fun')?.months.slice(0, 3)).toEqual([6000, 6000, 6000])
    expect(food(f)?.budget).toBe(true)
    expect(cat(f, 'Fun')?.budget).toBe(false)
    expect(f.remaining.spent).toBe(13000 + 6000)
    expect(f.months.map((m) => m.income)).toEqual(base.months.map((m) => m.income))
    expect(f.remaining.income).toBe(base.remaining.income)
    expect(f.scheduled).toEqual(base.scheduled)
    expect(f.months[0]?.netWorth).toBe(f.todayNetWorth + f.remaining.income - f.remaining.spent)
    expect(f.months[2]?.netWorth).toBe((f.months[1]?.netWorth ?? 0) + (f.months[2]?.net ?? 0))
    expectAddsUp(f)
  })
  it('a budget of a basis month is repeated into every forecast month; an own budget of a later month wins from then on', () => {
    const f = run(history(), { useBudgets: true, horizon: 6, budgets: [bud('food', 8000, OCT), bud('food', 20000, '2027-02-01')] })
    expect(food(f)?.months).toEqual([8000, 8000, 20000, 20000, 20000, 20000]) // Oct's budget until Feb's own one, which is then repeated
    const f2 = run(history(), { useBudgets: true, budgets: [bud('food', 8000, SEP)] })
    expect(food(f2)?.months).toEqual([8000, 8000, 8000]) // Sep is the first basis month: still used
  })
  it('a recurring expense in a budgeted category is never added on top of the budget', () => {
    const f = run(history(), { useBudgets: true, budgets: [bud('food', 15000, DEC)], snapshot: { rules: [rule('r1')] } })
    expect(food(f)?.months).toEqual([15000, 15000, 15000]) // the larger of the limit and the 5000 scheduled
    expect(f.scheduled[1]?.spent).toBe(5000) // the scheduled table is unchanged
    expect(f.months[1]?.spent).toBe(15000 + 6000)
    // a non-budgeted category keeps usual + scheduled
    const g = run(history(), { useBudgets: true, budgets: [bud('fun', 7000, DEC)], snapshot: { rules: [rule('r1')] } })
    expect(food(g)?.months[1]).toBe(10000 + 5000)
  })
  it('scheduled spending above the limit wins (a limit never hides it)', () => {
    const f = run(history(), { useBudgets: true, budgets: [bud('food', 3000, DEC)], snapshot: { rules: [rule('r1')], plans: [loanPlan('l1', { interest_category_id: 'food' })] } })
    expect(food(f)?.months[1]).toBe(5000 + (f.scheduled[1]?.interest ?? 0))
    expect(food(f)?.months[1]).toBeGreaterThan(5000)
    // this month: nothing recorded, limit 3000, scheduled still to come 5000 + interest
    expect(food(f)?.months[0]).toBe(5000 + (f.scheduled[0]?.interest ?? 0))
  })
  it('this month Still expected is the largest of 0, limit - So far and the scheduled items', () => {
    const sched = { rules: [rule('r1')] }
    const still = (b: number, soFar: number, snapshot: Partial<ScheduleInput> | null) => {
      const f = run([...history(), exp('d1', soFar, '2026-12-02')], { useBudgets: true, budgets: [bud('food', b, DEC)], snapshot })
      return [food(f)?.months[0], f.remaining.spent - 6000] // minus Fun's usual 6000 still to come
    }
    expect(still(15000, 2000, sched)).toEqual([15000, 13000]) // limit - So far
    expect(still(4000, 3500, sched)).toEqual([8500, 5000]) // scheduled is larger than the 500 left
    expect(still(4000, 6000, sched)).toEqual([11000, 5000]) // over the limit: nothing left of it, only the scheduled 5000
  })
  it('over the limit this month with nothing scheduled leaves nothing still expected', () => {
    const f = run([...history(), exp('d1', 6000, '2026-12-02')], { useBudgets: true, budgets: [bud('food', 4000, DEC)] })
    expect(food(f)?.months[0]).toBe(6000)
    expect(food(f)?.months[1]).toBe(4000)
    expect(f.remaining.spent).toBe(6000) // only Fun still to come
  })
  it('carry-over from past months: leftover raises the limit of the first forecast month, nothing positive carries on', () => {
    const f = run([...history([5000, 7000, 9000]), exp('d1', 2000, '2026-12-02')], { useBudgets: true, budgets: [bud('food', 10000, OCT, true), bud('food', 10000, NOV, true)] })
    // Nov limit 10000 + (10000 - 7000) = 13000, left over 4000 after spending 9000; Dec limit 10000 + 4000
    expect(food(f)?.months).toEqual([14000, 10000, 10000])
    expect(f.remaining.spent).toBe(12000 + 6000)
  })
  it('overspending of a past month is carried as a lower limit', () => {
    const f = run([...history([5000, 7000, 13000]), exp('d1', 1000, '2026-12-02')], { useBudgets: true, budgets: [bud('food', 10000, NOV, true)] })
    expect(food(f)?.months).toEqual([7000, 10000, 10000]) // Dec limit 10000 - 3000; the forecast spends it, so January starts clean
  })
  it('a budget that does not carry over ignores earlier leftover and overspending', () => {
    const f = run([...history([5000, 7000, 13000])], { useBudgets: true, budgets: [bud('food', 10000, NOV, false)] })
    expect(food(f)?.months).toEqual([10000, 10000, 10000])
  })
  it('overspending this month carries into the next month only when the budget carries over', () => {
    const rows = [...history(), exp('d1', 12000, '2026-12-02')]
    const on = run(rows, { useBudgets: true, budgets: [bud('food', 10000, DEC, true)] })
    expect(food(on)?.months).toEqual([12000, 8000, 10000]) // Jan 10000 - 2000, Feb clean again
    const off = run(rows, { useBudgets: true, budgets: [bud('food', 10000, DEC, false)] })
    expect(food(off)?.months).toEqual([12000, 10000, 10000])
  })
  it('overspending by scheduled items carries too', () => {
    const f = run(history(), { useBudgets: true, horizon: 6, budgets: [bud('food', 3000, DEC, true)], snapshot: { rules: [rule('r1')] } })
    // Dec: limit 3000, scheduled 5000 -> 5000 (2000 over); Jan limit 3000 - 2000 = 1000 -> 5000 (4000 over); Feb limit -1000 -> 5000; Mar limit 3000 - 6000 = -3000 -> 5000
    expect(food(f)?.months).toEqual([5000, 5000, 5000, 5000, 5000, 5000])
  })
  it('a limit of zero or below forecasts only the scheduled items', () => {
    const rows = [...history([5000, 7000, 25000])]
    const f = run(rows, { useBudgets: true, budgets: [bud('food', 10000, NOV, true)], snapshot: { rules: [rule('r1')] } })
    // Nov overspent by 15000: December's limit is -5000; the rule's 5000 is the only spending forecast. January: 10000 - 10000 = 0, February: 10000 - 5000 = 5000
    expect(food(f)?.months).toEqual([5000, 5000, 5000])
    const none = run(rows, { useBudgets: true, budgets: [bud('food', 10000, NOV, true)] })
    // nothing scheduled: December forecasts nothing (limit -5000), January's limit is 10000 - 5000, February's is back to 10000
    expect(food(none)?.months).toEqual([0, 5000, 10000])
    expect(none.months[0]?.spent).toBe(6000)
  })
  it('works for a wallet forecast from history only (nothing scheduled)', () => {
    const f = run([...history(), exp('d1', 2000, '2026-12-02')], { useBudgets: true, snapshot: null, budgets: [bud('food', 15000, DEC)] })
    expect(f.historyOnly).toEqual(['Family'])
    expect(food(f)?.months).toEqual([15000, 15000, 15000])
    expect(cat(f, 'Fun')?.months).toEqual([6000, 6000, 6000]) // the whole-history average
    expect(f.remaining.spent).toBe(13000 + 6000) // Food 15000 - 2000; Fun: its 6000 average, nothing recorded yet
  })
  it('Projected Net Worth follows the budget figures', () => {
    const f = run([...history(), exp('d1', 2000, '2026-12-02')], { useBudgets: true, budgets: [bud('food', 15000, DEC)], horizon: 6 })
    let running = f.todayNetWorth + f.remaining.income - f.remaining.spent
    expect(f.months[0]?.netWorth).toBe(running)
    for (let i = 1; i < 6; i++) {
      running += (f.months[i]?.income ?? 0) - (f.months[i]?.spent ?? 0)
      expect(f.months[i]?.netWorth).toBe(running)
    }
  })
  it('the budget flag marks only the categories forecast from a budget', () => {
    const f = run(history(), { useBudgets: true, budgets: [bud('food', 8000, OCT), bud('fun', 100, '2026-08-01')] })
    expect(f.categories.map((c) => [c.name, c.budget])).toEqual([['Food', true], ['Fun', false]])
  })
})

describe('Reserved funds are advisory', () => {
  const funds: FundsForecast = { months: forecastMonths(NOW).map((month) => ({ month, reserving: 7000, planned: 9000 })), any: true, reservedNow: 0 }
  it('figures are identical with and without funds data; the lines are summed and named', () => {
    const rows = [...history(), exp('d1', 2000, '2026-12-02')]
    const base = run(rows, { snapshot: { rules: [rule('r1')] } })
    const f = run(rows, { snapshot: { rules: [rule('r1')] }, status: { funds } })
    expect({ ...f, funds: base.funds, hasFunds: base.hasFunds }).toEqual(base)
    expect(f.funds.map((m) => [m.reserving, m.planned])).toEqual([[7000, 9000], [7000, 9000], [7000, 9000]])
    expect(f.hasFunds).toBe(true)
    expect(base.hasFunds).toBe(false)
    expect(base.fundsMissing).toEqual([]) // nothing passed: nobody is named
  })
  it('wallets without funds data are named unless still loading; funds are summed over the wallets that have them', () => {
    const a = wallet(inputs(history()))
    const b = wallet(inputs([inc('v1', 1000, '2026-11-02')], { categories: [] }), W2)
    const c = (status: Record<string, ForecastStatus>) => ok(combineReports([a, b], 'A', NOW, {}, status)).forecast
    expect(c({ w1: { funds }, w2: { funds: null } }).fundsMissing).toEqual(['Trip'])
    expect(c({ w1: { funds }, w2: { funds: null, fundsLoading: true } }).fundsMissing).toEqual([])
    const both = c({ w1: { funds }, w2: { funds: { months: funds.months.map((m) => ({ ...m, reserving: 1, planned: 2 })), any: false, reservedNow: 0 } } })
    expect(both.funds[0]).toMatchObject({ reserving: 7001, planned: 9002 })
    expect(both.hasFunds).toBe(true)
    expect(c({ w1: { funds: { ...funds, any: false, reservedNow: 0 } } }).hasFunds).toBe(false)
  })
})

describe('Split wallets count in full', () => {
  it('the forecast is the same whatever the splits are', () => {
    const rows = [...history(), exp('d1', 2000, '2026-12-02', 'food', { paid_by_user_id: 'B' })]
    const split = (id: string): ReportSplit => ({ id, type: 'expense', method: 'exact', shares: [{ user_id: 'A', amount_minor: 100 }, { user_id: 'B', amount_minor: 1900 }] })
    const plainData = inputs(rows, { members: [{ userId: 'A', displayName: 'Alice', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }, { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' }] })
    const splitData = { ...plainData, splits: [split('d1'), split('f1'), split('n3')] }
    const a = ok(combineReports([wallet(plainData)], 'A', NOW, { w1: walletSchedule(snap(), forecastMonths(NOW)) }, {}, { useBudgets: true })).forecast
    const b = ok(combineReports([wallet(splitData)], 'A', NOW, { w1: walletSchedule(snap(), forecastMonths(NOW)) }, {}, { useBudgets: true })).forecast
    expect(b).toEqual(a)
  })
})

describe('Forecast CSV files', () => {
  const snapshot = { rules: [rule('r1'), rule('inc', { type: 'income' as const, amount_minor: 1000, category_id: null, start_date: '2026-12-25' })], plans: [loanPlan('l1')] }
  const build = (o: { useBudgets?: boolean; horizon?: ForecastHorizon; second?: boolean } = {}) => {
    const horizon = o.horizon ?? 3
    const schedule = walletSchedule(snap(snapshot), forecastMonths(NOW, horizon))
    const reports = [wallet(inputs([...history(), exp('d1', 2000, '2026-12-02')], { budgets: [bud('food', 12000, DEC)] }))]
    if (o.second) reports.push(wallet(inputs([inc('v1', 1000, '2026-11-02'), exp('v2', 3000, '2026-11-03')], { categories: [{ id: 'food', walletId: 'w2', parentId: null, name: 'Food', kind: 'expense' }] }), W2))
    const funds: FundsForecast = { months: forecastMonths(NOW, horizon).map((month, i) => ({ month, reserving: 100 * (i + 1), planned: i === 1 ? 4000 : 0 })), any: true, reservedNow: 0 }
    return ok(combineReports(reports, 'A', NOW, { w1: schedule, w2: walletSchedule(snap(), forecastMonths(NOW, horizon)) }, { w1: { funds } }, { horizon, useBudgets: o.useBudgets }))
  }
  const cents = (n: number) => (n / 100).toFixed(2)

  it('the forecast file equals the tables, with the funds columns, one row per month of the horizon', () => {
    for (const horizon of FORECAST_HORIZONS) {
      const r = build({ horizon })
      const file = forecastFile(r)
      expect(file.slug).toBe('forecast')
      expect(file.header.slice(-2)).toEqual(['Scheduled reserving', 'Planned fund spending'])
      expect(file.rows).toHaveLength(horizon)
      r.forecast.months.forEach((m, i) => {
        const s = r.forecast.scheduled[i]!
        const u = r.forecast.funds[i]!
        expect(fileText({ ...file, rows: [file.rows[i]!] })).toContain(`${cents(m.income)},${cents(m.spent)},${cents(m.net)},${cents(m.netWorth)},${cents(s.income)},${cents(s.spent)},${cents(s.interest)},${cents(s.payments)},${cents(u.reserving)},${cents(u.planned)}`)
      })
      expect(reportFiles(r, null).forecast).toEqual(file)
    }
    expect(forecastFile(build({ useBudgets: true })).slug).toBe('forecast-budgets')
  })
  it('the per-category file lists the categories, a column per month, Total and a final Total row', () => {
    const r = build({ horizon: 6 })
    const file = forecastCategoryFile(r)
    expect(file.slug).toBe('forecast-by-category')
    expect(file.header).toEqual(['Category', 'December 2026', 'January 2027', 'February 2027', 'March 2027', 'April 2027', 'May 2027', 'Total'])
    expect(file.rows).toHaveLength(r.forecast.categories.length + 1)
    const text = fileText(file).split(/\r?\n/)
    r.forecast.categories.forEach((c, i) => {
      expect(text[i + 1]).toBe(`${c.name},${c.months.map(cents).join(',')},${cents(c.total)}`)
    })
    const grand = r.forecast.months.reduce((t, m) => t + m.spent, 0)
    expect(text[r.forecast.categories.length + 1]).toBe(`Total,${r.forecast.months.map((m) => cents(m.spent)).join(',')},${cents(grand)}`)
    expect(reportFiles(r, null).forecastByCategory).toEqual(file)
    expect(forecastCategoryFile(build({ useBudgets: true })).slug).toBe('forecast-by-category-budgets')
  })
  it('several wallets prefix the category with its wallet', () => {
    const r = build({ second: true })
    const rows = forecastCategoryFile(r).rows
    expect(rows.map((x) => x[0])).toEqual(expect.arrayContaining(['Family · Food', 'Trip · Food', 'Total']))
    expect(rows[rows.length - 1]?.[0]).toBe('Total')
    const single = forecastCategoryFile(build())
    expect(single.rows.map((x) => x[0])).toContain('Food')
  })
  it('the budget variant follows the budget figures', () => {
    const plain = build()
    const budgets = build({ useBudgets: true })
    expect(budgets.forecast.useBudgets).toBe(true)
    expect(fileText(forecastCategoryFile(budgets))).not.toBe(fileText(forecastCategoryFile(plain)))
    expect(fileText(forecastFile(budgets))).toContain(`${cents(budgets.forecast.months[0]!.spent)}`)
  })
})
