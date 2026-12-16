import type { Minor } from './money'

export type TransactionType = 'income' | 'expense' | 'transfer'

/**
 * Domain transaction. `id` is a client-generated UUID (idempotent offline sync later).
 * `amount_minor` is always positive; direction comes from `type`.
 * A transfer is one row: `account_id` is the source, `destination_account_id` the destination; no category.
 * Fields mirror the DB columns (snake_case) so no mapping layer is needed.
 */
export interface Transaction {
  id: string
  type: TransactionType
  amount_minor: Minor
  account_id: string
  destination_account_id?: string | null
  category_id: string | null
  date: string // calendar day, YYYY-MM-DD
  /** Set only on one side of a transfer to another wallet (spec 10.1): that side is a transfer row of its own wallet with no destination account. Absent on every other row and in older snapshots. */
  wallet_transfer_leg?: 'out' | 'in' | null
}

/** The part of a row the transfer classification reads. */
export type TransferShape = Pick<Transaction, 'type' | 'account_id' | 'destination_account_id' | 'wallet_transfer_leg'>

/**
 * How a transfer row moves one account: `out` (it leaves the account), `in` (it arrives) or null (not this account, or not a transfer).
 * The one place that knows both shapes (spec 10.1): an ordinary transfer leaves `account_id` and arrives at `destination_account_id`; the `in` side of
 * a transfer to another wallet arrives at its own `account_id`, and its `out` side leaves it. Balances, card statements, month-end balances and
 * Account analysis all call this, so the figures cannot drift.
 */
export function transferDirection(t: TransferShape, accountId: string): 'out' | 'in' | null {
  if (t.type !== 'transfer') return null
  if (t.account_id === accountId) return t.wallet_transfer_leg === 'in' ? 'in' : 'out'
  return t.destination_account_id === accountId ? 'in' : null
}

/** The row is one side of a transfer to another wallet (spec 10.1). */
export const isWalletTransfer = (t: Pick<Transaction, 'wallet_transfer_leg'>): boolean => t.wallet_transfer_leg === 'out' || t.wallet_transfer_leg === 'in'
