/** Download receipts (spec 17.1): every attached receipt file of the user's wallets in one ZIP, built in the browser and sent nowhere. */
import { receiptZipPath, type ExportReceipt } from '../receipts/receipts'
import { buildZip, type ZipEntry } from './zip'

export interface ReceiptSource {
  listForExport(walletId: string): Promise<ExportReceipt[]>
  download(path: string): Promise<Blob>
}

export interface ReceiptsProgress {
  done: number
  total: number
  label: string
}

export interface ReceiptsZipResult {
  blob: Blob
  added: number
  skipped: number
}

/** Files are fetched one after another (each is at most 2 MB); one that cannot be read is left out and counted, never fatal. */
export async function buildReceiptsZip(source: ReceiptSource, wallets: readonly { id: string }[], onProgress: (p: ReceiptsProgress) => void = () => {}): Promise<ReceiptsZipResult> {
  onProgress({ done: 0, total: 1, label: 'Finding your receipts…' })
  const all: { walletId: string; receipt: ExportReceipt }[] = []
  for (const w of wallets) for (const receipt of await source.listForExport(w.id)) all.push({ walletId: w.id, receipt })
  const entries: ZipEntry[] = []
  let skipped = 0
  for (const [i, { walletId, receipt }] of all.entries()) {
    onProgress({ done: i, total: all.length, label: `Downloading receipt ${i + 1} of ${all.length}…` })
    try {
      const data = new Uint8Array(await (await source.download(receipt.path)).arrayBuffer())
      const when = new Date(receipt.createdAt)
      entries.push({ name: receiptZipPath(walletId, receipt.transactionId, receipt.id, receipt.mimeType), data, date: Number.isNaN(when.getTime()) ? new Date() : when })
    } catch {
      skipped++
    }
  }
  onProgress({ done: all.length, total: all.length, label: 'Building the ZIP…' })
  return { blob: buildZip(entries), added: entries.length, skipped }
}

export const receiptsZipFilename = (now: Date) => `moneywhere-receipts-${now.toISOString().slice(0, 10)}.zip`

/** Saves the ZIP from the browser (Blob + anchor). Nothing is uploaded anywhere. */
export function downloadReceiptsZip(blob: Blob, now: Date = new Date()): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = receiptsZipFilename(now)
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
