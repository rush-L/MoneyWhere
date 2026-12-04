import {
  add, carryInByCategory, computeRollover, incomeByCategory, monthlyIncome, spendingByBudgetCategory, spentLookup, sub, summarizeBudgets,
  type BudgetLine, type Currency, type Minor, type Transaction,
} from '../../domain/finance'
import { currentMonth, shiftMonth, toRolloverBudget, type Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import { isArchived, type Wallet } from '../wallets/wallet'

/** Server baseline of one wallet for Reports: its whole transaction history, categories and every budget. */
export interface ReportInputs {
  /** Allowlisted fields only (see reportsService). */
  transactions: ReportRow[]
  categories: Category[]
  budgets: Budget[]
  /** Unsynced outbox ids the server already has (counted once). */
  confirmed: string[]
}

/**
 * True when a saved snapshot's budgets predate the rollover setting (a budget without the field): their carry-over can't
 * be known until the wallet is read from the server again, so Reports says so instead of showing amounts as limits.
 */
export const lacksRollover = (budgets: readonly Budget[]): boolean => budgets.some((b) => typeof (b as { rollover?: unknown }).rollover !== 'boolean')

/** What the domain functions read from a row (the Dashboard's rows after the pending projection). */
export type ReportRow = Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'category_id' | 'date'>

export const WINDOW_SIZE = 6
export const UNCATEGORIZED_INCOME = 'Uncategorized income'
export const OTHER_CATEGORIES = 'All other categories'
export const CHART_TOP = 5

// ---- period -------------------------------------------------------------------------------------------------

/** Six (by default) YYYY-MM-01 months, oldest first, ending with `endMonth`. */
export const reportWindow = (endMonth: string, size = WINDOW_SIZE): string[] =>
  Array.from({ length: size }, (_, i) => shiftMonth(endMonth, i - (size - 1)))

/** The window never reaches past the current month. YYYY-MM-01 strings compare in calendar order. */
export const clampEndMonth = (endMonth: string, now = new Date()): string => {
  const cur = currentMonth(now)
  return endMonth > cur ? cur : endMonth
}

export const canStepForward = (endMonth: string, now = new Date()): boolean => shiftMonth(endMonth, 1) <= currentMonth(now)

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const shortMonth = (month: string) => SHORT[Number(month.slice(5, 7)) - 1] ?? ''
/** "Jul – Dec 2026", or "Nov 2026 – Apr 2027" across a year change. */
export function windowLabel(months: readonly string[]): string {
  const first = months[0] ?? ''
  const last = months[months.length - 1] ?? ''
  return first.slice(0, 4) === last.slice(0, 4) ? `${shortMonth(first)} – ${shortMonth(last)} ${last.slice(0, 4)}` : `${shortMonth(first)} ${first.slice(0, 4)} – ${shortMonth(last)} ${last.slice(0, 4)}`
}

// ---- wallet selection (remembered per user on this device) --------------------------------------------------

export const selectionKey = (userId: string) => `moneywhere.reportWallets:${userId}`

/** Stored value -> ids, or null when absent or unreadable (then the default applies). An empty list is a real choice. */
export function parseSelection(raw: string | null): string[] | null {
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  } catch {
    return null
  }
}

/** Saved ids the user still has (others are dropped); with nothing saved, every active wallet. Archived wallets are never default. */
export function resolveSelection(saved: readonly string[] | null, wallets: readonly Wallet[]): string[] {
  if (saved === null) return wallets.filter((w) => !isArchived(w)).map((w) => w.id)
  const have = new Set(wallets.map((w) => w.id))
  return saved.filter((id) => have.has(id))
}

// ---- per wallet ---------------------------------------------------------------------------------------------

export interface MonthFigures {
  month: string
  income: Minor
  spent: Minor
  /** income - spent; negative when spending is higher. */
  net: Minor
  budgetedSpent: Minor
  totalBudgeted: Minor
  totalRemaining: Minor
  exceededCount: number
  budgetCount: number
}

export interface BudgetResult {
  walletId: string
  walletName: string
  categoryId: string
  name: string
  line: BudgetLine
}

/** One category of one wallet over the window. `categoryId` is null for the Uncategorized income bucket. */
export interface RawSeries {
  walletId: string
  walletName: string
  categoryId: string | null
  name: string
  byMonth: Minor[]
}

export interface ReportWallet { id: string; name: string; currency: Currency }

