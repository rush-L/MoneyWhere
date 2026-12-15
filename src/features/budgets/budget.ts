import { assertMinor, parseMinor, type BudgetLine, type Minor, type RolloverBudget } from '../../domain/finance'

export interface Budget {
  id: string
  walletId: string
  categoryId: string
  month: string // canonical first-of-month date, YYYY-MM-01
  amountMinor: Minor
  /** Carry this month's leftover into next month's budget for the same category (spec 12.1). */
  rollover: boolean
  /** Server version for offline changes (raised by every update). Missing on snapshots saved before offline budget writes. */
  version?: number
}

export interface BudgetRow {
  id: string
  wallet_id: string
  category_id: string
  month: string
  amount_minor: number
  /** Missing on rows or snapshots from before the setting existed: reads as off. */
  rollover?: boolean
  version?: number
}

export const BUDGET_COLUMNS = 'id, wallet_id, category_id, month, amount_minor, rollover, version'

export const budgetFromRow = (r: BudgetRow): Budget => ({
  id: r.id, walletId: r.wallet_id, categoryId: r.category_id, month: r.month, amountMinor: r.amount_minor, rollover: r.rollover === true,
  ...(r.version === undefined ? {} : { version: Number(r.version) }),
})

// Months are "YYYY-MM-01" strings; arithmetic is on the numbers, never on a Date in local time.

/**
 * Budgets paired with their domain status line, in the domain's order (most used first). Joins only; every figure
 * comes from summarizeBudgets. One budget per category and month is a database rule, so the category is the key.
 */
export function budgetRows(budgets: readonly Budget[], lines: readonly BudgetLine[]): { budget: Budget; line: BudgetLine }[] {
  const byCategory = new Map(budgets.map((b) => [b.categoryId, b]))
  return lines.flatMap((line) => {
    const budget = byCategory.get(line.categoryId)
    return budget ? [{ budget, line }] : []
  })
}

/** What the domain's rollover functions read from a budget. `rollover` may be missing on old snapshots: that reads as off. */
export const toRolloverBudget = (b: Budget): RolloverBudget => ({ categoryId: b.categoryId, month: b.month, amountMinor: b.amountMinor, rollover: b.rollover === true })

/** The add form starts with the setting of the same category's budget in the previous month, and off when there is none (spec 12.1). */
export const defaultRollover = (budgets: readonly Budget[], categoryId: string, month: string): boolean =>
  budgets.some((b) => b.categoryId === categoryId && b.month === shiftMonth(month, -1) && b.rollover === true)

/**
 * The note on a budget whose rollover is on but whose next month has no budget for the category (spec 12.1). `now`
 * decides current/future versus past, on the same local calendar month the rest of the app uses.
 */
export function notCarriedNote(month: string, now = new Date()): string {
  return month >= currentMonth(now) ? "Carries into next month's budget, if one is set" : 'Leftover not carried: no budget in the next month'
}

export const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])-01$/.test(s)

/** Current month in the user's local calendar. */
export function currentMonth(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
}

export function shiftMonth(month: string, by: number): string {
  const idx = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + by
  return `${String(Math.floor(idx / 12)).padStart(4, '0')}-${String((idx % 12) + 1).padStart(2, '0')}-01`
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const monthLabel = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

export interface BudgetInput {
  categoryId: string
  month: string // YYYY-MM-01 (the form converts <input type="month"> by appending -01)
  amount: string
  rollover?: boolean // the owner's "Carry over to next month" choice; off when absent
}

/** Amount alone (also used by edit). Returns the minor units, or an error message. */
export function parseBudgetAmount(raw: string): Minor | string {
  let n: Minor
  try {
    n = assertMinor(parseMinor(raw.trim()))
  } catch {
    return 'Enter a valid amount, e.g. 8000 or 250.50.'
  }
  return n > 0 ? n : 'Budget must be greater than zero.'
}

/** Mirrors the DB CHECKs. `topLevelIds` limits the category (the DB trigger is the real guard). */
export function parseBudget(
  i: BudgetInput,
  topLevelIds: readonly string[],
): { ok: true; value: { category_id: string; month: string; amount_minor: Minor; rollover: boolean } } | { ok: false; error: string } {
  if (!topLevelIds.includes(i.categoryId)) return { ok: false, error: 'Choose a top-level category.' }
  if (!isMonth(i.month)) return { ok: false, error: 'Choose the budget month.' }
  const amount_minor = parseBudgetAmount(i.amount)
  if (typeof amount_minor === 'string') return { ok: false, error: amount_minor }
  return { ok: true, value: { category_id: i.categoryId, month: i.month, amount_minor, rollover: i.rollover === true } }
}
