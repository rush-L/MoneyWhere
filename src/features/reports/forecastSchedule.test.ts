import { describe, expect, it } from 'vitest'
import type { IncomePlan, PlanLine } from '../incomePlans/incomePlans'
import { planAmortization, type InstallmentPlan } from '../installments/installments'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { RecurringRule } from '../recurring/recurring'
import { forecastMonths } from './forecast'
import { duePayments, loanInterest, plannedFromSchedule, ruleOccurrences, walletSchedule, type ScheduleInput } from './forecastSchedule'

// The scheduled items of the Forecast (spec 13.1 report 18). All amounts are made up; today is 5 Dec 2026.
const NOW = new Date(2026, 11, 5)
const MONTHS = forecastMonths(NOW) // Dec 2026, Jan 2027, Feb 2027
const DEC = '2026-12-01'
const JAN = '2027-01-01'
const FEB = '2027-02-01'

const rule = (id: string, o: Partial<RecurringRule> = {}): RecurringRule => ({
  id, wallet_id: 'w1', type: 'expense', amount_minor: 1000, account_id: 'cash', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: null,
  frequency: 'monthly', interval_count: 1, start_date: '2026-01-15', end_date: null, paused_at: null, created_by: 'A', income_plan_id: null, ...o,
})
const plan = (id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id: 'card', pay_from_account_id: 'cash', principal_minor: 30000, fee_minor: 0, payment_count: 3, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', ...o,
})
const loan = (id: string, o: Partial<InstallmentPlan> = {}) => plan(id, { principal_minor: 120000, annual_rate_bp: 1200, interest_category_id: 'int', ...o })
const queued = (id: string, payload: Record<string, unknown>, o: Partial<OutboxItem> = {}): OutboxItem =>
  ({ seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null, payload: { type: 'expense', account_id: 'cash', amount_minor: 1, date: '2026-12-01', ...payload }, ...o }) as unknown as OutboxItem
const input = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })
const sched = (o: Partial<ScheduleInput> = {}) => walletSchedule(input(o), MONTHS)!
const line = (o: Partial<PlanLine>): PlanLine => ({ dest_kind: 'category', category_id: null, fund_id: null, other_label: null, pct_bp: null, fixed_minor: null, ...o })
const incomePlan = (id: string, lines: PlanLine[]): IncomePlan => ({ id, wallet_id: 'w1', name: 'Salary', created_by: 'A', created_at: '2026-01-01T00:00:00Z', lines })

describe('Forecast schedule: recurring income and spending', () => {
  it('adds each unhandled income / expense occurrence at the rule amount in its month; transfers never', () => {
    const s = sched({ rules: [rule('r1', { amount_minor: 1000 }), rule('r2', { type: 'income', amount_minor: 5000, category_id: null }), rule('rt', { type: 'transfer', amount_minor: 9999, destination_account_id: 'card', category_id: null })] })
    expect(s.months.map((m) => [m.month, m.income, m.spent])).toEqual([[DEC, 5000, 1000], [JAN, 5000, 1000], [FEB, 5000, 1000]])
  })
  it('paused rules and ended rules add nothing; an end date stops later months', () => {
    const s = sched({ rules: [rule('p', { paused_at: '2026-11-01T00:00:00Z' }), rule('e', { end_date: '2026-11-30' }), rule('mid', { amount_minor: 700, end_date: '2027-01-10' })] })
    expect(s.months.map((m) => m.spent)).toEqual([700, 0, 0]) // mid: 15 Dec only (15 Jan is after its end date)
  })
  it('an occurrence linked on the server, skipped, or queued in any state is handled', () => {
    const rules = [rule('a'), rule('b'), rule('c'), rule('d'), rule('e')]
    const s = sched({
      rules,
      links: [{ recurring_rule_id: 'a', occurrence_date: '2026-12-15' }],
      skips: [{ rule_id: 'b', occurrence_date: '2026-12-15' }],
      items: [queued('q1', { recurring_rule_id: 'c', occurrence_date: '2026-12-15' }), queued('q2', { recurring_rule_id: 'd', occurrence_date: '2026-12-15' }, { status: 'BLOCKED' })],
    })
    expect(s.months[0]?.spent).toBe(1000) // only rule e is still unhandled in December
    expect(s.months[1]?.spent).toBe(5000) // January: all five
  })
  it('this month counts every date including ones before today; earlier unhandled items are not added', () => {
    const o = ruleOccurrences(input({ rules: [rule('r', { start_date: '2026-11-02' })] }), DEC)
    expect(o.map((x) => x.date)).toEqual(['2026-12-02']) // 2 Dec is before today (5 Dec) and still counts
    const s = sched({ rules: [rule('r', { start_date: '2026-11-02' })] })
    expect(s.months).toHaveLength(3) // the unhandled 2 Nov occurrence is nowhere in the three months
    expect(s.months.map((m) => m.spent)).toEqual([1000, 1000, 1000])
  })
  it('month boundaries: a rule on the 31st falls on the last day of shorter months and never twice in one', () => {
    const r = rule('r', { start_date: '2026-10-31' })
    expect(ruleOccurrences(input({ rules: [r] }), DEC).map((x) => x.date)).toEqual(['2026-12-31'])
    expect(ruleOccurrences(input({ rules: [r] }), JAN).map((x) => x.date)).toEqual(['2027-01-31'])
    expect(ruleOccurrences(input({ rules: [r] }), FEB).map((x) => x.date)).toEqual(['2027-02-28'])
    // a weekly rule can fall in a month several times
    expect(ruleOccurrences(input({ rules: [rule('w', { frequency: 'weekly', start_date: '2026-12-01' })] }), DEC)).toHaveLength(5)
  })
})

