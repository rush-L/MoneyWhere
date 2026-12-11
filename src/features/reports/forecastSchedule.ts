import { add, monthEndDate, occurrenceKey, occurrencesUpTo, type Minor, type Participant } from '../../domain/finance'
import { allocationFigures, type IncomePlan, type PlanLine } from '../incomePlans/incomePlans'
import { handledPayments, paymentKey, planAmortization, planAmounts, planDates, planRate, type InstallmentPlan, type PaymentLink } from '../installments/installments'
import type { OutboxItem } from '../offline/outbox/outbox'
import { handledKeys, toRuleRef, type RecurringSnapshot } from '../recurring/recurring'
import { templateSplitState } from '../recurring/recurringSplit'
import { buildSplit } from '../split/splitForm'
import type { WalletMode } from '../wallets/wallet'
import { equalShare, shareMap } from './share'

/**
 * What a wallet already knows is coming in the forecast months (spec 13.1 report 18): unhandled recurring income and spending, the interest of
 * loan payments not yet on the server, installment and loan payments (shown only) and the income plans of scheduled income. Pure: no React, no I/O.
 */

/** One forecast month's scheduled items. */
export interface ScheduleMonth {
  month: string
  /** Recurring income and recurring spending (expense rules); transfers are never added. */
  income: Minor
  spent: Minor
  /** Scheduled loan interest: counts as spending. */
  interest: Minor
  /** Installment and loan payments: shown only, never income, spending or Net Worth. */
  payments: Minor
  /** The same payments per plan account (`account_id`); the values add up to exactly `payments`. */
  paymentsByAccount: Map<string, Minor>
  /**
   * `spent + interest` by the RAW category id: an expense rule's category, a loan's interest category (null = none). The values add up to exactly
   * `spent + interest`; the forecast maps each id to its top-level category (an unknown id is *Other scheduled*).
   */
  spentByCategory: Map<string | null, Minor>
}

/** One destination of the income plans, with the amount planned there over the forecast months (the line only labels it). */
export interface PlannedLine {
  line: PlanLine
  amount: Minor
}

export interface PlannedFromSchedule {
  lines: PlannedLine[]
  notPlanned: Minor
  /** How many scheduled income occurrences a plan was looked at for (0 = nothing to list). */
  occurrences: number
}

export interface WalletScheduleResult {
  months: ScheduleMonth[]
  /** Per plan account: ALL unhandled payments dated from the first forecast month on (earlier overdue ones stay in what the card owes) of its active plans, the same handled set and amounts as `payments`. */
  leftByAccount: Map<string, Minor>
  /** null = the wallet's income plans are not known (not loaded): left out of the planned list only. */
  planned: PlannedFromSchedule | null
}

export interface ScheduleInput extends Pick<RecurringSnapshot, 'rules' | 'skips' | 'links' | 'plans' | 'planLinks'> {
  /** This wallet's outbox items, in every status. */
  items: readonly OutboxItem[]
  incomePlans?: readonly IncomePlan[] | null
}

const monthOf = (date: string) => date.slice(0, 7)

/** The unhandled occurrences of each income / expense rule dated in `month`. A paused rule, an ended one and a transfer add nothing (unless `transfers` is asked for: one-account checks). */
export function ruleOccurrences(input: Pick<ScheduleInput, 'rules' | 'skips' | 'links' | 'items'>, month: string, options: { transfers?: boolean } = {}) {
  const handled = handledKeys(input, input.items)
  const end = monthEndDate(month)
  return input.rules.flatMap((rule) => {
    if (rule.paused_at !== null || (rule.type === 'transfer' && options.transfers !== true)) return []
    return occurrencesUpTo(toRuleRef(rule), end)
      .filter((date) => monthOf(date) === monthOf(month) && !handled.has(occurrenceKey(rule.id, date)))
      .map((date) => ({ rule, date }))
  })
}

