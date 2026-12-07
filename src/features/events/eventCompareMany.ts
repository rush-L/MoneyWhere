import { add, type BudgetThreshold, type CategoryRef, type Minor } from '../../domain/finance'
import { daysBetween, eventStatus, eventSummary, type EventLinks, type EventStatus, type EventTx, type WalletEvent } from './events'

/** Comparing events (spec 12.2): the selection rules and the table of figures. Every figure comes from eventSummary; nothing is recomputed or summed across events for display. */

export const DEFAULT_COMPARE_COUNT = 6

/** Newest start first (then id), the order of the checklist and of every column. */
export const newestFirst = (a: Pick<WalletEvent, 'startDate' | 'id'>, b: Pick<WalletEvent, 'startDate' | 'id'>): number => (a.startDate === b.startDate ? a.id.localeCompare(b.id) : a.startDate < b.startDate ? 1 : -1)

/** From "Compare events": the newest six Active or Ended events (an Upcoming one can be ticked by hand). */
export function defaultCompareSelection(events: readonly WalletEvent[], now = new Date()): string[] {
  return events.filter((e) => eventStatus(e, now) !== 'upcoming').sort(newestFirst).slice(0, DEFAULT_COMPARE_COUNT).map((e) => e.id)
}

/** Every event of the series the event belongs to: previous and next links followed both ways (a cycle cannot loop), newest start first. Empty when the event is unknown. */
export function seriesOf(eventId: string, events: readonly WalletEvent[]): WalletEvent[] {
  const byId = new Map(events.map((e) => [e.id, e]))
  if (!byId.has(eventId)) return []
  const seen = new Set<string>()
  const todo = [eventId]
  while (todo.length) {
    const id = todo.pop()!
    if (seen.has(id)) continue
    const e = byId.get(id)
    if (!e) continue
    seen.add(id)
    if (e.previousEventId) todo.push(e.previousEventId)
    for (const x of events) if (x.previousEventId === id) todo.push(x.id)
  }
  return [...seen].map((id) => byId.get(id)!).sort(newestFirst)
}

export interface CompareTotals {
  event: WalletEvent
  /** Both ends included. */
  days: number
  status: EventStatus
  budget: Minor
  spent: Minor
  /** The event's own remaining (negative when over). Shown as Over by when `over`, else Left. */
  remaining: Minor
  over: boolean
  /** The budget status (for the percentage label). */
  threshold: BudgetThreshold
  /** The event's own percentage; null when its budget is zero or below. */
  percentUsed: number | null
  /** As in its summary: truncated, null while Upcoming. */
  dailyAverage: Minor | null
}
export interface CompareCell {
  spent: Minor
  /** The category limit of that event, or null when it has none. */
  limit: Minor | null
}
export interface CompareCategoryRow {
  /** null = the Uncategorized row. */
  categoryId: string | null
  /** One per selected event, in the same order as the totals. */
  cells: CompareCell[]
}
export interface EventComparison {
  totals: CompareTotals[]
  byCategory: CompareCategoryRow[]
}

export function compareEvents(selected: readonly WalletEvent[], rows: readonly EventTx[], categories: readonly CategoryRef[], links: EventLinks | undefined, now = new Date()): EventComparison {
  const events = [...selected].sort(newestFirst)
  const summaries = events.map((e) => eventSummary(e, rows, categories, now, links))
  const totals = events.map((event, i): CompareTotals => {
    const s = summaries[i]!
    const t = s.progress.total
    return {
      event,
      days: daysBetween(event.startDate, event.endDate) + 1,
      status: eventStatus(event, now),
      budget: t.budget,
      spent: t.spent,
      remaining: t.remaining,
      over: t.over && t.remaining < 0,
      threshold: t.status,
      percentUsed: t.percentUsed,
      dailyAverage: s.dailyAverage,
    }
  })
  const cellOf = (s: (typeof summaries)[number], categoryId: string): CompareCell => ({ spent: s.progress.spentByCategory.get(categoryId) ?? 0, limit: s.progress.limits.find((l) => l.categoryId === categoryId)?.amount ?? null })
  const ids = new Set<string>()
  for (const s of summaries) for (const c of s.byCategory) ids.add(c.categoryId) // spending or a limit
  const rowsOut = [...ids]
    .map((categoryId) => {
      const cells = summaries.map((s) => cellOf(s, categoryId))
      return { categoryId, cells, order: cells.reduce<Minor>((a, c) => add(a, c.spent), 0) } // the sum orders the rows only; it is never shown
    })
    .sort((a, b) => b.order - a.order || a.categoryId.localeCompare(b.categoryId))
    .map(({ categoryId, cells }): CompareCategoryRow => ({ categoryId, cells }))
  const uncategorized = summaries.map((s): CompareCell => ({ spent: s.uncategorized, limit: null }))
  if (uncategorized.some((c) => c.spent !== 0)) rowsOut.push({ categoryId: null, cells: uncategorized })
  return { totals, byCategory: rowsOut }
}
