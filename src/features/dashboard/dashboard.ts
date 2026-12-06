import { availableToSpend, carryInByCategory, computeRollover, creditLimitInfo, dueLabel, hasCreditAccount, isCreditAccountType, isDueSoon, monthlyIncome, nextDueDate, overReservedAccounts, spendingByBudgetCategory, spentLookup, summarizeBudgets, walletTotals, type BudgetLine, type Minor, type OverReserved } from '../../domain/finance'
import type { Account } from '../accounts/account'
import { toRolloverBudget, type Budget } from '../budgets/budget'
import type { CarryData } from '../budgets/carry'
import type { SpendRow } from '../budgets/budgetService'
import { colorOf, type Category, type CategoryColor } from '../categories/category'
import type { SplitBaseline } from '../split/split'
import type { IncomePlansBaseline } from '../incomePlans/incomePlans'
import { syncCounts } from '../offline/syncLabels'
import type { FundsBaseline, FundsFigures } from '../reserved/reserved'
import { todayLocal } from '../transactions/transaction'
import { activeWallets, type Wallet } from '../wallets/wallet'

export const ATTENTION_COUNT = 3

export interface DashboardData {
  month: string
  accountCount: number
  /** Sum of the asset accounts (Cash, E-wallet, Bank), spec 8.1. */
  totalBalance: Minor
  /** Minus the sum of the credit accounts' balances: what is owed, negative when they are in credit overall. */
  owed: Minor
  /** Total Balance - Owed = the sum of every account. */
  netWorth: Minor
  /** Owed and Net Worth are shown only when the wallet has a credit account. */
  hasCredit: boolean
  /** Cards over their limit and credit accounts with something owed that fall due within 7 days (spec 7.1). */
  creditAttention: CreditAttention[]
  /** Reserved funds (spec 12.3). null when the wallet has no fund, or the funds are unknown (a snapshot saved before they existed): nothing is shown then, never ₱0. */
  reserved: ReservedFigures | null
  totalBudgeted: Minor
  /** Every expense in the month, budgeted or not. */
  totalSpent: Minor
  /** The part of totalSpent in categories that have a budget. */
  budgetedSpent: Minor
  /** All income in the month; transfers never count. */
  monthlyIncome: Minor
  totalRemaining: Minor
  budgetCount: number
  /** False when the earlier months a carry needs were never loaded (a snapshot from before rollover): limits then show the amounts only and the page says so. Never silently zero. */
  carryAvailable: boolean
  /** The most urgent budgets only (ATTENTION_COUNT). */
  attention: (BudgetLine & { name: string; color: CategoryColor | null })[]
  /** Every budget of the month, most urgent first, with its name: the Notifications centre needs them all (spec 16). */
  budgetLines: (BudgetLine & { name: string; color: CategoryColor | null })[]
}

export interface ReservedFigures {
  /** The sum of the Reserved of every fund of the wallet. */
  reserved: Minor
  /** Total Balance - Reserved; negative when over-reserved. */
  available: Minor
  /** Reserved on each asset account that holds a fund. */
  byAccount: Record<string, Minor>
  overReserved: OverReserved[]
}

export type CreditAttention =
  | { kind: 'over-limit'; accountId: string; name: string; used: Minor; limit: Minor; overBy: Minor }
  | { kind: 'due-soon'; accountId: string; name: string; owed: Minor; label: string; /** The next due date, YYYY-MM-DD. */ dueDate: string }

/** Server baseline for one wallet-month. `confirmed`: unsynced outbox ids the server already has (counted once). */
export interface DashboardInputs {
  month: string
  accounts: readonly Account[]
  budgets: readonly Budget[]
  spend: readonly SpendRow[]
  /** Month's income rows. Optional only so snapshots cached before this field existed still load (they revalidate). */
  income?: readonly SpendRow[]
  /** Rollover data (spec 12.1). Optional only so snapshots cached before the feature still load: without it the carry is unavailable (they revalidate). */
  carry?: CarryData
  categories: readonly Category[]
  confirmed: readonly string[]
  /** The wallet's funds, entries and linked expenses (spec 12.3), saved with this snapshot. Optional only so snapshots cached before the feature still load: without it no Reserved figure is shown (they revalidate). */
  funds?: FundsBaseline
  /** The wallet's split expenses and settlements (spec 9.6), saved with this snapshot. Optional only so snapshots cached before the feature still load: without it the Balances card says "Balances need a connection" (they revalidate). */
  splits?: SplitBaseline
  /** The wallet's income plans and allocations (spec 12.4), saved with this snapshot so the Plans view works offline. Optional only so snapshots cached before the feature still load (they revalidate); the Plans view then says "Plans need a connection", never "No plans yet". */
  incomePlans?: IncomePlansBaseline
}

