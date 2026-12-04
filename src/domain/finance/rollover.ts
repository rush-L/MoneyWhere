import { add, sub, type Minor } from './money'
import { spendingByBudgetCategory, type CategoryRef } from './budget'
import type { Transaction } from './transaction'

/**
 * Budget rollover (spec section 12.1). Pure: carry-over is always computed from budgets and spending, never stored.
 *   leftover(M) = limit(M) - spent(M)               (negative when overspent; both directions carry)
 *   carryIn(M)  = leftover(M-1) when M-1 has a budget for the same category with rollover on, else 0
 *   limit(M)    = amount(M) + carryIn(M)
 * A month without a budget for the category, or with rollover off, ends the chain.
 */

/** What rollover needs from a budget. `rollover` may be missing on data saved before the feature: that reads as off. */
export interface RolloverBudget {
  categoryId: string
  month: string // YYYY-MM-01
  amountMinor: Minor
  rollover?: boolean
}

export interface RolloverLine {
  categoryId: string
  month: string
  amount: Minor
  carryIn: Minor
  /** amount + carryIn; may be zero or negative when carried overspending is at least the amount. */
  limit: Minor
  /** This budget's own setting. */
  rollover: boolean
  /** Rollover is on but the next month has no budget for the category, so this month's leftover goes nowhere. */
  notCarried: boolean
}

/** "YYYY-MM-01" shifted by whole months, on the numbers (no Date, no timezone). */
function shiftMonthKey(month: string, by: number): string {
  const idx = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + by
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}-01`
}

const keyOf = (categoryId: string, month: string) => `${categoryId}|${month}`
const indexOf = (budgets: readonly RolloverBudget[]) => new Map(budgets.map((b) => [keyOf(b.categoryId, b.month), b]))

/**
 * The months before `month` whose budgets feed `categoryId`'s carry-in, earliest first. Walks back one month at a
 * time (a loop, not recursion) while the earlier month has a budget for the category with rollover on.
 */
function chainBefore(index: ReadonlyMap<string, RolloverBudget>, categoryId: string, month: string): RolloverBudget[] {
  const chain: RolloverBudget[] = []
  for (let m = shiftMonthKey(month, -1); ; m = shiftMonthKey(m, -1)) {
    const b = index.get(keyOf(categoryId, m))
    if (!b || b.rollover !== true) break
    chain.push(b)
  }
  return chain.reverse()
}

/** Expense spend per (month, top-level category) from rows (already one wallet's, with any pending items applied). Memoised per month. */
export function spentLookup(
  rows: readonly Pick<Transaction, 'type' | 'amount_minor' | 'category_id' | 'date'>[],
  categories: readonly CategoryRef[],
): (month: string, categoryId: string) => Minor {
  const byMonth = new Map<string, Map<string, Minor>>()
  return (month, categoryId) => {
    let m = byMonth.get(month)
    if (!m) byMonth.set(month, (m = spendingByBudgetCategory(rows, categories, month)))
    return m.get(categoryId) ?? 0
  }
}

/**
 * The earliest month whose spending a carry into `month` needs, or null when no budget of `month` has a carry-in chain
 * (so nothing earlier has to be loaded). `budgets` is one wallet's budgets for all months.
 */
export function chainStartMonth(budgets: readonly RolloverBudget[], month: string): string | null {
  const index = indexOf(budgets)
  let start: string | null = null
  for (const b of budgets) {
    if (b.month !== month) continue
    const first = chainBefore(index, b.categoryId, month)[0]
    if (first && (start === null || first.month < start)) start = first.month
  }
  return start
}

/**
 * Amount, carry-in and limit of every budget of `month`. `spentOf` gives the spend of a category in a month (see
 * spentLookup). Chains are walked iteratively, earliest month first, so a long chain cannot overflow the stack.
 */
export function computeRollover(budgets: readonly RolloverBudget[], spentOf: (month: string, categoryId: string) => Minor, month: string): RolloverLine[] {
  const index = indexOf(budgets)
  return budgets
    .filter((b) => b.month === month)
    .map((b) => {
      let carry: Minor = 0
      for (const earlier of chainBefore(index, b.categoryId, month)) {
        carry = sub(add(earlier.amountMinor, carry), spentOf(earlier.month, b.categoryId)) // leftover of that month
      }
      const rollover = b.rollover === true
      return {
        categoryId: b.categoryId,
        month,
        amount: b.amountMinor,
        carryIn: carry,
        limit: add(b.amountMinor, carry),
        rollover,
        notCarried: rollover && !index.has(keyOf(b.categoryId, shiftMonthKey(month, 1))),
      }
    })
}

/** carryIn per category, the shape summarizeBudgets takes. */
export const carryInByCategory = (lines: readonly RolloverLine[]): Map<string, Minor> => new Map(lines.map((l) => [l.categoryId, l.carryIn]))
