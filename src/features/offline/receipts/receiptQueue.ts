// Receipts picked for a queued transaction wait here until the server has the transaction (spec 9.7.2).
// One record per file in the `receipt_queue` store. Every method is scoped by user: another user's record is never read or changed.
import { MSG, RECEIPT_MAX_BYTES, RECEIPTS_PER_TRANSACTION, type ReceiptMime } from '../../receipts/receipts'
import { RECEIPT_QUEUE, committed, request } from '../db/idb'

/** Device cap of receipts kept for one user (waiting or not uploaded). */
export const RECEIPT_QUEUE_MAX_BYTES = 25 * 1024 * 1024
/** Automatic upload attempts before a receipt becomes "Not uploaded". */
export const RECEIPT_MAX_ATTEMPTS = 5

export const QUEUE_MSG = {
  cap: 'This device already holds 25 MB of receipts waiting to upload. Let them upload first.',
  quota: 'This device is out of storage space.',
  other: 'Could not keep the receipts on this device.',
} as const

/** Message is always safe to show. */
export class ReceiptQueueError extends Error {}

export type QueuedReceiptStatus = 'WAITING' | 'FAILED'

export interface QueuedReceipt {
  /** Client UUID; also the server receipt id, so a retry after a lost response never adds the file twice. */
  id: string
  user_id: string
  wallet_id: string
  transaction_id: string
  mime: ReceiptMime
  size: number
  bytes: ArrayBuffer
  created_at: string
  status: QueuedReceiptStatus
  attempt_count: number
  last_error: string | null
}

/** What the UI sees: no file bytes. */
export type QueuedReceiptView = Omit<QueuedReceipt, 'bytes'>
export type ReceiptQueue = ReturnType<typeof createReceiptQueue>

const MIMES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']

async function toBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  if (typeof Response !== 'undefined') return new Response(blob).arrayBuffer()
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as ArrayBuffer)
    r.onerror = () => reject(r.error)
    r.readAsArrayBuffer(blob)
  })
}

const isQuota = (e: unknown) => {
  const x = e as { name?: string; code?: number } | null
  return x?.name === 'QuotaExceededError' || x?.code === 22
}
const mapError = (e: unknown): ReceiptQueueError => {
  if (e instanceof ReceiptQueueError) return e
  console.error('[receipts] keep on device failed', (e as { name?: string } | null)?.name ?? 'error') // name only, never the file
  return new ReceiptQueueError(isQuota(e) ? QUEUE_MSG.quota : QUEUE_MSG.other)
}

