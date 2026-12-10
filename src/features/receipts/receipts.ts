// Receipts (spec 9.7): pure rules. The server enforces the same limits (add_receipt, the bucket); these are UX only.

export const RECEIPT_MAX_BYTES = 2 * 1024 * 1024
export const RECEIPTS_PER_TRANSACTION = 5
export const RECEIPTS_PER_WALLET = 100
/** Longest side of a photo after resizing on the device. */
export const RECEIPT_MAX_SIDE = 2000
export const SIGNED_LINK_SECONDS = 60

export type ReceiptMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

export const MSG = {
  type: 'Use a photo (JPEG, PNG or WebP) or a PDF.',
  size: 'This file is larger than 2 MB.',
  perTx: `This transaction already has ${RECEIPTS_PER_TRANSACTION} receipts.`,
  perWallet: `This wallet has reached its ${RECEIPTS_PER_WALLET} receipts.`,
  unreadable: "This photo couldn't be read on this device. Try a JPEG or PNG, or a screenshot of it.",
  offline: 'Receipts need a connection.',
  pending: 'Sync this transaction first, then add a receipt.',
  archived: 'This wallet is archived, so its receipts can only be viewed.',
  notAllowed: 'Only the wallet owner or whoever recorded this transaction can change its receipts.',
} as const

/** A receipt as the UI needs it: an explicit allowlist of columns. */
export interface Receipt {
  id: string
  transactionId: string | null
  path: string
  mimeType: ReceiptMime
  sizeBytes: number
  createdAt: string
}

export type FileCheck = { ok: true; kind: 'image' | 'pdf' } | { ok: false; message: string }

/** What the device does with a picked file: photos are resized first (any size), PDFs are sent as they are (≤ 2 MB). */
export function checkPickedFile(f: { type: string; size: number }): FileCheck {
  if ((IMAGE_TYPES as readonly string[]).includes(f.type)) return { ok: true, kind: 'image' }
  if (f.type === 'application/pdf') return f.size > RECEIPT_MAX_BYTES ? { ok: false, message: MSG.size } : f.size < 1 ? { ok: false, message: MSG.type } : { ok: true, kind: 'pdf' }
  return { ok: false, message: MSG.type }
}

/** Target size for a photo: longest side at most `max`, aspect kept, never enlarged, at least 1 px. */
export function fitWithin(width: number, height: number, max = RECEIPT_MAX_SIDE): { width: number; height: number } {
  if (!(width > 0 && height > 0)) return { width: 0, height: 0 }
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** "340 KB", "1.5 MB": rounded for display only. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Attached receipts per transaction (detached ones, waiting for clean-up, are not counted). */
export function countByTransaction(receipts: readonly Pick<Receipt, 'transactionId'>[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const r of receipts) if (r.transactionId) m.set(r.transactionId, (m.get(r.transactionId) ?? 0) + 1)
  return m
}

export function chunk<T>(xs: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}

/** "Its 2 receipts will be deleted too." for the delete confirmation; null when there are none. */
export function deleteNote(n: number | undefined): string | null {
  if (!n) return null
  return n === 1 ? 'Its receipt will be deleted too.' : `Its ${n} receipts will be deleted too.`
}

const MIME: Record<string, ReceiptMime> = { 'image/jpeg': 'image/jpeg', 'image/png': 'image/png', 'image/webp': 'image/webp', 'application/pdf': 'application/pdf' }
/** Validates a row from the server; anything unexpected is dropped, never guessed. */
export function parseReceipt(raw: unknown): Receipt | null {
  const r = raw as { id?: unknown; transaction_id?: unknown; path?: unknown; mime_type?: unknown; size_bytes?: unknown; created_at?: unknown }
  if (typeof r?.id !== 'string' || typeof r.path !== 'string' || typeof r.created_at !== 'string') return null
  const mime = typeof r.mime_type === 'string' ? MIME[r.mime_type] : undefined
  const size = Number(r.size_bytes)
  if (!mime || !Number.isSafeInteger(size)) return null
  return { id: r.id, transactionId: typeof r.transaction_id === 'string' ? r.transaction_id : null, path: r.path, mimeType: mime, sizeBytes: size, createdAt: r.created_at }
}

/** A receipt as the data export and the receipts download need it (spec 17.1): no path, only who uploaded it. */
export interface ExportReceipt {
  id: string
  transactionId: string
  mimeType: ReceiptMime
  sizeBytes: number
  createdAt: string
  uploadedBy: string | null
  /** Storage path: used only to download the file, never written to the export. */
  path: string
}

/** An attached receipt row for the export; rows without a transaction (waiting for clean-up) or with unexpected values are dropped. */
export function parseExportReceipt(raw: unknown): ExportReceipt | null {
  const base = parseReceipt(raw)
  if (!base || base.transactionId === null) return null
  const u = (raw as { uploaded_by?: unknown }).uploaded_by
  return { id: base.id, transactionId: base.transactionId, mimeType: base.mimeType, sizeBytes: base.sizeBytes, createdAt: base.createdAt, uploadedBy: typeof u === 'string' ? u : null, path: base.path }
}

const EXT: Record<ReceiptMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }
/** Where a receipt file sits in the receipts ZIP and what the JSON export's `file` says (spec 17.1). */
export const receiptZipPath = (walletId: string, transactionId: string, receiptId: string, mime: ReceiptMime) => `receipts/${walletId}/${transactionId}/${receiptId}.${EXT[mime]}`
