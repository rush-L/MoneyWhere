import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import type { InstallmentPlan } from '../installments/installments'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { FundView, ReservedFund } from '../reserved/reserved'
import {
  AFFORD_ESTIMATE_NOTE, AFFORD_NO_HISTORY_NOTE, AFFORD_OVERFLOW, AFFORD_SHARED_NOTE, AMOUNT_EMPTY, AMOUNT_INVALID, AMOUNT_ZERO, SHORT_GUIDANCE, VERDICT_LABEL, VERDICT_TONE,
  affordNotes, affordReservedNote, affordability, answerSentence, fitsFromSentence, parseAffordAmount, wishlistAffordAmount, type AffordAnswer, type AffordInput, type AffordResult, type WalletsBreakdown,
} from './affordability'
import { combineForecast, forecastMonths, type ForecastReport, type ForecastStatus } from './forecast'
import { fundsForecast } from './forecastFunds'
import { walletSchedule, type ScheduleInput } from './forecastSchedule'
import { buildWalletReport, combineReports, forecastInputs, type CombinedReport, type ReportInputs, type ReportMember, type ReportRow, type ReportSplit, type ReportWallet } from './report'

// Can I afford this? (spec 13.1 report 20). All amounts are made up.

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const MONTHS = forecastMonths(NOW, 3)

interface Spec {
  balance?: number
  reserved?: number
  cards?: number
  /** Per month [income, spent]; the first is what is still expected this month. */
  flow?: [number, number][]
  interest?: number[]
  loan?: number[]
  card?: number[]
  reserving?: number[]
  planned?: number[]
  months?: number
  basis?: string[]
}
/** A hand-made ForecastReport: only the fields the card reads carry meaning. */
const fc = (o: Spec = {}): ForecastReport => {
  const months = forecastMonths(NOW, (o.months ?? 3) as 3 | 6 | 12)
  const flow = months.map((_, i) => ({ income: o.flow?.[i]?.[0] ?? 0, spent: o.flow?.[i]?.[1] ?? 0 }))
  const at = (a: number[] | undefined, i: number) => a?.[i] ?? 0
  return {
    months: months.map((month, i) => ({ month, income: flow[i]?.income ?? 0, spent: flow[i]?.spent ?? 0, net: (flow[i]?.income ?? 0) - (flow[i]?.spent ?? 0), netWorth: 0 })),
    horizon: months.length as 3 | 6 | 12,
    useBudgets: false,
    basis: o.basis ?? ['2026-11-01'],
    soFar: { income: 0, spent: 0 },
    remaining: { income: flow[0]?.income ?? 0, spent: flow[0]?.spent ?? 0 },
    todayNetWorth: 0,
    omitted: [],
    historyOnly: [],
    loadingSchedules: false,
    scheduled: months.map((month, i) => ({ month, income: 0, spent: 0, interest: at(o.interest, i), payments: at(o.loan, i) + at(o.card, i), cardPayments: at(o.card, i), loanPayments: at(o.loan, i) })),
    hasScheduled: true,
    planned: [],
    plansMissing: [],
    categories: [],
    categoryTotals: [],
    funds: months.map((month, i) => ({ month, reserving: at(o.reserving, i), planned: at(o.planned, i) })),
    hasFunds: false,
    fundsMissing: [],
    todayTotalBalance: o.balance ?? 0,
    reservedNow: o.reserved ?? 0,
    cardsToPay: o.cards ?? 0,
    cardsAtMinimum: o.cards ?? 0,
    cardsInFullAtMinimum: [],
    loadingFunds: false,
    splitToday: 0,
  }
}
const ask = (f: ForecastReport, amount: number, o: Partial<AffordInput> = {}): AffordAnswer & { breakdown: WalletsBreakdown } => {
  const r: AffordResult = affordability(f, { amount, monthIndex: 0, buffer: 'none', ...o })
  if (r.kind !== 'answer' || r.breakdown.kind !== 'wallets') throw new Error('error')
  return { ...r, breakdown: r.breakdown }
}