describe('Forecast schedule: loan interest and payments', () => {
  it('a loan with a rate adds each unrecorded payment\'s scheduled interest; payments are summed separately', () => {
    const p = loan('l1')
    const rows = planAmortization(p)!
    const s = sched({ plans: [p] })
    expect(s.months.map((m) => m.interest)).toEqual(rows.map((r) => r.interest))
    expect(s.months[0]?.interest).toBe(1200) // 1% a month on 1,200.00
    expect(s.months.map((m) => m.payments)).toEqual(rows.map((r) => r.payment))
  })
  it('interest only for payments not on the server; a queued payment keeps its interest but is not shown as a payment', () => {
    const p = loan('l1')
    const rows = planAmortization(p)!
    const onServer = sched({ plans: [p], planLinks: [{ installment_plan_id: 'l1', installment_number: 1 }] })
    expect(onServer.months[0]).toMatchObject({ interest: 0, payments: 0 })
    expect(onServer.months[1]?.interest).toBe(rows[1]?.interest)
    const waiting = sched({ plans: [p], items: [queued('q', { installment_plan_id: 'l1', installment_number: 1 })] })
    expect(waiting.months[0]).toMatchObject({ interest: rows[0]?.interest, payments: 0 })
    expect(loanInterest([p], [], DEC)).toBe(rows[0]?.interest)
  })
  it('a card plan has payments and no interest; payments are not handled when queued in any state', () => {
    const p = plan('c1') // 3 x 100.00 on 20 Dec, 20 Jan, 20 Feb
    expect(sched({ plans: [p] }).months.map((m) => [m.interest, m.payments])).toEqual([[0, 10000], [0, 10000], [0, 10000]])
    const s = sched({ plans: [p], items: [queued('q', { installment_plan_id: 'c1', installment_number: 2 }, { status: 'CONFLICT' })] })
    expect(s.months.map((m) => m.payments)).toEqual([10000, 0, 10000])
    expect(duePayments([p], new Set(), DEC)).toBe(10000)
  })
  it('an ended plan and a completed plan add nothing; a plan paid in an earlier month only keeps its later payments', () => {
    const ended = loan('x', { ended_at: '2026-11-20T00:00:00Z' })
    const done = plan('d')
    const links = [1, 2, 3].map((n) => ({ installment_plan_id: 'd', installment_number: n }))
    const s = sched({ plans: [ended, done], planLinks: links })
    expect(s.months.every((m) => m.interest === 0 && m.payments === 0)).toBe(true)
    const early = sched({ plans: [plan('e', { first_payment_date: '2026-10-20' })] }) // payments 20 Oct, 20 Nov, 20 Dec: only December is in the forecast
    expect(early.months.map((m) => m.payments)).toEqual([10000, 0, 0])
  })
  it('an extra payment lowers the later payments and interest, as the recalculated schedule says', () => {
    const extras = [{ id: 'x1', transaction_id: 't1', after_payment: 1, amount_minor: 40000, created_at: '2026-12-21T00:00:00Z', created_by: 'A' }]
    const p = loan('l1', { extras })
    const plain = planAmortization(loan('l1'))!
    const rows = planAmortization(p)!
    expect(rows[1]!.payment).toBeLessThan(plain[1]!.payment)
    const s = sched({ plans: [p], planLinks: [{ installment_plan_id: 'l1', installment_number: 1 }] })
    expect(s.months.map((m) => m.payments)).toEqual([0, rows[1]!.payment, rows[2]!.payment])
    expect(s.months.map((m) => m.interest)).toEqual([0, rows[1]!.interest, rows[2]!.interest])
    expect(rows[1]!.interest).toBeLessThan(plain[1]!.interest)
  })
  it('a paid-off loan adds no payment and no interest after the payoff', () => {
    const balance = planAmortization(loan('l1'))![0]!.balance
    const extras = [{ id: 'x1', transaction_id: 't1', after_payment: 1, amount_minor: balance, created_at: '2026-12-21T00:00:00Z', created_by: 'A' }]
    const p = loan('l1', { extras })
    const s = sched({ plans: [p], planLinks: [{ installment_plan_id: 'l1', installment_number: 1 }] })
    expect(s.months.map((m) => [m.interest, m.payments])).toEqual([[0, 0], [0, 0], [0, 0]])
    expect(loanInterest([p], [{ installment_plan_id: 'l1', installment_number: 1 }], JAN)).toBe(0)
    expect(duePayments([p], new Set(['l1|1']), JAN)).toBe(0)
  })
  it('a snapshot without plans or payment links is unknown (null), never an empty schedule', () => {
    expect(walletSchedule({ rules: [], skips: [], links: [], items: [] }, MONTHS)).toBeNull()
    expect(walletSchedule({ rules: [], skips: [], links: [], plans: [], items: [] }, MONTHS)).toBeNull()
  })
})

