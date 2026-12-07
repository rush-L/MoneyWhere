import type { CategoryRef } from '../../domain/finance'
import { formatDate } from '../../ui/formatDate'
import { EventError } from './eventService'
import { mayAdjust } from './eventSnapshot'
import { inWindow, isCovered, type EventAdjustment, type EventLinks, type WalletEvent } from './events'

/**
 * The Event choice of the transaction form (spec 12.2). Pure rules: which choice the form starts in, which adjustments a choice needs,
 * the hint under it, when it is shown, and how the adjustments are sent once the transaction itself reached the server.
 */

export type EventChoice = { kind: 'date' } | { kind: 'add'; eventId: string } | { kind: 'none' }
export type ChoiceOp = { op: 'add' | 'exclude' | 'remove'; eventId: string }

export const QUEUED_NOTICE = 'Saved to device · Pending sync. The event choice needs the expense on the server: set it on the event page once it syncs.'
export const eventNotChangedNotice = (reason: string) => `Saved. The event choice was not changed: ${reason}`

const oldestFirst = (a: WalletEvent, b: WalletEvent) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id.localeCompare(b.id))

/** The event the DATE RULE gives an expense: in its days and covered, oldest start first, adjustments ignored. */
export function dateEventFor(events: readonly WalletEvent[], tx: { date: string; account_id: string | null; category_id: string | null }, categories: readonly CategoryRef[]): WalletEvent | null {
  return [...events].sort(oldestFirst).find((e) => inWindow(tx.date, e) && isCovered(e, tx, categories)) ?? null
}

/** What the wallet's adjustments say about one expense: the event it was added to (or null) and the events it is excluded from. Events that no longer exist are ignored. */
export function adjustmentState(txId: string, adjustments: readonly EventAdjustment[], events: readonly Pick<WalletEvent, 'id'>[]): { addedTo: string | null; excludedFrom: Set<string> } {
  const ids = new Set(events.map((e) => e.id))
  let addedTo: string | null = null
  const excludedFrom = new Set<string>()
  for (const a of adjustments) {
    if (a.transactionId !== txId || !ids.has(a.eventId)) continue
    if (a.kind === 'added') addedTo = a.eventId
    else excludedFrom.add(a.eventId)
  }
  return { addedTo, excludedFrom }
}

/** The choice an existing expense starts in: Add to X when added, No event when excluded from the event its date gives, else By date. */
export function currentChoice(txId: string, adjustments: readonly EventAdjustment[], dateEvent: WalletEvent | null, events?: readonly Pick<WalletEvent, 'id'>[]): EventChoice {
  const ids = events ?? adjustments.map((a) => ({ id: a.eventId }))
  const s = adjustmentState(txId, adjustments, ids)
  if (s.addedTo) return { kind: 'add', eventId: s.addedTo }
  if (dateEvent && s.excludedFrom.has(dateEvent.id)) return { kind: 'none' }
  return { kind: 'date' }
}

/** "No event" is only offered when the date rule gives an event; without one the choice reads as By date. */
export const effectiveChoice = (c: EventChoice, dateEvent: WalletEvent | null): EventChoice => (c.kind === 'none' && !dateEvent ? { kind: 'date' } : c)

/** The adjustments, in the order to send them, that move the expense from its current state to the desired choice. [] when nothing changes. */
export function choiceOps(current: { addedTo: string | null; excludedFrom: ReadonlySet<string> }, desired: EventChoice, dateEventId: string | null): ChoiceOp[] {
  const ops: ChoiceOp[] = []
  if (desired.kind === 'add') {
    if (current.addedTo !== desired.eventId) ops.push({ op: 'add', eventId: desired.eventId }) // the server moves an add from another event in the same call
    return ops
  }
  if (current.addedTo) ops.push({ op: 'remove', eventId: current.addedTo }) // an exclusion is refused while the expense is added, so the add goes first
  if (desired.kind === 'date') {
    if (dateEventId && current.excludedFrom.has(dateEventId)) ops.push({ op: 'remove', eventId: dateEventId })
  } else if (dateEventId && !current.excludedFrom.has(dateEventId)) ops.push({ op: 'exclude', eventId: dateEventId })
  return ops
}

/** The event a choice puts the expense in (null = no event). */
export const choiceTarget = (c: EventChoice, dateEvent: WalletEvent | null): string | null => (c.kind === 'add' ? c.eventId : c.kind === 'date' ? (dateEvent?.id ?? null) : null)

