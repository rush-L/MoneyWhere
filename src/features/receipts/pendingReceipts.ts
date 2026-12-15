// Receipts picked while adding a transaction (spec 9.7.1): pure rules. The files are uploaded only after the server has the
// transaction; a failed receipt never undoes it.
import { RECEIPTS_PER_TRANSACTION, type ReceiptMime } from './receipts'

/** A file already checked and prepared on the device (photo resized to JPEG, size checked). Held in memory only, never stored. */
export interface PickedReceipt {
  key: string
  blob: Blob
  mime: ReceiptMime
  size: number
}

export const canPickMore = (n: number): boolean => n < RECEIPTS_PER_TRANSACTION

export const PICK_KEPT_NOTE = 'Kept on this device and uploaded once this transaction syncs.'
export const PICK_OFFLINE_NOTE = 'Receipts need a connection. Add them from Edit once this transaction has synced.'
export const PICK_CAP_NOTE = `You can add up to ${RECEIPTS_PER_TRANSACTION} receipts.`

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
/** Joins a sentence to the earlier notice: after a full stop with a space, otherwise after one. */
const after = (base: string) => (/[.!?]$/.test(base) ? `${base} ` : `${base}. `)

/**
 * The notice after a save with picked receipts. `savedNotice` is what the save alone would say ("Saved", "Saved to device · Pending sync",
 * the installment notice or an event-choice note); it is kept and the receipts' outcome is appended.
 */
export function addOutcomeNotice(a: { savedNotice: string; result: 'synced' | 'queued'; picked: number; added: number; firstError: string | null; kept?: number; keepError?: string | null }): string {
  const { savedNotice, result, picked, added } = a
  if (picked <= 0) return savedNotice
  if (result === 'queued') {
    // Spec 9.7.2: kept on the device until the transaction syncs, or the reason they were not (never dropped without a notice).
    if ((a.kept ?? 0) > 0) {
      const n = a.kept!
      return n === 1
        ? `${after(savedNotice)}1 receipt kept on this device: it uploads once this transaction syncs.`
        : `${after(savedNotice)}${n} receipts kept on this device: they upload once this transaction syncs.`
    }
    const reason = (a.keepError ?? '').trim()
    const head = picked === 1 ? 'The receipt was not kept:' : 'The receipts were not kept:'
    const add = picked === 1 ? 'it' : 'them'
    if (!reason) return `${after(savedNotice)}${head} add ${add} from Edit once this transaction has synced.`
    return `${after(savedNotice)}${head} ${/[.!?]$/.test(reason) ? reason : `${reason}.`} Add ${add} from Edit once this transaction has synced.`
  }
  const failed = picked - added
  if (failed <= 0) {
    const text = `${added} ${plural(added, 'receipt', 'receipts')} added.`
    return /[.!?]$/.test(savedNotice) ? `${savedNotice} ${text}` : `${savedNotice} · ${text}`
  }
  const reason = (a.firstError ?? 'Could not add the receipt.').trim()
  const reasonText = /[.!?]$/.test(reason) ? reason : `${reason}.`
  const head = picked === 1
    ? 'The receipt was not added'
    : failed === 1 ? `${failed} of ${picked} receipts was not added` : `${failed} of ${picked} receipts were not added`
  return `${after(savedNotice)}${head}: ${reasonText} Add ${failed === 1 ? 'it' : 'them'} from Edit.`
}

/** Uploads one by one, in the order picked. Never throws: a failed file is counted and the next one still goes. */
export async function uploadPicked(
  add: (transactionId: string, blob: Blob, mime: ReceiptMime) => Promise<unknown>,
  transactionId: string,
  picked: readonly PickedReceipt[],
): Promise<{ added: number; firstError: string | null }> {
  let added = 0
  let firstError: string | null = null
  for (const p of picked) {
    try {
      await add(transactionId, p.blob, p.mime)
      added += 1
    } catch (e) {
      if (firstError === null) firstError = e instanceof Error && e.message ? e.message : 'Could not add the receipt.'
    }
  }
  return { added, firstError }
}

/** The row line of a transaction that has receipts on this device (spec 9.7.2). `queued`: its create is still in the outbox. */
export function deviceReceiptsLine(n: number, queued: boolean): string {
  return n === 1
    ? `1 receipt on this device · ${queued ? 'uploads after sync' : 'waiting to upload'}`
    : `${n} receipts on this device · ${queued ? 'upload after sync' : 'waiting to upload'}`
}

/** Added to the delete confirmation when the transaction has receipts on this device; null when none. */
export function deviceDeleteNote(n: number | undefined): string | null {
  if (!n) return null
  return n === 1 ? 'Its receipt on this device will be removed too.' : `Its ${n} receipts on this device will be removed too.`
}

export const failedReceiptsTitle = (n: number) => `Receipts not uploaded (${n})`
export const DISCARD_RECEIPT_CONFIRM = 'Remove this receipt from this device? It was not uploaded.'
/** Shown on the receipts of a queued create the user dismissed: the transaction never reached the server. */
export const NOT_SAVED_REASON = 'The transaction was not saved, so this receipt could not be added.'