describe('free money', () => {
  it('spendable now - cards to pay + this month\'s still expected, then each later month', () => {
    const f = fc({ balance: 100000, reserved: 20000, cards: 10000, flow: [[5000, 15000], [30000, 20000], [30000, 25000]] })
    const a = ask(f, 1)
    expect(a.free).toEqual([100000 - 20000 - 10000 + 5000 - 15000, 60000 + 10000, 70000 + 5000])
    expect(a.breakdown).toEqual({ kind: 'wallets', cardsMode: 'full', spendableNow: 80000, totalBalance: 100000, reserved: 20000, cardsToPay: 10000, income: 5000, spending: 15000, // summed only up to the lowest point's month
       loanPayments: 0, cardPayments: 0, reserving: 0, free: 60000 })
    expect(a.lowestIndex).toBe(0) // the lowest point is this month
  })
  it('reserved money is never free, and reserved/planned fund lines: scheduled reserving is subtracted, planned fund spending is not', () => {
    const f = fc({ balance: 50000, reserved: 30000, reserving: [1000, 2000, 3000], planned: [9000, 9000, 9000] })
    const a = ask(f, 1)
    expect(a.free).toEqual([50000 - 30000 - 1000, 19000 - 2000, 17000 - 3000])
    expect(a.breakdown.reserving).toBe(1000 + 2000 + 3000)
    expect(a.lowestIndex).toBe(2)
  })
  it('loan payments and card installments are subtracted, and loan interest is not counted twice', () => {
    // Expected spending 15000 includes 2000 of loan interest that is paid inside the 6000 loan payment.
    const f = fc({ balance: 100000, flow: [[0, 15000]], interest: [2000], loan: [6000], card: [3000] })
    const a = ask(f, 1)
    expect(a.free[0]).toBe(100000 - (15000 - 2000) - 6000 - 3000)
    expect(a.breakdown).toMatchObject({ spending: 13000, loanPayments: 6000, cardPayments: 3000 })
  })
  it('a zero or negative balance gives negative free money and the purchase never fits', () => {
    expect(ask(fc({ balance: 0 }), 100)).toMatchObject({ verdict: 'short', left: -100 })
    const neg = ask(fc({ balance: -5000, flow: [[1000, 0]] }), 100)
    expect(neg.free[0]).toBe(-4000)
    expect(neg).toMatchObject({ verdict: 'short', left: -4100 })
  })
  it('works without history: balances and scheduled items only', () => {
    const a = ask(fc({ balance: 10000, basis: [] }), 4000)
    expect(a).toMatchObject({ verdict: 'fits', noHistory: true, left: 6000 })
    expect(affordNotes(a)).toContain(AFFORD_NO_HISTORY_NOTE)
  })
})

