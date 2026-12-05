import { assertMinor, formatMinor, isCreditAccountType, parseMinor, type Currency, type Minor } from '../../domain/finance'

export const ACCOUNT_TYPES = ['cash', 'e_wallet', 'bank', 'credit_card', 'loan'] as const
export type AccountType = (typeof ACCOUNT_TYPES)[number]

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  cash: 'Cash',
  e_wallet: 'E-wallet',
  bank: 'Bank',
  credit_card: 'Credit Card',
  loan: 'Loan',
}

/** Display groups: Cash, E-wallet and Bank are asset accounts; Credit Card and Loan are credit accounts (spec 7, 7.1). */
export const isCreditType = (t: AccountType) => isCreditAccountType(t)
/** Credit limit: Credit Card only. Due day: Credit Card and Loan (spec 7.1). */
export const allowsCreditLimit = (t: AccountType) => t === 'credit_card'
export const allowsDueDay = (t: AccountType) => t === 'credit_card' || t === 'loan'

export const ACCOUNT_GROUP_LABELS = { cash_bank: 'Cash & bank', credit_loans: 'Credit cards & loans' } as const
export const CREDIT_GROUP_NOTE = 'Shown as what you owe. Record a payment as a transfer into the account: it lowers what you owe and is not spending.'

/**
 * Accounts split into the two display groups, each keeping the order it was given (the server's creation order).
 * A group with no accounts is omitted. Anything that is not a credit type lands in Cash & bank, so an account can
 * never disappear from the page. No totals: this only partitions.
 */
export function groupAccounts<A extends { type: AccountType }>(accounts: readonly A[]): { id: keyof typeof ACCOUNT_GROUP_LABELS; label: string; accounts: A[] }[] {
  const groups = [
    { id: 'cash_bank' as const, label: ACCOUNT_GROUP_LABELS.cash_bank, accounts: accounts.filter((a) => !isCreditType(a.type)) },
    { id: 'credit_loans' as const, label: ACCOUNT_GROUP_LABELS.credit_loans, accounts: accounts.filter((a) => isCreditType(a.type)) },
  ]
  return groups.filter((g) => g.accounts.length > 0)
}

/** "Below zero" is shown for Cash, E-wallet and Bank only. A negative Credit Card or Loan balance is what is owed (spec 7.1) and gets no badge. */
export const isBelowZeroAsset = (a: Pick<Account, 'type' | 'currentBalanceMinor'>) => !isCreditType(a.type) && a.currentBalanceMinor < 0

/**
 * Whether an account's type and opening balance are locked and whether it may be deleted. The server only knows
 * transactions it has (`hasTransactions`); a transaction still waiting in the outbox counts too, or the account would
 * look unused. `pendingIds` comes from pendingAccountUse (the outbox's own rules).
 */
export function accountLock(a: Pick<Account, 'id' | 'hasTransactions'>, pendingIds: ReadonlySet<string>) {
  const pendingOnly = !a.hasTransactions && pendingIds.has(a.id)
  return { locked: a.hasTransactions || pendingOnly, pendingOnly, canDelete: !a.hasTransactions && !pendingOnly }
}

/** Why type and opening balance are locked. Two different reasons, so two different sentences; one place so card and dialog agree. */
export const LOCK_NOTE = {
  server: 'Account type and opening balance are locked because this account has transactions.',
  pending: 'Account type and opening balance are locked until pending transactions sync.',
} as const
export const DELETE_NOTE = { server: "It can't be deleted.", pending: "It can't be deleted until they sync." } as const
export const lockNote = (pendingOnly: boolean) => (pendingOnly ? LOCK_NOTE.pending : LOCK_NOTE.server)

/** UX only (the database policies decide). An owner looking at a saved snapshot cannot write, so nothing is offered. */
export const canManageAccounts = (role: string, showingSnapshot: boolean) => role === 'owner' && !showingSnapshot

export interface Account {
  id: string
  walletId: string
  name: string
  type: AccountType
  openingBalanceMinor: Minor
  holder: string | null
  currency: Currency
  /** Computed server-side by `account_summaries`: opening + income - expense - transfers out + transfers in. */
  currentBalanceMinor: Minor
  /** Once true, only name/holder are editable and the account cannot be deleted (DB enforces it too). */
  hasTransactions: boolean
  /** Credit Card only (spec 7.1). Absent in a snapshot saved before the field existed: treated as no limit. */
  creditLimitMinor?: Minor | null
  /** Credit Card and Loan, 1 to 31. Absent in an older snapshot: treated as no due day. */
  dueDay?: number | null
}

