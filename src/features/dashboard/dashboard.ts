import { add, carryInByCategory, computeRollover, monthlyIncome, spendingByBudgetCategory, spentLookup, summarizeBudgets, type BudgetLine, type Minor } from '../../domain/finance'
import type { Account } from '../accounts/account'
import { toRolloverBudget, type Budget } from '../budgets/budget'
import type { CarryData } from '../budgets/carry'
import type { SpendRow } from '../budgets/budgetService'
import type { Category } from '../categories/category'
import { syncCounts } from '../offline/syncLabels'
import { activeWallets, type Wallet } from '../wallets/wallet'

export const ATTENTION_COUNT = 3

export interface DashboardData {
  month: string
  accountCount: number
  totalBalance: Minor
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
  attention: (BudgetLine & { name: string })[]
}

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
}

/** Pure projection of already-loaded data; every number comes from the finance domain. */
export function buildDashboard(i: Omit<DashboardInputs, 'confirmed'>): DashboardData {
  // `spend` may hold expense, income and transfer rows (after the pending projection): each domain function keeps only its own type.
  // Chain rows (carry.spend) must already be inside `spend` for the carry, like pending items (see projectDashboard); the month's own figures filter by month.
  const lines = i.carry ? computeRollover(i.carry.budgets.map(toRolloverBudget), spentLookup(i.spend, i.categories), i.month) : null
  const sum = summarizeBudgets(i.budgets, spendingByBudgetCategory(i.spend, i.categories, i.month), lines ? carryInByCategory(lines) : undefined)
  const nameOf = new Map(i.categories.map((c) => [c.id, c.name]))
  return {
    month: i.month,
    accountCount: i.accounts.length,
    totalBalance: i.accounts.reduce((t, a) => add(t, a.currentBalanceMinor), 0),
    totalBudgeted: sum.totalBudgeted,
    totalSpent: sum.totalSpent,
    budgetedSpent: sum.budgetedSpent,
    monthlyIncome: monthlyIncome([...i.spend, ...(i.income ?? [])], i.month),
    totalRemaining: sum.totalRemaining,
    budgetCount: sum.lines.length,
    carryAvailable: i.carry !== undefined,
    attention: sum.lines.slice(0, ATTENTION_COUNT).map((l) => ({ ...l, name: nameOf.get(l.categoryId) ?? 'Category' })),
  }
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
  | { kind: 'pending'; count: number }
  | { kind: 'no-budgets' }

/** Contextual alerts only: an empty list means nothing needs attention (the section is then not shown). Pending outbox items are never counted as synced. */
export function attentionAlerts(d: DashboardData, items: readonly { wallet_id: string; status: string }[], walletId: string): Alert[] {
  const { issues, pending } = syncCounts(items, walletId)
  const over = d.attention.filter((l) => l.over)
  const out: Alert[] = []
  if (issues) out.push({ kind: 'sync-issue', count: issues })
  if (over.length) out.push({ kind: 'overspent', lines: over })
  if (pending) out.push({ kind: 'pending', count: pending })
  if (d.budgetCount === 0) out.push({ kind: 'no-budgets' })
  return out
}
