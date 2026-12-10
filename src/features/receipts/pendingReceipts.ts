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

export const PICK_OFFLINE_NOTE = 'Receipts need a connection. Add them from Edit once this transaction has synced.'
export const PICK_CAP_NOTE = `You can add up to ${RECEIPTS_PER_TRANSACTION} receipts.`

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
/** Joins a sentence to the earlier notice: after a full stop with a space, otherwise after one. */
const after = (base: string) => (/[.!?]$/.test(base) ? `${base} ` : `${base}. `)

/**
 * The notice after a save with picked receipts. `savedNotice` is what the save alone would say ("Saved", "Saved to device · Pending sync",
 * the installment notice or an event-choice note); it is kept and the receipts' outcome is appended.
 */
export function addOutcomeNotice(a: { savedNotice: string; result: 'synced' | 'queued'; picked: number; added: number; firstError: string | null }): string {
  const { savedNotice, result, picked, added } = a
  if (picked <= 0) return savedNotice
  if (result === 'queued') {
    return `${after(savedNotice)}${picked === 1 ? 'The receipt was not kept: add it' : 'The receipts were not kept: add them'} from Edit once this transaction has synced.`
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
