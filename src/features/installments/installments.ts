/**
 * Installments and loan schedules (spec section 9.5). Pure: no React, no Supabase, no IndexedDB.
 * Payments are computed here from the plan row and are never stored. A plan only DESCRIBES monthly payments into a Credit
 * Card or Loan account; a person confirms each one, which records a normal transfer carrying the plan link.
 */
import { addDays, assertMinor, classifyOccurrences, EXTRA_TOO_LARGE, formatMinor, isCalendarDate, loanSchedule, MAX_LOAN_PAYMENTS, occurrenceAt, occurrenceKey, dayInMonthOf, parseMinor, parseRateBp, stillOwed, tryLoanSchedule, type AmortizationRow, type InterestMethod, type LoanExtra, type Minor, type RecurringRuleRef, type SplitData } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'

export const MIN_PAYMENTS = 2
export const MAX_PAYMENTS = 60
export const MAX_MINOR = Number.MAX_SAFE_INTEGER

/** One extra payment of a loan schedule as the client keeps it (the plan is the one it hangs on). */
export interface LoanExtraRow {
  id: string
  transaction_id: string
  /** The number of payments handled when it was recorded (0..count-1). */
  after_payment: number
  amount_minor: Minor
  created_at: string
  /** null once the person's account was deleted (former member). */
  created_by: string | null
}

/** A plan as stored (snake_case like the DB). Amounts are integer minor units. */
export interface InstallmentPlan {
  id: string
  wallet_id: string
  account_id: string
  pay_from_account_id: string | null
  principal_minor: Minor
  fee_minor: Minor
  payment_count: number
  first_payment_date: string
  note: string | null
  /** Card only. null after that expense was deleted ("Purchase deleted"). */
  purchase_transaction_id: string | null
  fee_transaction_id: string | null
  /** Set (by the server) when the plan is ended early; null = active. */
  ended_at: string | null
  /** null once the creator deleted their account (Former member; only the wallet owner manages the plan). */
  created_by: string | null
  /** Loan only: yearly rate in basis points, 0 = no interest (spec 9.5). Absent in a snapshot saved before loan interest: 0. */
  annual_rate_bp?: number
  /** Required exactly when the rate is above 0: the expense category of the interest recorded at each confirmation. */
  interest_category_id?: string | null
  /** Loan only (spec 9.5, Loan follow-ups): absent (an older snapshot) = annuity. add_on needs a rate. Fixed once the plan exists. */
  interest_method?: InterestMethod
  /** The loan's extra payments. Absent in an older snapshot: none. */
  extras?: LoanExtraRow[]
}

export const PLAN_COLUMNS = 'id, wallet_id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count, first_payment_date, note, purchase_transaction_id, fee_transaction_id, ended_at, created_by, annual_rate_bp, interest_category_id, interest_method'
export const EXTRA_COLUMNS = 'id, plan_id, transaction_id, after_payment, amount_minor, created_at, created_by'

/** The (plan, payment number) pair a server transaction is linked to. */
export interface PaymentLink {
  installment_plan_id: string
  installment_number: number
}

/** Saved with the recurring snapshot. Both are absent in a snapshot saved before installments existed. */
export interface InstallmentSnapshot {
  plans: InstallmentPlan[]
  planLinks: PaymentLink[]
}

export const LOAN_INTEREST_LABEL = 'Loan interest'
export const NEEDS_CONNECTION = 'Creating and changing installment plans needs an internet connection. Confirming a payment still works offline.'
export const ALREADY_PAID = 'This payment was already recorded.'

// ---------------------------------------------------------------------------------------------------------
// Amounts and schedule
// ---------------------------------------------------------------------------------------------------------
export const planTotal = (p: Pick<InstallmentPlan, 'principal_minor' | 'fee_minor'>): Minor => assertMinor(p.principal_minor + p.fee_minor)

/**
 * Each payment is total / n rounded down to a whole minor unit; the last one takes the rest, so the payments add up to the
 * total exactly (spec 9.5). Integer math only; the total must be a safe integer.
 */
export function paymentAmounts(total: Minor, n: number): Minor[] {
  assertMinor(total)
  if (!Number.isInteger(n) || n < MIN_PAYMENTS || n > MAX_PAYMENTS) throw new RangeError(`Payments must be ${MIN_PAYMENTS} to ${MAX_PAYMENTS}`)
  if (total < 1) throw new RangeError('The total must be greater than zero')
  const each = Math.floor(total / n)
  const out = Array.from({ length: n - 1 }, () => each)
  out.push(assertMinor(total - (n - 1) * each))
  return out
}

/** The monthly schedule as the recurring domain sees it: from the first payment date, ending with the last payment. */
const scheduleOf = (firstDate: string, count: number) => ({ frequency: 'monthly' as const, interval: 1, startDate: firstDate, endDate: occurrenceAt({ frequency: 'monthly', interval: 1, startDate: firstDate, endDate: null }, count - 1) })

