import { assertMinor, parseMinor, type Minor, type SplitData, type Transaction } from '../../domain/finance'
import { kindForType, kindOf, type Category } from '../categories/category'

export type TxType = 'income' | 'expense' | 'transfer'

/** Row as stored; a superset of the finance-domain Transaction, so rows feed accountBalance() directly. */
export interface TransactionRow extends Transaction {
  type: TxType
  note: string | null
  created_by: string | null // null once the creator deleted their account (shown as Former member; only the wallet owner manages the row)
  paid_by_user_id: string | null // null for transfers, and for an income/expense whose payer deleted their account (Former member)
  /** Optimistic-concurrency version from the server. Absent only in snapshots saved before Phase 11B (those rows cannot be edited offline). */
  version?: number
  /** Set only on a transaction that confirmed a recurring occurrence (spec 9.3); never changed. The rule id goes null when the rule is deleted, the date stays ("From a deleted recurring rule"). Absent in older snapshots. */
  recurring_rule_id?: string | null
  occurrence_date?: string | null
  /** Set only on a funding transfer or the purchase of a wishlist item (spec 9.4); never changed. A link whose item no longer exists reads "From a deleted wishlist item". Absent in older snapshots. */
  wishlist_item_id?: string | null
  /** Set only on a payment confirmed from an installment plan (spec 9.5); never changed. The plan id goes null when the plan is deleted, the number stays ("From a deleted installment plan"). Absent in older snapshots. */
  installment_plan_id?: string | null
  installment_number?: number | null
  /** Set only on an expense spent from a reserved fund (spec 12.3); never changed, and the expense's type and account stay locked. The id stays when the fund is deleted ("From a deleted fund"). Absent in older snapshots. */
  reserved_fund_id?: string | null
  /** Set only by the server on the interest expense it records with a payment of a loan schedule with a rate (spec 9.5): the payment's id. Deleting the payment deletes this expense. Absent in older snapshots. */
  interest_for_transaction_id?: string | null
  /** Set only on an interest expense confirmed for a card statement (spec 7.2); never changed, and the expense's type and account stay locked. Absent in older snapshots. */
  interest_statement_date?: string | null
  /** Set only on one side of a transfer to another wallet (spec 10.1): the link id and which side (`wallet_transfer_leg` is inherited from the domain row). Never changed; the row has no destination account. Absent in older snapshots. */
  wallet_transfer_id?: string | null
}

export const TRANSACTION_COLUMNS = 'id, account_id, destination_account_id, category_id, type, amount_minor, date, note, created_by, paid_by_user_id, version, recurring_rule_id, occurrence_date, wishlist_item_id, installment_plan_id, installment_number, reserved_fund_id, interest_for_transaction_id, interest_statement_date, wallet_transfer_id, wallet_transfer_leg'

export interface TransactionInput {
  type: string
  accountId: string
  destinationAccountId: string
  categoryId: string
  amount: string
  date: string
  note: string
  /** Who paid (expense) / received (income). Empty = the server's default: the creator on create, unchanged on edit. Ignored for transfers. */
  paidByUserId?: string
}

export interface NewTransaction {
  type: TxType
  account_id: string
  destination_account_id: string | null
  category_id: string | null
  amount_minor: Minor
  date: string
  note: string | null
  /** Who paid / received. null = server default; always null for a transfer. Optional: outbox items queued before D7 have none. */
  paid_by_user_id?: string | null
  /** Confirming a recurring occurrence (spec 9.3): set together, only on CREATE, never sent by an edit. Absent on older outbox items. */
  recurring_rule_id?: string | null
  occurrence_date?: string | null
  /** Funding or buying a wishlist item (spec 9.4): only on CREATE, never sent by an edit. Absent on older outbox items. */
  wishlist_item_id?: string | null
  /** Confirming an installment payment (spec 9.5): set together, only on CREATE, never sent by an edit. Absent on older outbox items. */
  installment_plan_id?: string | null
  installment_number?: number | null
  /** Spending from a reserved fund (spec 12.3): only on CREATE, never sent by an edit. Absent on older outbox items. */
  reserved_fund_id?: string | null
  /** Confirming a card interest charge (spec 7.2): the statement date, only on CREATE, never sent by an edit. Absent on older outbox items. */
  interest_statement_date?: string | null
  /**
   * Split mode (spec 9.6), expenses only. On create: the split (absent/null = not split). On edit: absent keeps the stored split, null removes it,
   * an object sets it. Rides inside the same outbox item and the same server write as the expense, so both land together or not at all.
   */
  split?: SplitData | null
}

/** A payload without the recurring, wishlist, installment and reserved-fund links. Edits never carry them: a link is set once, when the transaction is created. */
export const withoutLink = (t: NewTransaction): NewTransaction => {
  const rest = { ...t }
  delete rest.recurring_rule_id
  delete rest.occurrence_date
  delete rest.wishlist_item_id
  delete rest.installment_plan_id
  delete rest.installment_number
  delete rest.reserved_fund_id
  delete rest.interest_statement_date
  return rest
}

const isRealDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/** Mirrors the DB CHECKs. Amount is entered positive; the sign is never stored. */
export function parseTransaction(i: TransactionInput): { ok: true; value: NewTransaction } | { ok: false; error: string } {
  if (i.type !== 'income' && i.type !== 'expense' && i.type !== 'transfer') return { ok: false, error: 'Choose income, expense or transfer.' }
  const transfer = i.type === 'transfer'
  if (!i.accountId) return { ok: false, error: transfer ? 'Choose the account to transfer from.' : 'Choose an account.' }
  if (transfer && !i.destinationAccountId) return { ok: false, error: 'Choose the account to transfer to.' }
  if (transfer && i.destinationAccountId === i.accountId) return { ok: false, error: 'Choose two different accounts.' }
  if (i.type === 'expense' && !i.categoryId) return { ok: false, error: 'Choose a category for the expense.' }
  let amount_minor: Minor
  try {
    amount_minor = assertMinor(parseMinor(i.amount.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid amount, e.g. 500 or 250.50.' }
  }
  if (amount_minor <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (!isRealDate(i.date)) return { ok: false, error: 'Choose the transaction date.' }
  const note = i.note.trim() || null
  if (note && note.length > 500) return { ok: false, error: 'Note must be 500 characters or fewer.' }
  return {
    ok: true,
    value: { type: i.type, account_id: i.accountId, destination_account_id: transfer ? i.destinationAccountId : null, category_id: i.type === 'transfer' ? null : i.categoryId || null, amount_minor, date: i.date, note, paid_by_user_id: transfer ? null : i.paidByUserId || null },
  }
}

/**
 * Changing the type in the form clears the category: an expense category is not valid for an income and vice versa, and
 * a transfer has none. Re-selecting the same type keeps it.
 */
export const categoryAfterTypeChange = (prevType: string, nextType: string, categoryId: string) => (prevType === nextType ? categoryId : '')

/**
 * UX-only mirror of the server rule (spec 11.1; the database trigger is the real guard): an expense needs an expense
 * category, an income may have an income category, a transfer none. A category id this list does not know is left to the
 * server. Returns an error message, or null when fine.
 */
export function categoryKindError(type: string, categoryId: string, categories: readonly Category[]): string | null {
  if (!categoryId || type === 'transfer') return null
  const c = categories.find((x) => x.id === categoryId)
  if (!c) return null
  return kindOf(c) === kindForType(type) ? null : type === 'income' ? 'Choose an income category, or none.' : 'Choose an expense category.'
}

/**
 * The category to show when opening an existing transaction for edit. A row saved before income categories can be an
 * income that points at an expense category; the form cannot offer that value, so it opens as "none" and the user sees
 * it. Everything else is kept as is.
 */
export const editableCategoryId = (t: Pick<TransactionRow, 'type' | 'category_id'>, categories: readonly Category[]) =>
  t.category_id && categoryKindError(t.type, t.category_id, categories) ? '' : (t.category_id ?? '')

/** Local calendar day as YYYY-MM-DD (not UTC, so late-evening entries don't land on tomorrow). */
export const todayLocal = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const DAY_FORMAT = new Intl.DateTimeFormat('en-PH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/**
 * "2026-11-05" -> "Thu, 5 Nov 2026" for day headings. en-PH supplies the weekday and month names, but its own field
 * order is month-first (identical to en-US), so the day-first order is assembled from the parts. UTC on both sides, so
 * the viewer's time zone never shifts the day. Display only: dates are stored and compared as "YYYY-MM-DD" strings.
 * Unparseable input is returned as is.
 */
export function formatDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return date
  const p = Object.fromEntries(DAY_FORMAT.formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.weekday}, ${p.day} ${p.month} ${p.year}`
}

/** An income/expense whose payer deleted their account (payer null): it stays "Former member" until a member is explicitly chosen. */
export const hasFormerPayer = (t: Pick<TransactionRow, 'type' | 'paid_by_user_id'> | null | undefined) => !!t && t.type !== 'transfer' && t.paid_by_user_id === null

/**
 * The payer the form submits. Empty = "keep the stored payer" (the server leaves it untouched, so null stays null).
 * An anonymized income/expense (`keepFormer`) must NOT silently become the editor: it stays "Former member" until someone
 * explicitly picks a member. Everything else defaults to the signed-in user (a transfer being converted has no payer yet,
 * so it also defaults to the user). The server enforces all of this; this only decides what the UI sends.
 */
export const resolvePayer = (keepFormer: boolean, selected: string, userId: string) => selected || (keepFormer ? '' : userId)

/** UX only; RLS enforces it. Owner manages all, a member only their own. */
export const canManage = (isOwner: boolean, t: Pick<TransactionRow, 'created_by'>, userId: string) => isOwner || t.created_by === userId

/**
 * A transfer whose destination is a credit account (Credit Card or Loan) is shown as a Payment (spec 7.1). Display only:
 * it is still a transfer in every rule and figure. `creditAccountIds` are this wallet's credit account ids.
 */
export const isPayment = (t: Pick<TransactionRow, 'type' | 'destination_account_id'>, creditAccountIds: ReadonlySet<string>): boolean =>
  t.type === 'transfer' && !!t.destination_account_id && creditAccountIds.has(t.destination_account_id)