/** Loan interest due in `month` by the plan's interest category (null = none): the scheduled interest of each payment of an active plan with a rate whose payment is not linked on the SERVER (a queued payment keeps it). */
export function loanInterestByCategory(plans: readonly InstallmentPlan[], serverLinks: readonly PaymentLink[], month: string): Map<string | null, Minor> {
  const onServer = new Set(serverLinks.map((l) => paymentKey(l.installment_plan_id, l.installment_number)))
  const out = new Map<string | null, Minor>()
  for (const p of plans) {
    if (p.ended_at !== null || planRate(p) <= 0) continue
    const rows = planAmortization(p)
    planDates(p).forEach((date, i) => {
      const interest = rows?.[i]?.interest ?? 0
      if (interest === 0 || monthOf(date) !== monthOf(month) || onServer.has(paymentKey(p.id, i + 1))) return
      const key = p.interest_category_id ?? null
      out.set(key, add(out.get(key) ?? 0, interest))
    })
  }
  return out
}

/** Loan interest due in `month` (all categories): see loanInterestByCategory. */
export function loanInterest(plans: readonly InstallmentPlan[], serverLinks: readonly PaymentLink[], month: string): Minor {
  let total: Minor = 0
  for (const v of loanInterestByCategory(plans, serverLinks, month).values()) total = add(total, v)
  return total
}

/** Installment and loan payments dated in `month` that are not handled (server link or any outbox item): shown only. */
export function duePayments(plans: readonly InstallmentPlan[], handled: ReadonlySet<string>, month: string): Minor {
  let total: Minor = 0
  for (const v of duePaymentsByAccount(plans, handled, month).values()) total = add(total, v)
  return total
}

/**
 * The same payments as duePayments, per plan account; without a month: every date on or after `from` (YYYY-MM-DD, default: all dates), what is left
 * to pay on each account. Can I afford this? passes the first forecast month, so an overdue payment from an earlier month stays in what the card owes.
 */
export function duePaymentsByAccount(plans: readonly InstallmentPlan[], handled: ReadonlySet<string>, month: string | null = null, from = ''): Map<string, Minor> {
  const out = new Map<string, Minor>()
  for (const p of plans) {
    if (p.ended_at !== null) continue
    const amounts = planAmounts(p)
    planDates(p).forEach((date, i) => {
      if ((month === null ? date >= from : monthOf(date) === monthOf(month)) && !handled.has(paymentKey(p.id, i + 1))) out.set(p.account_id, add(out.get(p.account_id) ?? 0, amounts[i] ?? 0))
    })
  }
  return out
}

const destKey = (l: PlanLine) => `${l.dest_kind}|${l.dest_kind === 'category' ? (l.category_id ?? '') : l.dest_kind === 'fund' ? (l.fund_id ?? '') : (l.other_label ?? '')}`

/**
 * The income plans applied to the unhandled income occurrences of `months`, at each occurrence's amount. A plan that adds up to more than
 * the amount is not applied (the whole amount is Not planned, as on the server); otherwise each line's amount goes to its destination and
 * the unallocated rest to Not planned. Figures elsewhere never change.
 */
export function plannedFromSchedule(input: Pick<ScheduleInput, 'rules' | 'skips' | 'links' | 'items'>, plans: readonly IncomePlan[], months: readonly string[]): PlannedFromSchedule {
  const byDest = new Map<string, PlannedLine>()
  let notPlanned: Minor = 0
  let occurrences = 0
  for (const month of months) {
    for (const { rule } of ruleOccurrences(input, month)) {
      if (rule.type !== 'income') continue
      const plan = rule.income_plan_id ? plans.find((p) => p.id === rule.income_plan_id) : undefined
      if (!plan) continue
      occurrences++
      const f = allocationFigures(rule.amount_minor, plan.lines)
      if (f.over > 0) {
        notPlanned = add(notPlanned, rule.amount_minor)
        continue
      }
      plan.lines.forEach((line, i) => {
        const key = destKey(line)
        const seen = byDest.get(key)
        byDest.set(key, { line: seen?.line ?? line, amount: add(seen?.amount ?? 0, f.amounts[i] ?? 0) })
      })
      notPlanned = add(notPlanned, f.unallocated)
    }
  }
  return { lines: [...byDest.values()], notPlanned, occurrences }
}

type Occurrence = ReturnType<typeof ruleOccurrences>[number]

