import type { Minor } from '../../../domain/finance'
import type { FundEntry, NewEntry } from '../../reserved/reserved'
import { committed } from '../db/idb'
import type { AnyOutboxItem, Outbox, OutboxStatus } from './outbox'

/**
 * Offline reserve and release entries of reserved funds (spec 12.3, 14). They live in the same IndexedDB `outbox` store as
 * transaction and budget items (no schema bump), tagged `kind: 'fund_entry'`, and follow the same status machine (see outbox.ts).
 * Entries are never edited (spec 12.3), so an item is always a CREATE and is never folded, rewritten or removed by the user while
 * it waits: a mistake is corrected by an opposite entry. Only a BLOCKED or CONFLICT item is dropped, by Dismiss (`outbox.discard`).
 * `Outbox.list()` never returns these; use `listFundEntryItems`.
 */
export interface FundEntryOutboxItem {
  kind: 'fund_entry'
  seq: number
  /** The entry's UUID: made once on this device and never regenerated. It is the server's idempotency key. */
  id: string
  op: 'CREATE'
  wallet_id: string
  /** Owner. Only this user's session may ever send the item. Never sent: the database sets created_by. */
  user_id: string
  fund_id: string
  payload: NewEntry
  created_at: string
  status: OutboxStatus
  attempt_count: number
  last_error: string | null
}

export const isFundEntryItem = (i: AnyOutboxItem): i is FundEntryOutboxItem => 'kind' in i && i.kind === 'fund_entry'

/** One user's entry items in creation order. Other users' items are never returned. */
export async function listFundEntryItems(outbox: Outbox, userId: string): Promise<FundEntryOutboxItem[]> {
  return (await outbox.listAny(userId)).filter(isFundEntryItem)
}

/** Queues a new entry. The id is the entry's UUID; a duplicate id aborts the write. */
export async function enqueueFundEntry(outbox: Outbox, a: { id: string; user_id: string; wallet_id: string; fund_id: string; payload: NewEntry }): Promise<void> {
  const { tx, os } = outbox.raw.store('readwrite')
  const item: Omit<FundEntryOutboxItem, 'seq'> = {
    kind: 'fund_entry', op: 'CREATE', id: a.id, user_id: a.user_id, wallet_id: a.wallet_id, fund_id: a.fund_id,
    payload: { kind: a.payload.kind, amount_minor: a.payload.amount_minor, entry_date: a.payload.entry_date, note: a.payload.note, ...(a.payload.occurrence_date ? { occurrence_date: a.payload.occurrence_date } : {}) },
    created_at: new Date().toISOString(), status: 'PENDING', attempt_count: 0, last_error: null,
  }
  os.add(item)
  await committed(tx)
  outbox.raw.notify()
}

/** A stable empty list for callers (and test doubles) without entry items. */
export const NO_ENTRY_ITEMS: readonly FundEntryOutboxItem[] = Object.freeze([])

/** Waiting entries count in the figures; BLOCKED and CONFLICT never do (spec 14). */
export const isLiveEntryItem = (i: FundEntryOutboxItem) => i.status !== 'BLOCKED' && i.status !== 'CONFLICT'

/** A pending entry as the fund figures see it: a FundEntry row plus `pending`, so the fund page can mark it. */
export type ProjectedEntry = FundEntry & { pending?: FundEntryOutboxItem }

/**
 * The wallet's entries as this device sees them: the server's (or the snapshot's) entries plus live queued ones. An entry the
 * server already has and the baseline lists is counted once (from the baseline).
 */
export function projectEntries(entries: readonly FundEntry[], items: readonly FundEntryOutboxItem[], walletId: string): ProjectedEntry[] {
  const known = new Set(entries.map((e) => e.id))
  const pending = items
    .filter((i) => i.wallet_id === walletId && isLiveEntryItem(i) && !known.has(i.id))
    .map((i): ProjectedEntry => ({
      id: i.id,
      fund_id: i.fund_id,
      wallet_id: i.wallet_id,
      kind: i.payload.kind,
      amount_minor: i.payload.amount_minor as Minor,
      entry_date: i.payload.entry_date,
      note: i.payload.note,
      created_by: i.user_id,
      created_at: i.created_at,
      occurrence_date: i.payload.occurrence_date ?? null,
      pending: i,
    }))
  return pending.length === 0 ? [...entries] : [...entries, ...pending]
}
