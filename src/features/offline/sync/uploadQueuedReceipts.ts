// Uploads receipts kept on the device (spec 9.7.2), right after the outbox in the same sync run.
import { ReceiptError } from '../../receipts/receiptService'
import type { ReceiptMime } from '../../receipts/receipts'
import { RECEIPT_MAX_ATTEMPTS, type ReceiptQueue } from '../receipts/receiptQueue'

export interface ReceiptUploadResult {
  uploaded: number
  failed: number
  stoppedBy: 'network' | 'transient' | 'user-changed' | null
}

export interface ReceiptUploadDeps {
  queue: ReceiptQueue
  /** The user this run is for. Only this user's receipts are ever listed or uploaded. */
  userId: string
  /** The authenticated user right now; re-read before every upload. */
  currentUserId: () => string | null
  /** Ids of this user's transactions whose queued CREATE is still in the outbox (any status): their receipts keep waiting. */
  openCreateIds: ReadonlySet<string>
  /** receiptService.add: idempotent on the receipt id. Throws ReceiptError (with `kind`) on failure. */
  add: (transactionId: string, file: Blob, mime: ReceiptMime, id: string) => Promise<void>
}

const REASON = 'Could not upload the receipt. Please try again.'

/**
 * Oldest first, one at a time, WAITING only. A refusal makes the receipt Not uploaded at once and the run goes on; a lost
 * connection or a temporary server error counts an attempt and STOPS the run (the next sync trigger retries, never a timer).
 */
export async function uploadQueuedReceipts(d: ReceiptUploadDeps): Promise<ReceiptUploadResult> {
  const { queue, userId } = d
  let uploaded = 0
  let failed = 0
  const waiting = (await queue.list(userId)).filter((r) => r.status === 'WAITING' && !d.openCreateIds.has(r.transaction_id))
  for (const meta of waiting) {
    if (d.currentUserId() !== userId) return { uploaded, failed, stoppedBy: 'user-changed' }
    const rec = await queue.get(userId, meta.id) // fresh: it may have been discarded or changed since the list
    if (!rec || rec.user_id !== userId || rec.status !== 'WAITING') continue
    try {
      await d.add(rec.transaction_id, new Blob([rec.bytes], { type: rec.mime }), rec.mime, rec.id)
    } catch (e) {
      const kind = e instanceof ReceiptError ? e.kind : 'transient'
      const reason = e instanceof ReceiptError && e.message ? e.message : REASON
      if (kind === 'permanent') {
        await queue.markFailed(userId, rec.id, reason)
        failed++
        continue
      }
      const attempts = await queue.markAttempt(userId, rec.id, reason)
      if (attempts !== null && attempts >= RECEIPT_MAX_ATTEMPTS) {
        await queue.markFailed(userId, rec.id, reason)
        failed++
      }
      return { uploaded, failed, stoppedBy: kind }
    }
    await queue.remove(userId, rec.id)
    uploaded++
  }
  return { uploaded, failed, stoppedBy: null }
}