/** How a schedule's figures are shaped: whole wallets keep them as they are, My share replaces the recurring part and divides the per-category / per-account maps. */
interface ScheduleShape {
  /** One month's unhandled occurrences -> the recurring income and the recurring spending by the rule's RAW category. */
  recurring: (occurrences: readonly Occurrence[]) => { income: Minor; spentByCategory: Map<string | null, Minor> }
  /** A per-category or per-account map of the whole wallet -> the map as it counts. */
  map: <K>(m: Map<K, Minor>) => Map<K, Minor>
}

const sumValues = (m: ReadonlyMap<unknown, Minor>): Minor => {
  let total: Minor = 0
  for (const v of m.values()) total = add(total, v)
  return total
}

/** The whole wallet's recurring income and spending by raw category: every occurrence at the rule's amount. */
function wholeRecurring(occurrences: readonly Occurrence[]) {
  let income: Minor = 0
  const spentByCategory = new Map<string | null, Minor>()
  for (const { rule } of occurrences) {
    if (rule.type === 'income') income = add(income, rule.amount_minor)
    else {
      const key = rule.category_id ?? null
      spentByCategory.set(key, add(spentByCategory.get(key) ?? 0, rule.amount_minor))
    }
  }
  return { income, spentByCategory }
}

/** The one schedule path of walletSchedule and myWalletSchedule: only the `shape` differs, so there is no second formula. */
function buildSchedule(input: ScheduleInput, months: readonly string[], shape: ScheduleShape): WalletScheduleResult | null {
  const { plans, planLinks } = input
  if (!plans || !planLinks) return null
  const handled = handledPayments(planLinks, input.items)
  return {
    months: months.map((month): ScheduleMonth => {
      const rec = shape.recurring(ruleOccurrences(input, month))
      const spentByCategory = new Map(rec.spentByCategory)
      const spent = sumValues(rec.spentByCategory)
      const interestByCategory = shape.map(loanInterestByCategory(plans, planLinks, month))
      let interest: Minor = 0
      for (const [key, v] of interestByCategory) {
        interest = add(interest, v)
        spentByCategory.set(key, add(spentByCategory.get(key) ?? 0, v))
      }
      const paymentsByAccount = shape.map(duePaymentsByAccount(plans, handled, month))
      return { month, income: rec.income, spent, interest, payments: sumValues(paymentsByAccount), paymentsByAccount, spentByCategory }
    }),
    leftByAccount: shape.map(duePaymentsByAccount(plans, handled, null, months[0] ?? '')),
    planned: input.incomePlans ? plannedFromSchedule(input, input.incomePlans, months) : null,
  }
}

/**
 * One wallet's scheduled items for each forecast month (the current month first: it includes this month's items dated before today, nothing
 * earlier). null = the recurring snapshot predates installment plans, so the schedules are not known (the wallet is forecast from history only).
 */
export function walletSchedule(input: ScheduleInput, months: readonly string[]): WalletScheduleResult | null {
  return buildSchedule(input, months, { recurring: wholeRecurring, map: (m) => m })
}

/** Who a wallet's My share is worked out for: the wallet's mode, its N current members, the user and the current members as split participants. */
export interface ScheduleShare {
  mode: WalletMode
  n: number
  userId: string
  people: readonly Participant[]
}

export interface MyWalletSchedule {
  schedule: WalletScheduleResult
  /** A recurring split template no longer adds up after dropping a former member: the user's share as saved is used (the wallet is named). */
  needsUpdate: boolean
  /** A rule's template isn't saved on this device (an older snapshot): it counted as an equal share (the wallet is named). */
  templateUnknown: boolean
}

/**
 * The user's own scheduled items (spec 13.1 report 18, *My share*), in the same shape as walletSchedule; null when walletSchedule would be null. The planned
 * list stays the whole wallet's (an allocation divides the full income). Loan interest, installment and loan payments and what is left to pay per account are the
 * equal share in both modes, divided by largest remainder (shareMap) so they add up exactly.
 *   Shared Log   every occurrence is the equal share (a template is ignored, as at confirm): the month's income and each category's spending, by largest remainder.
 *   Split        each occurrence by the rule's split template as a confirmation would pre-fill it (buildSplit over today's members); no template: the whole amount when the
 *                rule's payer is the user, nothing when it is another member, the equal share when it is left to whoever confirms; a template not saved here: the equal share.
 */