/** The hint under the field. `nowEventId` is the event the saved expense counts toward now (wallet-wide links); null for a new expense. */
export function choiceHint(a: { choice: EventChoice; dateEvent: WalletEvent | null; events: readonly WalletEvent[]; nowEventId: string | null }): string {
  const name = (id: string) => a.events.find((e) => e.id === id)?.name ?? 'an event'
  const choice = effectiveChoice(a.choice, a.dateEvent)
  const parts: string[] = []
  if (choice.kind === 'date') parts.push(a.dateEvent ? `Counts toward ${a.dateEvent.name} by its date` : 'No event by its date')
  const target = choiceTarget(choice, a.dateEvent)
  if (a.nowEventId && a.nowEventId !== target) parts.push(`Counts toward ${name(a.nowEventId)} now; saving ${target ? `moves it to ${name(target)}` : 'leaves it in no event'}`)
  return parts.join(' · ')
}

/** The Event choice is offered for an expense to the owner or an allowed member, online, on confirmed server data, in an active wallet that has events; never for a card purchase paid in installments or an expense with a pending outbox item. */
export function showEventChoice(a: { type: string; role: 'owner' | 'member'; userId: string; adjusters: readonly string[]; online: boolean; stale: boolean; archived: boolean; eventsCount: number; installment: boolean; editingPending: boolean }): boolean {
  return a.type === 'expense' && mayAdjust(a.role, a.userId, { adjusters: [...a.adjusters] }) && a.online && !a.stale && !a.archived && a.eventsCount >= 1 && !a.installment && !a.editingPending
}

export type ChoiceService = { addExpense(eventId: string, txId: string): Promise<void>; excludeExpense(eventId: string, txId: string): Promise<void>; removeAdjustment(eventId: string, txId: string): Promise<void> }

/** Sends the adjustments one after the other; stops at the first refusal and returns its user-safe message (null = all done). */
export async function applyEventChoice(service: ChoiceService, txId: string, ops: readonly ChoiceOp[]): Promise<string | null> {
  for (const o of ops) {
    try {
      if (o.op === 'add') await service.addExpense(o.eventId, txId)
      else if (o.op === 'exclude') await service.excludeExpense(o.eventId, txId)
      else await service.removeAdjustment(o.eventId, txId)
    } catch (e) {
      return e instanceof EventError ? e.message : 'Could not change the event. Please try again.'
    }
  }
  return null
}

/**
 * After the transaction itself was saved: what to tell the user and whether the events need a reload. Nothing is sent unless the
 * transaction reached the server ('synced'); a queued save never queues an event change.
 */
export async function finishEventChoice(a: { result: 'synced' | 'queued'; ops: readonly ChoiceOp[]; txId: string; service: ChoiceService | null; savedNotice: string }): Promise<{ notice: string; reload: boolean }> {
  if (a.ops.length === 0) return { notice: a.savedNotice, reload: false }
  if (a.result === 'queued') return { notice: QUEUED_NOTICE, reload: false }
  if (!a.service) return { notice: eventNotChangedNotice('Changing events needs an internet connection.'), reload: false }
  const error = await applyEventChoice(a.service, a.txId, a.ops)
  return error ? { notice: eventNotChangedNotice(error), reload: true } : { notice: a.savedNotice, reload: true }
}

/** The options of the select: By date, Add to each event (newest start first, with its dates), No event when the date rule gives one. */
export function choiceOptions(events: readonly WalletEvent[], dateEvent: WalletEvent | null): { value: string; label: string }[] {
  const adds = [...events].sort((a, b) => -oldestFirst(a, b)).map((e) => ({ value: `add:${e.id}`, label: `Add to ${e.name} (${formatDate(e.startDate)} to ${formatDate(e.endDate)})` }))
  return [{ value: 'date', label: 'By date' }, ...adds, ...(dateEvent ? [{ value: 'none', label: 'No event' }] : [])]
}

export const choiceValue = (c: EventChoice): string => (c.kind === 'add' ? `add:${c.eventId}` : c.kind)
export const parseChoiceValue = (v: string): EventChoice => (v.startsWith('add:') ? { kind: 'add', eventId: v.slice(4) } : v === 'none' ? { kind: 'none' } : { kind: 'date' })

/** The event the expense counts toward now: the saved expense's link in the wallet-wide links (null for a new one). */
export const nowEventOf = (txId: string | null, links: EventLinks | undefined): string | null => (txId && links ? (links.get(txId) ?? null) : null)
