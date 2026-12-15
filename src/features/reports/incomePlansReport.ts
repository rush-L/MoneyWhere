/**
 * Reports, report 15 (spec 13.1): planned vs actual of income plans over the period. Pure: no React, no Supabase. Each wallet and month is
 * exactly buildMonthlyView (spec 12.4); wallets add up their per-wallet figures. There is no second formula and the report writes nothing.
 */
import { formatPeso, spendingByBudgetCategory, type Minor } from '../../domain/finance'
import type { Category } from '../categories/category'
import { buildMonthlyView, MAX_MINOR, type Allocation, type DestKind, type FundEntryRef } from '../incomePlans/incomePlans'
import { buildCsv, moneyCell, monthStamp, numberCell, type CsvCell } from './csv'
import type { ReportRow } from './report'

const clamp = (n: bigint): Minor => (n > BigInt(MAX_MINOR) ? MAX_MINOR : n < -BigInt(MAX_MINOR) ? -MAX_MINOR : Number(n))

/** One included wallet: its projected report rows (pending outbox items applied, blocked and conflicted never) and its saved plans and funds. */
export interface PlansReportWallet {
  id: string
  name: string
  rows: readonly ReportRow[]
  categories: readonly Category[]
  allocations: readonly Allocation[]
  funds: readonly { id: string; name: string }[]
  entries: readonly FundEntryRef[]
}

export interface PlansMonth {
  month: string
  income: Minor
  planned: Minor
  unallocated: Minor
  allocationCount: number
  withoutPlanCount: number
  withoutPlan: Minor
}

/** One destination in one month, as the monthly view of its wallet has it. */
export interface PlansCell {
  planned: Minor
  /** Spent (category) or Reserved this month (fund); null for Other and deleted destinations. */
  actual: Minor | null
  left: Minor | null
  leftToReserve: Minor | null
}

export interface PlansDestination {
  /** wallet id + destination key: categories and funds are never merged across wallets. */
  key: string
  walletId: string
  walletName: string
  kind: DestKind
  deleted: boolean
  /** The name alone (CSV). */
  name: string
  /** What the table shows: with " · Wallet" when more than one wallet is selected. */
  label: string
  /** One entry per month; null where the destination has no planned amount that month. */
  months: (PlansCell | null)[]
  /** Sum over the months where it has a planned amount. */
  periodPlanned: Minor
  periodActual: Minor | null
}

export interface PlansReport {
  months: PlansMonth[]
  destinations: PlansDestination[]
  /** Allocations dated in the period, over every included wallet. 0 = the empty state. */
  allocationCount: number
}

const KIND_ORDER: Record<DestKind, number> = { category: 0, fund: 1, other: 2 }

export function buildPlansReport(wallets: readonly PlansReportWallet[], months: readonly string[], multiWallet: boolean, detailIndex = months.length - 1): PlansReport {
  const totals = months.map(() => ({ income: 0n, planned: 0n, unallocated: 0n, count: 0, noPlanCount: 0, noPlan: 0n }))
  const dests = new Map<string, PlansDestination & { p: bigint; a: bigint }>()
  for (const w of wallets) {
    const incomes = w.rows.filter((r) => r.type === 'income')
    const spend = w.rows.filter((r) => r.type === 'expense')
    const categoryNames = new Map(w.categories.map((c) => [c.id, c.name]))
    months.forEach((month, i) => {
      const v = buildMonthlyView({ month, incomes, allocations: w.allocations, spentByCategory: spendingByBudgetCategory(spend, w.categories, month), categoryNames, budgets: [], funds: w.funds, entries: w.entries })
      const t = totals[i]!
      t.income += BigInt(v.income)
      t.planned += BigInt(v.planned)
      t.unallocated += BigInt(v.unallocated)
      t.count += v.allocationCount
      t.noPlanCount += v.noPlanCount
      t.noPlan += BigInt(v.noPlanTotal)
      for (const r of v.rows) {
        const key = `${w.id}:${r.key}`
        let d = dests.get(key)
        if (!d) {
          d = { key, walletId: w.id, walletName: w.name, kind: r.kind, deleted: r.deleted, name: r.label, label: multiWallet ? `${r.label} · ${w.name}` : r.label, months: months.map(() => null), periodPlanned: 0, periodActual: null, p: 0n, a: 0n }
          dests.set(key, d)
        }
        const actual = r.kind === 'category' && !r.deleted ? r.spent : r.kind === 'fund' && !r.deleted ? r.reserved : null
        d.months[i] = { planned: r.planned, actual, left: r.left, leftToReserve: r.leftToReserve }
        d.p += BigInt(r.planned)
        d.a += BigInt(actual ?? 0)
      }
    })
  }
  const destinations = [...dests.values()].map(({ p, a, ...d }): PlansDestination => ({ ...d, periodPlanned: clamp(p), periodActual: d.kind === 'other' || d.deleted ? null : clamp(a) }))
  const at = (d: PlansDestination) => d.months[detailIndex]?.planned ?? 0
  destinations.sort((x, y) => KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || at(y) - at(x) || x.label.localeCompare(y.label))
  return {
    months: months.map((month, i) => {
      const t = totals[i]!
      return { month, income: clamp(t.income), planned: clamp(t.planned), unallocated: clamp(t.unallocated), allocationCount: t.count, withoutPlanCount: t.noPlanCount, withoutPlan: clamp(t.noPlan) }
    }),
    destinations,
    allocationCount: totals.reduce((n, t) => n + t.count, 0),
  }
}

/** The Result column for a destination in a month: *Left ₱X* / *Over by ₱X* (category), *Left to reserve ₱X* / *Reserved as planned* (fund), *No actual* otherwise. */
export function resultLabel(d: Pick<PlansDestination, 'kind' | 'deleted'>, c: PlansCell): string {
  if (d.deleted || d.kind === 'other') return 'No actual'
  if (d.kind === 'category') return (c.left ?? 0) >= 0 ? `Left ${formatPeso(c.left ?? 0)}` : `Over by ${formatPeso(-(c.left ?? 0))}`
  return (c.leftToReserve ?? 0) > 0 ? `Left to reserve ${formatPeso(c.leftToReserve ?? 0)}` : 'Reserved as planned'
}

// ---- CSV (spec 13.1 item 15; same format rules as report 10) ----------------------------------------------------------
export interface PlansCsv {
  slug: string
  header: string[]
  rows: CsvCell[][]
}

export function plansMonthsFile(r: PlansReport, currency: string): PlansCsv {
  return {
    slug: 'income-plans',
    header: ['month', 'income', 'planned', 'unallocated', 'without_plan_count', 'without_plan', 'currency'],
    rows: r.months.map((m): CsvCell[] => [monthStamp(m.month), moneyCell(m.income), moneyCell(m.planned), moneyCell(m.unallocated), numberCell(m.withoutPlanCount), moneyCell(m.withoutPlan), currency]),
  }
}

/** One row per destination and month with a planned amount; actual is empty for Other and deleted destinations. */
export function plansDestinationsFile(r: PlansReport, currency: string): PlansCsv {
  const rows: CsvCell[][] = []
  r.months.forEach((m, i) => {
    for (const d of r.destinations) {
      const c = d.months[i]
      if (!c) continue
      rows.push([monthStamp(m.month), d.walletName, d.name, d.kind, moneyCell(c.planned), c.actual === null ? '' : moneyCell(c.actual), currency])
    }
  })
  return { slug: 'income-plan-destinations', header: ['month', 'wallet', 'destination', 'kind', 'planned', 'actual', 'currency'], rows }
}

export const plansFileText = (f: PlansCsv): string => buildCsv(f.header, f.rows)
