import { DEFAULT_CURRENCY, type Currency } from '../../domain/finance'

export type WalletRole = 'owner' | 'member'
/** Shared Log (the default) or Split (spec section 5). */
export type WalletMode = 'shared_log' | 'split'

export interface Wallet {
  id: string
  name: string
  currency: Currency
  mode: WalletMode
  role: WalletRole
  createdAt: string
  /** ISO timestamp when the owner archived the wallet; null when active. Cached snapshots that predate archiving lack it: treated as active. */
  archivedAt: string | null
}

/** Shape returned by `wallets` joined to the caller's `wallet_members` row. */
export interface WalletRow {
  id: string
  name: string
  currency: string
  mode: string
  created_at: string
  archived_at?: string | null
  wallet_members: { role: string }[]
}

export function walletFromRow(r: WalletRow): Wallet {
  return {
    id: r.id,
    name: r.name,
    currency: r.currency as Currency,
    mode: r.mode === 'split' ? 'split' : 'shared_log', // a snapshot saved before Split mode says shared_log
    role: r.wallet_members[0]?.role === 'owner' ? 'owner' : 'member',
    createdAt: r.created_at,
    archivedAt: r.archived_at ?? null,
  }
}

export { DEFAULT_CURRENCY }

export const DELETE_CONFIRM_WORD = 'DELETE'
export const DELETE_PENDING_MESSAGE = 'This wallet has changes that have not synced yet. Sync or discard them first.'

/**
 * Deleting a wallet would silently drop its queued transactions, so ANY outbox item for it blocks, in any status
 * (BLOCKED and CONFLICT too: they are still unresolved financial changes). Items of other wallets do not.
 */
export const hasPendingForWallet = (items: readonly { wallet_id: string; status?: string }[], walletId: string): boolean => items.some((i) => i.wallet_id === walletId)

export const ARCHIVED_MESSAGE = 'This wallet is archived. The owner can unarchive it to add or change transactions.'
export const MODE_ARCHIVED_MESSAGE = 'This wallet is archived. Unarchive it to change its mode.'
export const MODE_OFFLINE_MESSAGE = 'Changing the wallet mode needs an internet connection.'
export const ARCHIVE_PENDING_MESSAGE = 'This wallet has changes that have not synced yet. Sync or discard them first.'
export const ARCHIVE_OFFLINE_MESSAGE = 'Archiving or unarchiving a wallet needs an internet connection.'

/** Tolerates wallets from a cached snapshot saved before archiving existed (no `archivedAt`): those are active. */
export const isArchived = (w: { archivedAt?: string | null }): boolean => !!w.archivedAt
export const activeWallets = <T extends { archivedAt?: string | null }>(ws: readonly T[]): T[] => ws.filter((w) => !isArchived(w))
export function splitByArchive<T extends { archivedAt?: string | null }>(ws: readonly T[]): { active: T[]; archived: T[] } {
  return { active: activeWallets(ws), archived: ws.filter(isArchived) }
}

/** Why this device cannot archive the wallet right now (offline, or queued changes of any status), or null. Unarchiving only needs a connection. */
export const archiveBlockReason = (online: boolean, items: readonly { wallet_id: string }[], walletId: string): string | null =>
  !online ? ARCHIVE_OFFLINE_MESSAGE : hasPendingForWallet(items, walletId) ? ARCHIVE_PENDING_MESSAGE : null

/** Mirrors the DB CHECK (1-50 chars after trim). */
export function parseWalletName(input: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = input.trim()
  if (!name) return { ok: false, error: 'Enter a wallet name.' }
  if (name.length > 50) return { ok: false, error: 'Wallet name must be 50 characters or fewer.' }
  return { ok: true, name }
}
