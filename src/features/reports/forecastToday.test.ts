import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import type { InstallmentPlan } from '../installments/installments'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { FundView, ReservedFund } from '../reserved/reserved'
import { forecastMonths, type ForecastReport, type ForecastStatus } from './forecast'
import { fundsForecast } from './forecastFunds'
import { duePaymentsByAccount, walletSchedule, type ScheduleInput } from './forecastSchedule'
import { buildWalletReport, combineReports, DEFAULT_VIEW, forecastInputs, parseReportView, serializeReportView, type CombinedReport, type ReportInputs, type ReportRow, type ReportWallet } from './report'

// The money-today and per-account payment fields the "Can I afford this?" card reads (spec 13.1 report 20). All amounts are made up.

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const ACCOUNTS = [
  { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 },
  { id: 'card', name: 'Card', type: 'credit_card', openingBalanceMinor: 0 },
  { id: 'card2', name: 'Card 2', type: 'credit_card', openingBalanceMinor: 5000 }, // in credit
  { id: 'loan', name: 'Loan', type: 'loan', openingBalanceMinor: -90000 },
]
const exp = (id: string, amount_minor: number, date: string, o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'A', note: null, recurring_rule_id: null, interest_for_transaction_id: null, ...o,
})
const inc = (id: string, amount_minor: number, date: string): ReportRow => exp(id, amount_minor, date, { type: 'income', category_id: 'pay' })
const plan = (id: string, account_id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id, pay_from_account_id: 'cash', principal_minor: 60000, fee_minor: 0, payment_count: 6, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', annual_rate_bp: 0, interest_category_id: null, ...o,
})
const snap = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })
const ROWS: ReportRow[] = [inc('i1', 30000, '2026-09-10'), inc('i2', 30000, '2026-10-10'), inc('i3', 30000, '2026-11-10'), exp('f1', 10000, '2026-10-15'), exp('c1', 30000, '2026-12-01', { account_id: 'card' })]
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const report = (rows = ROWS) => {
  const data: ReportInputs = { transactions: rows, categories: cats, budgets: [], accounts: ACCOUNTS, members: [], splits: [], settlements: [], confirmed: [] }
  return buildWalletReport(W1, projectReportRows(data, [], 'w1'), cats, [], [], data.accounts, data.members, projectReportSplits(data, [], 'w1'), 'A', data.settlements, NOW)
}
const run = (snapshot: Partial<ScheduleInput> | null, status: ForecastStatus = {}): ForecastReport =>
  ok(combineReports([report()], 'A', NOW, { w1: snapshot === null ? null : walletSchedule(snap(snapshot), forecastMonths(NOW)) }, { w1: status })).forecast

const fund = (id: string): ReservedFund => ({
  id, wallet_id: 'w1', account_id: 'cash', name: id, target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null,
  created_by: 'A', created_at: '2026-01-01T00:00:00Z', schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null,
})
const view = (id: string, reserved: number): FundView => ({ fund: fund(id), reserved, overspent: 0, spent: 0, progress: null, entries: [], expenses: [] })

describe('wallet today figures', () => {
  it('Total Balance is the asset accounts only, cards list what they owe, loans are listed apart', () => {
    const f = report().forecast!
    expect(f.totalBalance).toBe(100000 + 90000 - 10000) // cash only: the card spending and the loan are not assets
    expect(f.cards).toEqual([{ id: 'card', name: 'Card', owed: 30000 }, { id: 'card2', name: 'Card 2', owed: 0 }]) // a card in credit owes nothing
    expect(f.loanAccountIds).toEqual(['loan'])
    expect(f.assets).toEqual([{ id: 'cash', name: 'Cash', balance: 100000 + 90000 - 10000 }]) // asset accounts only, for the one-account check
  })
  it('the forecast sums Total Balance over wallets and keeps Net Worth unchanged', () => {
    const f = run({})
    expect(f.todayTotalBalance).toBe(180000)
    expect(f.todayNetWorth).toBe(180000 - 30000 + 5000 - 90000)
  })
})