const view = (r: QueuedReceipt): QueuedReceiptView => ({ id: r.id, user_id: r.user_id, wallet_id: r.wallet_id, transaction_id: r.transaction_id, mime: r.mime, size: r.size, created_at: r.created_at, status: r.status, attempt_count: r.attempt_count, last_error: r.last_error })
const order = (a: QueuedReceiptView, b: QueuedReceiptView) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function createReceiptQueue(db: IDBDatabase) {
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((l) => l())
  const store = (mode: IDBTransactionMode) => {
    const tx = db.transaction(RECEIPT_QUEUE, mode)
    return { tx, os: tx.objectStore(RECEIPT_QUEUE) }
  }
  const mine = (os: IDBObjectStore, userId: string) => request<QueuedReceipt[]>(os.index('user_id').getAll(userId))

  /** Changes one of the user's records in one transaction; `fn` returns the new record, or null to delete it. Resolves with what it returned. */
  async function change(userId: string, id: string, fn: (r: QueuedReceipt) => QueuedReceipt | null): Promise<QueuedReceipt | null | undefined> {
    const { tx, os } = store('readwrite')
    const cur = await request<QueuedReceipt | undefined>(os.get(id))
    let out: QueuedReceipt | null | undefined
    if (cur && cur.user_id === userId) {
      out = fn(cur)
      if (out) os.put(out)
      else os.delete(id)
    }
    await committed(tx)
    if (out !== undefined) notify()
    return out
  }

  return {
    subscribe(cb: () => void) {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },

    /**
     * Keeps the files of ONE save together or not at all (one IndexedDB transaction). Checks the limits first: type, size,
     * 5 per transaction (those already kept count) and the device cap. Throws ReceiptQueueError with a message safe to show.
     */
    async keep(a: { user_id: string; wallet_id: string; transaction_id: string; files: readonly { blob: Blob; mime: ReceiptMime; size: number }[] }): Promise<number> {
      if (a.files.length === 0) return 0
      try {
        const prepared: { mime: ReceiptMime; bytes: ArrayBuffer }[] = []
        for (const f of a.files) {
          if (!MIMES.includes(f.mime)) throw new ReceiptQueueError(MSG.type)
          const bytes = await toBuffer(f.blob)
          if (bytes.byteLength < 1) throw new ReceiptQueueError(MSG.type)
          if (bytes.byteLength > RECEIPT_MAX_BYTES) throw new ReceiptQueueError(MSG.size)
          prepared.push({ mime: f.mime, bytes })
        }
        const { tx, os } = store('readwrite')
        try {
          const existing = await mine(os, a.user_id)
          if (existing.filter((r) => r.transaction_id === a.transaction_id).length + prepared.length > RECEIPTS_PER_TRANSACTION) throw new ReceiptQueueError(MSG.perTx)
          const held = existing.reduce((n, r) => n + r.size, 0)
          if (held + prepared.reduce((n, p) => n + p.bytes.byteLength, 0) > RECEIPT_QUEUE_MAX_BYTES) throw new ReceiptQueueError(QUEUE_MSG.cap)
          const now = Date.now()
          prepared.forEach((p, i) => {
            const rec: QueuedReceipt = {
              id: crypto.randomUUID(), user_id: a.user_id, wallet_id: a.wallet_id, transaction_id: a.transaction_id, mime: p.mime, size: p.bytes.byteLength, bytes: p.bytes,
              created_at: new Date(now + i).toISOString(), status: 'WAITING', attempt_count: 0, last_error: null, // +i keeps the picked order
            }
            os.add(rec) // `add`: an id that exists (any user's) aborts the whole transaction instead of overwriting
          })
        } catch (e) {
          try { tx.abort() } catch { /* already finished */ }
          throw e
        }
        await committed(tx)
        notify()
        return prepared.length
      } catch (e) {
        throw mapError(e)
      }
    },

    /** This user's records without their bytes, oldest first. */
    async list(userId: string): Promise<QueuedReceiptView[]> {
      const { os } = store('readonly')
      return (await mine(os, userId)).map(view).sort(order)
    },
    /** One of this user's records with its bytes (for the upload); null when it is gone or belongs to someone else. */
    async get(userId: string, id: string): Promise<QueuedReceipt | null> {
      const { os } = store('readonly')
      const r = await request<QueuedReceipt | undefined>(os.get(id))
      return r && r.user_id === userId ? r : null
    },
    async countsByTransaction(userId: string): Promise<Map<string, number>> {
      const m = new Map<string, number>()
      for (const r of await this.list(userId)) m.set(r.transaction_id, (m.get(r.transaction_id) ?? 0) + 1)
      return m
    },
    async hasAny(userId: string): Promise<boolean> {
      const { os } = store('readonly')
      return (await request<number>(os.index('user_id').count(userId))) > 0
    },

    /** Removes every record of one transaction (it was deleted). Returns how many went. */
    async removeForTransaction(userId: string, transactionId: string): Promise<number> {
      const { tx, os } = store('readwrite')
      const all = (await request<QueuedReceipt[]>(os.index('transaction_id').getAll(transactionId))).filter((r) => r.user_id === userId)
      for (const r of all) os.delete(r.id)
      await committed(tx)
      if (all.length) notify()
      return all.length
    },
    /** The user chose "Discard" on a Not uploaded receipt. */
    async discard(userId: string, id: string): Promise<void> {
      await change(userId, id, () => null)
    },
    /** Upload succeeded (or the record is not wanted any more). */
    async remove(userId: string, id: string): Promise<void> {
      await change(userId, id, () => null)
    },
    /** Not uploaded -> Waiting, attempts reset. */
    async retry(userId: string, id: string): Promise<void> {
      await change(userId, id, (r) => (r.status === 'FAILED' ? { ...r, status: 'WAITING', attempt_count: 0, last_error: null } : r))
    },
    async markFailed(userId: string, id: string, message: string): Promise<void> {
      await change(userId, id, (r) => ({ ...r, status: 'FAILED', last_error: message }))
    },
    /** A failed automatic attempt (+1, stays Waiting). Returns the new attempt count, or null if the record is gone. */
    async markAttempt(userId: string, id: string, message: string): Promise<number | null> {
      const r = await change(userId, id, (x) => ({ ...x, attempt_count: x.attempt_count + 1, last_error: message }))
      return r ? r.attempt_count : null
    },
    /** The transaction will never be saved (or cannot take receipts): all of its receipts become Not uploaded. */
    async failForTransaction(userId: string, transactionId: string, message: string): Promise<number> {
      const { tx, os } = store('readwrite')
      const all = (await request<QueuedReceipt[]>(os.index('transaction_id').getAll(transactionId))).filter((r) => r.user_id === userId)
      for (const r of all) os.put({ ...r, status: 'FAILED', last_error: message })
      await committed(tx)
      if (all.length) notify()
      return all.length
    },
  }
}
