import type { SupabaseClient } from '@supabase/supabase-js'
import { classifyFailure } from '../offline/sync/errors'
import { chunk, MSG, parseExportReceipt, parseReceipt, SIGNED_LINK_SECONDS, type ExportReceipt, type Receipt, type ReceiptMime } from './receipts'

/**
 * network: the server could not be reached; transient: a temporary server problem, retrying may help; permanent: a refusal that
 * retrying cannot change (limits, type, size, rights, archived wallet, transaction gone). Used by the queued-receipt uploader (spec 9.7.2).
 */
export type ReceiptErrorKind = 'network' | 'transient' | 'permanent'

/** Message is always safe to show. */
export class ReceiptError extends Error {
  readonly kind: ReceiptErrorKind
  constructor(message: string, kind: ReceiptErrorKind = 'permanent') {
    super(message)
    this.kind = kind
  }
}

const BUCKET = 'receipts'
const COLUMNS = 'id, transaction_id, path, mime_type, size_bytes, created_at'
const EXPORT_COLUMNS = 'id, transaction_id, path, mime_type, size_bytes, created_at, uploaded_by'
const NETWORK = 'Could not reach the server. Check your connection and try again.'

const UPLOAD_FAILED = 'Could not upload the receipt. Nothing was added. Please try again.'

type Err = { code?: string; message?: string; status?: number; statusCode?: string | number }

function fail(message: string, err: unknown, kind: ReceiptErrorKind = 'permanent'): never {
  const e = (err ?? {}) as Err
  console.error('[receipts]', e.code ?? e.statusCode, e.message ?? err) // code and message only, never the file or the request
  const network = classifyFailure(err) === 'network'
  throw new ReceiptError(network ? NETWORK : message, network ? 'network' : kind)
}

/** The server's refusals of add_receipt: retrying cannot change them. Anything else (5xx, expired token, unknown) is worth another try. */
const ADD_REFUSALS = new Set(['MWR01', 'MWR02', 'MWR03', 'MWR04', 'MWR05', 'MW002', '42501', '23505'])
const addKind = (code: string | undefined): ReceiptErrorKind => (code && ADD_REFUSALS.has(code) ? 'permanent' : 'transient')

function addMessage(code: string | undefined): string {
  switch (code) {
    case 'MWR01': return MSG.type
    case 'MWR02': return MSG.size
    case 'MWR03': return MSG.perTx
    case 'MWR04': return MSG.perWallet
    case 'MWR05': return 'This transaction is no longer available. Refresh and try again.'
    case 'MW002': return MSG.archived
    case '42501': return MSG.notAllowed
    default: return 'Could not add the receipt. Please try again.'
  }
}

/** The Storage server answers 413 for a file over the bucket limit and 415 / "mime type" for a type it refuses. */
function uploadMessage(e: Err): string {
  const status = String(e.statusCode ?? e.status ?? '')
  if (status === '413' || /too large|maximum allowed size/i.test(e.message ?? '')) return MSG.size
  if (status === '415' || /mime type/i.test(e.message ?? '')) return MSG.type
  return UPLOAD_FAILED
}
const uploadKind = (e: Err): ReceiptErrorKind => (['413', '415', '403'].includes(String(e.statusCode ?? e.status ?? '')) || uploadMessage(e) !== UPLOAD_FAILED ? 'permanent' : 'transient')
/** The file is already there (an earlier attempt of the same receipt got through): that is success. */
const isDuplicate = (e: Err) => String(e.statusCode ?? e.status ?? '') === '409' || /already exists|duplicate/i.test(e.message ?? '')