/** Payment dates 1..N (index 0 = payment 1), with the day 29-31 rule of section 9.3, always computed from the first date. */
export function paymentDates(firstDate: string, count: number): string[] {
  const s = scheduleOf(firstDate, count)
  return Array.from({ length: count }, (_, k) => occurrenceAt(s, k))
}

/** The plan's rate (0 = none; a snapshot saved before loan interest has no field). */
export const planRate = (p: Pick<InstallmentPlan, 'annual_rate_bp'>) => p.annual_rate_bp ?? 0
/** The plan's interest method (a snapshot saved before the field existed: annuity). */
export const planMethod = (p: Pick<InstallmentPlan, 'interest_method'>): InterestMethod => p.interest_method ?? 'annuity'

/** The extras in the order the schedule applies them: by position, then as recorded, then by id (the same order as the database). */
export function sortedExtras(p: Pick<InstallmentPlan, 'extras'>): LoanExtraRow[] {
  const time = (x: string) => Date.parse(x) || 0
  return [...(p.extras ?? [])].sort((a, b) => a.after_payment - b.after_payment || time(a.created_at) - time(b.created_at) || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

type ScheduleFields = Pick<InstallmentPlan, 'principal_minor' | 'fee_minor' | 'payment_count' | 'annual_rate_bp' | 'interest_method' | 'extras'>

const loanInput = (p: ScheduleFields, extras: readonly LoanExtra[]) => ({ principal: p.principal_minor, rateBp: planRate(p), count: p.payment_count, method: planMethod(p), extras })
const toExtras = (rows: readonly LoanExtraRow[]): LoanExtra[] => rows.map((x) => ({ after: x.after_payment, amount: x.amount_minor }))

/** Plans that use the loan schedule: a rate, extra payments, or more payments than a card allows (only a loan can). Others split the total equally. */
const usesLoanSchedule = (p: ScheduleFields) => planRate(p) > 0 || (p.extras?.length ?? 0) > 0 || p.payment_count > MAX_PAYMENTS

export interface PlanSchedule {
  amounts: Minor[]
  /** Interest, principal part and balance of each payment: only for a plan with a rate. */
  rows: AmortizationRow[] | null
  /** Rows that are ₱0 because an extra payment paid the loan off (never due, never listed as due). */
  paidOffRows: boolean[]
}

const cache = new WeakMap<object, { sig: string; value: PlanSchedule }>()

/** Equal parts, rest on the last: the fallback when a snapshot cannot be computed, so a page never crashes on it. */
function plainAmounts(total: Minor, n: number): Minor[] {
  const each = Math.floor(total / n)
  return [...Array.from({ length: n - 1 }, () => each), total - (n - 1) * each]
}

/**
 * THE schedule of a plan, used everywhere (plan view, progress, due lists, notifications, Accounts, forecast, confirm prefill): a loan
 * with a rate or extra payments through loanSchedule (the recalculated schedule), anything else the equal split of the total. If the
 * snapshot cannot be computed it falls back to the plain split without interest rows instead of throwing.
 */
export function planSchedule(p: ScheduleFields): PlanSchedule {
  const sig = `${p.principal_minor}|${p.fee_minor}|${p.payment_count}|${planRate(p)}|${planMethod(p)}|${(p.extras ?? []).map((x) => `${x.id}:${x.after_payment}:${x.amount_minor}:${x.created_at}`).join(',')}`
  const hit = cache.get(p)
  if (hit && hit.sig === sig) return hit.value
  let value: PlanSchedule
  try {
    if (usesLoanSchedule(p)) {
      const extras = sortedExtras(p)
      const rows = loanSchedule(loanInput(p, toExtras(extras))).rows
      value = { amounts: rows.map((r) => r.payment), rows: planRate(p) > 0 ? rows : null, paidOffRows: rows.map((r) => extras.length > 0 && r.payment === 0) }
    } else {
      const amounts = paymentAmounts(planTotal(p), p.payment_count)
      value = { amounts, rows: null, paidOffRows: amounts.map(() => false) }
    }
  } catch {
    const amounts = plainAmounts(p.principal_minor + p.fee_minor, p.payment_count)
    value = { amounts, rows: null, paidOffRows: amounts.map(() => false) }
  }
  cache.set(p, { sig, value })
  return value
}

/** A loan with a rate: its rows (payment, interest, principal part, balance after). null for a plan without interest. */
export const planAmortization = (p: ScheduleFields): AmortizationRow[] | null => planSchedule(p).rows

/** The same figures for a plan. A plan with a rate or extra payments pays its recalculated amounts (spec 9.5). */
export const planAmounts = (p: ScheduleFields): Minor[] => planSchedule(p).amounts
export const planDates = (p: Pick<InstallmentPlan, 'first_payment_date' | 'payment_count'>) => paymentDates(p.first_payment_date, p.payment_count)

/** The first payment date a new plan starts with: the card's next due date after the purchase when it has a due day, else one month after. */
export function defaultFirstPayment(purchaseDate: string, dueDay: number | null | undefined): string {
  if (!isCalendarDate(purchaseDate)) return purchaseDate
  const oneMonth = occurrenceAt({ frequency: 'monthly', interval: 1, startDate: purchaseDate, endDate: null }, 1)
  if (!dueDay) return oneMonth
  const sameMonth = dayInMonthOf(purchaseDate, dueDay)
  if (sameMonth > purchaseDate) return sameMonth
  return dayInMonthOf(occurrenceAt({ frequency: 'monthly', interval: 1, startDate: `${purchaseDate.slice(0, 7)}-01`, endDate: null }, 1), dueDay)
}

// ---------------------------------------------------------------------------------------------------------
// Handled, due, upcoming
// ---------------------------------------------------------------------------------------------------------
export const paymentKey = (planId: string, number: number) => `${planId}|${number}`

/**
 * Handled payments (spec 9.5) as paymentKey strings: a transaction on the server or an outbox CREATE that carries the link.
 * Outbox items in EVERY status count (BLOCKED and CONFLICT included), as for recurring occurrences. Dismissing an item removes
 * it from `items`, so the payment is due again unless the server has a linked transaction.
 */
export function handledPayments(links: readonly PaymentLink[], items: readonly Pick<OutboxItem, 'op' | 'payload'>[]): Set<string> {
  const keys = new Set<string>()
  for (const l of links) keys.add(paymentKey(l.installment_plan_id, l.installment_number))
  for (const i of items) {
    const p = i.payload
    if ((i.op ?? 'CREATE') === 'CREATE' && p?.installment_plan_id && p.installment_number) keys.add(paymentKey(p.installment_plan_id, p.installment_number))
  }
  return keys
}

export type PlanState = 'active' | 'completed' | 'ended'

export interface PlanProgress {
  state: PlanState
  /** Payments handled (confirmed on the server or queued here). */
  handled: number
  count: number
  /** Remaining = the sum of the scheduled amounts of the payments not yet handled. A schedule figure only: Owed comes from the account balance. */
  left: Minor
  /** The next payment not yet handled (and not paid off), whether or not the plan is ended; null when all are handled. */
  next: { number: number; date: string; amount: Minor } | null
  /** An extra payment paid the loan off: some payments are ₱0 and never due. The plan counts as completed. */
  paidOff: boolean
}

export function planProgress(p: InstallmentPlan, handled: ReadonlySet<string>): PlanProgress {
  const { amounts, paidOffRows } = planSchedule(p)
  const dates = planDates(p)
  let left = 0
  let done = 0
  let open = 0
  let next: PlanProgress['next'] = null
  amounts.forEach((amount, i) => {
    if (handled.has(paymentKey(p.id, i + 1))) {
      done += 1
      return
    }
    if (paidOffRows[i]) return
    open += 1
    left += amount
    next ??= { number: i + 1, date: dates[i]!, amount }
  })
  const completed = open === 0
  return { state: completed ? 'completed' : p.ended_at !== null ? 'ended' : 'active', handled: done, count: p.payment_count, left: assertMinor(left), next, paidOff: paidOffRows.some(Boolean) }
}

/** One payment that is due or upcoming. `overdue` is a due payment whose date is before today. */
export interface PaymentRef {
  planId: string
  number: number
  date: string
  amount: Minor
  overdue: boolean
}

export interface PaymentLists {
  /** Oldest first, capped per plan (spec 9.3). */
  due: PaymentRef[]
  /** Soonest first. */
  upcoming: PaymentRef[]
  /** Due payments older than the per-plan cap, counted but never dropped. */
  earlierTotal: number
}

/**
 * Due and upcoming payments, by the same rules as recurring occurrences (handled / due / upcoming within 7 days, at most 12
 * due per plan) with one difference: there is no skip. An ended plan produces nothing (its unhandled payments are no longer
 * due) and neither does a completed one.
 */
export function classifyPayments(plans: readonly InstallmentPlan[], handled: ReadonlySet<string>, today: string): PaymentLists {
  const byDate = new Map<string, { plan: InstallmentPlan; number: number; amount: Minor }>()
  const handledDates = new Set<string>()
  const refs: RecurringRuleRef[] = []
  for (const p of plans) {
    const dates = planDates(p)
    const { amounts, paidOffRows } = planSchedule(p)
    dates.forEach((date, i) => {
      byDate.set(occurrenceKey(p.id, date), { plan: p, number: i + 1, amount: amounts[i]! })
      // A payment paid off early is never due or upcoming: it counts as handled.
      if (paidOffRows[i] || handled.has(paymentKey(p.id, i + 1))) handledDates.add(occurrenceKey(p.id, date))
    })
    refs.push({ id: p.id, ...scheduleOf(p.first_payment_date, p.payment_count), paused: p.ended_at !== null })
  }
  const lists = classifyOccurrences(refs, handledDates, today)
  const toRef = (o: { ruleId: string; date: string; overdue: boolean }): PaymentRef | null => {
    const hit = byDate.get(occurrenceKey(o.ruleId, o.date))
    return hit ? { planId: o.ruleId, number: hit.number, date: o.date, amount: hit.amount, overdue: o.overdue } : null
  }
  const keep = (r: PaymentRef | null): r is PaymentRef => r !== null
  return { due: lists.due.map(toRef).filter(keep), upcoming: lists.upcoming.map(toRef).filter(keep), earlierTotal: lists.earlierTotal }
}

/** "₱X left" for each credit account that has an ACTIVE plan (not completed, not ended), summed over its plans. */
export function installmentsLeftByAccount(plans: readonly InstallmentPlan[], handled: ReadonlySet<string>): Map<string, Minor> {
  const out = new Map<string, Minor>()
  for (const p of plans) {
    const g = planProgress(p, handled)
    if (g.state === 'active') out.set(p.account_id, assertMinor((out.get(p.account_id) ?? 0) + g.left))
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------
// Names and labels
// ---------------------------------------------------------------------------------------------------------
interface AccountRef {
  id: string
  name: string
  type: string
}

const accountOf = (accounts: readonly AccountRef[], id: string) => accounts.find((a) => a.id === id)

/** "Laptop", else the account name: the short name used in transaction labels. */
export const planShortName = (p: Pick<InstallmentPlan, 'note' | 'account_id'>, accounts: readonly AccountRef[]) => p.note?.trim() || accountOf(accounts, p.account_id)?.name || 'Installment plan'

/** "Visa: Laptop" (the Upcoming & due card, notifications, lists). Without a note: "Visa: Installments" or "Car loan: Loan schedule". */
export function planTitle(p: Pick<InstallmentPlan, 'note' | 'account_id'>, accounts: readonly AccountRef[]): string {
  const a = accountOf(accounts, p.account_id)
  return `${a?.name ?? 'Unknown account'}: ${p.note?.trim() || (a?.type === 'loan' ? 'Loan schedule' : 'Installments')}`
}

/** "Visa: Laptop · payment 3 of 12". */
export const paymentTitle = (p: Pick<InstallmentPlan, 'note' | 'account_id' | 'payment_count'>, number: number, accounts: readonly AccountRef[]) =>
  `${planTitle(p, accounts)} · payment ${number} of ${p.payment_count}`

/** "₱3,000.00 left · 7 of 12 payments" (spec 9.5). `format` turns minor units into text. */
export const progressText = (g: PlanProgress, format: (m: Minor) => string) => (g.paidOff ? `Paid off early · ${g.handled} of ${g.count} payments` : `${format(g.left)} left · ${g.handled} of ${g.count} payments`)

/**
 * The label of a transaction row, or null when it has no installment link (spec 9.5).
 *   payment            "Payment 3/12 · Laptop"
 *   purchase or fee    "Installment · Laptop"
 *   link, plan deleted "From a deleted installment plan"
 *   interest expense   "Loan interest" (recorded by the server with a payment of a plan with a rate)
 *   extra payment      "Extra payment · Car loan" (the transfer of a recorded extra payment)
 * `plans` undefined (snapshot saved before installments, or labels not loaded) falls back to a plain label.
 */
export function installmentMarker(
  t: { id: string; installment_plan_id?: string | null; installment_number?: number | null; interest_for_transaction_id?: string | null },
  plans: readonly InstallmentPlan[] | undefined,
  accounts: readonly AccountRef[],
): string | null {
  if (t.interest_for_transaction_id) return LOAN_INTEREST_LABEL
  const extraOf = plans?.find((x) => x.extras?.some((e) => e.transaction_id === t.id))
  if (extraOf) return `Extra payment · ${planShortName(extraOf, accounts)}`
  if (t.installment_plan_id) {
    const p = plans?.find((x) => x.id === t.installment_plan_id)
    return p ? `Payment ${t.installment_number}/${p.payment_count} · ${planShortName(p, accounts)}` : `Payment ${t.installment_number ?? ''}`.trim()
  }
  if (t.installment_number) return 'From a deleted installment plan'
  const owner = plans?.find((p) => p.purchase_transaction_id === t.id || p.fee_transaction_id === t.id)
  return owner ? `Installment · ${planShortName(owner, accounts)}` : null
}

/** The plan this transfer is an extra payment of, if any. */
export const planOfExtra = (plans: readonly InstallmentPlan[] | undefined, txId: string) => plans?.find((x) => x.extras?.some((e) => e.transaction_id === txId)) ?? null

/** The plan this expense is the purchase of (or the fee of), if any. */
export const planOfExpense = (plans: readonly InstallmentPlan[], txId: string) => plans.find((p) => p.purchase_transaction_id === txId || p.fee_transaction_id === txId) ?? null

/**
 * UX only (the server decides): an expense on a Credit Card can start a plan when plans are known, none has it as its
 * purchase or fee, and it has no pending outbox item.
 */
export const canConvertToPlan = (t: { id: string; type: string; account_id: string; sync?: string }, plans: readonly InstallmentPlan[] | undefined, accounts: readonly AccountRef[]): boolean =>
  t.type === 'expense' && !t.sync && plans !== undefined && accountOf(accounts, t.account_id)?.type === 'credit_card' && planOfExpense(plans, t.id) === null

// ---------------------------------------------------------------------------------------------------------
// Creating a plan
// ---------------------------------------------------------------------------------------------------------
/** What the plan fields of the add / convert form hold. */
export interface PlanFormInput {
  fee: string
  feeCategoryId: string
  count: string
  firstDate: string
  payFromId: string
  note: string
}

/** The arguments of the create call (ids are generated on the device so a retry after a lost response finds the plan). */
export interface NewPlan {
  planId: string
  accountId: string
  payFromId: string | null
  principal: Minor | null
  fee: Minor
  count: number
  firstDate: string
  note: string | null
  /** Path (b): an existing expense on the card. */
  existingPurchaseId: string | null
  /** Path (a): a new purchase expense. */
  newPurchase: { id: string; categoryId: string; date: string; note: string | null; paidBy: string | null } | null
  feeTransactionId: string | null
  feeCategoryId: string | null
  /** Splits of the new purchase and of the fee (spec 9.5), null = not split. Only a new card purchase (path a) carries them; the fee split needs a fee. */
  purchaseSplit: SplitData | null
  feeSplit: SplitData | null
  /** Loan schedules only (spec 9.5): yearly rate in basis points (0 = none) and the interest category (set exactly when the rate is above 0). */
  rateBp?: number
  interestCategoryId?: string | null
  /** Loan schedules only: 'annuity' (default) or 'add_on' (needs a rate). */
  interestMethod?: InterestMethod
}

export const emptyPlanForm = (): PlanFormInput => ({ fee: '', feeCategoryId: '', count: '3', firstDate: '', payFromId: '', note: '' })

/** Mirrors the database checks so the person sees the problem before the call. Pure; the ids are passed in so tests are exact. */
export function parsePlanForm(
  i: PlanFormInput,
  ctx: { planId: string; feeId: string; accountId: string; principal: Minor; purchaseDate: string; existingPurchaseId: string | null; newPurchase: NewPlan['newPurchase'] },
  maxPayments: number = MAX_PAYMENTS,
): { ok: true; value: NewPlan } | { ok: false; error: string } {
  let fee = 0
  if (i.fee.trim()) {
    try {
      fee = assertMinor(parseMinor(i.fee.trim()))
    } catch {
      return { ok: false, error: 'Enter a valid fee, e.g. 300 or 250.50, or leave it empty.' }
    }
    if (fee < 0) return { ok: false, error: 'The fee cannot be negative.' }
  }
  if (!new RegExp(`^\\d{1,${String(maxPayments).length}}$`).test(i.count.trim()) || Number(i.count) < MIN_PAYMENTS || Number(i.count) > maxPayments) return { ok: false, error: `Number of payments must be ${MIN_PAYMENTS} to ${maxPayments}.` }
  if (!isCalendarDate(i.firstDate)) return { ok: false, error: 'Choose the first payment date.' }
  if (i.firstDate < ctx.purchaseDate) return { ok: false, error: 'The first payment cannot be before the purchase.' }
  if (fee > 0 && !i.feeCategoryId) return { ok: false, error: 'Choose a category for the fee.' }
  const note = i.note.trim() || null
  if (note && note.length > 500) return { ok: false, error: 'Note must be 500 characters or fewer.' }
  if (ctx.principal + fee > MAX_MINOR) return { ok: false, error: 'The price plus the fee is too large.' }
  return {
    ok: true,
    value: {
      planId: ctx.planId, accountId: ctx.accountId, payFromId: i.payFromId || null, principal: ctx.existingPurchaseId ? null : ctx.principal, fee, count: Number(i.count), firstDate: i.firstDate, note,
      existingPurchaseId: ctx.existingPurchaseId, newPurchase: ctx.newPurchase, feeTransactionId: fee > 0 ? ctx.feeId : null, feeCategoryId: fee > 0 ? i.feeCategoryId : null, purchaseSplit: null, feeSplit: null,
    },
  }
}

/** A loan schedule: principal (to repay, or still owed when there is a rate), count, first payment date, optional rate. No purchase, no fee. */
export function parseLoanForm(
  i: { accountId: string; principal: string; count: string; firstDate: string; payFromId: string; note: string; rate?: string; interestCategoryId?: string; method?: string },
  planId: string,
): { ok: true; value: NewPlan } | { ok: false; error: string } {
  if (!i.accountId) return { ok: false, error: 'Choose the loan account.' }
  let principal: Minor
  try {
    principal = assertMinor(parseMinor(i.principal.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid amount, e.g. 50000 or 250.50.' }
  }
  if (principal <= 0) return { ok: false, error: 'The amount must be greater than zero.' }
  const rateBp = parseRateBp(i.rate ?? '')
  if (rateBp === null) return { ok: false, error: 'Enter an interest rate from 0.01 to 100 (% per year, up to two decimals), or leave it empty.' }
  const r = parsePlanForm({ fee: '', feeCategoryId: '', count: i.count, firstDate: i.firstDate, payFromId: i.payFromId, note: i.note }, { planId, feeId: '', accountId: i.accountId, principal, purchaseDate: '0001-01-01', existingPurchaseId: null, newPurchase: null }, MAX_LOAN_PAYMENTS)
  if (!r.ok || rateBp === 0) return r.ok ? { ok: true, value: { ...r.value, rateBp: 0, interestCategoryId: null, interestMethod: 'annuity' } } : r
  if (!i.interestCategoryId) return { ok: false, error: 'Choose a category for the interest.' }
  const interestMethod: InterestMethod = i.method === 'add_on' ? 'add_on' : 'annuity'
  const s = tryLoanSchedule({ principal, rateBp, count: r.value.count, method: interestMethod })
  if (!s.ok) return s
  return { ok: true, value: { ...r.value, rateBp, interestCategoryId: i.interestCategoryId, interestMethod } }
}

/**
 * Preview of a loan: "11 payments of ₱8,884.88, then ₱8,884.85 (total ₱106,618.53, interest ₱6,618.53)"; add-on ends with ", add-on".
 * Without a rate: "12 payments of ₱X (total ₱Y)". null when invalid.
 */
export function loanPreviewText(principal: Minor, rateBp: number, count: number, format: (m: Minor) => string, method: InterestMethod = 'annuity'): string | null {
  const s = tryLoanSchedule({ principal, rateBp, count, method: rateBp > 0 ? method : 'annuity' })
  if (!s.ok) return null
  const first = s.value.rows[0]!.payment
  const last = s.value.rows[count - 1]!.payment
  const head = first === last ? `${count} payments of ${format(first)}` : `${count - 1} payments of ${format(first)}, then ${format(last)}`
  if (rateBp === 0) return `${head} (total ${format(s.value.total)})`
  return `${head} (total ${format(s.value.total)}, interest ${format(s.value.totalInterest)}${method === 'add_on' ? ', add-on' : ''})`
}

/** Preview line for the form: the payment amounts before saving. */
export function previewText(principal: Minor, fee: Minor, count: number, format: (m: Minor) => string): string | null {
  if (principal < 1 || fee < 0 || principal + fee > MAX_MINOR || !Number.isInteger(count) || count < MIN_PAYMENTS || count > MAX_PAYMENTS) return null
  const a = paymentAmounts(principal + fee, count)
  const first = a[0]!
  const last = a[a.length - 1]!
  return first === last ? `${count} payments of ${format(first)} (total ${format(principal + fee)})` : `${count - 1} payments of ${format(first)}, then ${format(last)} (total ${format(principal + fee)})`
}

// ---------------------------------------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------------------------------------
/** What the transfer form is opened with when confirming a payment (spec 9.5). */
export interface InstallmentPrefill {
  planId: string
  number: number
  count: number
  /** "Visa: Laptop", for the dialog note. */
  planName: string
  /** The payment date: becomes the transaction date. */
  date: string
  type: 'transfer'
  /** Pay from, or '' when the plan has none. */
  accountId: string
  /** The plan's account. */
  destinationAccountId: string
  categoryId: ''
  amount: string
  note: ''
  /** A plan with a rate: the scheduled interest and principal part of this payment (spec 9.5). Absent without a rate. */
  interest?: Minor
  principalPart?: Minor
}

export const isInstallmentPrefill = (p: unknown): p is InstallmentPrefill => !!p && typeof p === 'object' && 'planId' in p

export function installmentPrefill(p: InstallmentPlan, number: number, accounts: readonly AccountRef[]): InstallmentPrefill {
  const { amounts, rows } = planSchedule(p)
  const amount = amounts[number - 1]
  const date = planDates(p)[number - 1]
  if (amount === undefined || date === undefined) throw new RangeError(`Payment ${number} is outside the plan`)
  const row = rows?.[number - 1]
  return {
    planId: p.id, number, count: p.payment_count, planName: planTitle(p, accounts), date, type: 'transfer', accountId: p.pay_from_account_id ?? '', destinationAccountId: p.account_id, categoryId: '', amount: formatMinor(amount), note: '',
    ...(row && row.interest > 0 ? { interest: row.interest, principalPart: row.principal } : {}),
  }
}

/** The transaction a confirmation records: the parsed form plus the link (set at creation only). */
export const withInstallmentLink = (t: NewTransaction, p: Pick<InstallmentPrefill, 'planId' | 'number'>): NewTransaction => ({ ...t, installment_plan_id: p.planId, installment_number: p.number })

/** UX mirror of the server rule: the destination must be the plan's account. */
export const installmentLinkError = (p: Pick<InstallmentPrefill, 'destinationAccountId' | 'planName'>, t: Pick<NewTransaction, 'type' | 'destination_account_id'>): string | null =>
  t.type !== 'transfer' || t.destination_account_id !== p.destinationAccountId ? `A payment of ${p.planName} is a transfer into that account.` : null

export const installmentPrefillNote = (p: Pick<InstallmentPrefill, 'planName' | 'number' | 'count' | 'interest' | 'principalPart'>, format: (m: Minor) => string = (m) => `₱${formatMinor(m)}`) =>
  `Confirming payment ${p.number} of ${p.count} for ${p.planName}.` +
  (p.interest ? ` ${format(p.interest)} interest + ${format(p.principalPart ?? 0)} principal. The interest is recorded as an expense on the loan when this payment is saved (offline: when it syncs).` : '') +
  ' Change the source, amount, date or note if this one differs.'

// ---------------------------------------------------------------------------------------------------------
// Permissions (UX only; the server enforces them)
// ---------------------------------------------------------------------------------------------------------
export const canManagePlan = (isOwner: boolean, p: Pick<InstallmentPlan, 'created_by'>, userId: string) => isOwner || (p.created_by !== null && p.created_by === userId)

/** Accounts a plan may pay from: asset accounts only. */
export const isAssetAccountType = (t: string) => t === 'cash' || t === 'e_wallet' || t === 'bank'


// ---------------------------------------------------------------------------------------------------------
// Deleting accounts
// ---------------------------------------------------------------------------------------------------------
/** The error for deleting an account that a plan uses (as its account or Pay from). It names the plan. */
export function inUseMessage(plans: readonly Pick<InstallmentPlan, 'note'>[]): string {
  const names = plans.slice(0, 3).map((p) => `"${p.note?.trim() || 'Installment plan'}"`)
  const list = names.join(', ') + (plans.length > 3 ? ` and ${plans.length - 3} more` : '')
  return `This account is used by the installment ${plans.length === 1 ? 'plan' : 'plans'} ${list}. Change or delete ${plans.length === 1 ? 'it' : 'them'} first.`
}

// ---------------------------------------------------------------------------------------------------------
// Plan view
// ---------------------------------------------------------------------------------------------------------
export type PaymentStatus = 'recorded' | 'due' | 'upcoming' | 'scheduled' | 'not_due' | 'paid_off'

/** One payment of a plan as the plan view lists it (not due = the plan was ended before it was handled). */
export function paymentStatus(p: Pick<InstallmentPlan, 'ended_at'>, date: string, recorded: boolean, today: string, paidOff = false): PaymentStatus {
  if (recorded) return 'recorded'
  if (paidOff) return 'paid_off'
  if (p.ended_at !== null) return 'not_due'
  if (date <= today) return 'due'
  return date <= addDays(today, 7) ? 'upcoming' : 'scheduled'
}

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = { recorded: 'Recorded', due: 'Due', upcoming: 'Upcoming', scheduled: 'Scheduled', not_due: 'No longer due', paid_off: 'Paid off' }

// ---------------------------------------------------------------------------------------------------------
// Extra and early payments (spec 9.5, Loan follow-ups). Online only, never queued.
// ---------------------------------------------------------------------------------------------------------
export const EXTRA_NOTE_MAX = 200
export const EXTRA_QUEUED = 'Sync the queued payments of this plan first.'

/**
 * The payments handled ON THE SERVER, by the server's contiguous rule: the plan's links must be exactly 1..k (k = how many);
 * otherwise `missing` is the smallest number that has no link (an extra payment needs it recorded first).
 */
export function serverHandled(planId: string, links: readonly PaymentLink[]): { k: number; missing: number | null } {
  const numbers = new Set(links.filter((l) => l.installment_plan_id === planId).map((l) => l.installment_number))
  const max = Math.max(0, ...numbers)
  if (max === numbers.size) return { k: max, missing: null }
  for (let g = 1; g <= max; g++) if (!numbers.has(g)) return { k: numbers.size, missing: g }
  return { k: numbers.size, missing: null }
}

/** The principal still owed on the schedule after k handled payments (interest is not part of it). 0 if the snapshot cannot be computed. */
export function planOwed(p: ScheduleFields, k: number): Minor {
  try {
    return stillOwed(loanInput(p, toExtras(sortedExtras(p))), k)
  } catch {
    return 0
  }
}

/**
 * Why no extra payment can be recorded for this plan now, or null when it can (UX only; the server decides). Order: not a loan, ended,
 * paid off, completed, an earlier payment missing on the server, a confirmation of this plan queued on this device (any status).
 */
export function canRecordExtra(
  p: InstallmentPlan,
  accounts: readonly AccountRef[],
  serverLinks: readonly PaymentLink[],
  items: readonly Pick<OutboxItem, 'op' | 'payload'>[],
): string | null {
  if (accountOf(accounts, p.account_id)?.type !== 'loan') return 'Extra payments are only for loan schedules.'
  if (p.ended_at !== null) return 'This plan has ended.'
  const { k, missing } = serverHandled(p.id, serverLinks)
  if (planSchedule(p).paidOffRows.some(Boolean) || (k < p.payment_count && missing === null && planOwed(p, k) <= 0)) return 'This loan is already paid off.'
  if (missing !== null) return `Record payment ${missing} first.`
  if (k >= p.payment_count) return 'Every payment of this plan is already recorded.'
  if (items.some((i) => (i.op ?? 'CREATE') === 'CREATE' && i.payload?.installment_plan_id === p.id && i.payload.installment_number)) return EXTRA_QUEUED
  return null
}

export interface ExtraFormInput {
  amount: string
  fromId: string
  date: string
  note: string
}

export interface NewExtra {
  amount: Minor
  fromAccountId: string
  date: string
  note: string | null
}

/** Mirrors the server's checks. `owed` = planOwed at the server's k; `accounts` = the wallet's accounts (Pay from must be an asset account). */
export function parseExtraForm(i: ExtraFormInput, ctx: { owed: Minor; accounts: readonly AccountRef[] }): { ok: true; value: NewExtra } | { ok: false; error: string } {
  let amount: Minor
  try {
    amount = assertMinor(parseMinor(i.amount.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid amount, e.g. 5000 or 250.50.' }
  }
  if (amount <= 0) return { ok: false, error: 'The amount must be greater than zero.' }
  if (amount > ctx.owed) return { ok: false, error: EXTRA_TOO_LARGE }
  const from = accountOf(ctx.accounts, i.fromId)
  if (!i.fromId || !from || !isAssetAccountType(from.type)) return { ok: false, error: 'Choose a cash, e-wallet or bank account to pay from.' }
  if (!isCalendarDate(i.date)) return { ok: false, error: 'Choose the date of the payment.' }
  const note = i.note.trim() || null
  if (note && note.length > EXTRA_NOTE_MAX) return { ok: false, error: `Note must be ${EXTRA_NOTE_MAX} characters or fewer.` }
  return { ok: true, value: { amount, fromAccountId: i.fromId, date: i.date, note } }
}

/**
 * What the extra payment does to the rest of the schedule: "Then 6 payments of ₱5,120.40, then ₱5,120.43 (interest ₱1,234.56 less than
 * before)." / the payoff sentence / the refusal text when the rest cannot be spread. null for an amount that is not valid yet.
 * `k` = payments handled on the server (where the extra is placed). Without a rate the interest clause is left out.
 */
export function extraPreviewText(p: InstallmentPlan, k: number, amount: Minor, format: (m: Minor) => string): string | null {
  const owed = planOwed(p, k)
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > owed) return null
  const remaining = p.payment_count - k
  if (amount === owed) return `This pays off the loan. The ${remaining === 1 ? 'remaining payment is' : `${remaining} remaining payments are`} no longer due.`
  const base = toExtras(sortedExtras(p))
  const before = tryLoanSchedule(loanInput(p, base))
  const after = tryLoanSchedule(loanInput(p, [...base, { after: k, amount }]))
  if (!after.ok) return after.error
  const rows = after.value.rows.slice(k)
  const first = rows[0]!.payment
  const last = rows[rows.length - 1]!.payment
  const head = first === last ? `Then ${rows.length} payment${rows.length === 1 ? '' : 's'} of ${format(first)}` : `Then ${rows.length - 1} payment${rows.length === 2 ? '' : 's'} of ${format(first)}, then ${format(last)}`
  const saved = before.ok ? before.value.totalInterest - after.value.totalInterest : 0
  return `${head}${planRate(p) > 0 && saved > 0 ? ` (interest ${format(saved)} less than before)` : ''}.`
}

// ---------------------------------------------------------------------------------------------------------
// Long plans in the plan view
// ---------------------------------------------------------------------------------------------------------
export const LONG_PLAN = 24
export const WINDOW_SIZE = 12

/**
 * Which payments the plan view lists (0-based, end exclusive). A plan with more than 24 payments shows 12 from the next payment not
 * yet handled (the last 12 when all are handled) unless `showAll`; shorter plans always show everything.
 */
export function planViewWindow(count: number, nextNumber: number | null, showAll: boolean): { start: number; end: number; windowed: boolean } {
  if (showAll || count <= LONG_PLAN) return { start: 0, end: count, windowed: false }
  const start = nextNumber === null ? count - WINDOW_SIZE : Math.min(Math.max(nextNumber - 1, 0), count - 1)
  return { start, end: Math.min(count, start + WINDOW_SIZE), windowed: true }
}
