import {
  formatPeso, isCalendarDate, occurrenceKey, nextOccurrenceOnOrAfter, RECURRING_MAX_INTERVAL,
  type Minor, type RecurringFrequency, type RecurringRuleRef, type SplitData,
} from '../../domain/finance'
import type { CardSnapshot } from '../cards/cards'
import type { InstallmentPlan, PaymentLink } from '../installments/installments'
import type { OutboxItem } from '../offline/outbox/outbox'
import { parseTransaction, type NewTransaction, type TxType } from '../transactions/transaction'

/** A rule as stored (snake_case like the DB, like TransactionRow). Amount is integer minor units, always positive. */
export interface RecurringRule {
  id: string
  wallet_id: string
  type: TxType
  amount_minor: Minor
  account_id: string
  destination_account_id: string | null
  category_id: string | null
  paid_by_user_id: string | null // null = whoever confirms (also an anonymized payer)
  note: string | null
  frequency: RecurringFrequency
  interval_count: number
  start_date: string
  end_date: string | null
  paused_at: string | null
  created_by: string | null // null once the creator deleted their account (Former member; only the wallet owner manages the rule)
  /**
   * The split a confirmation starts from (spec 9.3, expense only). null = no template. ABSENT in a snapshot saved before templates existed:
   * that means "not known on this device yet", never "no template".
   */
  split_template?: SplitData | null
  /** The income plan applied automatically to each confirmed occurrence (spec 9.3, income only). null = none; ABSENT in an older snapshot (unknown). */
  income_plan_id?: string | null
}

export const RULE_COLUMNS = 'id, wallet_id, type, amount_minor, account_id, destination_account_id, category_id, paid_by_user_id, note, frequency, interval_count, start_date, end_date, paused_at, created_by, split_template, income_plan_id'

export interface RecurringSkip {
  rule_id: string
  occurrence_date: string
}

/** The (rule, occurrence) pair a server transaction is linked to. */
export interface OccurrenceLink {
  recurring_rule_id: string
  occurrence_date: string
}

/** Everything the Dashboard card and the Recurring page need offline: saved per user and wallet, removed on sign-out like every snapshot. */
export interface RecurringSnapshot {
  rules: RecurringRule[]
  skips: RecurringSkip[]
  links: OccurrenceLink[]
  /**
   * The wallet's installment plans and their linked payments (spec 9.5), saved with this snapshot. Both are ABSENT in a snapshot
   * saved before installments existed: that means "not known yet", never "no plans". Readers use planSnapshot(), and the
   * snapshot is revalidated on every load, so the next successful load fills them in.
   */
  plans?: InstallmentPlan[]
  planLinks?: PaymentLink[]
  /** Card terms, Not charged marks and the cards' transactions (spec 7.2). ABSENT in a snapshot saved before card statements: unknown, never "no terms". */
  cards?: CardSnapshot
}

/** The plans of a snapshot, or null when the snapshot predates installments (unknown, not empty). */
export const planSnapshot = (s: Pick<RecurringSnapshot, 'plans' | 'planLinks'>): { plans: InstallmentPlan[]; planLinks: PaymentLink[] } | null =>
  s.plans && s.planLinks ? { plans: s.plans, planLinks: s.planLinks } : null

export const recurringKey = (userId: string, walletId: string) => `${userId}:recurring:${walletId}`

/** Message is the same wherever it is shown. Skip, unskip and every rule change need a connection (spec 14). */
export const NEEDS_CONNECTION = 'Skipping and changing recurring rules needs an internet connection. Confirming still works offline.'
export const ALREADY_RECORDED = 'This occurrence was already recorded.'

export const FREQUENCY_LABEL: Record<RecurringFrequency, string> = { weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }
const UNIT: Record<RecurringFrequency, [string, string]> = { weekly: ['week', 'weeks'], monthly: ['month', 'months'], yearly: ['year', 'years'] }

/** "Every week", "Every 2 months". */
export const frequencyText = (r: Pick<RecurringRule, 'frequency' | 'interval_count'>) =>
  r.interval_count === 1 ? `Every ${UNIT[r.frequency][0]}` : `Every ${r.interval_count} ${UNIT[r.frequency][1]}`

const TYPE_WORD: Record<TxType, string> = { income: 'Income', expense: 'Expense', transfer: 'Transfer' }

/**
 * What a rule is called when it must be named (an in-use account, a list row): its note, else the type and amount.
 * The category is not needed here, so the name works anywhere a rule is known by id only.
 */
export const ruleName = (r: Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>) =>
  r.note?.trim() || `${TYPE_WORD[r.type]} of ${formatPeso(r.amount_minor)} (${frequencyText(r).toLowerCase()})`