export interface WalletReport {
  wallet: ReportWallet
  months: MonthFigures[]
  expense: RawSeries[]
  income: RawSeries[]
  /** Per window month, every budget set that month with its result (most urgent first). */
  budgets: BudgetResult[][]
}

/**
 * One wallet's report. Every figure comes from the same domain functions as the Dashboard and Budgets
 * (spendingByBudgetCategory, monthlyIncome, computeRollover, summarizeBudgets); this only loops over months and adds.
 * `rows` must already be this wallet's rows with pending outbox items applied (see projectReportRows).
 */
export function buildWalletReport(wallet: ReportWallet, rows: readonly ReportRow[], categories: readonly Category[], budgets: readonly Budget[], months: readonly string[]): WalletReport {
  const nameOf = new Map(categories.map((c) => [c.id, c.name]))
  const expense = new Map<string, RawSeries>()
  const income = new Map<string, RawSeries>()
  const bump = (into: Map<string, RawSeries>, categoryId: string | null, name: string, i: number, amount: Minor) => {
    const key = categoryId ?? ''
    let s = into.get(key)
    if (!s) into.set(key, (s = { walletId: wallet.id, walletName: wallet.name, categoryId, name, byMonth: months.map(() => 0) }))
    s.byMonth[i] = add(s.byMonth[i] ?? 0, amount)
  }
  const budgetsByMonth: BudgetResult[][] = []
  // Every budget of the wallet is here (all months) and so is its whole transaction history, so the carry chain is complete.
  const rolloverBudgets = budgets.map(toRolloverBudget)
  const spentOf = spentLookup(rows, categories)
  const figures = months.map((month, i): MonthFigures => {
    const spend = spendingByBudgetCategory(rows, categories, month)
    // Limits include carry-over, from the same domain function the Dashboard and Budgets use (spec 12.1).
    const sum = summarizeBudgets(budgets.filter((b) => b.month === month), spend, carryInByCategory(computeRollover(rolloverBudgets, spentOf, month)))
    const inc = incomeByCategory(rows, month)
    for (const [id, amount] of spend) bump(expense, id, nameOf.get(id) ?? 'Category', i, amount)
    for (const [id, amount] of inc.byCategory) bump(income, id, nameOf.get(id) ?? 'Category', i, amount)
    if (inc.uncategorized !== 0) bump(income, null, UNCATEGORIZED_INCOME, i, inc.uncategorized)
    budgetsByMonth.push(sum.lines.map((line) => ({ walletId: wallet.id, walletName: wallet.name, categoryId: line.categoryId, name: nameOf.get(line.categoryId) ?? 'Category', line })))
    const incomeTotal = monthlyIncome(rows, month)
    return {
      month,
      income: incomeTotal,
      spent: sum.totalSpent,
      net: sub(incomeTotal, sum.totalSpent),
      budgetedSpent: sum.budgetedSpent,
      totalBudgeted: sum.totalBudgeted,
      totalRemaining: sum.totalRemaining,
      exceededCount: sum.lines.filter((l) => l.over).length,
      budgetCount: sum.lines.length,
    }
  })
  return { wallet, months: figures, expense: [...expense.values()], income: [...income.values()], budgets: budgetsByMonth }
}

// ---- several wallets ----------------------------------------------------------------------------------------

/** A category of one wallet, labelled for display. `key` is wallet + category: never merged across wallets. */
export interface Series {
  key: string
  label: string
  byMonth: Minor[]
  total: Minor
}

export interface CombinedReport {
  kind: 'ok'
  currency: Currency
  months: MonthFigures[]
  expense: Series[]
  income: Series[]
  budgets: BudgetResult[][]
  multiWallet: boolean
  hasTransactions: boolean
  hasBudgets: boolean
}
export type Combined = { kind: 'none' } | { kind: 'mixed-currency'; currencies: Currency[] } | CombinedReport

const sumMonths = (a: MonthFigures, b: MonthFigures): MonthFigures => ({
  month: a.month,
  income: add(a.income, b.income),
  spent: add(a.spent, b.spent),
  net: add(a.net, b.net),
  budgetedSpent: add(a.budgetedSpent, b.budgetedSpent),
  totalBudgeted: add(a.totalBudgeted, b.totalBudgeted),
  totalRemaining: add(a.totalRemaining, b.totalRemaining),
  exceededCount: a.exceededCount + b.exceededCount,
  budgetCount: a.budgetCount + b.budgetCount,
})

