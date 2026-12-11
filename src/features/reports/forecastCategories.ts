import { add, computeRollover, sub, type Minor, type RolloverBudget } from '../../domain/finance'
import { shiftMonth, toRolloverBudget } from '../budgets/budget'
import type { WalletForecast } from './forecast'
import type { WalletScheduleResult } from './forecastSchedule'

/**
 * The per-category part of the Forecast (spec 13.1 report 18, *Per category* and *Use my budgets*): one wallet's expected spending per top-level
 * category and forecast month. Pure. Key `null` is *Other scheduled* (scheduled spending whose category is unknown, deleted or none).
 */

export const OTHER_SCHEDULED = 'Other scheduled'

/** One wallet-category line of the per-category table: `months[0]` = So far + Still expected. */
export interface CategoryPlanRow {
  categoryId: string | null
  name: string
  /** Forecast from a budget in at least one month. */
  budget: boolean
  months: Minor[]
}

export interface WalletCategoryPlan {
  rows: CategoryPlanRow[]
  /** This month's still-expected spending: the per-category amounts added up. */
  still: Minor
}

/**
 * Each category's average over the months, rounded down to the centavo, with the centavos that rounding leaves (`total` minus the floors) handed out one
 * each to the categories with the largest remainders (ties: category name, then id) so the categories add up to `total` exactly. `total` is the wallet's
 * own average (the same months' Total Spent, rounded down), so the leftover is always smaller than the number of categories.
 */
export function distributeAverage(byMonth: readonly ReadonlyMap<string, Minor>[], total: Minor, nameOf: ReadonlyMap<string, string>): Map<string, Minor> {
  const out = new Map<string, Minor>()
  const n = byMonth.length
  if (n === 0) return out
  const sums = new Map<string, Minor>()
  for (const m of byMonth) for (const [id, v] of m) sums.set(id, add(sums.get(id) ?? 0, v))
  const items = [...sums].map(([id, sum]) => ({ id, floor: Number(BigInt(sum) / BigInt(n)), rem: Number(BigInt(sum) % BigInt(n)) }))
  let left = items.reduce((t, i) => t - i.floor, total)
  items.sort((a, b) => b.rem - a.rem || (nameOf.get(a.id) ?? '').localeCompare(nameOf.get(b.id) ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const i of items) {
    const extra = left > 0 && i.rem > 0 ? 1 : 0
    left -= extra
    out.set(i.id, i.floor + extra)
  }
  return out
}

const get = (m: ReadonlyMap<string | null, Minor> | undefined, k: string | null): Minor => m?.get(k) ?? 0
const clampZero = (n: Minor): Minor => (n < 0 ? 0 : n)

/**
 * One wallet's expected spending per category and month. `schedule` = its scheduled items (null = history only: the whole-history average per category
 * and nothing scheduled). `months` = the forecast months, the current month first.
 *   later month  = usual + scheduled          (budget: the larger of the limit and scheduled)
 *   this month   = So far + max(0, usual - usual So far) + scheduled still to come      (budget: So far + max(0, limit - So far, scheduled))
 * Without budgets the categories (and Other scheduled) add up to the wallet's usual spending plus its scheduled spending for a later month.
 */
export function walletCategoryPlan(f: WalletForecast, schedule: WalletScheduleResult | null, months: readonly string[], useBudgets: boolean): WalletCategoryPlan {
  const d = f.byCategory
  const parentOf = new Map(d.categories.map((c) => [c.id, c.parentId]))
  const nameOf = new Map(d.categories.map((c) => [c.id, c.name]))
  const top = (id: string | null): string | null => (id !== null && parentOf.has(id) ? (parentOf.get(id) ?? id) : null)

  const usual = schedule ? distributeAverage(d.usualByMonth, f.usualSpent, nameOf) : distributeAverage(d.allByMonth, f.spent, nameOf)
  const usualSoFar = schedule ? d.usualSoFar : d.soFar
  const scheduledOf = months.map((_, i): Map<string | null, Minor> => {
    const m = new Map<string | null, Minor>()
    for (const [raw, v] of schedule?.months[i]?.spentByCategory ?? []) m.set(top(raw), add(m.get(top(raw)) ?? 0, v))
    return m
  })

  // Real budgets of known top-level categories (a budget on anything else forecasts nothing).
  const real = useBudgets ? d.budgets.filter((b) => parentOf.has(b.categoryId) && parentOf.get(b.categoryId) === null) : []
  const cur = months[0] ?? ''
  const earliest = shiftMonth(cur, -3)
  const rolloverReal = real.map(toRolloverBudget)
  const virtual: RolloverBudget[] = []
  const budgetCats = [...new Set(real.map((b) => b.categoryId))]

  const keys = new Set<string | null>([...usual.keys(), ...d.soFar.keys(), ...d.usualSoFar.keys(), ...budgetCats])
  for (const s of scheduledOf) for (const k of s.keys()) keys.add(k)
  const budgeted = new Set<string>()
  const expectedByMonth = new Map<string, Map<string | null, Minor>>()
  const monthsOf = new Map<string | null, Minor[]>([...keys].map((k) => [k, []]))
  let still: Minor = 0

  months.forEach((month, i) => {
    const limits = new Map<string, Minor>()
    if (useBudgets && budgetCats.length > 0) {
      for (const c of budgetCats) {
        if (real.some((b) => b.categoryId === c && b.month === month)) continue
        const source = real.filter((b) => b.categoryId === c && b.month >= earliest && b.month < month).sort((a, b) => (a.month < b.month ? 1 : -1))[0]
        if (source) virtual.push({ categoryId: c, month, amountMinor: source.amountMinor, rollover: source.rollover === true })
      }
      const spentOf = (m: string, c: string): Minor => (m < cur ? d.spentOf(m, c) : get(expectedByMonth.get(m), c))
      for (const line of computeRollover([...rolloverReal, ...virtual], spentOf, month)) {
        limits.set(line.categoryId, line.limit)
        budgeted.add(line.categoryId)
      }
    }
    const expected = new Map<string | null, Minor>()
    for (const k of keys) {
      const sched = get(scheduledOf[i], k)
      const soFar = k === null ? 0 : get(d.soFar, k)
      const limit = k === null ? undefined : limits.get(k)
      let value: Minor
      if (i === 0) {
        const more = limit !== undefined
          ? Math.max(0, sub(limit, soFar), sched)
          : add(clampZero(sub(get(usual, k), k === null ? 0 : get(usualSoFar, k))), sched)
        still = add(still, more)
        value = add(soFar, more)
      } else {
        value = limit !== undefined ? Math.max(limit, sched) : add(get(usual, k), sched)
      }
      expected.set(k, value)
      monthsOf.get(k)?.push(value)
    }
    expectedByMonth.set(month, expected)
  })

  const rows = [...keys].map((k): CategoryPlanRow => ({
    categoryId: k,
    name: k === null ? OTHER_SCHEDULED : (nameOf.get(k) ?? 'Category'),
    budget: k !== null && budgeted.has(k),
    months: monthsOf.get(k) ?? [],
  }))
  return { rows, still }
}