/** Online only: the service itself never queues (queued receipts wait in offline/receipts and call add later). Every permission is decided by RLS and the Storage policies. */
export function createReceiptService(client: SupabaseClient) {
  const bucket = () => client.storage.from(BUCKET)

  async function list(walletId: string): Promise<Receipt[]> {
    const { data, error } = await client.from('receipts').select(COLUMNS).eq('wallet_id', walletId).order('created_at', { ascending: true })
    if (error) fail('Could not load the receipts.', error)
    return ((data ?? []) as unknown[]).map(parseReceipt).filter((r): r is Receipt => r !== null)
  }

  /** Removes files, then their records. Returns the ids whose records are gone. A record whose file stayed is refused by the server. */
  async function removeMany(receipts: readonly Receipt[]): Promise<Set<string>> {
    const gone = new Set<string>()
    for (const part of chunk(receipts, 100)) {
      const { error } = await bucket().remove(part.map((r) => r.path))
      if (error) fail('Could not delete the receipt files. Nothing more was deleted. Please try again.', error)
      const { data, error: rowError } = await client.from('receipts').delete().in('id', part.map((r) => r.id)).select('id')
      if (rowError) fail('Could not delete the receipts. Please try again.', rowError)
      for (const r of (data ?? []) as { id: string }[]) gone.add(r.id)
    }
    return gone
  }

  return {
    list,

    /** Attached receipts of a wallet for the data export and the receipts download (spec 17.1). */
    async listForExport(walletId: string): Promise<ExportReceipt[]> {
      const { data, error } = await client.from('receipts').select(EXPORT_COLUMNS).eq('wallet_id', walletId).not('transaction_id', 'is', null).order('created_at', { ascending: true })
      if (error) fail('Could not load the receipts.', error)
      return ((data ?? []) as unknown[]).map(parseExportReceipt).filter((r): r is ExportReceipt => r !== null)
    },

    /** The file itself, read as the signed-in user (Storage policies decide). */
    async download(path: string): Promise<Blob> {
      const { data, error } = await bucket().download(path)
      if (error || !data) fail('Could not download the receipt.', error ?? 'no file')
      return data
    },

    /** Creates the record (server checks rights, type, size and limits), then uploads to its path. A failed upload removes the record again. */
    async add(transactionId: string, file: Blob, mime: ReceiptMime, id: string = crypto.randomUUID()): Promise<void> {
      // `id` is the receipt id: a retry with the same id (queued receipts, spec 9.7.2) finds the record again instead of adding a second one.
      const { data, error } = await client.rpc('add_receipt', { p_id: id, p_transaction_id: transactionId, p_mime_type: mime, p_size_bytes: file.size })
      if (error) fail(addMessage(error.code), error, addKind(error.code))
      const path = (data as { path?: unknown } | null)?.path
      if (typeof path !== 'string') fail('Could not add the receipt. Please try again.', 'unexpected add_receipt answer', 'transient')
      const { error: upError } = await bucket().upload(path, file, { contentType: mime, upsert: false, cacheControl: '3600' })
      if (upError && isDuplicate(upError as Err)) return // stored by an earlier attempt: the record exists too
      if (upError) {
        // No file was stored: the empty record goes too (best effort; one left behind shows as "File missing" with Remove).
        await client.from('receipts').delete().eq('id', id).then(({ error: e }) => { if (e) console.error('[receipts] undo record', e.code) }, () => {})
        fail(uploadMessage(upError as Err), upError, uploadKind(upError as Err))
      }
    },

    /** A signed link valid for 60 seconds, requested when the user opens the receipt. */
    async link(path: string): Promise<string> {
      const { data, error } = await bucket().createSignedUrl(path, SIGNED_LINK_SECONDS)
      if (error || !data?.signedUrl) fail('Could not open the receipt. Please try again.', error ?? 'no signed url')
      return data.signedUrl
    },

    /** File first, then the record (spec 9.7). Zero records deleted = not allowed (the file is only gone if the caller could remove it). */
    async remove(r: Receipt): Promise<void> {
      const gone = await removeMany([r])
      if (!gone.has(r.id)) throw new ReceiptError(MSG.notAllowed)
    },

    /** Deletes the files and records of receipts whose transaction was deleted. Never throws: it runs again on the next load. */
    async cleanUpDetached(walletId: string, known?: readonly Receipt[]): Promise<number> {
      try {
        const detached = (known ?? (await list(walletId))).filter((r) => r.transactionId === null)
        if (detached.length === 0) return 0
        return (await removeMany(detached)).size
      } catch (e) {
        console.error('[receipts] clean-up', e instanceof Error ? e.message : e)
        return 0
      }
    },

    /** Before a wallet is deleted (owner): every file and record of the wallet goes. Throws unless all of them are gone. */
    async clearWallet(walletId: string): Promise<void> {
      const all = await list(walletId)
      if (all.length === 0) return
      const gone = await removeMany(all)
      if (gone.size !== all.length) throw new ReceiptError('Could not delete all of the wallet’s receipts. Nothing else was deleted. Please try again.')
    },
  }
}

export type ReceiptService = ReturnType<typeof createReceiptService>

/**
 * The wallet delete was refused because receipt records remain (receipts.wallet_id ON DELETE RESTRICT). Postgres reports it
 * as 23001 (PGlite) or 23503 (hosted Supabase); either way the message names the constraint.
 */
export const RECEIPTS_WALLET_FK = 'receipts_wallet_id_fkey'
export const isReceiptsBlock = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '23001' || e.code === '23503') && (e.message ?? '').includes(RECEIPTS_WALLET_FK)
export const RECEIPTS_ADDED_MESSAGE = 'Receipts were added while deleting. Try again.'