function toSeries(raw: readonly RawSeries[], multi: boolean): Series[] {
  return raw.map((s) => ({
    key: `${s.walletId}:${s.categoryId ?? 'uncategorized'}`,
    label: multi ? `${s.name} · ${s.walletName}` : s.name,
    byMonth: s.byMonth,
    total: s.byMonth.reduce((t, v) => add(t, v), 0),
  }))
}

/** Sum of per-wallet figures (never a second formula). Different currencies are never added. */
export function combineReports(reports: readonly WalletReport[]): Combined {
  const [first, ...rest] = reports
  if (!first) return { kind: 'none' }
  const currencies = [...new Set(reports.map((r) => r.wallet.currency))]
  if (currencies.length > 1) return { kind: 'mixed-currency', currencies }
  const multi = reports.length > 1
  const months = rest.reduce((acc, r) => acc.map((x, i) => { const y = r.months[i]; return y ? sumMonths(x, y) : x }), first.months)
  const budgets = first.budgets.map((_, i) => reports.flatMap((r) => r.budgets[i] ?? []))
  return {
    kind: 'ok',
    currency: first.wallet.currency,
    months: months.map((m) => ({ ...m })),
    expense: toSeries(reports.flatMap((r) => r.expense), multi),
    income: toSeries(reports.flatMap((r) => r.income), multi),
    budgets,
    multiWallet: multi,
    hasTransactions: months.some((m) => m.income !== 0 || m.spent !== 0),
    hasBudgets: budgets.some((b) => b.length > 0),
  }
}

// ---- category views -----------------------------------------------------------------------------------------

const byLargest = (a: { label: string; key: string }, b: { label: string; key: string }) => a.label.localeCompare(b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

export interface BreakdownRow { key: string; label: string; amount: Minor; total: Minor }

/** Every category (with any amount in the window): the detail month's amount and the whole-period total, largest first. */
export function breakdown(series: readonly Series[], detailIndex: number): BreakdownRow[] {
  return series
    .map((s) => ({ key: s.key, label: s.label, amount: s.byMonth[detailIndex] ?? 0, total: s.total }))
    .sort((a, b) => b.amount - a.amount || byLargest(a, b))
}

export interface ChartColumn { dataKey: string; label: string }
export interface ChartData {
  columns: ChartColumn[]
  /** One row per month: `month` (YYYY-MM-01), `name` (short label) and one integer minor amount per column. */
  rows: Record<string, string | number>[]
}

/** Display grouping only: the CHART_TOP categories with the largest period total, the rest summed as "All other categories". */
export function chartSeries(series: readonly Series[], months: readonly string[], top = CHART_TOP): ChartData {
  const ranked = [...series].sort((a, b) => b.total - a.total || byLargest(a, b))
  const shown = ranked.slice(0, top)
  const rest = ranked.slice(top)
  const columns: ChartColumn[] = shown.map((s, i) => ({ dataKey: `c${i}`, label: s.label }))
  if (rest.length > 0) columns.push({ dataKey: 'other', label: OTHER_CATEGORIES })
  const rows = months.map((month, i) => {
    const row: Record<string, string | number> = { month, name: shortMonth(month) }
    shown.forEach((s, k) => { row[`c${k}`] = s.byMonth[i] ?? 0 })
    if (rest.length > 0) row.other = rest.reduce((t, s) => add(t, s.byMonth[i] ?? 0), 0)
    return row
  })
  return { columns, rows }
}

// ---- display ------------------------------------------------------------------------------------------------

/**
 * Compact axis label for a minor amount, DISPLAY ONLY (truncated, integer math, no floats): 1250000 -> "₱12.5k".
 * Exact amounts always come from formatPeso in the tables.
 */
export function abbreviateMinor(n: Minor): string {
  const abs = Math.abs(n)
  const pesos = Math.floor(abs / 100)
  const sign = n < 0 ? '-' : ''
  const scaled = (unit: number, suffix: string) => {
    const tenths = Math.floor(pesos / (unit / 10))
    return `${sign}₱${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ''}${suffix}`
  }
  if (pesos >= 1_000_000_000) return scaled(1_000_000_000, 'B')
  if (pesos >= 1_000_000) return scaled(1_000_000, 'M')
  if (pesos >= 1_000) return scaled(1_000, 'k')
  return `${sign}₱${pesos}`
}

/** "3 of 5 exceeded" / "No budgets". */
export const exceededLabel = (m: Pick<MonthFigures, 'exceededCount' | 'budgetCount'>) => (m.budgetCount === 0 ? 'No budgets' : `${m.exceededCount} of ${m.budgetCount} exceeded`)