export function myWalletSchedule(input: ScheduleInput, months: readonly string[], share: ScheduleShare): MyWalletSchedule | null {
  const flags = { needsUpdate: false, templateUnknown: false }
  const equal = (amount: Minor) => equalShare(amount, share.n).share
  const ofRule = (rule: Occurrence['rule']): Minor => {
    const amount = rule.amount_minor
    const template = rule.split_template
    if (template === undefined) {
      flags.templateUnknown = true
      return equal(amount)
    }
    const unsplit = (): Minor => (rule.paid_by_user_id === share.userId ? amount : rule.paid_by_user_id === null ? equal(amount) : 0)
    if (template === null) return unsplit()
    const { state } = templateSplitState(template, share.people)
    if (state.choice === 'none') return unsplit()
    const built = buildSplit(state, amount, rule.paid_by_user_id, share.people, null)
    if (!built.ok) {
      flags.needsUpdate = true
      return template.shares.find((x) => x.user_id === share.userId)?.amount_minor ?? 0
    }
    if (!built.split) return unsplit()
    return built.split.shares.find((x) => x.user_id === share.userId)?.amount_minor ?? 0
  }
  const recurring: ScheduleShape['recurring'] = (occurrences) => {
    if (share.mode === 'shared_log') {
      const whole = wholeRecurring(occurrences)
      return { income: equal(whole.income), spentByCategory: shareMap(whole.spentByCategory, share.n) }
    }
    let income: Minor = 0
    const spentByCategory = new Map<string | null, Minor>()
    for (const { rule } of occurrences) {
      const mine = ofRule(rule)
      if (rule.type === 'income') income = add(income, mine)
      else {
        const key = rule.category_id ?? null
        spentByCategory.set(key, add(spentByCategory.get(key) ?? 0, mine))
      }
    }
    return { income, spentByCategory }
  }
  const schedule = buildSchedule(input, months, { recurring, map: (m) => shareMap(m, share.n) })
  if (!schedule) return null
  return { schedule, ...flags }
}

/** One forecast month's scheduled money to and from one account. */
export interface AccountScheduleMonth {
  month: string
  /** Recurring income into the account. */
  income: Minor
  /** Recurring expenses from the account. */
  spending: Minor
  /** Recurring transfers out of / into the account. */
  transfersOut: Minor
  transfersIn: Minor
  /** Installment and loan payments whose pay-from account it is (unhandled, active plans). */
  payments: Minor
}

/**
 * What one account's schedules ask for in each forecast month (Can I afford this? for one account): the same unhandled occurrences and payments as walletSchedule,
 * limited to the account. null = the recurring snapshot predates installment plans (the schedules are not known), as for walletSchedule.
 */
export function accountSchedule(input: ScheduleInput, accountId: string, months: readonly string[]): AccountScheduleMonth[] | null {
  const { plans, planLinks } = input
  if (!plans || !planLinks) return null
  const handled = handledPayments(planLinks, input.items)
  const mine = plans.filter((p) => p.pay_from_account_id === accountId)
  return months.map((month): AccountScheduleMonth => {
    let income: Minor = 0
    let spending: Minor = 0
    let transfersOut: Minor = 0
    let transfersIn: Minor = 0
    for (const { rule } of ruleOccurrences(input, month, { transfers: true })) {
      if (rule.type === 'income') {
        if (rule.account_id === accountId) income = add(income, rule.amount_minor)
      } else if (rule.type === 'expense') {
        if (rule.account_id === accountId) spending = add(spending, rule.amount_minor)
      } else {
        if (rule.account_id === accountId) transfersOut = add(transfersOut, rule.amount_minor)
        if (rule.destination_account_id === accountId) transfersIn = add(transfersIn, rule.amount_minor)
      }
    }
    return { month, income, spending, transfersOut, transfersIn, payments: duePayments(mine, handled, month) }
  })
}
