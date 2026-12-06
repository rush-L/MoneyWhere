import { addDays, daysBetween, occurrenceAt } from '../../domain/finance'
import type { Category } from '../categories/category'
import { eventStatus, type EventRepeat, type WalletEvent } from './events'

/**
 * Repeating events (spec 12.2). Nothing is ever created automatically: an Ended event with a repeat OFFERS "Create next" to the owner
 * until its next event exists. Pure functions; the server enforces the same rules (Ended, repeat on, one next event).
 */

/** The same event one repeat later: the start moves by one year or N months (a day that does not exist becomes the month's last day), the length stays. */
export function nextEventDates(e: Pick<WalletEvent, 'startDate' | 'endDate' | 'repeat'>): { startDate: string; endDate: string } | null {
  if (!e.repeat) return null
  const schedule = { frequency: e.repeat.kind === 'yearly' ? ('yearly' as const) : ('monthly' as const), interval: e.repeat.kind === 'yearly' ? 1 : e.repeat.months, startDate: e.startDate, endDate: null }
  const startDate = occurrenceAt(schedule, 1)
  return { startDate, endDate: addDays(startDate, daysBetween(e.startDate, e.endDate)) }
}

/** An event has at most one next event. */
export const hasNextEvent = (e: Pick<WalletEvent, 'id'>, events: readonly Pick<WalletEvent, 'previousEventId'>[]): boolean => events.some((x) => x.previousEventId === e.id)

/** Create next is offered once the event has Ended (device local date), has a repeat and has no next event yet. Owners only: the caller adds the role and connection checks. */
export function canCreateNext(e: WalletEvent, events: readonly WalletEvent[], now = new Date()): boolean {
  return e.repeat !== null && eventStatus(e, now) === 'ended' && !hasNextEvent(e, events)
}

export interface NextPrefill {
  name: string
  startDate: string
  endDate: string
  budget: Pick<WalletEvent, 'limitMinor'>['limitMinor']
  repeat: EventRepeat | null
  coverAccountIds: string[]
  coverCategoryIds: string[]
  categoryLimits: { categoryId: string; limitMinor: number }[]
  /** Names of the archived categories dropped from the cover and limits, for the note. */
  dropped: string[]
}

/** The "Create next" form values: same name, budget, cover, limits and repeat, shifted dates. Archived categories are dropped (and listed). */
export function nextEventPrefill(e: WalletEvent, categories: readonly Category[]): NextPrefill | null {
  const dates = nextEventDates(e)
  if (!dates) return null
  const archived = new Map(categories.filter((c) => c.archivedAt).map((c) => [c.id, c.name]))
  const dropped = new Set<string>()
  const keep = (id: string) => {
    const name = archived.get(id)
    if (name === undefined) return true
    dropped.add(name)
    return false
  }
  return {
    name: e.name,
    ...dates,
    budget: e.limitMinor,
    repeat: e.repeat,
    coverAccountIds: [...e.coverAccountIds],
    coverCategoryIds: e.coverCategoryIds.filter(keep),
    categoryLimits: e.categoryLimits.filter((l) => keep(l.categoryId)).map((l) => ({ categoryId: l.categoryId, limitMinor: l.limitMinor })),
    dropped: [...dropped].sort((a, b) => a.localeCompare(b)),
  }
}
