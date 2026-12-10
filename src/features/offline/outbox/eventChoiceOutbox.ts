import type { EventAdjustment } from '../../events/events'
import { committed, request } from '../db/idb'
import { OutboxBusyError, type AnyOutboxItem, type Outbox, type OutboxStatus } from './outbox'

/**
 * Queued event choices of the transaction form (spec 12.2, 14). They live in the same IndexedDB `outbox` store as transaction and
 * budget items (no schema bump), tagged `kind: 'event_choice'`, with the same status machine. The item id is its own UUID and is
 * also the mutation id; `transaction_id` is the expense. One open item per expense: a new choice replaces an item that was never
 * sent, and an item that may already have reached the server (attempted, syncing, BLOCKED, CONFLICT) cannot be rewritten.
 * `Outbox.list()` never returns these; use `listEventChoiceItems`.
 */
export interface EventChoicePayload {
  choice: 'date' | 'add' | 'none'
  /** 'add' only: the chosen event. */
  event_id: string | null
  /** The event the expense's date, account and category gave on the device (null = none). */
  date_event_id: string | null
}

/** The expense's state on the server as the user first saw it: the event it was added to and the events it was excluded from. */
export interface EventChoiceBase {
  added_to: string | null
  excluded_from: string[]
}

export interface EventChoiceOutboxItem {
  kind: 'event_choice'
  seq: number
  /** The item's own UUID: also the mutation id. Never regenerated. */
  id: string
  transaction_id: string
  wallet_id: string
  /** Owner. Only this user's session may ever send the item. */
  user_id: string
  payload: EventChoicePayload
  base: EventChoiceBase
  created_at: string
  status: OutboxStatus
  attempt_count: number
  last_error: string | null
}

export const isEventChoiceItem = (i: AnyOutboxItem): i is EventChoiceOutboxItem => 'kind' in i && i.kind === 'event_choice'

const untouched = (i: EventChoiceOutboxItem) => i.status === 'PENDING' && i.attempt_count === 0

const busy = (i: EventChoiceOutboxItem) =>
  new OutboxBusyError(
    i.status === 'CONFLICT' || i.status === 'BLOCKED'
      ? "Dismiss the sync warning on this expense's event choice first."
      : i.status === 'SYNCING'
        ? "This expense's event choice is syncing right now. Try again in a moment."
        : "A sync was already attempted for this expense's event choice, so it can't be changed until the server confirms it.",
  )

/** Whether the choice puts the expense exactly in the base state (nothing to send). */
export function sameAsBase(p: EventChoicePayload, b: EventChoiceBase): boolean {
  if (p.choice === 'add') return b.added_to === p.event_id
  const excluded = p.date_event_id !== null && b.excluded_from.includes(p.date_event_id)
  return b.added_to === null && (p.choice === 'none' ? excluded : !excluded)
}

/** One user's event choice items in creation order. Other users' items are never returned. */
export async function listEventChoiceItems(outbox: Outbox, userId: string): Promise<EventChoiceOutboxItem[]> {
  return (await outbox.listAny(userId)).filter(isEventChoiceItem)
}

async function forTransaction(os: IDBObjectStore, userId: string, transactionId: string): Promise<EventChoiceOutboxItem | undefined> {
  const all = await request<AnyOutboxItem[]>(os.index('user_id').getAll(userId))
  return all.filter(isEventChoiceItem).find((i) => i.transaction_id === transactionId)
}

export async function hasOpenChoice(outbox: Outbox, userId: string, transactionId: string): Promise<boolean> {
  return (await listEventChoiceItems(outbox, userId)).some((i) => i.transaction_id === transactionId)
}

/**
 * Queues the choice for the expense. none -> a new item (unless the choice is the base state: 'unchanged'); an unsent item ->
 * its payload is replaced, its base kept, and it is dropped when the choice returns to the base ('dropped'). Anything else throws
 * OutboxBusyError. The item id doubles as the mutation id, so a direct call that failed on the network can queue the same id.
 */
export async function queueEventChoice(outbox: Outbox, a: { id?: string; transaction_id: string; user_id: string; wallet_id: string; payload: EventChoicePayload; base: EventChoiceBase }): Promise<'queued' | 'dropped' | 'unchanged'> {
  const { tx, os } = outbox.raw.store('readwrite')
  const cur = await forTransaction(os, a.user_id, a.transaction_id)
  let r: 'queued' | 'dropped' | 'unchanged'
  if (!cur) {
    if (sameAsBase(a.payload, a.base)) r = 'unchanged'
    else {
      const item: Omit<EventChoiceOutboxItem, 'seq'> = {
        kind: 'event_choice', id: a.id ?? crypto.randomUUID(), transaction_id: a.transaction_id, wallet_id: a.wallet_id, user_id: a.user_id,
        payload: a.payload, base: a.base, created_at: new Date().toISOString(), status: 'PENDING', attempt_count: 0, last_error: null,
      }
      os.add(item)
      r = 'queued'
    }
  } else if (cur.user_id !== a.user_id || !untouched(cur)) {
    tx.abort()
    await committed(tx).catch(() => {})
    throw busy(cur)
  } else if (sameAsBase(a.payload, cur.base)) {
    os.delete(cur.seq)
    r = 'dropped'
  } else {
    os.put({ ...cur, payload: a.payload })
    r = 'queued'
  }
  await committed(tx)
  outbox.raw.notify()
  return r
}

/** The expense was deleted on this device: its never-sent choice goes too. A choice that may already have been sent stays (it replays as done). */
export async function dropChoicesFor(outbox: Outbox, userId: string, transactionId: string): Promise<void> {
  const { tx, os } = outbox.raw.store('readwrite')
  const cur = await forTransaction(os, userId, transactionId)
  if (cur && untouched(cur)) os.delete(cur.seq)
  await committed(tx)
  outbox.raw.notify()
}

/**
 * The adjustments as this device sees them: the server's plus the waiting choices of the wallet, oldest first. BLOCKED and
 * CONFLICT choices are left out (the server's state is shown). Pure.
 */
export function withPendingChoices(adjustments: readonly EventAdjustment[], items: readonly EventChoiceOutboxItem[], walletId: string): EventAdjustment[] {
  let out = [...adjustments]
  for (const i of [...items].sort((a, b) => a.seq - b.seq)) {
    if (i.wallet_id !== walletId || i.status === 'BLOCKED' || i.status === 'CONFLICT') continue
    const t = i.transaction_id
    const p = i.payload
    out = out.filter((a) => !(a.transactionId === t && a.kind === 'added'))
    if (p.choice === 'add' && p.event_id) {
      out = out.filter((a) => !(a.transactionId === t && a.eventId === p.event_id))
      out.push({ eventId: p.event_id, transactionId: t, kind: 'added' })
    } else if (p.date_event_id) {
      out = out.filter((a) => !(a.transactionId === t && a.eventId === p.date_event_id))
      if (p.choice === 'none') out.push({ eventId: p.date_event_id, transactionId: t, kind: 'excluded' })
    }
  }
  return out
}
