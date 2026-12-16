import type { SupabaseClient } from '@supabase/supabase-js'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { WALLET_TRANSFER_CODE, WALLET_TRANSFER_MESSAGE } from '../offline/sync/errors'
import type { NewWalletTransfer, WalletTransferInfo } from './walletTransfer'

/** Message is always safe to show to the user. */
export class WalletTransferError extends Error {}
/** The pair changed first (an edit or delete on a stale version): nothing was written. Reload and try again. */
export class WalletTransferConflictError extends WalletTransferError {}

export const CONFLICT_MESSAGE = 'This transfer was changed elsewhere. Reload to see the latest version, then try again.'
export const CHOOSE_MESSAGE = 'Choose one account of this wallet and one account of another wallet you belong to.'
const NOT_ALLOWED = 'Only the person who recorded this transfer, while a member of both wallets, can change it.'

function fail(message: string, err: unknown): never {
  console.error('[wallet-transfers]', err)
  throw new WalletTransferError(message, { cause: err })
}

/** What the database said, as a message that is safe to show. Nothing about the other wallet is ever revealed. */
function refusal(error: { code?: string; message?: string }, fallback: string): never {
  if (error.code === 'MW002') fail(ARCHIVED_MESSAGE, error)
  if (error.code === WALLET_TRANSFER_CODE) fail(WALLET_TRANSFER_MESSAGE, error)
  if (error.code === '42501') fail(NOT_ALLOWED, error)
  if (error.code === '22023' && /choose one account/i.test(error.message ?? '')) fail(CHOOSE_MESSAGE, error)
  if (error.code === '22023' && /currency/i.test(error.message ?? '')) fail('Both wallets must use the same currency.', error)
  if (error.code === '22023' && /reused/i.test(error.message ?? '')) fail('This transfer was already recorded with different details. Start a new one.', error)
  if (error.code === '22023') fail('Check the amount, the date and the note.', error)
  fail(fallback, error)
}

/**
 * Transfers between wallets (spec 10.1). Every call needs a connection and is never queued; the pair is written, changed and removed by one
 * server call each. The link id is generated on the device, so a retry after a lost response records nothing twice.
 */
export function createWalletTransferService(client: SupabaseClient) {
  return {
    /** Records both sides and the link. `id` is the device-generated link id. Returns the link id. */
    async record(v: NewWalletTransfer & { id: string; from_account_id: string; to_account_id: string }): Promise<string> {
      const { data, error } = await client.rpc('record_wallet_transfer', {
        p_link_id: v.id, p_from_account_id: v.from_account_id, p_to_account_id: v.to_account_id, p_amount_minor: v.amount_minor, p_date: v.date, p_note: v.note,
      })
      if (error) refusal(error, 'Could not record the transfer. Please try again.')
      return (data as { link_id: string }).link_id
    },
    /** Amount, date and note on both sides, on the version the editor saw. A stale version throws WalletTransferConflictError and writes nothing. */
    async update(linkId: string, expectedVersion: number, v: NewWalletTransfer): Promise<void> {
      const { data, error } = await client.rpc('update_wallet_transfer', { p_link_id: linkId, p_expected_version: expectedVersion, p_amount_minor: v.amount_minor, p_date: v.date, p_note: v.note })
      if (error) refusal(error, 'Could not save the transfer. Please try again.')
      if ((data as { status: string }).status === 'CONFLICT') throw new WalletTransferConflictError(CONFLICT_MESSAGE)
    },
    /** Removes both sides and the link (or this wallet's side when the other wallet was deleted). A repeat after a lost response is harmless. */
    async remove(linkId: string, expectedVersion: number): Promise<void> {
      const { data, error } = await client.rpc('delete_wallet_transfer', { p_link_id: linkId, p_expected_version: expectedVersion })
      if (error) refusal(error, 'Could not delete the transfer. Please try again.')
      if ((data as { status: string }).status === 'CONFLICT') throw new WalletTransferConflictError(CONFLICT_MESSAGE)
    },
    /** The sides of this wallet and what the caller may know about the other side. Empty when there are none. */
    async info(walletId: string): Promise<WalletTransferInfo[]> {
      const { data, error } = await client.rpc('wallet_transfer_info', { p_wallet_id: walletId })
      if (error) fail('Could not load the transfers between wallets. Please try again.', error)
      return (data ?? []) as WalletTransferInfo[]
    },
  }
}
