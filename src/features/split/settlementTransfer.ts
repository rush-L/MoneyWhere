import { participantLabel } from '../wallets/membership'

// Settlements recorded with a same-wallet transfer (spec 9.6). Pure helpers shared by the dialog, the history and the transaction list.

/** A transfer that belongs to a settlement, and who paid whom. Saved with the transactions snapshot (optional there: unknown means "behave as before"). */
export interface SettlementLink {
  transfer_transaction_id: string
  payer_user_id: string | null
  receiver_user_id: string | null
  /** The settlement is in another wallet (spec 9.6). Its parties are null when the user is not a member of that wallet. Absent in older snapshots. */
  other_wallet?: boolean
  /** The settlement's wallet, only when the user is a member of it (null otherwise; absent in older snapshots). */
  settlement_wallet_id?: string | null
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

export const OTHER_WALLET_LOCKED_NOTE = 'This transfer belongs to a settlement in another wallet. It can only be removed by deleting that settlement.'
export const OTHER_WALLET_ROUTE = 'transfer in another wallet'
export const KEPT_TRANSFER_NOTE = 'The transfer in another wallet is kept as an ordinary transfer.'
export const LINK_NONE_NOTE = 'No transfer of exactly this amount can be linked in this wallet. Only transfers you recorded (or any, in a wallet you own) that belong to nothing else are listed.'

/** Who paid whom, for the transaction list: "Alice paid Bella"; "from another wallet" when its parties are not visible to the user. */
export const settlementPaidText = (l: SettlementLink, who: (id: string | null) => string): string => {
  if (l.other_wallet && !l.payer_user_id && !l.receiver_user_id) return 'from another wallet'
  const to = who(l.receiver_user_id)
  return `${who(l.payer_user_id)} paid ${to === 'You' ? 'you' : to}`
}

/**
 * Who paid whom for a row of the transaction list. For a settlement in another wallet the user also belongs to, the parties are named as in
 * *that* wallet (`wLabels`: its members, null while unknown) and followed by its name; the transfer wallet's labels (`vLabels`) are only a
 * fallback, and an id that is simply not a member there is never called a former member. Everything else reads as `settlementPaidText`.
 */
export function settlementPaidLine(l: SettlementLink, o: { userId: string; vLabels: ReadonlyMap<string, string> | null; wLabels?: ReadonlyMap<string, string> | null; walletName?: string }): string {
  if (!l.other_wallet || !l.settlement_wallet_id) return settlementPaidText(l, (id) => participantLabel(id, o.userId, o.vLabels))
  const unknown = o.walletName ? `A member of ${o.walletName}` : 'Another member'
  const who = (id: string | null): string => {
    if (id === o.userId) return 'You'
    if (id === null) return 'Another member'
    if (o.wLabels) return participantLabel(id, o.userId, o.wLabels)
    return o.vLabels?.get(id) ?? unknown
  }
  const text = settlementPaidText(l, who)
  return o.walletName ? `${text} · ${o.walletName}` : text
}

/** The same account twice, or one missing: what the dialog blocks before saving. */
export function parseTransferAccounts(from: string, to: string): { ok: true } | { ok: false; error: string } {
  if (!from || !to) return { ok: false, error: 'Choose the account the money leaves and the account it goes to.' }
  if (from === to) return { ok: false, error: 'Choose two different accounts.' }
  return { ok: true }
}

/** The note under a linked transfer in the transaction list. */
export const lockedNote = (l: SettlementLink): string => (l.other_wallet ? OTHER_WALLET_LOCKED_NOTE : SETTLEMENT_LOCKED_NOTE)

/**
 * How a settlement's transfer reads in the history (spec 9.6): `GCash → BPI` in this wallet, `GCash → BPI · Household` in another wallet the
 * user belongs to, *transfer in another wallet* when it is in a wallet the user cannot see, null while unknown.
 */
export function settlementRouteText(s: { transfer_transaction_id?: string | null; transfer_wallet_id?: string | null }, walletId: string, route: string | null, walletName: (id: string) => string | undefined): string | null {
  if (!s.transfer_transaction_id) return null
  const tw = s.transfer_wallet_id ?? walletId
  if (tw === walletId) return route
  const name = walletName(tw)
  if (!name) return OTHER_WALLET_ROUTE
  return route ? `${route} · ${name}` : null
}

/**
 * Whether deleting this settlement also deletes its transfer (the server decides the same way, spec 9.6): the user may delete it in its own
 * wallet, i.e. is a member there and recorded it or owns that wallet. `transferWallet`: the user's role there, undefined when not a member.
 * `creator`: who recorded the transfer, undefined when unknown (then the wording stays neutral).
 */
export function deletesTransfer(role: 'owner' | 'member' | undefined, creator: string | null | undefined, userId: string): boolean | undefined {
  if (!role) return false
  if (role === 'owner') return true
  if (creator === undefined) return undefined
  return creator === userId
}

/** A transfer that could be linked to a settlement (spec 9.6), as loaded from the server. */
export interface LinkableTransfer {
  id: string
  account_id: string
  destination_account_id: string | null
  amount_minor: number
  date: string
  note: string | null
  created_by: string | null
  recurring_rule_id?: string | null
  installment_plan_id?: string | null
  wishlist_item_id?: string | null
  reserved_fund_id?: string | null
}

/**
 * The transfers *Already recorded* lists (spec 9.6): exactly the amount, not linked yet, no payment / funding / recurring / fund link, no pending
 * outbox item on this device, recorded by the user unless they own that wallet. Newest first, at most 50. The server checks all of it again.
 */
export function linkCandidates(rows: readonly LinkableTransfer[], o: { amount: number; userId: string; isOwner: boolean; linked: ReadonlySet<string>; pending: ReadonlySet<string> }): LinkableTransfer[] {
  return rows
    .filter((t) => t.amount_minor === o.amount && !!t.destination_account_id && !o.linked.has(t.id) && !o.pending.has(t.id))
    .filter((t) => !t.recurring_rule_id && !t.installment_plan_id && !t.wishlist_item_id && !t.reserved_fund_id)
    .filter((t) => o.isOwner || t.created_by === o.userId)
    .sort((a, b) => (a.date === b.date ? (a.id < b.id ? 1 : -1) : a.date < b.date ? 1 : -1))
    .slice(0, 50)
}