describe('Forecast schedule: planned from scheduled income', () => {
  const salary = rule('inc', { type: 'income', amount_minor: 100000, category_id: null, income_plan_id: 'pl1' })
  const plans = [incomePlan('pl1', [line({ category_id: 'save', pct_bp: 5000 }), line({ dest_kind: 'fund', fund_id: 'trip', fixed_minor: 20000 }), line({ dest_kind: 'other', other_label: 'Gift', pct_bp: 1000 })])]

  it('divides each unhandled occurrence by destination at its amount; the rest is Not planned; totals add up over the months', () => {
    const p = sched({ rules: [salary], incomePlans: plans }).planned!
    expect(p.occurrences).toBe(3)
    expect(p.lines.map((l) => [l.line.category_id ?? l.line.fund_id ?? l.line.other_label, l.amount])).toEqual([['save', 150000], ['trip', 60000], ['Gift', 30000]])
    expect(p.notPlanned).toBe(3 * 20000) // 100000 - 50000 - 20000 - 10000 each month
  })
  it('handled occurrences are not planned; a plan larger than the amount is not applied (the whole amount is Not planned)', () => {
    const p = sched({ rules: [salary], incomePlans: plans, links: [{ recurring_rule_id: 'inc', occurrence_date: '2026-12-15' }] }).planned!
    expect(p.occurrences).toBe(2)
    expect(p.lines[0]?.amount).toBe(100000)
    const over = plannedFromSchedule(input({ rules: [salary] }), [incomePlan('pl1', [line({ category_id: 'save', fixed_minor: 100001 })])], MONTHS)
    expect(over.lines).toEqual([])
    expect(over.notPlanned).toBe(300000)
  })
  it('a rule without a plan, with an unknown plan id or without the field (old snapshot) is not listed; unknown plans give null', () => {
    const old = { ...salary } as Partial<RecurringRule>
    delete old.income_plan_id
    const r = sched({ rules: [rule('x', { type: 'income', income_plan_id: null }), rule('y', { type: 'income', income_plan_id: 'gone' }), old as RecurringRule], incomePlans: plans }).planned!
    expect(r).toMatchObject({ lines: [], notPlanned: 0, occurrences: 0 })
    expect(sched({ rules: [salary], incomePlans: null }).planned).toBeNull()
    expect(sched({ rules: [salary], incomePlans: null }).months[0]?.income).toBe(100000) // the figures do not depend on the plans
  })
  it('a deleted category or fund keeps its own line; expense rules and paused rules are never planned', () => {
    const p = [incomePlan('pl1', [line({ category_id: null, pct_bp: 5000 }), line({ dest_kind: 'fund', fund_id: null, pct_bp: 5000 })])]
    const r = sched({ rules: [salary, rule('e', { income_plan_id: 'pl1' }), rule('z', { type: 'income', income_plan_id: 'pl1', paused_at: '2026-11-01T00:00:00Z' })], incomePlans: p }).planned!
    expect(r.lines.map((l) => [l.line.dest_kind, l.amount])).toEqual([['category', 150000], ['fund', 150000]])
    expect(r.notPlanned).toBe(0)
  })
})