describe('payments per account', () => {
  it('splits the month and the whole remaining schedule by the plan account', () => {
    const plans = [plan('p1', 'card'), plan('p2', 'loan', { principal_minor: 12000, payment_count: 12 })]
    const s = walletSchedule(snap({ plans }), forecastMonths(NOW))!
    expect(s.months[0]?.paymentsByAccount.get('card')).toBe(10000)
    expect(s.months[0]?.paymentsByAccount.get('loan')).toBe(1000)
    s.months.forEach((m) => expect([...m.paymentsByAccount.values()].reduce((t, v) => t + v, 0)).toBe(m.payments))
    expect(s.leftByAccount.get('card')).toBe(60000)
    expect(s.leftByAccount.get('loan')).toBe(12000)
  })
  it('handled payments, ended plans and server links are not left; the same handled set as duePayments', () => {
    const plans = [plan('p1', 'card'), plan('p2', 'card', { ended_at: '2026-12-01T00:00:00Z' })]
    const s = walletSchedule(snap({ plans, planLinks: [{ installment_plan_id: 'p1', installment_number: 1 }, { installment_plan_id: 'p1', installment_number: 2 }] }), forecastMonths(NOW))!
    expect(s.leftByAccount.get('card')).toBe(40000)
    expect(s.months[0]?.paymentsByAccount.get('card')).toBeUndefined()
    expect(s.months[1]?.paymentsByAccount.get('card')).toBeUndefined() // payment 2 (January) is handled
    expect(s.months[2]?.paymentsByAccount.get('card')).toBe(10000)
    expect(duePaymentsByAccount(plans, new Set(), null).get('card')).toBe(60000)
  })
  it('an overdue payment from an earlier month is not left on the plan: it stays in what the card owes', () => {
    const plans = [plan('p1', 'card', { first_payment_date: '2026-11-20' })] // Nov (overdue, unhandled) + Dec..Apr
    const s = walletSchedule(snap({ plans }), forecastMonths(NOW))!
    expect(s.leftByAccount.get('card')).toBe(50000)
    expect(duePaymentsByAccount(plans, new Set(), null).get('card')).toBe(60000)
  })
  it('no plans: nothing left', () => {
    const s = walletSchedule(snap(), forecastMonths(NOW))!
    expect(s.leftByAccount.size).toBe(0)
    expect(s.months.every((m) => m.paymentsByAccount.size === 0)).toBe(true)
  })
})

describe('combineForecast money fields', () => {
  const plans = [plan('p1', 'card', { principal_minor: 20000, payment_count: 2 }), plan('p2', 'loan', { principal_minor: 12000, payment_count: 12 })]
  it('card payments and loan payments split `payments` by the wallet\'s cards', () => {
    const f = run({ plans })
    expect(f.scheduled[0]).toMatchObject({ payments: 11000, cardPayments: 10000, loanPayments: 1000 })
    expect(f.scheduled[2]).toMatchObject({ payments: 1000, cardPayments: 0, loanPayments: 1000 })
    f.scheduled.forEach((m) => expect(m.cardPayments + m.loanPayments).toBe(m.payments))
  })
  it('cards to pay: the owed balance minus the card plan left, never below zero', () => {
    expect(run({ plans }).cardsToPay).toBe(10000) // 30000 owed - 20000 left on the card plan
    expect(run({ plans: [plan('p1', 'card')] }).cardsToPay).toBe(0) // 60000 left > 30000 owed
    expect(run({}).cardsToPay).toBe(30000)
  })
  it('a wallet forecast from history only owes its cards in full and has no payments', () => {
    const f = run(null)
    expect(f.cardsToPay).toBe(30000)
    expect(f.scheduled.every((m) => m.cardPayments === 0 && m.loanPayments === 0)).toBe(true)
  })
  it('reserved now sums the funds of wallets with funds data; loadingFunds follows the status', () => {
    const funds = fundsForecast([view('a', 4000), view('b', 2500)], [], forecastMonths(NOW), '2026-12-05')
    expect(funds.reservedNow).toBe(6500)
    expect(fundsForecast([], [], forecastMonths(NOW), '2026-12-05').reservedNow).toBe(0)
    const f = run({}, { funds })
    expect(f.reservedNow).toBe(6500)
    expect(f.loadingFunds).toBe(false)
    expect(run({}, { funds: null, fundsLoading: true })).toMatchObject({ reservedNow: 0, loadingFunds: true })
    expect(run({}, { funds: null }).fundsMissing).toEqual(['Family'])
  })
  it('forecastInputs gives combineReports the same per-wallet inputs', () => {
    const r = report()
    expect(forecastInputs([r], { w1: null }, { w1: { fundsLoading: true } })).toEqual([{ id: 'w1', name: 'Family', forecast: r.forecast, schedule: null, fundsLoading: true }])
  })
})

describe('affordBuffer remembered with the report view', () => {
  const now = NOW
  it('defaults to one month, round-trips none and reads anything else as the default', () => {
    expect(DEFAULT_VIEW.affordBuffer).toBe('month')
    expect(serializeReportView(DEFAULT_VIEW)).toBe(DEFAULT_VIEW.period)
    const none = { ...DEFAULT_VIEW, affordBuffer: 'none' as const }
    expect(parseReportView(serializeReportView(none), now)).toEqual(none)
    expect(parseReportView(JSON.stringify({ period: '6m', affordBuffer: 'weird' }), now).affordBuffer).toBe('month')
    expect(parseReportView('12m', now).affordBuffer).toBe('month')
  })
})
