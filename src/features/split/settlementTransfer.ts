// Settlements recorded with a same-wallet transfer (spec 9.6). Pure helpers shared by the dialog, the history and the transaction list.

/** A transfer that belongs to a settlement, and who paid whom. Saved with the transactions snapshot (optional there: unknown means "behave as before"). */
export interface SettlementLink {
  transfer_transaction_id: string
  payer_user_id: string | null
  receiver_user_id: string | null
}

export const ARCHIVED_TRANSFER_MESSAGE = 'This wallet is archived. Unarchive it to record or delete a settlement with a transfer.'
export const SETTLEMENT_LOCKED_NOTE = 'Delete the settlement in Balances to remove this transfer.'
export const ARCHIVED_TOGGLE_NOTE = 'Moving money between accounts is not available while this wallet is archived.'
export const TRANSFER_TOGGLE_LABEL = 'Also move money between accounts'
export const TRANSFER_NOTE = "Records the repayment and moves the money between the two accounts. The wallet's Net Worth does not change."

/** Transfer id -> its settlement link. */
export const linkMap = (links: readonly SettlementLink[] | undefined): ReadonlyMap<string, SettlementLink> => new Map((links ?? []).map((l) => [l.transfer_transaction_id, l]))

/** `GCash → BPI`, or null when either account is unknown. */
export function transferRoute(r: { from: string; to: string } | undefined, name: (accountId: string) => string | undefined): string | null {
  const from = r && name(r.from)
  const to = r && name(r.to)
  return from && to ? `${from} → ${to}` : null
}

/** Who paid whom, for the transaction list: "Alice paid Bella". */
export const settlementPaidText = (l: SettlementLink, who: (id: string | null) => string): string => {
  const to = who(l.receiver_user_id)
  return `${who(l.payer_user_id)} paid ${to === 'You' ? 'you' : to}`
}

/** The same account twice, or one missing: what the dialog blocks before saving. */
export function parseTransferAccounts(from: string, to: string): { ok: true } | { ok: false; error: string } {
  if (!from || !to) return { ok: false, error: 'Choose the account the money leaves and the account it goes to.' }
  if (from === to) return { ok: false, error: 'Choose two different accounts.' }
  return { ok: true }
}
