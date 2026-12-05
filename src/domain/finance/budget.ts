import { add, assertMinor, sub, type Minor } from './money'
import type { Transaction } from './transaction'

/** Just what rollup needs from a category. */
export interface CategoryRef {
  id: string
  parentId: string | null
}

export interface BudgetStatus {
  /** The limit: the budget amount plus any carry-over (spec 12.1). */
  budget: Minor
  spent: Minor
  remaining: Minor // negative when over budget
  /** Unrounded; 68.75 means 68.75%. Round only for display. null when the limit is zero or below: no percentage exists. */
  percentUsed: number | null
  /** normal < 80% used, warning 80% to < 100%, exceeded >= 100% (exactly 100% is exceeded). */
  status: BudgetThreshold
  over: boolean // status === 'exceeded'
}

export type BudgetThreshold = 'normal' | 'warning' | 'exceeded'

/** Exact integer comparison (BigInt), so the 80% / 100% boundaries never depend on float rounding. */
function thresholdOf(budget: Minor, spent: Minor): BudgetThreshold {
  if (spent >= budget) return 'exceeded'
  return BigInt(spent) * 5n >= BigInt(budget) * 4n ? 'warning' : 'normal'
}

/** `budget` is the limit (amount + carry-over). A limit of zero or below is Exceeded from the start, with no percentage. */
export function calculateBudgetStatus(budget: Minor, spent: Minor): BudgetStatus {
  assertMinor(budget)
  if (budget <= 0) return { budget, spent, remaining: sub(budget, spent), percentUsed: null, status: 'exceeded', over: true }
  const status = thresholdOf(budget, spent)
  return { budget, spent, remaining: sub(budget, spent), percentUsed: (spent * 100) / budget, status, over: status === 'exceeded' }
}

/**
 * Expense spending per TOP-LEVEL category over the dates `inRange` accepts. A subcategory expense counts toward its
 * parent, a direct top-level expense toward itself; each expense lands in exactly one bucket. Income and transfers are
 * ignored, and so is an expense whose category is unknown. `txs` must already be one wallet's (Transaction has no wallet_id).
 * Dates are YYYY-MM-DD strings, so range tests are plain string compares: no Date, no timezone.
 */
export function spendingByTopCategory(
  txs: readonly Pick<Transaction, 'type' | 'amount_minor' | 'category_id' | 'date'>[],
  categories: readonly CategoryRef[],
  inRange: (date: string) => boolean,
): Map<string, Minor> {
  const parentOf = new Map(categories.map((c) => [c.id, c.parentId]))
  const out = new Map<string, Minor>()
  for (const t of txs) {
    if (t.type !== 'expense' || !t.category_id || !inRange(t.date)) continue
    if (!parentOf.has(t.category_id)) continue
    const top = parentOf.get(t.category_id) ?? t.category_id
    out.set(top, add(out.get(top) ?? 0, t.amount_minor))
  }
  return out
}

/**
 * Expense spending per TOP-LEVEL category for one month ("YYYY-MM-01"): spendingByTopCategory over that month.
 * Income, transfers and other months are ignored. The month test is a prefix compare: no Date, no timezone.
 */
export function spendingByBudgetCategory(
  txs: readonly Pick<Transaction, 'type' | 'amount_minor' | 'category_id' | 'date'>[],
  categories: readonly CategoryRef[],
  month: string,
): Map<string, Minor> {
  const prefix = month.slice(0, 7)
  return spendingByTopCategory(txs, categories, (d) => d.startsWith(prefix))
}

/**
 * Income total for one month ("YYYY-MM-01"). Only income counts: expenses and transfers never do.
 * `txs` must already be one wallet's. Same prefix-compare month test as spendingByBudgetCategory.
 */
export function monthlyIncome(txs: readonly Pick<Transaction, 'type' | 'amount_minor' | 'date'>[], month: string): Minor {
  const prefix = month.slice(0, 7)
  let total: Minor = 0
  for (const t of txs) if (t.type === 'income' && t.date.startsWith(prefix)) total = add(total, t.amount_minor)
  return total
}

