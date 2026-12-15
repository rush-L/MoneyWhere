import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import type { CardView } from '../cards/cards'
import { cardMinimumsLeft } from '../cards/cards'
import type { InstallmentPlan } from '../installments/installments'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { RecurringRule } from '../recurring/recurring'
import {
  AFFORD_ACCOUNT_NOTE, AFFORD_ACCOUNT_SHARE_NOTE, AFFORD_ESTIMATE_NOTE, AFFORD_MINIMUM_NOTE, AFFORD_SHARED_NOTE, AFFORD_SHARE_NOTE,
  accountAffordability, accountOfScope, accountScope, affordNotes, affordStart, affordability, affordabilityMine, dashboardAffordPrefill, affordEntrySelection, noShareMessage,
  type AccountAffordInput, type AffordAnswer, type AffordInput, type AffordResult,
} from './affordability'
import { combineForecast, forecastMonths, type ForecastReport } from './forecast'
import type { MyForecast } from './forecastShare'
import { accountSchedule, ruleOccurrences, walletSchedule, type ScheduleInput } from './forecastSchedule'
import { buildWalletReport, combineReports, type ReportInputs, type ReportMember, type ReportRow, type ReportSettlement, type ReportSplit, type ReportWallet } from './report'

// Affordability follow-ups (spec 13.1 report 20: One account, Card minimum payments, My share, From the Dashboard). All amounts are made up; today is 5 Dec 2026.

const NOW = new Date(2026, 11, 5)
const MONTHS = forecastMonths(NOW, 3) // Dec 2026, Jan 2027, Feb 2027
const [DEC, JAN, FEB] = MONTHS as [string, string, string]

// ---- one account: the schedule -------------------------------------------------------------------------------------

const rule = (id: string, o: Partial<RecurringRule> = {}): RecurringRule => ({
  id, wallet_id: 'w1', type: 'expense', amount_minor: 1000, account_id: 'cash', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: null,
  frequency: 'monthly', interval_count: 1, start_date: '2026-01-15', end_date: null, paused_at: null, created_by: 'A', income_plan_id: null, ...o,
})
const plan = (id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id: 'card', pay_from_account_id: 'cash', principal_minor: 30000, fee_minor: 0, payment_count: 3, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', ...o,
})
const queued = (id: string, payload: Record<string, unknown>): OutboxItem =>
  ({ seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null, payload: { type: 'expense', account_id: 'cash', amount_minor: 1, date: '2026-12-01', ...payload } }) as unknown as OutboxItem
const input = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })
const acct = (o: Partial<ScheduleInput>, id = 'cash') => accountSchedule(input(o), id, MONTHS)!

