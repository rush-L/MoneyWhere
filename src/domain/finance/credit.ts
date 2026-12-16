import { accountBalance } from './balance'
import { calculateBudgetStatus } from './budget'
import { add, assertMinor, sub, type Minor } from './money'
import { dayInMonthOf, daysBetween, monthEndDate, addDays } from './recurring'
import type { Transaction } from './transaction'

/**
 * Credit cards and loans (spec 7.1) and wallet totals / Net Worth (spec 8.1). Pure. Balances are signed and stored
 * as they always were; a negative balance on a credit account is what is owed. Only the display differs.
 */

/** Credit Card and Loan are credit accounts; Cash, E-wallet and Bank are asset accounts. */
export const CREDIT_ACCOUNT_TYPES: readonly string[] = ['credit_card', 'loan']
export const isCreditAccountType = (type: string): boolean => CREDIT_ACCOUNT_TYPES.includes(type)

/** A credit account's payment counts as due soon (Needs attention) within this many days. */
export const DUE_SOON_DAYS = 7

/** What the totals need from an account. */
export interface BalancedAccount {
  type: string
  currentBalanceMinor: Minor
}

export interface WalletTotals {
  /** Sum of the asset accounts. An overdrawn asset account counts with its negative balance. */
  totalBalance: Minor
  /** Minus the sum of the credit accounts. Positive when money is owed, negative when the credit accounts are in credit overall. */
  owed: Minor
  /** Sum of every account = totalBalance - owed. */
  netWorth: Minor
}

export function walletTotals(accounts: readonly BalancedAccount[]): WalletTotals {
  let assets: Minor = 0
  let credit: Minor = 0
  for (const a of accounts) {
    if (isCreditAccountType(a.type)) credit = add(credit, a.currentBalanceMinor)
    else assets = add(assets, a.currentBalanceMinor)
  }
  return { totalBalance: assets, owed: sub(0, credit), netWorth: add(assets, credit) }
}

/** Sum of per-wallet totals (never a second formula). */
export const addTotals = (a: WalletTotals, b: WalletTotals): WalletTotals => ({
  totalBalance: add(a.totalBalance, b.totalBalance),
  owed: add(a.owed, b.owed),
  netWorth: add(a.netWorth, b.netWorth),
})

export const hasCreditAccount = (accounts: readonly Pick<BalancedAccount, 'type'>[]): boolean => accounts.some((a) => isCreditAccountType(a.type))

export type CreditState = 'owed' | 'paid_off' | 'in_credit'
export interface CreditDisplay {
  state: CreditState
  /** Always >= 0: what is owed, or what is in credit. 0 when paid off. */
  amount: Minor
}

/** Owed / Paid off / In credit from a signed balance. Never a negative amount. */
export function creditDisplay(balance: Minor): CreditDisplay {
  assertMinor(balance)
  if (balance < 0) return { state: 'owed', amount: -balance }
  if (balance === 0) return { state: 'paid_off', amount: 0 }
  return { state: 'in_credit', amount: balance }
}

/** The wallet-level Owed figure as display: negative owed means the credit accounts are in credit. */
export const owedDisplay = (owed: Minor): CreditDisplay => creditDisplay(-owed)

export type LimitStatus = 'normal' | 'warning' | 'over'
export interface CreditLimitInfo {
  limit: Minor
  /** Owed for the card, or 0 when it is paid off or in credit. */
  used: Minor
  /** limit - used; negative when over the limit. */
  available: Minor
  /** Unrounded; null only for a limit of zero or below, which a stored limit never is. */
  percentUsed: number | null
  status: LimitStatus
}

/** Same thresholds as budgets (normal < 80%, warning 80% to < 100%, exactly 100% and above is over), same exact integer test. */
export function creditLimitInfo(limit: Minor, balance: Minor): CreditLimitInfo {
  const used = Math.max(0, -assertMinor(balance))
  const s = calculateBudgetStatus(limit, used)
  return { limit, used, available: s.remaining, percentUsed: s.percentUsed, status: s.status === 'exceeded' ? 'over' : s.status }
}

/** The next due date for a due day (1 to 31): this month's if it is today or later, else next month's. 29 to 31 fall on the month's last day. */
export function nextDueDate(dueDay: number, today: string): string {
  const thisMonth = dayInMonthOf(today, dueDay)
  if (thisMonth >= today) return thisMonth
  // the first of next month: the day after this month's last day
  return dayInMonthOf(addDays(monthEndDate(today), 1), dueDay)
}

export const daysUntilDue = (dueDay: number, today: string): number => daysBetween(today, nextDueDate(dueDay, today))

/** "Due today" / "Due tomorrow" / "Due in N days", only while something is owed (balance < 0); otherwise null. */
export function dueLabel(dueDay: number | null, balance: Minor, today: string): string | null {
  if (dueDay === null || balance >= 0) return null
  const n = daysUntilDue(dueDay, today)
  return n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`
}

/** True when something is owed and the next due date is within DUE_SOON_DAYS (today included). */
export const isDueSoon = (dueDay: number | null, balance: Minor, today: string): boolean =>
  dueDay !== null && balance < 0 && daysUntilDue(dueDay, today) <= DUE_SOON_DAYS

export interface OpeningAccount {
  id: string
  type: string
  openingBalanceMinor: Minor
}
/** An account (with whatever else the caller carries, such as its name) and its balance at a month end. */
export type AccountMonthEnd<A extends OpeningAccount = OpeningAccount> = A & { balanceMinor: Minor }

/**
 * Every account's balance at the end of `month` ("YYYY-MM-01"): opening balance plus each transaction dated on or before
 * that month's last day, with the same accountBalance formula as the Dashboard. The opening balance has no date, so an
 * account counts with it in every month. `txs` are one wallet's rows with account ids.
 */
export function monthEndBalances<A extends OpeningAccount>(accounts: readonly A[], txs: readonly (Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'account_id' | 'date' | 'wallet_transfer_leg'> & { destination_account_id?: string | null })[], month: string): AccountMonthEnd<A>[] {
  const end = monthEndDate(month)
  const upTo = txs.filter((t) => t.date <= end) as Transaction[]
  return accounts.map((a) => ({ ...a, balanceMinor: accountBalance(a.id, a.openingBalanceMinor, upTo) }))
}

/** Total Balance, Owed and Net Worth at the end of a month. */
export const monthEndTotals = (accounts: readonly AccountMonthEnd[]): WalletTotals =>
  walletTotals(accounts.map((a) => ({ type: a.type, currentBalanceMinor: a.balanceMinor })))
