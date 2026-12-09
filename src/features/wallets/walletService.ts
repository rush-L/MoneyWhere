import type { SupabaseClient } from '@supabase/supabase-js'
import { RECEIPTS_ADDED_CODE, RECEIPTS_ADDED_MESSAGE } from '../receipts/receiptService'
import { MODE_ARCHIVED_MESSAGE, walletFromRow, type Wallet, type WalletMode, type WalletRow } from './wallet'

/** Message is always safe to show to the user. */
export class WalletError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[wallets]', err)
  throw new WalletError(message)
}

export function createWalletService(client: SupabaseClient) {
  return {
    /** RLS already limits rows to wallets the caller belongs to; the embed returns only their own membership row. */
    async list(userId: string): Promise<Wallet[]> {
      const { data, error } = await client
        .from('wallets')
        .select('id, name, currency, mode, created_at, archived_at, wallet_members!inner(role)')
        .eq('wallet_members.user_id', userId)
        .order('created_at', { ascending: true })
        .returns<WalletRow[]>()
      if (error) fail('Could not load your wallets. Please try again.', error)
      return data.map(walletFromRow)
    },
    /** Creator becomes owner atomically in the database (create_wallet RPC). */
    async create(name: string): Promise<void> {
      const { error } = await client.rpc('create_wallet', { p_name: name })
      if (error) fail('Could not create the wallet. Please try again.', error)
    },
    /** Owner only, enforced by RLS (column grant `update (name)`); a non-owner matches no row, reported as a permission problem. */
    async rename(walletId: string, name: string): Promise<void> {
      const { data, error } = await client.from('wallets').update({ name }).eq('id', walletId).select('id')
      if (error) fail('Could not rename the wallet. Please try again.', error)
      if (data.length === 0) fail('Could not rename the wallet. Only the wallet owner can rename it.', 'no rows updated')
    },
    /** Owner only, enforced by the RPC. Needs a connection; never queued. Revokes the wallet's open invitations on the server. Idempotent. */
    async archive(walletId: string): Promise<void> {
      const { error } = await client.rpc('archive_wallet', { p_wallet_id: walletId })
      if (error) fail(error.code === '42501' ? 'Only the wallet owner can archive it.' : 'Could not archive the wallet. Nothing was changed. Please try again.', error)
    },
    /** Owner only, enforced by the RPC. Restores transaction writes; revoked invitations are not restored. Idempotent. */
    async unarchive(walletId: string): Promise<void> {
      const { error } = await client.rpc('unarchive_wallet', { p_wallet_id: walletId })
      if (error) fail(error.code === '42501' ? 'Only the wallet owner can unarchive it.' : 'Could not unarchive the wallet. Nothing was changed. Please try again.', error)
    },
    /** Owner only, enforced by the RPC; refused while archived. Needs a connection; never queued. Forward-only: no existing expense, split or settlement changes (spec section 5). */
    async setMode(walletId: string, mode: WalletMode): Promise<void> {
      const { error } = await client.rpc('set_wallet_mode', { p_wallet_id: walletId, p_mode: mode })
      if (error) fail(error.code === '42501' ? 'Only the wallet owner can change the mode.' : error.code === 'MW002' ? MODE_ARCHIVED_MESSAGE : 'Could not change the mode. Nothing was changed. Please try again.', error)
    },
    /**
     * Owner only, enforced by RLS. Cascades to accounts, categories, budgets, transactions and memberships, for every member.
     * Zero rows means the caller is not the owner or the wallet is already gone: never reported as success.
     */
    async remove(walletId: string): Promise<void> {
      const { data, error } = await client.from('wallets').delete().eq('id', walletId).select('id')
      if (error?.code === RECEIPTS_ADDED_CODE) fail(RECEIPTS_ADDED_MESSAGE, error) // receipt records remain (spec 9.7): the caller clears them first
      if (error) fail('Could not delete the wallet. Nothing was deleted. Please try again.', error)
      if (data.length === 0) fail('Could not delete the wallet. Only the wallet owner can delete it, and it may already be deleted.', 'no rows deleted')
    },
  }
}

export type WalletService = ReturnType<typeof createWalletService>