export interface IncomeByCategory {
  /** Income per income category id (flat: no roll-up). */
  byCategory: Map<string, Minor>
  /** Income with no category, kept in its own bucket. */
  uncategorized: Minor
}

/**
 * Income of one month ("YYYY-MM-01") split per income category, with income that has no category in `uncategorized`.
 * byCategory + uncategorized always equals monthlyIncome for the same rows. Expenses and transfers never count.
 * `txs` must already be one wallet's.
 */
export function incomeByCategory(
  txs: readonly Pick<Transaction, 'type' | 'amount_minor' | 'category_id' | 'date'>[],
  month: string,
): IncomeByCategory {
  const prefix = month.slice(0, 7)
  const byCategory = new Map<string, Minor>()
  let uncategorized: Minor = 0
  for (const t of txs) {
    if (t.type !== 'income' || !t.date.startsWith(prefix)) continue
    if (t.category_id) byCategory.set(t.category_id, add(byCategory.get(t.category_id) ?? 0, t.amount_minor))
    else uncategorized = add(uncategorized, t.amount_minor)
  }
  return { byCategory, uncategorized }
}

export interface BudgetLine extends BudgetStatus {
  categoryId: string
  /** The budget's own amount; `budget` (from BudgetStatus) is the limit = amount + carryIn. */
  amount: Minor
  carryIn: Minor
}

export interface BudgetSummary {
  /** Sum of the month's limits (amount + carry-over). */
  totalBudgeted: Minor
  /** ALL expense spending in the month (budgeted or not), per spendingByBudgetCategory. */
  totalSpent: Minor
  /** The part of totalSpent that falls in categories with a budget (subcategories roll up to their budgeted parent). */
  budgetedSpent: Minor
  /** Budget capacity left: totalBudgeted - budgetedSpent (unbudgeted spending never reduces it). Negative when over. */
  totalRemaining: Minor
  /** Every budget with its status, most urgent first: no-percentage (limit <= 0) first, then highest percentUsed, then larger overage, then id. */
  lines: BudgetLine[]
}

/** Most urgent first: no percentage (limit <= 0) before any percentage, then higher percentUsed, then larger overage, then id. */
function byUrgency(a: BudgetLine, b: BudgetLine): number {
  if (a.percentUsed !== b.percentUsed) {
    if (a.percentUsed === null) return -1
    if (b.percentUsed === null) return 1
    if (a.percentUsed !== b.percentUsed) return b.percentUsed - a.percentUsed
  }
  return a.remaining - b.remaining || a.categoryId.localeCompare(b.categoryId)
}

/** Month summary from budgets and the per-category spend map. Reuses calculateBudgetStatus; no second percentage formula. */
export function summarizeBudgets(
  budgets: readonly { categoryId: string; amountMinor: Minor }[],
  spentByCategory: ReadonlyMap<string, Minor>,
  /** Carry-in per category (spec 12.1, see computeRollover); a category not listed has none. */
  carryIn: ReadonlyMap<string, Minor> = new Map(),
): BudgetSummary {
  let totalBudgeted: Minor = 0
  let totalSpent: Minor = 0
  let budgetedSpent: Minor = 0
  for (const b of budgets) {
    totalBudgeted = add(totalBudgeted, add(b.amountMinor, carryIn.get(b.categoryId) ?? 0)) // the limit
    budgetedSpent = add(budgetedSpent, spentByCategory.get(b.categoryId) ?? 0)
  }
  for (const s of spentByCategory.values()) totalSpent = add(totalSpent, s)
  const lines = budgets
    .map((b) => {
      const carry = carryIn.get(b.categoryId) ?? 0
      return { categoryId: b.categoryId, amount: b.amountMinor, carryIn: carry, ...calculateBudgetStatus(add(b.amountMinor, carry), spentByCategory.get(b.categoryId) ?? 0) }
    })
    .sort(byUrgency)
  return { totalBudgeted, totalSpent, budgetedSpent, totalRemaining: sub(totalBudgeted, budgetedSpent), lines }
}