/** Pure projection of already-loaded data; every number comes from the finance domain. `fundFigures`: the funds' figures with pending items (null/absent = unknown or none). */
export function buildDashboard(i: Omit<DashboardInputs, 'confirmed' | 'funds' | 'splits' | 'incomePlans'> & { fundFigures?: FundsFigures | null }, today: string = todayLocal()): DashboardData {
  // `spend` may hold expense, income and transfer rows (after the pending projection): each domain function keeps only its own type.
  // Chain rows (carry.spend) must already be inside `spend` for the carry, like pending items (see projectDashboard); the month's own figures filter by month.
  const lines = i.carry ? computeRollover(i.carry.budgets.map(toRolloverBudget), spentLookup(i.spend, i.categories), i.month) : null
  const sum = summarizeBudgets(i.budgets, spendingByBudgetCategory(i.spend, i.categories, i.month), lines ? carryInByCategory(lines) : undefined)
  const nameOf = new Map(i.categories.map((c) => [c.id, c.name]))
  const colorByCategory = new Map(i.categories.map((c) => [c.id, colorOf(c, i.categories)]))
  const budgetLines = sum.lines.map((l) => ({ ...l, name: nameOf.get(l.categoryId) ?? 'Category', color: colorByCategory.get(l.categoryId) ?? null }))
  const totals = walletTotals(i.accounts)
  return {
    month: i.month,
    accountCount: i.accounts.length,
    ...totals,
    hasCredit: hasCreditAccount(i.accounts),
    creditAttention: creditAttention(i.accounts, today),
    reserved: reservedFigures(i.fundFigures, i.accounts, totals.totalBalance),
    totalBudgeted: sum.totalBudgeted,
    totalSpent: sum.totalSpent,
    budgetedSpent: sum.budgetedSpent,
    monthlyIncome: monthlyIncome([...i.spend, ...(i.income ?? [])], i.month),
    totalRemaining: sum.totalRemaining,
    budgetCount: sum.lines.length,
    carryAvailable: i.carry !== undefined,
    attention: budgetLines.slice(0, ATTENTION_COUNT),
    budgetLines,
  }
}

/** Shown only when the wallet has at least one fund (spec 12.3). Over-reserved lists asset accounts only: funds are never held on a credit account. */
function reservedFigures(f: FundsFigures | null | undefined, accounts: readonly Account[], totalBalance: Minor): ReservedFigures | null {
  if (!f || f.funds.length === 0) return null
  const asset = accounts.filter((a) => !isCreditAccountType(a.type))
  return { reserved: f.reserved, available: availableToSpend(totalBalance, f.reserved), byAccount: Object.fromEntries(f.byAccount), overReserved: overReservedAccounts(asset, f.byAccount) }
}

/** Over-limit cards first, then payments due soon; each in the order the accounts were given. Balances are the pending-aware ones. */
function creditAttention(accounts: readonly Account[], today: string): CreditAttention[] {
  const credit = accounts.filter((a) => isCreditAccountType(a.type))
  const over = credit.flatMap((a): CreditAttention[] => {
    if (a.type !== 'credit_card' || !a.creditLimitMinor) return []
    const l = creditLimitInfo(a.creditLimitMinor, a.currentBalanceMinor)
    return l.status === 'over' ? [{ kind: 'over-limit', accountId: a.id, name: a.name, used: l.used, limit: l.limit, overBy: Math.max(0, -l.available) }] : []
  })
  const due = credit.flatMap((a): CreditAttention[] => {
    const label = dueLabel(a.dueDay ?? null, a.currentBalanceMinor, today)
    return label && isDueSoon(a.dueDay ?? null, a.currentBalanceMinor, today) ? [{ kind: 'due-soon', accountId: a.id, name: a.name, owed: -a.currentBalanceMinor, label, dueDate: nextDueDate(a.dueDay as number, today) }] : []
  })
  return [...over, ...due]
}

export const ALL_ARCHIVED_MESSAGE = 'All your wallets are archived. Open Wallets to view or unarchive them.'

/** Saved wallet if still present and active, else the first active one; null when there is none. Archived wallets are never selectable (spec section 5). */
export const pickWallet = (wallets: readonly Wallet[], savedId: string | null): Wallet | null => {
  const active = activeWallets(wallets)
  return active.find((w) => w.id === savedId) ?? active[0] ?? null
}

export type AttentionLine = DashboardData['attention'][number]
export type Alert =
  | { kind: 'sync-issue'; count: number }
  | { kind: 'overspent'; lines: AttentionLine[] }
  | { kind: 'credit'; items: CreditAttention[] }
  | { kind: 'over-reserved'; items: OverReserved[] }
  | { kind: 'pending'; count: number }
  | { kind: 'no-budgets' }

/** Contextual alerts only: an empty list means nothing needs attention (the section is then not shown). Pending outbox items are never counted as synced. */
export function attentionAlerts(d: DashboardData, items: readonly { wallet_id: string; status: string }[], walletId: string): Alert[] {
  const { issues, pending } = syncCounts(items, walletId)
  const over = d.attention.filter((l) => l.over)
  const out: Alert[] = []
  if (issues) out.push({ kind: 'sync-issue', count: issues })
  if (over.length) out.push({ kind: 'overspent', lines: over })
  if (d.creditAttention.length) out.push({ kind: 'credit', items: d.creditAttention })
  if (d.reserved && d.reserved.overReserved.length) out.push({ kind: 'over-reserved', items: d.reserved.overReserved })
  if (pending) out.push({ kind: 'pending', count: pending })
  if (d.budgetCount === 0) out.push({ kind: 'no-budgets' })
  return out
}
