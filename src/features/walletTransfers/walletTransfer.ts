import { assertMinor, isWalletTransfer, parseMinor, type Minor } from '../../domain/finance'
import { isCreditType, type AccountType } from '../accounts/account'
import type { TransactionRow } from '../transactions/transaction'
import { WALLET_TRANSFER_MESSAGE } from '../offline/sync/errors'

/**
 * Transfer to another wallet (spec 10.1): the pure part. Two linked rows, one per wallet; the server is the only writer of the pair.
 * Nothing here knows about React or Supabase.
 */

export { WALLET_TRANSFER_MESSAGE }
export const NEEDS_CONNECTION = 'Needs a connection. The amount, date and note are visible to members of both wallets.'
export const OFFLINE_SAVE = 'Connect to move money to another wallet.'
export const OFFLINE_ACTION = 'Connect to change a transfer between wallets.'
export const THIS_WALLET = ''

/** One side of a transfer as the server describes it to a member of this wallet (the wallet_transfer_info function). */
export interface WalletTransferInfo {
  transaction_id: string
  link_id: string
  leg: 'out' | 'in'
  /** both: the caller belongs to both wallets (the other wallet and account are named); one: only to this wallet; deleted: the other side is gone. */
  state: 'both' | 'one' | 'deleted'
  other_wallet_id: string | null
  other_wallet_name: string | null
  other_account_id: string | null
  other_account_name: string | null
  other_account_type: string | null
  /** The recorder, still a member of both wallets (both) or of this wallet (deleted). */
  can_manage: boolean
}

export const infoMap = (rows: readonly WalletTransferInfo[] | undefined): Map<string, WalletTransferInfo> => new Map((rows ?? []).map((r) => [r.transaction_id, r]))

export type LegKind = 'Transfer out' | 'Transfer in' | 'Payment'
export interface LegLabel {
  kind: LegKind
  /** The one-line label, e.g. "Transfer out · GCash → BPI · Trip". It wraps; it is never a horizontal scroll. */
  text: string
}

interface LegCtx {
  accountName: (id: string) => string
  /** This wallet's credit account ids (Credit Card or Loan). */
  creditIds: ReadonlySet<string>
  /** The recorder's display name for a member of only one wallet ("You", a co-member's name, or "Former member"). */
  recorderName: (id: string | null) => string
}

/**
 * How a side of a transfer to another wallet reads in the list and the details, by what the viewer may know (spec 10.1):
 *   both     Transfer out · GCash → BPI · Trip           Transfer in · GCash → BPI · Household     (Payment when the money goes into a card or loan)
 *   one      Transfer in · from Alice (another wallet)   Transfer out · to another wallet · Alice  (never the other wallet's name or accounts)
 *   deleted  Transfer in · from a deleted wallet         Transfer out · to a deleted wallet
 * `info` undefined (not loaded yet, or a snapshot saved before): the generic wording of "one" without a name.
 */
export function legLabel(t: Pick<TransactionRow, 'wallet_transfer_leg' | 'account_id' | 'created_by'>, info: WalletTransferInfo | undefined, ctx: LegCtx): LegLabel {
  const out = t.wallet_transfer_leg === 'out'
  const own = ctx.accountName(t.account_id)
  if (info?.state === 'both') {
    const other = info.other_account_name ?? 'Unknown account'
    const wallet = info.other_wallet_name ?? 'another wallet'
    const payment = out ? !!info.other_account_type && isCreditType(info.other_account_type as AccountType) : ctx.creditIds.has(t.account_id)
    const kind: LegKind = payment ? 'Payment' : out ? 'Transfer out' : 'Transfer in'
    return { kind, text: `${kind} · ${out ? `${own} → ${other}` : `${other} → ${own}`} · ${wallet}` }
  }
  if (info?.state === 'deleted') return out ? { kind: 'Transfer out', text: 'Transfer out · to a deleted wallet' } : { kind: ctx.creditIds.has(t.account_id) ? 'Payment' : 'Transfer in', text: `${ctx.creditIds.has(t.account_id) ? 'Payment' : 'Transfer in'} · from a deleted wallet` }
  const who = info ? ctx.recorderName(t.created_by ?? null) : ''
  if (out) return { kind: 'Transfer out', text: who ? `Transfer out · to another wallet · ${who}` : 'Transfer out · to another wallet' }
  const kind: LegKind = ctx.creditIds.has(t.account_id) ? 'Payment' : 'Transfer in'
  return { kind, text: who ? `${kind} · from ${who} (another wallet)` : `${kind} · from another wallet` }
}

/** The row is one side of a transfer to another wallet. */
export const isLeg = (t: Pick<TransactionRow, 'wallet_transfer_leg'>): boolean => isWalletTransfer(t)

/** Ids of the legs the viewer may edit (amount, date, note): the recorder, a member of both wallets. */
export const canEditLeg = (info: WalletTransferInfo | undefined): boolean => !!info && info.state === 'both' && info.can_manage
/** Ids of the legs the viewer may delete: the recorder, a member of both wallets, or of this wallet when the other is gone. */
export const canDeleteLeg = (info: WalletTransferInfo | undefined): boolean => !!info && info.can_manage && (info.state === 'both' || info.state === 'deleted')

/** Why a leg cannot be changed by this viewer, for the note under it. null = the viewer may change it (or it is shown without one). */
export function lockedLegNote(info: WalletTransferInfo | undefined, archived: boolean): string | null {
  if (!info) return 'This transfer moves money between two wallets. Edit or delete it from its details, online.'
  if (archived) return 'This wallet is archived, so its transfers cannot be changed.'
  if (info.can_manage) return null
  return info.state === 'deleted'
    ? 'The other wallet was deleted. Only the person who recorded this can delete it.'
    : 'Only the person who recorded this transfer can edit or delete it.'
}

export interface TransferInput {
  amount: string
  date: string
  note: string
}
export interface NewWalletTransfer extends Omit<TransferInput, 'amount' | 'note'> {
  amount_minor: Minor
  note: string | null
}
const isRealDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/** Mirrors the server checks of amount, date and note (the database is the real guard). */
export function parseWalletTransfer(i: TransferInput): { ok: true; value: NewWalletTransfer } | { ok: false; error: string } {
  let amount_minor: Minor
  try {
    amount_minor = assertMinor(parseMinor(i.amount.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid amount, e.g. 500 or 250.50.' }
  }
  if (amount_minor <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (!isRealDate(i.date)) return { ok: false, error: 'Choose the transaction date.' }
  const note = i.note.trim() || null
  if (note && note.length > 500) return { ok: false, error: 'Note must be 500 characters or fewer.' }
  return { ok: true, value: { amount_minor, date: i.date, note } }
}

/** What the form needs to know to send a new transfer to another wallet. */
export function recordError(fromAccountId: string, toAccountId: string, toWalletId: string): string | null {
  if (!toWalletId) return 'Choose the wallet to transfer to.'
  if (!fromAccountId) return 'Choose the account to transfer from.'
  if (!toAccountId) return 'Choose the account to transfer to.'
  return null
}

export const DELETE_NOTE = (otherWallet: string | null) => (otherWallet ? `This also removes the matching entry in ${otherWallet}.` : 'This removes this wallet’s side of the transfer.')
