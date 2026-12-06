import { add, addDays, type CategoryRef, type Minor } from '../../domain/finance'
import { eventProgress, inWindow, isCovered, topCategoryOf, type EventLinks, type EventTx, type WalletEvent } from './events'

/**
 * Comparison with normal spending (spec 12.2), computed on the device from the same rows as the rest of the summary. Pure and
 * integer-only: every multiplication goes through BigInt, so an amount near the safe-integer limit can never silently lose digits.
 */

/** The 90 days before the event starts. */
export const BASELINE_DAYS = 90
/** Fewer baseline days than this left over and there is "not enough history to compare". */
export const MIN_BASELINE_DAYS = 7
export const NOT_ENOUGH_HISTORY = 'Not enough history to compare'
export const COMPARISON_NEEDS_CONNECTION = 'Comparison needs a connection'

export interface CompareFigures {
  /** What the event spent (total, or this category). */
  spent: Minor
  /** floor(normal daily average x days shown), in minor units. */
  usual: Minor
  /** spent - usual: positive = more than usual. */
  difference: Minor
}

export type Comparison =
  | { kind: 'unavailable'; reason: 'not-enough-history'; baselineDays: number }
  | { kind: 'ready'; baselineDays: number; daysShown: number; total: CompareFigures; byCategory: Map<string, CompareFigures> }

/** The 90 days before the start that count as "normal": not before the wallet existed and not inside another event of the wallet. */
export function baselineDays(e: Pick<WalletEvent, 'id' | 'startDate'>, events: readonly Pick<WalletEvent, 'id' | 'startDate' | 'endDate'>[], walletCreated: string): string[] {
  const out: string[] = []
  for (let d = addDays(e.startDate, -BASELINE_DAYS); d < e.startDate; d = addDays(d, 1)) {
    if (d < walletCreated) continue
    if (events.some((o) => o.id !== e.id && inWindow(d, o))) continue
    out.push(d)
  }
  return out
}

/** floor(sum x days / baselineDays) without losing digits; null when the result is not a safe integer. */
export function usualFor(sum: Minor, days: number, baseline: number): Minor | null {
  if (baseline <= 0 || days < 0) return null
  const v = (BigInt(sum) * BigInt(days)) / BigInt(baseline) // non-negative operands: division truncates, so this is floor
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null
}

const figures = (spent: Minor, usual: Minor): CompareFigures => ({ spent, usual, difference: spent - usual })

/**
 * `walletCreated` is the wallet's creation date (YYYY-MM-DD). `daysShown` is the number of days the event's "By day" shows. `links`
 * says which expenses count toward ANY event of the wallet: those are left out of normal spending, as are days of other events.
 * `rows` must reach back 90 days before the start (the events snapshot does).
 */
export function compareWithNormal(i: {
  event: WalletEvent
  events: readonly WalletEvent[]
  rows: readonly EventTx[]
  categories: readonly CategoryRef[]
  links: EventLinks
  walletCreated: string
  daysShown: number
  spent: Minor
  spentByCategory: ReadonlyMap<string, Minor>
}): Comparison {
  const days = baselineDays(i.event, i.events, i.walletCreated)
  if (days.length < MIN_BASELINE_DAYS) return { kind: 'unavailable', reason: 'not-enough-history', baselineDays: days.length }
  const good = new Set(days)
  let total: Minor = 0
  const perCategory = new Map<string, Minor>()
  for (const t of i.rows) {
    if (t.type !== 'expense' || !good.has(t.date) || i.links.has(t.id) || !isCovered(i.event, t, i.categories)) continue
    total = add(total, t.amount_minor)
    const top = topCategoryOf(t.category_id, i.categories)
    if (top) perCategory.set(top, add(perCategory.get(top) ?? 0, t.amount_minor))
  }
  const usualTotal = usualFor(total, i.daysShown, days.length)
  if (usualTotal === null) return { kind: 'unavailable', reason: 'not-enough-history', baselineDays: days.length } // an overflow is never shown as a figure
  const byCategory = new Map<string, CompareFigures>()
  for (const id of new Set([...perCategory.keys(), ...i.spentByCategory.keys()])) {
    const usual = usualFor(perCategory.get(id) ?? 0, i.daysShown, days.length)
    if (usual !== null) byCategory.set(id, figures(i.spentByCategory.get(id) ?? 0, usual))
  }
  return { kind: 'ready', baselineDays: days.length, daysShown: i.daysShown, total: figures(i.spent, usualTotal), byCategory }
}

/** "more", "less" or "same" with the amount, for "₱X more than usual" / "₱X less than usual". */
export function differenceOf(f: Pick<CompareFigures, 'difference'>): { sign: 'more' | 'less' | 'same'; amount: Minor } {
  return f.difference > 0 ? { sign: 'more', amount: f.difference } : f.difference < 0 ? { sign: 'less', amount: -f.difference } : { sign: 'same', amount: 0 }
}

export interface PreviousFigures {
  event: WalletEvent
  spent: Minor
  byCategory: Map<string, Minor>
}

/** The previous event of the series (name, dates, budget come from the event itself) with what it spent, total and per category, from the same links. */
export function previousFigures(e: Pick<WalletEvent, 'previousEventId'>, events: readonly WalletEvent[], rows: readonly EventTx[], categories: readonly CategoryRef[], links: EventLinks): PreviousFigures | null {
  const prev = e.previousEventId ? events.find((x) => x.id === e.previousEventId) : undefined
  if (!prev) return null
  const p = eventProgress(prev, rows, categories, links)
  return { event: prev, spent: p.total.spent, byCategory: p.spentByCategory }
}
