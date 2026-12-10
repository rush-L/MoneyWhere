/**
 * Installments and loan schedules (spec section 9.5). Pure: no React, no Supabase, no IndexedDB.
 * Payments are computed here from the plan row and are never stored. A plan only DESCRIBES monthly payments into a Credit
 * Card or Loan account; a person confirms each one, which records a normal transfer carrying the plan link.
 */
import { addDays, amortizationSchedule, assertMinor, classifyOccurrences, formatMinor, isCalendarDate, occurrenceAt, occurrenceKey, dayInMonthOf, parseMinor, parseRateBp, tryAmortizationSchedule, type AmortizationRow, type Minor, type RecurringRuleRef, type SplitData } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'

export const MIN_PAYMENTS = 2
export const MAX_PAYMENTS = 60
export const MAX_MINOR = Number.MAX_SAFE_INTEGER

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
}

export const PLAN_COLUMNS = 'id, wallet_id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count, first_payment_date, note, purchase_transaction_id, fee_transaction_id, ended_at, created_by, annual_rate_bp, interest_category_id'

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

/** A loan with a rate: its amortization rows (payment, interest, principal part, balance after). null for a plan without interest. */
export const planAmortization = (p: Pick<InstallmentPlan, 'principal_minor' | 'payment_count' | 'annual_rate_bp'>): AmortizationRow[] | null =>
  planRate(p) > 0 ? amortizationSchedule(p.principal_minor, planRate(p), p.payment_count).rows : null

/** The same figures for a plan, memoisable by the caller. A plan with a rate pays its amortized amounts (spec 9.5). */
export const planAmounts = (p: Pick<InstallmentPlan, 'principal_minor' | 'fee_minor' | 'payment_count' | 'annual_rate_bp'>): Minor[] =>
  planAmortization(p)?.map((r) => r.payment) ?? paymentAmounts(planTotal(p), p.payment_count)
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
  /** The next payment not yet handled, whether or not the plan is ended; null when all are handled. */
  next: { number: number; date: string; amount: Minor } | null
}