describe('accountSchedule', () => {
  it('counts income, expense and transfer rules by the account they touch, not other accounts', () => {
    const rules = [
      rule('i1', { type: 'income', amount_minor: 5000, account_id: 'cash', category_id: null }),
      rule('i2', { type: 'income', amount_minor: 7000, account_id: 'bank', category_id: null }),
      rule('e1', { amount_minor: 1000, account_id: 'cash' }),
      rule('e2', { amount_minor: 3000, account_id: 'bank' }),
      rule('t1', { type: 'transfer', amount_minor: 400, account_id: 'cash', destination_account_id: 'bank', category_id: null }),
      rule('t2', { type: 'transfer', amount_minor: 90, account_id: 'bank', destination_account_id: 'cash', category_id: null }),
    ]
    const cash = acct({ rules })
    expect(cash.map((m) => [m.month, m.income, m.spending, m.transfersOut, m.transfersIn, m.payments])).toEqual([
      [DEC, 5000, 1000, 400, 90, 0], [JAN, 5000, 1000, 400, 90, 0], [FEB, 5000, 1000, 400, 90, 0],
    ])
    const bank = acct({ rules }, 'bank')
    expect(bank[0]).toMatchObject({ income: 7000, spending: 3000, transfersOut: 90, transfersIn: 400 })
  })
  it('a paused rule, a handled occurrence and a skipped one add nothing in the month they are handled', () => {
    const rules = [rule('p', { paused_at: '2026-11-01T00:00:00Z' }), rule('a'), rule('b'), rule('c'), rule('d', { amount_minor: 10 })]
    const s = acct({
      rules,
      links: [{ recurring_rule_id: 'a', occurrence_date: '2026-12-15' }],
      skips: [{ rule_id: 'b', occurrence_date: '2026-12-15' }],
      items: [queued('q', { recurring_rule_id: 'c', occurrence_date: '2026-12-15' })],
    })
    expect(s.map((m) => m.spending)).toEqual([10, 3010, 3010]) // January: a, b, c and d are all unhandled again
  })
  it("payments count by the plan's pay-from account; a plan without one is not counted; handled payments are left out", () => {
    const plans = [plan('p1', { pay_from_account_id: 'cash' }), plan('p2', { pay_from_account_id: 'bank', principal_minor: 6000, payment_count: 3 }), plan('p3', { pay_from_account_id: null, principal_minor: 9000 })]
    expect(acct({ plans }).map((m) => m.payments)).toEqual([10000, 10000, 10000]) // p1: 10,000 on the 20th of each month (p3 has no pay-from account)
    expect(acct({ plans }, 'bank').map((m) => m.payments)).toEqual([2000, 2000, 2000])
    const handled = acct({ plans, planLinks: [{ installment_plan_id: 'p1', installment_number: 1 }] })
    expect(handled.map((m) => m.payments)).toEqual([0, 10000, 10000])
    const queuedPay = acct({ plans, items: [queued('q', { installment_plan_id: 'p1', installment_number: 2 })] })
    expect(queuedPay.map((m) => m.payments)).toEqual([10000, 0, 10000])
  })
  it('an ended plan adds nothing', () => {
    expect(acct({ plans: [plan('p1', { ended_at: '2026-12-01T00:00:00Z' })] }).map((m) => m.payments)).toEqual([0, 0, 0])
  })
  it('is null when the installment plans are not known, and ruleOccurrences keeps skipping transfers by default', () => {
    expect(accountSchedule({ rules: [], skips: [], links: [], items: [] }, 'cash', MONTHS)).toBeNull()
    const r = input({ rules: [rule('t', { type: 'transfer', category_id: null, destination_account_id: 'bank' })] })
    expect(ruleOccurrences(r, DEC)).toEqual([])
    expect(ruleOccurrences(r, DEC, { transfers: true })).toHaveLength(1)
    expect(walletSchedule(r, MONTHS)!.months.map((m) => m.spent)).toEqual([0, 0, 0]) // the wallet schedule still ignores transfers
  })
})

// ---- one account: the answer ---------------------------------------------------------------------------------------

const flow = (o: Partial<AccountAffordInput['flows'][number]> = {}) => ({ income: 0, transfersIn: 0, spending: 0, transfersOut: 0, payments: 0, reserving: 0, ...o })
const account = (o: Partial<AccountAffordInput> = {}): AccountAffordInput => ({
  accountName: 'Cash', walletName: 'Family', months: MONTHS, balance: 100000, earmarked: 20000,
  flows: [flow({ income: 5000, spending: 15000 }), flow({ transfersIn: 10000, spending: 20000, transfersOut: 5000, payments: 10000, reserving: 2000 }), flow()],
  historyOnly: false, fundsMissing: false, loadingFunds: false, ...o,
})
const acctAsk = (o: Partial<AccountAffordInput>, amount: number, i: Partial<AffordInput> = {}): AffordAnswer => {
  const r = accountAffordability(account(o), { amount, monthIndex: 0, buffer: 'none', ...i })
  if (r.kind !== 'answer') throw new Error(r.kind)
  return r
}

