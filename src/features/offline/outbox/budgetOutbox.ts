import type { Minor } from '../../../domain/finance'
import type { Budget } from '../../budgets/budget'
import { committed, request } from '../db/idb'
import { OutboxBusyError, type AnyOutboxItem, type Outbox, type OutboxOp, type OutboxStatus } from './outbox'

/**
 * Offline budget changes (spec 12, 14). They live in the same IndexedDB `outbox` store as transaction items (no
 * schema bump), tagged `kind: 'budget'`, and follow the same status machine and fold rules (see outbox.ts):
 * one open item per budget (the budget's UUID is the item id), edits and deletes fold into an unsent item, and an item
 * that may already have reached the server (attempted, syncing, BLOCKED, CONFLICT) cannot be rewritten.
 * `Outbox.list()` never returns these; use `listBudgetItems`.
 */
export interface BudgetPayload {
  /** CREATE only. */
  category_id?: string
  /** CREATE only. YYYY-MM-01. */
  month?: string
  amount_minor: Minor
  rollover: boolean
}

export interface BudgetOutboxItem {
  kind: 'budget'
  seq: number
  /** The budget's UUID: made once on this device for a CREATE and never regenerated. */
  id: string
  op: OutboxOp
  wallet_id: string
  /** Owner. Only this user's session may ever send the item. */
  user_id: string
  /** The idempotency key for the server's budget ledger. ALWAYS set, also for a CREATE (a lost response replays as ALREADY_APPLIED). */
  mutation_id: string
  /** UPDATE/DELETE: the version the user saw. null for CREATE. */
  expected_version: number | null
  /** UPDATE/DELETE: the budget as the user last saw it (the baseline the projection starts from offline). */
  base: Budget | null
  payload: BudgetPayload | null // null for DELETE
  created_at: string
  status: OutboxStatus
  attempt_count: number
  last_error: string | null
}

export const isBudgetItem = (i: AnyOutboxItem): i is BudgetOutboxItem => 'kind' in i && i.kind === 'budget'

const untouched = (i: BudgetOutboxItem) => i.status === 'PENDING' && i.attempt_count === 0

const busy = (i: BudgetOutboxItem) =>
  new OutboxBusyError(
    i.status === 'CONFLICT' || i.status === 'BLOCKED'
      ? 'Dismiss the sync warning on this budget first.'
      : i.status === 'SYNCING'
        ? 'This budget is syncing right now. Try again in a moment.'
        : "A sync was already attempted for this budget, so it can't be changed until the server confirms it. Reconnect and try again once it shows as synced.",
  )

/** One user's budget items in creation order. Other users' items are never returned. */
export async function listBudgetItems(outbox: Outbox, userId: string): Promise<BudgetOutboxItem[]> {
  return (await outbox.listAny(userId)).filter(isBudgetItem)
}

const fresh = (a: { id: string; user_id: string; wallet_id: string; mutation_id?: string }) => ({
  kind: 'budget' as const,
  id: a.id,
  user_id: a.user_id,
  wallet_id: a.wallet_id,
  mutation_id: a.mutation_id ?? crypto.randomUUID(),
  created_at: new Date().toISOString(),
  status: 'PENDING' as const,
  attempt_count: 0,
  last_error: null,
})

async function current(os: IDBObjectStore, id: string) {
  const cur = await request<BudgetOutboxItem | undefined>(os.index('id').get(id))
  return cur && isBudgetItem(cur) ? cur : undefined
}

async function refuse(tx: IDBTransaction, cur: BudgetOutboxItem): Promise<never> {
  tx.abort()
  await committed(tx).catch(() => {})
  throw busy(cur)
}

/** The owner set a new budget. The id is the budget's UUID; a duplicate id aborts the write. */
export async function enqueueBudget(outbox: Outbox, a: { id: string; user_id: string; wallet_id: string; payload: BudgetPayload; mutation_id?: string }): Promise<void> {
  const { tx, os } = outbox.raw.store('readwrite')
  os.add({ ...fresh(a), op: 'CREATE', expected_version: null, base: null, payload: a.payload })
  await committed(tx)
  outbox.raw.notify()
}

/**
 * The owner changed budget `a.id`. none -> a new UPDATE (expected_version = the version they saw); an unsent CREATE or
 * UPDATE -> its payload is replaced (a CREATE stays a CREATE with the new amount and setting). Anything else throws
 * OutboxBusyError.
 */
export async function editBudget(outbox: Outbox, a: { id: string; user_id: string; wallet_id: string; expected_version: number; payload: BudgetPayload; base: Budget; mutation_id?: string }): Promise<void> {
  const { tx, os } = outbox.raw.store('readwrite')
  const cur = await current(os, a.id)
  if (!cur) os.add({ ...fresh(a), op: 'UPDATE', expected_version: a.expected_version, base: a.base, payload: { amount_minor: a.payload.amount_minor, rollover: a.payload.rollover } })
  else if (cur.user_id !== a.user_id || cur.op === 'DELETE' || !untouched(cur)) return refuse(tx, cur)
  else if (cur.op === 'CREATE') os.put({ ...cur, payload: { ...cur.payload, amount_minor: a.payload.amount_minor, rollover: a.payload.rollover } })
  else os.put({ ...cur, payload: { amount_minor: a.payload.amount_minor, rollover: a.payload.rollover } })
  await committed(tx)
  outbox.raw.notify()
}

/**
 * The owner deleted budget `a.id`. none -> a new DELETE; an unsent CREATE -> the item is dropped, nothing ever reaches
 * the server; an unsent UPDATE -> becomes a DELETE at the same expected_version. A DELETE already queued stays as is.
 */
export async function removeBudget(outbox: Outbox, a: { id: string; user_id: string; wallet_id: string; expected_version: number | null; base: Budget | null; mutation_id?: string }): Promise<void> {
  const { tx, os } = outbox.raw.store('readwrite')
  const cur = await current(os, a.id)
  if (!cur) os.add({ ...fresh(a), op: 'DELETE', expected_version: a.expected_version, base: a.base, payload: null })
  else if (cur.user_id !== a.user_id || !(cur.op === 'DELETE' || untouched(cur))) return refuse(tx, cur)
  else if (cur.op === 'CREATE') os.delete(cur.seq)
  else if (cur.op === 'UPDATE') os.put({ ...cur, op: 'DELETE', payload: null })
  await committed(tx)
  outbox.raw.notify()
}