describe('answers and the buffer', () => {
  // free = 50000 in every month; next month's expected spending (the One month of spending buffer) = 10000.
  const f = fc({ balance: 50000, flow: [[0, 0], [10000, 10000], [10000, 10000]] })
  it('None: left 0 fits, left -1 is short', () => {
    expect(ask(f, 50000)).toMatchObject({ verdict: 'fits', left: 0, buffer: 0 })
    expect(ask(f, 50001)).toMatchObject({ verdict: 'short', left: -1 })
  })
  it('One month of spending: left == buffer fits, below it is tight, 0 is tight, -1 is short', () => {
    const month = (amount: number) => ask(f, amount, { buffer: 'month' })
    expect(month(40000)).toMatchObject({ verdict: 'fits', left: 10000, buffer: 10000, bufferChoice: 'month' })
    expect(month(40001)).toMatchObject({ verdict: 'tight', left: 9999 })
    expect(month(50000)).toMatchObject({ verdict: 'tight', left: 0 })
    expect(month(50001)).toMatchObject({ verdict: 'short', left: -1 })
  })
  it('the buffer is 0 when the horizon has no next month', () => {
    const one = { ...f, months: f.months.slice(0, 1) }
    expect(ask(one, 50000, { buffer: 'month' })).toMatchObject({ verdict: 'fits', buffer: 0 })
  })
  it('an empty horizon is an error, not a number', () => {
    expect(affordability({ ...f, months: [] }, { amount: 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
  })
})

describe('future months', () => {
  // This month +20000, next month a dip of -30000, the month after +50000: free = [20000, -10000, 40000] from a zero balance.
  const f = fc({ flow: [[20000, 0], [0, 30000], [50000, 0]] })
  it('a purchase now that fits today is caught by a later dip, named as the lowest point', () => {
    const a = ask(f, 5000)
    expect(a).toMatchObject({ verdict: 'short', lowestIndex: 1, lowestMonth: MONTHS[1], left: -15000 })
    expect(answerSentence(a)).toContain(`The lowest point is January 2027.`)
  })
  it('a later month ignores earlier dips and counts the purchase from that month on', () => {
    expect(ask(f, 5000, { monthIndex: 2 })).toMatchObject({ verdict: 'fits', lowestIndex: 2, left: 35000 })
    const dipFirst = fc({ flow: [[0, 30000], [50000, 0], [0, 0]] })
    const a = ask(dipFirst, 5000, { monthIndex: 1 }) // free = [-30000, 20000, 20000]: month 0 is ignored
    expect(a).toMatchObject({ verdict: 'fits', lowestIndex: 1, left: 15000 })
  })
  it('the lowest point is the earliest on ties', () => {
    expect(ask(fc({ balance: 10000 }), 1).lowestIndex).toBe(0)
  })
  it('fitsFrom is the first later month from which it fits to the end; null when never', () => {
    const g = fc({ flow: [[10000, 0], [0, 8000], [48000, 0]] }) // free = [10000, 2000, 50000]
    expect(ask(g, 9000)).toMatchObject({ verdict: 'short', fitsFrom: 2, fitsFromMonth: MONTHS[2] })
    expect(ask(g, 60000)).toMatchObject({ verdict: 'short', fitsFrom: null, fitsFromMonth: null })
    expect(ask(g, 1)).toMatchObject({ verdict: 'fits', fitsFrom: null }) // only when it doesn't fit
  })
  it('fitsFrom uses the buffer', () => {
    const g = fc({ flow: [[0, 0], [20000, 20000], [10000, 0], [0, 0]], months: 6 }) // free = [0, 0, 10000, 10000, 10000, 10000]; buffer 20000
    const a = ask(g, 1, { buffer: 'month' })
    expect(a.verdict).toBe('short')
    expect(a.fitsFrom).toBeNull() // 10000 - 1 < 20000 in every month
    const h = fc({ flow: [[0, 0], [30000, 10000], [0, 0]], months: 3 }) // free = [0, 20000, 20000]; buffer 10000
    expect(ask(h, 1, { buffer: 'month' })).toMatchObject({ verdict: 'short', fitsFrom: 1 })
  })
  it('a 12-month horizon looks to the last month and names the horizon length', () => {
    const f12 = fc({ months: 12, flow: Array.from({ length: 12 }, (_, i) => (i === 11 ? [100000, 0] : [0, 0]) as [number, number]) })
    const a = ask(f12, 50000)
    expect(a).toMatchObject({ verdict: 'short', fitsFrom: 11, horizonMonths: 12 })
    expect(a.free).toHaveLength(12)
    expect(fitsFromSentence(ask(f12, 500000))).toBe('Not within the next 12 months at this pace.')
    expect(ask(f12, 1, { monthIndex: 11 })).toMatchObject({ verdict: 'fits', lowestIndex: 11 })
  })
  it('an out-of-range month index is clamped into the horizon', () => {
    expect(ask(f, 1, { monthIndex: 99 }).monthIndex).toBe(2)
    expect(ask(f, 1, { monthIndex: -3 }).monthIndex).toBe(0)
  })
})

describe('sentences', () => {
  const f = fc({ balance: 50000, flow: [[0, 0], [10000, 10000], [10000, 10000]] })
  it('Fits, Tight and Doesn\'t fit yet read exactly as the spec words them', () => {
    expect(answerSentence(ask(f, 40000, { buffer: 'month' }))).toBe('Fits: about ₱100.00 left after upcoming commitments.')
    expect(answerSentence(ask(f, 45000, { buffer: 'month' }))).toBe('It fits, but leaves about ₱50.00, less than one month of spending (₱100.00).')
    expect(answerSentence(ask(f, 51000))).toBe("Doesn't fit yet: about ₱10.00 short.")
    expect(VERDICT_LABEL).toEqual({ fits: 'Fits', tight: 'Tight', short: "Doesn't fit yet" })
    expect(VERDICT_TONE).toEqual({ fits: 'good', tight: 'caution', short: 'info' })
    expect(SHORT_GUIDANCE).toMatch(/^Waiting, saving up with a wishlist item or a reserved fund, or a smaller amount can help\. Paying by card doesn't change this/)
  })
  it('the fitsFrom sentence names the month, or says not within the horizon, and is absent for Fits', () => {
    const g = fc({ flow: [[10000, 0], [0, 8000], [48000, 0]] })
    expect(fitsFromSentence(ask(g, 9000))).toBe('It would fit in February 2027.')
    expect(fitsFromSentence(ask(g, 60000))).toBe('Not within the next 3 months at this pace.')
    expect(fitsFromSentence(ask(g, 1))).toBeNull()
  })
})

describe('amount parsing', () => {
  it('empty, invalid and not above zero give a message and no answer', () => {
    expect(parseAffordAmount('')).toEqual({ ok: false, message: AMOUNT_EMPTY })
    expect(parseAffordAmount('   ')).toEqual({ ok: false, message: AMOUNT_EMPTY })
    expect(parseAffordAmount('abc')).toEqual({ ok: false, message: AMOUNT_INVALID })
    expect(parseAffordAmount('1.234')).toEqual({ ok: false, message: AMOUNT_INVALID })
    expect(parseAffordAmount('1,500')).toEqual({ ok: false, message: AMOUNT_INVALID })
    expect(parseAffordAmount('0')).toEqual({ ok: false, message: AMOUNT_ZERO })
    expect(parseAffordAmount('0.00')).toEqual({ ok: false, message: AMOUNT_ZERO })
    expect(parseAffordAmount('-5')).toEqual({ ok: false, message: AMOUNT_ZERO })
  })
  it('reads whole and decimal amounts as integer minor units, and an unsafe one is an overflow message', () => {
    expect(parseAffordAmount('1500')).toEqual({ ok: true, amount: 150000 })
    expect(parseAffordAmount(' 1500.5 ')).toEqual({ ok: true, amount: 150050 })
    expect(parseAffordAmount('99999999999999999999')).toEqual({ ok: false, message: AFFORD_OVERFLOW })
  })
  it('a wishlist item\'s amount is its target minus what is reserved, never below zero', () => {
    expect(wishlistAffordAmount(100000, 30000)).toBe(70000)
    expect(wishlistAffordAmount(100000, 100000)).toBe(0)
    expect(wishlistAffordAmount(100000, 250000)).toBe(0)
    expect(wishlistAffordAmount(100000, 0)).toBe(100000)
    expect(affordReservedNote(30000)).toBe("₱300.00 already reserved in its fund isn't counted again.")
  })
})

describe('overflow', () => {
  it('an amount or a sum outside the safe range is an error, never a wrong number', () => {
    expect(affordability(fc({ balance: 10 }), { amount: Number.MAX_SAFE_INTEGER + 2, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(affordability(fc({ balance: Number.MAX_SAFE_INTEGER, flow: [[5, 0]] }), { amount: 1, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(affordability(fc({ balance: -Number.MAX_SAFE_INTEGER }), { amount: 5, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
    expect(affordability(fc({ balance: 0 }), { amount: 1.5, monthIndex: 0, buffer: 'none' })).toEqual({ kind: 'error' })
  })
})

describe('notes', () => {
  it('always the estimate and shared-wallet notes; the rest name what applies', () => {
    const f = { ...fc({ balance: 1000 }), omitted: ['Trip'], historyOnly: ['Family'], fundsMissing: ['Home'], loadingFunds: true }
    const notes = affordNotes(ask(f, 1))
    expect(notes[0]).toBe(AFFORD_ESTIMATE_NOTE)
    expect(notes[1]).toBe(AFFORD_SHARED_NOTE)
    expect(notes.join('\n')).toContain('Trip')
    expect(notes.join('\n')).toMatch(/history only for Family/)
    expect(notes).toContain("Reserved money in Home isn't known on this device yet, so the money left may be lower.")
    expect(affordNotes(ask(fc({ balance: 1 }), 1))).toEqual([AFFORD_ESTIMATE_NOTE, AFFORD_SHARED_NOTE])
  })
})

// ---- the real forecast: cards, loans, funds, wallets ------------------------------------------------------------------------

const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Trip', currency: 'PHP' }
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const ACCOUNTS = [
  { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 },
  { id: 'card', name: 'Card', type: 'credit_card', openingBalanceMinor: 0 },
  { id: 'loan', name: 'Loan', type: 'loan', openingBalanceMinor: -90000 },
]
const exp = (id: string, amount_minor: number, date: string, o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'A', note: null, recurring_rule_id: null, interest_for_transaction_id: null, ...o,
})
const inc = (id: string, amount_minor: number, date: string): ReportRow => exp(id, amount_minor, date, { type: 'income', category_id: 'pay' })
// 30000 income and 10000 food a month in Sep, Oct and Nov; 30000 spent on the card on 1 Dec.
const ROWS: ReportRow[] = [
  inc('i1', 30000, '2026-09-10'), inc('i2', 30000, '2026-10-10'), inc('i3', 30000, '2026-11-10'),
  exp('f1', 10000, '2026-09-15'), exp('f2', 10000, '2026-10-15'), exp('f3', 10000, '2026-11-15'), exp('c1', 30000, '2026-12-01', { account_id: 'card' }),
]
const plan = (id: string, account_id: string, o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id, wallet_id: 'w1', account_id, pay_from_account_id: 'cash', principal_minor: 60000, fee_minor: 0, payment_count: 6, first_payment_date: '2026-12-20', note: null,
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'A', annual_rate_bp: 0, interest_category_id: null, ...o,
})
const snap = (o: Partial<ScheduleInput> = {}): ScheduleInput => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], items: [], incomePlans: [], ...o })
const wallet = (w: ReportWallet, rows: ReportRow[], extra: Partial<ReportInputs> = {}) => {
  const data: ReportInputs = { transactions: rows, categories: cats, budgets: [], accounts: ACCOUNTS, members: [], splits: [], settlements: [], confirmed: [], ...extra }
  return buildWalletReport(w, projectReportRows(data, [], w.id), cats, [], [], data.accounts, data.members, projectReportSplits(data, [], w.id), 'A', data.settlements, NOW)
}
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const real = (snapshot: Partial<ScheduleInput>, status: ForecastStatus = {}) =>
  ok(combineReports([wallet(W1, ROWS)], 'A', NOW, { w1: walletSchedule(snap(snapshot), MONTHS) }, { w1: status })).forecast
const fund = (id: string): ReservedFund => ({
  id, wallet_id: 'w1', account_id: 'cash', name: id, target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null,
  created_by: 'A', created_at: '2026-01-01T00:00:00Z', schedule_amount_minor: 2000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-10', schedule_end_date: null,
})
const view = (reserved: number): FundView => ({ fund: fund('a'), reserved, overspent: 0, spent: 0, progress: null, entries: [], expenses: [] })

describe('with the real forecast', () => {
  it('cash minus cards plus the schedules, month by month', () => {
    // Cash 100000 + 90000 - 30000 = 160000; this month still expected: usual 30000 income and 10000 spending (nothing recorded in Dec on cash). Card owes 30000.
    const f = real({})
    const a = ask(f, 1)
    expect(a.breakdown).toMatchObject({ totalBalance: 160000, cardsToPay: 30000, spendableNow: 160000 })
    // Usual spending this month is 10000 average minus the 0 unscheduled so far; the card purchase was Food too, so So far already has 30000.
    expect(a.free[0]).toBe(160000 - 30000 + f.remaining.income - f.remaining.spent)
  })
  it('a card plan lowers the card balance to pay and is counted in the month it is due instead', () => {
    const noPlan = ask(real({}), 1)
    const withPlan = ask(real({ plans: [plan('p1', 'card', { principal_minor: 20000, payment_count: 2 })] }), 1)
    expect(withPlan.breakdown.cardsToPay).toBe(10000) // 30000 owed - 20000 left on the plan
    expect(withPlan.breakdown.cardPayments).toBe(10000) // due 20 Dec; 20 Jan is after the lowest point (this month)
    expect(withPlan.free.slice(1)).toEqual(noPlan.free.slice(1)) // from January on the card is paid in full either way
    expect(withPlan.free[0]).toBe(noPlan.free[0]! + 20000 - 10000) // 20000 less owed, 10000 paid on 20 Dec
  })
  it('a loan\'s payments are subtracted; its balance is not', () => {
    const noLoan = ask(real({}), 1)
    const loan = ask(real({ plans: [plan('p2', 'loan', { principal_minor: 12000, payment_count: 12 })] }), 1)
    expect(loan.free.map((v, i) => noLoan.free[i]! - v)).toEqual([1000, 2000, 3000]) // 1000 a month
    expect(loan.breakdown.cardsToPay).toBe(30000)
  })
  it('loan interest is inside the payment: it is taken out of the spending, not subtracted twice', () => {
    const rate = plan('p3', 'loan', { principal_minor: 120000, payment_count: 12, annual_rate_bp: 1200, interest_category_id: 'food' })
    const f = real({ plans: [rate] })
    const a = ask(f, 1)
    const interest = f.scheduled[0]!.interest
    expect(interest).toBeGreaterThan(0)
    expect(a.breakdown.spending).toBe(f.remaining.spent - interest)
    expect(a.breakdown.loanPayments).toBe(f.scheduled[0]!.loanPayments)
  })
  it('a wallet forecast from history only owes its cards in full', () => {
    const f = ok(combineReports([wallet(W1, ROWS)], 'A', NOW, {}, {})).forecast
    const a = ask(f, 1)
    expect(a.breakdown.cardsToPay).toBe(30000)
    expect(a.historyOnly).toEqual(['Family'])
  })
  it('reserved money is not free, and scheduled reserving is subtracted each month', () => {
    const funds = fundsForecast([view(7000)], [], MONTHS, '2026-12-05')
    const without = ask(real({}), 1)
    const a = ask(real({}, { funds }), 1)
    expect(a.breakdown).toMatchObject({ reserved: 7000, spendableNow: 160000 - 7000 })
    expect(a.free.map((v, i) => without.free[i]! - v)).toEqual([7000 + 2000, 7000 + 4000, 7000 + 6000])
  })
  it('several wallets are summed and one wallet can be checked alone', () => {
    const w2Rows: ReportRow[] = [inc('j1', 50000, '2026-10-10'), exp('k1', 20000, '2026-10-12')]
    const r1 = wallet(W1, ROWS)
    const r2 = wallet(W2, w2Rows, { accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 5000 }] })
    const schedules = { w1: walletSchedule(snap(), MONTHS), w2: walletSchedule(snap(), MONTHS) }
    const both = combineForecast(forecastInputs([r1, r2], schedules, {}), NOW)
    const one1 = combineForecast(forecastInputs([r1], schedules, {}), NOW)
    const one2 = combineForecast(forecastInputs([r2], schedules, {}), NOW)
    expect(both.todayTotalBalance).toBe(one1.todayTotalBalance + one2.todayTotalBalance)
    expect(one2.todayTotalBalance).toBe(5000 + 50000 - 20000)
    expect(both.cardsToPay).toBe(one1.cardsToPay + one2.cardsToPay)
    const a = ask(both, 1)
    expect(a.free[0]).toBe(ask(one1, 1).free[0]! + ask(one2, 1).free[0]!)
    expect(a.free[2]).toBe(ask(one1, 1).free[2]! + ask(one2, 1).free[2]!)
  })
  it('a shared wallet counts in full: members and splits change nothing', () => {
    const people: ReportMember[] = [
      { userId: 'A', displayName: 'Ana', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' },
      { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' },
    ]
    const split: ReportSplit = { id: 'f3', type: 'expense', method: 'exact', shares: [{ user_id: 'A', amount_minor: 4000 }, { user_id: 'B', amount_minor: 6000 }] }
    const plain = combineForecast(forecastInputs([wallet(W1, ROWS)], { w1: walletSchedule(snap(), MONTHS) }, {}), NOW)
    const shared = combineForecast(forecastInputs([wallet(W1, ROWS, { members: people, splits: [split] })], { w1: walletSchedule(snap(), MONTHS) }, {}), NOW)
    expect(ask(shared, 1)).toEqual(ask(plain, 1))
  })
})