describe('accountAffordability', () => {
  it("free money = balance - earmarked, then each month's scheduled money in minus out", () => {
    const a = acctAsk({}, 1)
    expect(a.mode).toBe('account')
    expect(a.free).toEqual([80000 + 5000 - 15000, 70000 + 10000 - 20000 - 5000 - 10000 - 2000, 43000])
    expect(a.lowestIndex).toBe(1)
    expect(a.lowestMonth).toBe(JAN)
    expect(a.breakdown).toEqual({
      kind: 'account', accountName: 'Cash', walletName: 'Family', balance: 100000, earmarked: 20000, spendableNow: 80000,
      income: 5000, transfersIn: 10000, spending: 35000, transfersOut: 5000, payments: 10000, reserving: 2000, free: 43000,
    })
  })
  it('the reserved money earmarked on the account is never free', () => {
    expect(acctAsk({ earmarked: 0, flows: [] }, 1).free[0]).toBe(100000)
    expect(acctAsk({ earmarked: 100000, flows: [] }, 1).free[0]).toBe(0)
  })
  it("the buffer is next month's scheduled money out (spending, transfers out, payments, reserving)", () => {
    expect(acctAsk({}, 1, { buffer: 'month' }).buffer).toBe(20000 + 5000 + 10000 + 2000)
    expect(acctAsk({}, 1, { buffer: 'none' }).buffer).toBe(0)
    expect(acctAsk({ months: [DEC], flows: [flow()] }, 1, { buffer: 'month' }).buffer).toBe(0) // no month 1
  })
  it("Fits / Tight / Doesn't fit yet at the boundaries (lowest point 43,000, buffer 37,000)", () => {
    const v = (amount: number) => acctAsk({}, amount, { buffer: 'month' })
    expect([v(6000).verdict, v(6000).left]).toEqual(['fits', 37000]) // left = buffer
    expect([v(6001).verdict, v(6001).left]).toEqual(['tight', 36999])
    expect([v(43000).verdict, v(43000).left]).toEqual(['tight', 0])
    expect([v(43001).verdict, v(43001).left]).toEqual(['short', -1])
    expect(v(50000).fitsFrom).toBeNull() // never within the horizon
    expect(acctAsk({}, 40000, { buffer: 'none' }).verdict).toBe('fits')
  })
  it('a purchase now that a later month cannot carry, and the first month it would fit', () => {
    const a = acctAsk({ flows: [flow(), flow({ spending: 60000 }), flow({ income: 70000 })] }, 50000, { buffer: 'none' })
    expect(a.free).toEqual([80000, 20000, 90000])
    expect(a.verdict).toBe('short')
    expect(a.fitsFrom).toBe(2)
    expect(a.fitsFromMonth).toBe(FEB)
  })
  it('history only: the balance and the earmarks count, and it is flagged', () => {
    const a = acctAsk({ historyOnly: true, flows: [] }, 1000)
    expect(a.free).toEqual([80000, 80000, 80000])
    expect(a.accountHistoryOnly).toBe(true)
    expect(affordNotes(a)).toContain("No scheduled items are saved on this device for Family, so only the account's balance and reserved money are counted.")
  })
  it('notes: estimate, the account note, funds missing / loading, and My share does not apply', () => {
    const a = acctAsk({ fundsMissing: true, loadingFunds: true }, 1000)
    expect(affordNotes(a)).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_ACCOUNT_NOTE, "Reserved money in Family isn't known on this device yet, so the money left may be lower.", 'Reserved funds are still loading, so the money left may be lower.'])
    expect(affordNotes(acctAsk({}, 1000), true)).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_ACCOUNT_NOTE, AFFORD_ACCOUNT_SHARE_NOTE])
    expect(AFFORD_ACCOUNT_NOTE).toBe("For one account only what is scheduled to or from it counts. The wallet's usual income and spending and its card balances aren't split by account.")
    expect(AFFORD_ACCOUNT_SHARE_NOTE).toBe("My share doesn't apply to one account: it is checked in full.")
  })
  it('an overflow is an error, never a wrong number', () => {
    expect(accountAffordability(account({ balance: Number.MAX_SAFE_INTEGER, earmarked: 0, flows: [flow({ income: 5 })] }), { amount: 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(accountAffordability(account(), { amount: Number.MAX_SAFE_INTEGER + 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(accountAffordability(account({ months: [], flows: [] }), { amount: 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
  })
  it('scope encoding', () => {
    expect(accountOfScope(accountScope('abc'))).toBe('abc')
    expect(accountOfScope('all')).toBeNull()
    expect(accountOfScope('w1')).toBeNull()
  })
})

// ---- a hand-made forecast, for cards and My share -----------------------------------------------------------------

interface Spec { balance?: number; reserved?: number; cards?: number; cardsMin?: number; named?: string[]; flow?: [number, number][]; reserving?: number[]; basis?: string[] }
const fc = (o: Spec = {}): ForecastReport => {
  const flows = MONTHS.map((_, i) => ({ income: o.flow?.[i]?.[0] ?? 0, spent: o.flow?.[i]?.[1] ?? 0 }))
  return {
    months: MONTHS.map((month, i) => ({ month, income: flows[i]!.income, spent: flows[i]!.spent, net: flows[i]!.income - flows[i]!.spent, netWorth: 0 })),
    horizon: 3, useBudgets: false, basis: o.basis ?? ['2026-11-01'], soFar: { income: 0, spent: 0 }, remaining: { income: flows[0]!.income, spent: flows[0]!.spent },
    todayNetWorth: 0, omitted: [], historyOnly: [], loadingSchedules: false,
    scheduled: MONTHS.map((month) => ({ month, income: 0, spent: 0, interest: 0, payments: 0, cardPayments: 0, loanPayments: 0 })),
    hasScheduled: true, planned: [], plansMissing: [], categories: [], categoryTotals: [],
    funds: MONTHS.map((month, i) => ({ month, reserving: o.reserving?.[i] ?? 0, planned: 0 })), hasFunds: false, fundsMissing: [],
    todayTotalBalance: o.balance ?? 0, reservedNow: o.reserved ?? 0, cardsToPay: o.cards ?? 0, cardsAtMinimum: o.cardsMin ?? o.cards ?? 0, cardsInFullAtMinimum: o.named ?? [], loadingFunds: false, splitToday: 0,
  }
}
const ok = (r: AffordResult): AffordAnswer => { if (r.kind !== 'answer') throw new Error(r.kind); return r }
const ask = (f: ForecastReport, amount: number, i: Partial<AffordInput> = {}) => ok(affordability(f, { amount, monthIndex: 0, buffer: 'none', ...i }))

// ---- card minimum payments -----------------------------------------------------------------------------------------

describe('Card minimum payments', () => {
  const view = (id: string, latest: { minimum: number | null; paid: number } | null, okView = true): CardView =>
    (okView
      ? { ok: true, account: { id, name: id, type: 'credit_card', openingBalanceMinor: 0 }, terms: {}, statements: [], latest, interest: {}, handled: new Set(), skipped: new Set() }
      : { ok: false, account: { id, name: id, type: 'credit_card', openingBalanceMinor: 0 }, terms: {}, error: "Can't compute" }) as unknown as CardView
  it('cardMinimumsLeft: minimum - paid, never below zero; no minimum, no statement or an error view is left out', () => {
    const m = cardMinimumsLeft([
      view('a', { minimum: 5000, paid: 1500 }), view('b', { minimum: 5000, paid: 9000 }), view('c', { minimum: null, paid: 100 }), view('d', null), view('e', { minimum: 100, paid: 0 }, false), view('f', { minimum: 0, paid: 0 }),
    ])
    expect([...m]).toEqual([['a', 3500], ['b', 0], ['f', 0]])
  })

  const cats: Category[] = [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }, { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' }]
  const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
  const ACCOUNTS = [
    { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 },
    { id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 },
    { id: 'card3', name: 'Amex', type: 'credit_card', openingBalanceMinor: 0 },
    { id: 'card2', name: 'Store', type: 'credit_card', openingBalanceMinor: 5000 }, // in credit
  ]
  const row = (id: string, amount_minor: number, o: Partial<ReportRow> = {}): ReportRow => ({
    id, type: 'expense', amount_minor, category_id: 'food', date: '2026-12-01', account_id: 'card', destination_account_id: null, paid_by_user_id: 'A', note: null, recurring_rule_id: null, interest_for_transaction_id: null, ...o,
  })
  // Visa owes 30,000 (20,000 of it is left on a card plan: 10,000 to pay), Amex owes 20,000, Store is in credit.
  const rows = [row('c1', 30000), row('c2', 20000, { account_id: 'card3' })]
  const report = () => {
    const data: ReportInputs = { transactions: rows, categories: cats, budgets: [], accounts: ACCOUNTS, members: [], splits: [], settlements: [], confirmed: [] }
    return buildWalletReport(W1, projectReportRows(data, [], 'w1'), cats, [], [], data.accounts, data.members, projectReportSplits(data, [], 'w1'), 'A', data.settlements, NOW)
  }
  const forecast = (cardMinimums?: ReadonlyMap<string, number> | null, withPlan = true): ForecastReport => {
    const sched = withPlan ? walletSchedule(input({ plans: [plan('p1', { account_id: 'card', principal_minor: 20000, payment_count: 2 })] }), MONTHS) : walletSchedule(input(), MONTHS)
    const r = report()
    return combineForecast([{ id: 'w1', name: 'Family', forecast: r.forecast, schedule: sched, cardMinimums }], NOW)
  }
  it('the report names the cards and lists the asset accounts', () => {
    const f = report().forecast!
    expect(f.cards).toEqual([{ id: 'card', name: 'Visa', owed: 30000 }, { id: 'card3', name: 'Amex', owed: 20000 }, { id: 'card2', name: 'Store', owed: 0 }])
    expect(f.assets).toEqual([{ id: 'cash', name: 'Cash', balance: 100000 }])
  })
  it('a card at its minimum counts min(in full, minimum left); an unknown one counts in full and is named', () => {
    const f = forecast(new Map([['card', 4000]]))
    expect(f.cardsToPay).toBe(10000 + 20000) // Visa 30,000 - 20,000 left on the plan; Amex in full
    expect(f.cardsAtMinimum).toBe(4000 + 20000)
    expect(f.cardsInFullAtMinimum).toEqual(['Amex']) // no minimum known; Store owes nothing so it is not named
  })
  it('never above the in-full amount, also when the plan deduction leaves less than the minimum', () => {
    const f = forecast(new Map([['card', 25000], ['card3', 2500]]))
    expect(f.cardsAtMinimum).toBe(10000 + 2500) // Visa: min(10,000, 25,000)
    expect(f.cardsAtMinimum).toBeLessThanOrEqual(f.cardsToPay)
    expect(f.cardsInFullAtMinimum).toEqual([])
  })
  it('without any minimum data every card counts in full; a zero minimum counts zero', () => {
    for (const m of [undefined, null, new Map<string, number>()]) {
      const f = forecast(m)
      expect(f.cardsAtMinimum).toBe(f.cardsToPay)
      expect(f.cardsInFullAtMinimum).toEqual(['Visa', 'Amex'])
    }
    expect(forecast(new Map([['card', 0], ['card3', 0]])).cardsAtMinimum).toBe(0)
  })
  it('without a card plan the cards owe in full and the minimums still apply', () => {
    const f = forecast(new Map([['card', 4000]]), false)
    expect(f.cardsToPay).toBe(50000)
    expect(f.cardsAtMinimum).toBe(4000 + 20000)
  })

  const f2 = fc({ balance: 100000, cards: 30000, cardsMin: 12000, named: ['Visa', 'Amex'], flow: [[5000, 15000], [30000, 20000], [30000, 25000]] })
  it('affordability with cards at the minimum has more free money than in full, and says so', () => {
    const full = ask(f2, 1000)
    const min = ask(f2, 1000, { cards: 'minimum' })
    expect(full.free).toEqual([100000 - 30000 + 5000 - 15000, 60000 + 10000, 70000 + 5000])
    expect(min.free).toEqual(full.free.map((v) => v + 18000))
    expect(min.left).toBe(full.left + 18000)
    expect(full.breakdown).toMatchObject({ kind: 'wallets', cardsMode: 'full', cardsToPay: 30000 })
    expect(min.breakdown).toMatchObject({ kind: 'wallets', cardsMode: 'minimum', cardsToPay: 12000 })
    expect(full.cardsInFull).toEqual([])
    expect(min.cardsInFull).toEqual(['Visa', 'Amex'])
    expect(affordNotes(full)).not.toContain(AFFORD_MINIMUM_NOTE)
    expect(affordNotes(min)).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_SHARED_NOTE, AFFORD_MINIMUM_NOTE, 'Counted in full (no minimum payment known): Visa, Amex.'])
  })
  it('no "counted in full" note when every card has a minimum', () => {
    const a = ask(fc({ balance: 100000, cards: 30000, cardsMin: 12000 }), 1, { cards: 'minimum' })
    expect(affordNotes(a)).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_SHARED_NOTE, AFFORD_MINIMUM_NOTE])
    expect(AFFORD_MINIMUM_NOTE).toBe("Paying only the minimum leaves the rest of the card balance owed and interest will follow. Later statements' minimums aren't counted.")
  })
  it('overflow with cards at the minimum is an error', () => {
    expect(affordability(fc({ balance: Number.MAX_SAFE_INTEGER, cards: 10, cardsMin: -5 }), { amount: 1, monthIndex: 0, buffer: 'none', cards: 'minimum' })).toEqual({ kind: 'error' })
  })
})

// ---- My share ------------------------------------------------------------------------------------------------------

/** A hand-made My share forecast (spec 13.1 report 18): the user's own figures, with the split balance today inside the start. */
const my = (f: ForecastReport, splitToday: number, o: Partial<MyForecast> = {}): MyForecast => ({ forecast: { ...f, splitToday }, omitted: [], equal: [], needsUpdate: [], templateUnknown: [], included: 1, none: false, ...o })
const mine = (m: MyForecast, amount: number, i: Partial<AffordInput> = {}) => affordabilityMine(m, { amount, monthIndex: 0, buffer: 'none', ...i })
// The user's own forecast: 50,000 of Total Balance (their equal share), owed 3,000 in split wallets, 4,000 spending expected next month.
const mineFc = () => fc({ balance: 50000, flow: [[0, 0], [4000, 4000], [0, 0]] })

describe('affordabilityMine (My share)', () => {
  it("the formula over the user's own forecast, starting with the split balance today", () => {
    const a = ok(mine(my(mineFc(), 3000), 40000))
    expect(a.mode).toBe('share')
    expect(a.free).toEqual([53000, 53000, 53000])
    expect(a.left).toBe(13000)
    expect(a.verdict).toBe('fits')
    expect(a.breakdown).toMatchObject({ kind: 'wallets', cardsMode: 'full', spendableNow: 50000, totalBalance: 50000, reserved: 0, free: 53000, share: { split: 3000 } })
    expect(a.shareLeftovers).toEqual([])
    const owes = ok(mine(my(mineFc(), -4000), 40000))
    expect(owes.free[0]).toBe(46000)
    expect(owes.breakdown).toMatchObject({ share: { split: -4000 } })
  })
  it("the buffer is the user's Expected spending of next month", () => {
    const m = my(mineFc(), 3000)
    const a = ok(mine(m, 50000, { buffer: 'month' }))
    expect(a.buffer).toBe(4000)
    expect(a.verdict).toBe('tight') // left 3,000 < 4,000
    expect(ok(mine(m, 50000, { buffer: 'none' })).verdict).toBe('fits')
    expect(ok(mine(m, 49000, { buffer: 'month' })).verdict).toBe('fits') // left 4,000 = buffer
  })
  it('the same computation as whole wallets plus the split balance', () => {
    const f = fc({ balance: 100000, cards: 20000, reserving: [0, 500, 0], flow: [[1000, 300], [8000, 8000], [0, 0]] })
    const whole = ok(affordability(f, { amount: 1, monthIndex: 0, buffer: 'none' }))
    const share = ok(mine(my(f, 2500), 1))
    expect(share.free).toEqual(whole.free.map((v) => v + 2500))
  })
  it("a wallet left out of My share is named; the forecast's own left-out wallets are named too", () => {
    const f = { ...mineFc(), omitted: ['Ghost'] }
    const a = ok(mine(my(f, 0, { omitted: ['Old', 'Bare'] }), 1))
    expect(a.shareOmitted).toEqual(['Old', 'Bare'])
    expect(a.omitted).toEqual(['Ghost'])
    expect(affordNotes(a)).toContain('My share leaves out Old, Bare: its saved data has no member list or split balances. Connect to the internet to refresh it.')
    expect(affordNotes(a).slice(0, 2)).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_SHARE_NOTE])
    expect(affordNotes(a)).toContain('Left out: Ghost (no Net Worth data to forecast from).')
    expect(AFFORD_SHARE_NOTE).toBe("My share: your share of each wallet's money and of its Forecast, plus what you're owed and minus what you owe in split wallets, as in My share of Net Worth and the Forecast.")
    expect(AFFORD_SHARED_NOTE).toBe("In Whole wallets, shared wallets count in full (the whole wallet's money and commitments).")
  })
  it('no wallet to include is noShare, with the exact message', () => {
    expect(mine(my(mineFc(), 0, { none: true, included: 0, omitted: ['Old', 'Bare'] }), 1)).toEqual({ kind: 'noShare', omitted: ['Old', 'Bare'] })
    expect(mine(my(mineFc(), 0, { included: 0 }), 1)).toEqual({ kind: 'noShare', omitted: [] })
    expect(noShareMessage(['Old', 'Bare'])).toBe("My share can't be worked out: Old, Bare have no member list or split balances saved on this device. Connect to the internet to refresh it, or switch to Whole wallets.")
    expect(noShareMessage(['Old'])).toBe("My share can't be worked out: Old has no member list or split balances saved on this device. Connect to the internet to refresh it, or switch to Whole wallets.")
  })
  it('cards at the minimum work', () => {
    const f = fc({ balance: 50000, cards: 10000, cardsMin: 2000, named: ['Visa'] })
    const a = ok(mine(my(f, 0), 1, { cards: 'minimum' }))
    expect(a.free[0]).toBe(48000)
    expect(a.cardsInFull).toEqual(['Visa'])
    expect(a.breakdown).toMatchObject({ cardsMode: 'minimum', cardsToPay: 2000 })
  })
  it('the lowest point of a later month decides the answer', () => {
    const f = fc({ balance: 50000, flow: [[0, 0], [0, 30000], [0, 0]] })
    const a = ok(mine(my(f, 0), 20000))
    expect(a.free).toEqual([50000, 20000, 20000])
    expect(a.lowestIndex).toBe(1)
    expect(a.lowestMonth).toBe(JAN)
    expect(a.left).toBe(0)
    expect(a.verdict).toBe('fits') // no buffer: left 0 is enough
  })
  it('overflow is an error', () => {
    expect(mine(my(fc({ balance: Number.MAX_SAFE_INTEGER }), 5), 1)).toEqual({ kind: 'error' })
    expect(mine(my(mineFc(), 0), Number.MAX_SAFE_INTEGER + 1)).toEqual({ kind: 'error' })
  })
  it('whole wallets are unchanged: a whole forecast has no split balance', () => {
    expect(ok(affordability(mineFc(), { amount: 1, monthIndex: 0, buffer: 'none' })).free).toEqual([50000, 50000, 50000])
  })
})

// ---- the split balance today ---------------------------------------------------------------------------------------

describe('WalletReport.splitToday', () => {
  const W: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
  const people: ReportMember[] = [
    { userId: 'A', displayName: 'Alice', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' },
    { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' },
  ]
  const cats: Category[] = [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }]
  const accounts = [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 0 }]
  const tx = (id: string, amount_minor: number, date: string): ReportRow => ({ id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'A', note: null, recurring_rule_id: null, interest_for_transaction_id: null })
  const split: ReportSplit = { id: 'e1', type: 'expense', method: 'exact', shares: [{ user_id: 'A', amount_minor: 1000 }, { user_id: 'B', amount_minor: 2000 }] }
  const settle: ReportSettlement = { payer_user_id: 'B', receiver_user_id: 'A', amount_minor: 500, date: '2026-12-02' }
  const build = (user: string | undefined, splits?: ReportSplit[], settlements?: ReportSettlement[], months = ['2026-11-01']) => {
    const data: ReportInputs = { transactions: [tx('e1', 3000, '2026-11-20')], categories: cats, budgets: [], accounts, members: people, ...(splits ? { splits } : {}), ...(settlements ? { settlements } : {}), confirmed: [] }
    return buildWalletReport(W, projectReportRows(data, [], 'w1'), cats, [], months, accounts, people, projectReportSplits(data, [], 'w1'), user, data.settlements, NOW)
  }
  it("is the user's net today, settlements included (positive = is owed)", () => {
    expect(build('A', [split], [settle]).splitToday).toBe(1500) // owed 2,000, B paid 500 back
    expect(build('B', [split], [settle]).splitToday).toBe(-1500)
    expect(build('A', [split], []).splitToday).toBe(2000)
  })
  it("agrees with the current month of splitNet, which counts everything, while an earlier month stops at its end", () => {
    const r = build('A', [split], [settle], ['2026-11-01', '2026-12-01'])
    expect(r.splitToday).toBe(r.splitNet?.[1])
    expect(r.splitNet?.[0]).toBe(2000) // end of November: the settlement is later
  })
  it('is null when the settlements or the splits are not saved, or without a user', () => {
    expect(build('A', [split], undefined).splitToday).toBeNull()
    expect(build('A', undefined, []).splitToday).toBeNull()
    expect(build(undefined, [split], []).splitToday).toBeNull()
  })
  it("feeds My share with the wallet's member count", () => {
    const r = build('B', [split], [settle])
    expect(r.memberCount).toBe(2)
    expect(combineReports([r], 'B', NOW).kind).toBe('ok')
  })
})

// ---- the Dashboard entry -------------------------------------------------------------------------------------------

describe('Dashboard entry', () => {
  it('dashboardAffordPrefill: no amount, no name, nothing reserved', () => {
    expect(dashboardAffordPrefill('w1')).toEqual({ source: 'dashboard', amountMinor: null, walletId: 'w1', name: null, reservedMinor: 0 })
  })
  it('affordStart: the wallet when selected, otherwise all with the reason', () => {
    const ids = ['w1', 'w2']
    expect(affordStart({ walletId: 'w2', source: 'wishlist' }, ids)).toEqual({ scope: 'w2', scopeNote: null })
    expect(affordStart({ walletId: null, source: 'wishlist' }, ids)).toEqual({ scope: 'all', scopeNote: 'This item is private, so all the selected wallets are checked.' })
    expect(affordStart({ walletId: 'w9', source: 'wishlist' }, ids)).toEqual({ scope: 'all', scopeNote: "This item's wallet isn't selected in Reports, so all the selected wallets are checked." })
    expect(affordStart({ walletId: 'w1', source: 'dashboard' }, ids)).toEqual({ scope: 'w1', scopeNote: null })
    expect(affordStart({ walletId: 'w9', source: 'dashboard' }, ids)).toEqual({ scope: 'all', scopeNote: "This wallet isn't selected in Reports, so all the selected wallets are checked." })
  })
  it('affordEntrySelection: fills an empty selection with the entry wallet (Dashboard or Wishlist)', () => {
    const all = ['w1', 'w2']
    expect(affordEntrySelection({ walletId: 'w2', source: 'dashboard' }, [], all)).toEqual(['w2'])
    expect(affordEntrySelection({ walletId: 'w2', source: 'dashboard' }, ['w1'], all)).toBeNull() // never replaces a selection
    expect(affordEntrySelection({ walletId: 'w9', source: 'dashboard' }, [], all)).toBeNull() // not listed any more
    expect(affordEntrySelection({ walletId: 'w2', source: 'wishlist' }, [], all)).toEqual(['w2'])
    expect(affordEntrySelection({ walletId: 'w2', source: 'wishlist' }, ['w1'], all)).toBeNull()
    expect(affordEntrySelection({ walletId: null, source: 'wishlist' }, [], all)).toBeNull() // private item
    expect(affordEntrySelection({ walletId: null, source: 'dashboard' }, [], all)).toBeNull()
  })
})

describe('affordability keeps its whole-wallet answer', () => {
  it('overflow stays an error and the mode is wallets', () => {
    expect(affordability(fc({ balance: Number.MAX_SAFE_INTEGER, flow: [[10, 0]] }), { amount: 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(ask(fc({ balance: 5 }), 1).mode).toBe('wallets')
  })
})