/** The schedule view the domain needs. */
export const toRuleRef = (r: RecurringRule): RecurringRuleRef => ({
  id: r.id,
  frequency: r.frequency,
  interval: r.interval_count,
  startDate: r.start_date,
  endDate: r.end_date,
  paused: r.paused_at !== null,
})

/**
 * What a rule is called in the Upcoming & due card and the Notifications centre: its note, else "A → B" for a transfer,
 * else its category, else "Income". `accounts` / `categories` are the wallet's.
 */
export function ruleTitle(r: RecurringRule, accounts: readonly { id: string; name: string }[], categories: readonly { id: string; name: string }[]): string {
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  return r.note?.trim() || (r.type === 'transfer' ? `${accountName(r.account_id)} → ${accountName(r.destination_account_id)}` : r.category_id ? (categories.find((c) => c.id === r.category_id)?.name ?? 'Recurring') : 'Income')
}

/** The next occurrence on or after today, whether or not it is handled; null when the rule has ended. */
export const nextOccurrence = (r: RecurringRule, today: string) => nextOccurrenceOnOrAfter({ frequency: r.frequency, interval: r.interval_count, startDate: r.start_date, endDate: r.end_date }, today)

/**
 * Handled occurrences (spec 9.3), as occurrenceKey strings: a transaction on the server, a skip, or an outbox CREATE
 * that carries the link. Outbox items in EVERY status count (BLOCKED and CONFLICT included), so a rejected confirmation
 * is resolved through its sync warning and not by confirming again. Dismissing the item removes it from `items`, so the
 * occurrence is due again unless the server has a linked transaction.
 */
export function handledKeys(snapshot: Pick<RecurringSnapshot, 'links' | 'skips'>, items: readonly Pick<OutboxItem, 'op' | 'payload'>[]): Set<string> {
  const keys = new Set<string>()
  for (const l of snapshot.links) keys.add(occurrenceKey(l.recurring_rule_id, l.occurrence_date))
  for (const s of snapshot.skips) keys.add(occurrenceKey(s.rule_id, s.occurrence_date))
  for (const i of items) {
    const p = i.payload
    if ((i.op ?? 'CREATE') === 'CREATE' && p?.recurring_rule_id && p.occurrence_date) keys.add(occurrenceKey(p.recurring_rule_id, p.occurrence_date))
  }
  return keys
}

/** Which of this wallet's rules reference an account (as source or destination) or a category. */
export const rulesUsingAccount = (rules: readonly RecurringRule[], accountId: string) => rules.filter((r) => r.account_id === accountId || r.destination_account_id === accountId)
export const rulesUsingCategory = (rules: readonly RecurringRule[], categoryId: string) => rules.filter((r) => r.category_id === categoryId)

const nameList = (rules: readonly Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>[]) => {
  const names = rules.slice(0, 3).map((r) => `"${ruleName(r)}"`)
  return names.join(', ') + (rules.length > 3 ? ` and ${rules.length - 3} more` : '')
}
/** The error for deleting an account or category a recurring rule uses. It names the rule so the user knows what to change. */
export const inUseMessage = (what: 'account' | 'category', rules: readonly Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>[]) =>
  `This ${what} is used by the recurring ${rules.length === 1 ? 'rule' : 'rules'} ${nameList(rules)}. Change or delete ${rules.length === 1 ? 'it' : 'them'} first.`

/** The error for archiving a category a rule that has not ended still uses (spec 11.2). Names the rule, like the delete error. */
export const archiveBlockedByRule = (rule: Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>) =>
  `This category is used by the recurring rule "${ruleName(rule)}", which has not ended. End or delete the rule first, then archive the category.`

/** Whether a rule still counts when archiving a category: its end date has not passed (paused rules count). `today` is YYYY-MM-DD. */
export const ruleBlocksArchive = (r: Pick<RecurringRule, 'end_date'>, today: string) => r.end_date === null || r.end_date >= today

export interface RuleInput {
  type: string
  accountId: string
  destinationAccountId: string
  categoryId: string
  amount: string
  frequency: string
  interval: string
  startDate: string
  endDate: string
  note: string
  /** '' = whoever confirms. Ignored for transfers. */
  paidByUserId: string
}

/** What the rules table accepts (the database sets wallet_id, created_by and the pause time). */
export interface NewRule {
  type: TxType
  amount_minor: Minor
  account_id: string
  destination_account_id: string | null
  category_id: string | null
  paid_by_user_id: string | null
  note: string | null
  frequency: RecurringFrequency
  interval_count: number
  start_date: string
  end_date: string | null
  /** Set by the rule form: the template for an expense, null to remove it (also what a type change away from expense sends). Absent = leave as it is. */
  split_template?: SplitData | null
  /** Set by the rule form: the income plan of an income rule, null for none. Absent = leave as it is (the plans were not loaded). */
  income_plan_id?: string | null
}