/** One row of the `account_summaries` RPC (server-side aggregate; domain `accountBalance()` is its reference). */
export interface AccountSummaryRow {
  account_id: string
  wallet_id: string
  account_name: string
  account_type: string
  holder: string | null
  currency: string
  opening_balance_minor: number
  current_balance_minor: number
  has_transactions: boolean
  credit_limit_minor: number | null
  due_day: number | null
}

export function accountFromSummary(r: AccountSummaryRow): Account {
  return {
    id: r.account_id,
    walletId: r.wallet_id,
    name: r.account_name,
    type: r.account_type as AccountType,
    openingBalanceMinor: assertMinor(r.opening_balance_minor),
    holder: r.holder,
    currency: r.currency as Currency,
    currentBalanceMinor: assertMinor(r.current_balance_minor),
    hasTransactions: r.has_transactions,
    creditLimitMinor: r.credit_limit_minor === null || r.credit_limit_minor === undefined ? null : assertMinor(r.credit_limit_minor),
    dueDay: r.due_day ?? null,
  }
}

export interface NewAccountInput {
  name: string
  type: string
  openingBalance: string
  holder: string
  /** Credit Card only. Ignored for every other type. */
  creditLimit?: string
  /** Credit Card and Loan. Ignored for asset types. */
  dueDay?: string
}

export interface NewAccount {
  name: string
  type: AccountType
  openingBalanceMinor: Minor
  holder: string | null
  creditLimitMinor: Minor | null
  dueDay: number | null
}

/** Mirrors the DB CHECKs (name/holder 1-50 after trim; only credit_card/loan may start negative; limit > 0 on a card; due day 1-31 on a card or loan). */
export function parseNewAccount(i: NewAccountInput): { ok: true; value: NewAccount } | { ok: false; error: string } {
  const name = i.name.trim()
  if (!name) return { ok: false, error: 'Enter an account name.' }
  if (name.length > 50) return { ok: false, error: 'Account name must be 50 characters or fewer.' }
  if (!(ACCOUNT_TYPES as readonly string[]).includes(i.type)) return { ok: false, error: 'Choose an account type.' }
  const type = i.type as AccountType
  const holder = i.holder.trim() || null
  if (holder && holder.length > 50) return { ok: false, error: 'Holder must be 50 characters or fewer.' }
  let openingBalanceMinor: Minor
  try {
    openingBalanceMinor = assertMinor(parseMinor(i.openingBalance.trim() || '0'))
  } catch {
    return { ok: false, error: 'Enter a valid opening balance, e.g. 10000 or 250.50.' }
  }
  if (openingBalanceMinor < 0 && type !== 'credit_card' && type !== 'loan') {
    return { ok: false, error: 'Only Credit Card and Loan accounts can start with a negative balance.' }
  }
  let creditLimitMinor: Minor | null = null
  const limitText = (i.creditLimit ?? '').trim()
  if (allowsCreditLimit(type) && limitText) {
    try {
      creditLimitMinor = assertMinor(parseMinor(limitText))
    } catch {
      return { ok: false, error: 'Enter a valid credit limit, e.g. 50000 or 25000.50.' }
    }
    if (creditLimitMinor <= 0) return { ok: false, error: 'The credit limit must be greater than zero.' }
  }
  let dueDay: number | null = null
  const dayText = (i.dueDay ?? '').trim()
  if (allowsDueDay(type) && dayText) {
    if (!/^\d{1,2}$/.test(dayText) || Number(dayText) < 1 || Number(dayText) > 31) return { ok: false, error: 'The due day must be a day of the month, 1 to 31.' }
    dueDay = Number(dayText)
  }
  return { ok: true, value: { name, type, openingBalanceMinor, holder, creditLimitMinor, dueDay } }
}

/**
 * Columns an edit may send: after the first transaction name/holder plus credit limit and due day (the DB rejects type and
 * opening balance then). The limit and due day are not part of the history lock (spec 7.1), so they are always sent.
 */
export function accountUpdatePatch(a: Pick<Account, 'hasTransactions'>, v: NewAccount) {
  const credit = { credit_limit_minor: v.creditLimitMinor, due_day: v.dueDay }
  return a.hasTransactions
    ? { name: v.name, holder: v.holder, ...credit }
    : { name: v.name, type: v.type, opening_balance_minor: v.openingBalanceMinor, holder: v.holder, ...credit }
}

/** Form text for the two optional credit fields of an account being edited. */
export const creditFormValues = (a: Pick<Account, 'creditLimitMinor' | 'dueDay'>) => ({
  creditLimit: a.creditLimitMinor === null || a.creditLimitMinor === undefined ? '' : formatMinor(a.creditLimitMinor),
  dueDay: a.dueDay === null || a.dueDay === undefined ? '' : String(a.dueDay),
})