export function planProgress(p: InstallmentPlan, handled: ReadonlySet<string>): PlanProgress {
  const amounts = planAmounts(p)
  const dates = planDates(p)
  let left = 0
  let done = 0
  let next: PlanProgress['next'] = null
  amounts.forEach((amount, i) => {
    if (handled.has(paymentKey(p.id, i + 1))) {
      done += 1
      return
    }
    left += amount
    next ??= { number: i + 1, date: dates[i]!, amount }
  })
  const completed = done === p.payment_count
  return { state: completed ? 'completed' : p.ended_at !== null ? 'ended' : 'active', handled: done, count: p.payment_count, left: assertMinor(left), next }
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
    const amounts = planAmounts(p)
    dates.forEach((date, i) => {
      byDate.set(occurrenceKey(p.id, date), { plan: p, number: i + 1, amount: amounts[i]! })
      if (handled.has(paymentKey(p.id, i + 1))) handledDates.add(occurrenceKey(p.id, date))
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
export const progressText = (g: PlanProgress, format: (m: Minor) => string) => `${format(g.left)} left · ${g.handled} of ${g.count} payments`

/**
 * The label of a transaction row, or null when it has no installment link (spec 9.5).
 *   payment            "Payment 3/12 · Laptop"
 *   purchase or fee    "Installment · Laptop"
 *   link, plan deleted "From a deleted installment plan"
 *   interest expense   "Loan interest" (recorded by the server with a payment of a plan with a rate)
 * `plans` undefined (snapshot saved before installments, or labels not loaded) falls back to a plain label.
 */
export function installmentMarker(
  t: { id: string; installment_plan_id?: string | null; installment_number?: number | null; interest_for_transaction_id?: string | null },
  plans: readonly InstallmentPlan[] | undefined,
  accounts: readonly AccountRef[],
): string | null {
  if (t.interest_for_transaction_id) return LOAN_INTEREST_LABEL
  if (t.installment_plan_id) {
    const p = plans?.find((x) => x.id === t.installment_plan_id)
    return p ? `Payment ${t.installment_number}/${p.payment_count} · ${planShortName(p, accounts)}` : `Payment ${t.installment_number ?? ''}`.trim()
  }
  if (t.installment_number) return 'From a deleted installment plan'
  const owner = plans?.find((p) => p.purchase_transaction_id === t.id || p.fee_transaction_id === t.id)
  return owner ? `Installment · ${planShortName(owner, accounts)}` : null
}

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
}

export const emptyPlanForm = (): PlanFormInput => ({ fee: '', feeCategoryId: '', count: '3', firstDate: '', payFromId: '', note: '' })

/** Mirrors the database checks so the person sees the problem before the call. Pure; the ids are passed in so tests are exact. */
export function parsePlanForm(
  i: PlanFormInput,
  ctx: { planId: string; feeId: string; accountId: string; principal: Minor; purchaseDate: string; existingPurchaseId: string | null; newPurchase: NewPlan['newPurchase'] },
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
  if (!/^\d{1,2}$/.test(i.count.trim()) || Number(i.count) < MIN_PAYMENTS || Number(i.count) > MAX_PAYMENTS) return { ok: false, error: `Number of payments must be ${MIN_PAYMENTS} to ${MAX_PAYMENTS}.` }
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
  i: { accountId: string; principal: string; count: string; firstDate: string; payFromId: string; note: string; rate?: string; interestCategoryId?: string },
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
  const r = parsePlanForm({ fee: '', feeCategoryId: '', count: i.count, firstDate: i.firstDate, payFromId: i.payFromId, note: i.note }, { planId, feeId: '', accountId: i.accountId, principal, purchaseDate: '0001-01-01', existingPurchaseId: null, newPurchase: null })
  if (!r.ok || rateBp === 0) return r.ok ? { ok: true, value: { ...r.value, rateBp: 0, interestCategoryId: null } } : r
  if (!i.interestCategoryId) return { ok: false, error: 'Choose a category for the interest.' }
  const s = tryAmortizationSchedule(principal, rateBp, r.value.count)
  if (!s.ok) return s
  return { ok: true, value: { ...r.value, rateBp, interestCategoryId: i.interestCategoryId } }
}

/** Preview of a loan with a rate: "11 payments of ₱8,884.88, then ₱8,884.85 (total ₱106,618.53, interest ₱6,618.53)". null when invalid. */
export function loanPreviewText(principal: Minor, rateBp: number, count: number, format: (m: Minor) => string): string | null {
  if (rateBp === 0) return previewText(principal, 0, count, format)
  const s = tryAmortizationSchedule(principal, rateBp, count)
  if (!s.ok) return null
  const first = s.value.rows[0]!.payment
  const last = s.value.rows[count - 1]!.payment
  const head = first === last ? `${count} payments of ${format(first)}` : `${count - 1} payments of ${format(first)}, then ${format(last)}`
  return `${head} (total ${format(s.value.total)}, interest ${format(s.value.totalInterest)})`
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
  const amount = planAmounts(p)[number - 1]
  const date = planDates(p)[number - 1]
  if (amount === undefined || date === undefined) throw new RangeError(`Payment ${number} is outside the plan`)
  const row = planAmortization(p)?.[number - 1]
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
export type PaymentStatus = 'recorded' | 'due' | 'upcoming' | 'scheduled' | 'not_due'

/** One payment of a plan as the plan view lists it (not due = the plan was ended before it was handled). */
export function paymentStatus(p: Pick<InstallmentPlan, 'ended_at'>, date: string, recorded: boolean, today: string): PaymentStatus {
  if (recorded) return 'recorded'
  if (p.ended_at !== null) return 'not_due'
  if (date <= today) return 'due'
  return date <= addDays(today, 7) ? 'upcoming' : 'scheduled'
}

export const PAYMENT_STATUS_LABEL: Record<PaymentStatus, string> = { recorded: 'Recorded', due: 'Due', upcoming: 'Upcoming', scheduled: 'Scheduled', not_due: 'No longer due' }