/** Mirrors the DB CHECKs, reusing the transaction rules (type, accounts, category, amount, note). The server enforces all of it again. */
export function parseRule(i: RuleInput): { ok: true; value: NewRule } | { ok: false; error: string } {
  if (i.frequency !== 'weekly' && i.frequency !== 'monthly' && i.frequency !== 'yearly') return { ok: false, error: 'Choose weekly, monthly or yearly.' }
  if (!/^\d{1,2}$/.test(i.interval.trim()) || Number(i.interval) < 1 || Number(i.interval) > RECURRING_MAX_INTERVAL) return { ok: false, error: `Repeat every 1 to ${RECURRING_MAX_INTERVAL}.` }
  if (!isCalendarDate(i.startDate)) return { ok: false, error: 'Choose the start date.' }
  if (i.endDate && !isCalendarDate(i.endDate)) return { ok: false, error: 'Choose a valid end date, or leave it empty.' }
  if (i.endDate && i.endDate < i.startDate) return { ok: false, error: 'The end date cannot be before the start date.' }
  const t = parseTransaction({ type: i.type, accountId: i.accountId, destinationAccountId: i.destinationAccountId, categoryId: i.categoryId, amount: i.amount, date: i.startDate, note: i.note, paidByUserId: i.paidByUserId })
  if (!t.ok) return t
  const v = t.value
  return {
    ok: true,
    value: {
      type: v.type, amount_minor: v.amount_minor, account_id: v.account_id, destination_account_id: v.destination_account_id, category_id: v.category_id,
      paid_by_user_id: v.paid_by_user_id ?? null, note: v.note, frequency: i.frequency, interval_count: Number(i.interval), start_date: i.startDate, end_date: i.endDate || null,
    },
  }
}

/** The rule as form input (Edit). */
export const ruleToInput = (r: RecurringRule): RuleInput => ({
  type: r.type, accountId: r.account_id, destinationAccountId: r.destination_account_id ?? '', categoryId: r.category_id ?? '',
  amount: `${Math.floor(r.amount_minor / 100)}.${String(r.amount_minor % 100).padStart(2, '0')}`, frequency: r.frequency, interval: String(r.interval_count),
  startDate: r.start_date, endDate: r.end_date ?? '', note: r.note ?? '', paidByUserId: r.paid_by_user_id ?? '',
})

/** What the add-transaction form is opened with when confirming an occurrence. */
export interface ConfirmPrefill {
  ruleId: string
  /** The occurrence date: becomes the transaction date, and the link's occurrence_date. */
  date: string
  type: TxType
  accountId: string
  destinationAccountId: string
  categoryId: string
  amount: string
  note: string
  /** The rule's payer; used only while that person is still a member, else the person confirming. */
  rulePayer: string | null
  /** The rule's split template. undefined = the rule came from a snapshot saved before templates existed (unknown, not "none"). */
  splitTemplate?: SplitData | null
  /** The rule's income plan, applied by the server when the confirmed income is saved (spec 9.3). For the form's hint only. */
  incomePlanId?: string | null
}

export const confirmPrefill = (r: RecurringRule, date: string): ConfirmPrefill => {
  const f = ruleToInput(r)
  return { ruleId: r.id, date, type: r.type, accountId: f.accountId, destinationAccountId: f.destinationAccountId, categoryId: f.categoryId, amount: f.amount, note: f.note, rulePayer: r.paid_by_user_id, splitTemplate: r.split_template, incomePlanId: r.type === 'income' ? (r.income_plan_id ?? null) : null }
}

/** The transaction a confirmation records: the parsed form plus the link (set at creation only). */
export const withLink = (t: NewTransaction, link: { ruleId: string; date: string }): NewTransaction => ({ ...t, recurring_rule_id: link.ruleId, occurrence_date: link.date })

/**
 * The payer a confirmation form starts with: the rule's payer while still a current member, else '' (= the person
 * confirming). `memberIds` null (member list not loaded, e.g. offline) means the rule's payer cannot be verified: the
 * person confirming is used, never a guess the server might refuse.
 */
export const confirmPayer = (rulePayer: string | null, memberIds: ReadonlySet<string> | null) => (rulePayer && memberIds?.has(rulePayer) ? rulePayer : '')

/** Display for a transaction row: "Recurring", or "From a deleted recurring rule" once the rule is gone. null = not recurring. */
export function recurringMarker(t: { recurring_rule_id?: string | null; occurrence_date?: string | null }): string | null {
  if (t.recurring_rule_id) return 'Recurring'
  return t.occurrence_date ? 'From a deleted recurring rule' : null
}
