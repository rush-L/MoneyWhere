/**
 * Reserved funds (spec 12.3): types, rules and the projection over the outbox. No React, no Supabase. Everything is computed on
 * the device from server rows plus this device's pending outbox items, so a queued linked expense lowers Reserved at once.
 */
import { assertMinor, fundBalances, fundProgress, formatMinor, formatPeso, isCalendarDate, parseMinor, reservedByAccount, walletReserved, type EntryKind, type FundProgress, type Minor } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { localSpend } from '../offline/outbox/projection'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'

export const FUND_NAME_MAX = 60
export const NOTE_MAX = 500

/** A fund as stored (snake_case like the DB). Amounts are integer minor units. */
export interface ReservedFund {
  id: string
  wallet_id: string
  account_id: string
  name: string
  target_amount_minor: Minor | null
  target_date: string | null
  wishlist_item_id: string | null
  event_id: string | null
  note: string | null
  created_by: string | null // null once the creator deleted their account (Former member)
  created_at: string
}
export const FUND_COLUMNS = 'id, wallet_id, account_id, name, target_amount_minor, target_date, wishlist_item_id, event_id, note, created_by, created_at'

export interface FundEntry {
  id: string
  fund_id: string
  wallet_id: string
  kind: EntryKind
  amount_minor: Minor
  entry_date: string
  note: string | null
  created_by: string | null
  created_at: string
}
export const ENTRY_COLUMNS = 'id, fund_id, wallet_id, kind, amount_minor, entry_date, note, created_by, created_at'

/** What the Dashboard snapshot saves for one wallet: its funds, their entries and every transaction that carries a fund link. */
export interface FundsBaseline {
  funds: ReservedFund[]
  entries: FundEntry[]
  linked: TransactionRow[]
}

export const fundsKey = (userId: string, walletId: string) => `${userId}:funds:${walletId}`
export const reservedKey = (userId: string, walletId: string) => `${userId}:reserved:${walletId}`

export const NEEDS_CONNECTION = 'Changing reserved funds needs an internet connection.'
export const FORMER_FUND = 'From a deleted fund'
export const OVERSPENT_NOTE = 'Overspent'

// ---------------------------------------------------------------------------------------------------------
// Figures: server rows + outbox
// ---------------------------------------------------------------------------------------------------------
export interface FundView {
  fund: ReservedFund
  /** Reserve - release - linked expenses, never below zero. */
  reserved: Minor
  overspent: Minor
  /** Total of the fund's linked expenses (server and live pending). */
  spent: Minor
  progress: FundProgress | null
  /** Newest first. */
  entries: FundEntry[]
  /** The fund's linked expenses as this device sees them, newest first. */
  expenses: TransactionRow[]
}

export interface FundsFigures {
  funds: FundView[]
  /** Reserved on each asset account that holds a fund. */
  byAccount: Map<string, Minor>
  /** The sum of the Reserved of every fund of the wallet. */
  reserved: Minor
}

/**
 * Funds sorted by target date (no date last), then name (spec 12.3).
 */
export const sortFunds = <T extends { target_date: string | null; name: string }>(funds: readonly T[]): T[] =>
  [...funds].sort((a, b) => {
    const da = a.target_date ?? '9999-99-99'
    const db = b.target_date ?? '9999-99-99'
    return da === db ? a.name.localeCompare(b.name) : da < db ? -1 : 1
  })

/**
 * The linked expenses of the wallet as this device sees them: server rows (edited or deleted by a pending item) plus live pending
 * creates, through the SAME projection every other figure uses (BLOCKED and CONFLICT never count, a synced row counts once).
 * An edit overlays the row it was based on, so an overlay that lost the link (a base saved before the field existed) falls back to
 * the link the server row had.
 */
export function linkedExpenses(linked: readonly TransactionRow[], items: readonly OutboxItem[], walletId: string): TransactionRow[] {
  const serverLink = new Map(linked.map((t) => [t.id, t.reserved_fund_id ?? null]))
  // No "confirmed" ids on purpose: a pending item the server already has but this baseline does not list yet must still count; one the baseline lists is never counted twice.
  return (localSpend(linked, [], items, walletId) as TransactionRow[])
    .map((t) => (t.reserved_fund_id ? t : { ...t, reserved_fund_id: serverLink.get(t.id) ?? null }))
    .filter((t) => t.type === 'expense' && !!t.reserved_fund_id)
}

export function buildFunds(b: FundsBaseline, items: readonly OutboxItem[], walletId: string): FundsFigures {
  const expenses = linkedExpenses(b.linked, items, walletId)
  const balances = fundBalances(b.funds, b.entries, expenses)
  const views = sortFunds(b.funds).map((fund): FundView => {
    const bal = balances.get(fund.id)!
    const own = expenses.filter((t) => t.reserved_fund_id === fund.id)
    return {
      fund,
      reserved: bal.reserved,
      overspent: bal.overspent,
      spent: own.reduce((n, t) => n + t.amount_minor, 0),
      progress: fundProgress(bal.reserved, fund.target_amount_minor),
      entries: b.entries.filter((e) => e.fund_id === fund.id).sort((x, y) => (x.entry_date === y.entry_date ? y.created_at.localeCompare(x.created_at) : x.entry_date < y.entry_date ? 1 : -1)),
      expenses: own.sort((x, y) => (x.date === y.date ? 0 : x.date < y.date ? 1 : -1)),
    }
  })
  return { funds: views, byAccount: reservedByAccount(b.funds, balances), reserved: walletReserved(balances) }
}

// ---------------------------------------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------------------------------------
export type LinkKind = 'none' | 'wishlist' | 'event'

export interface FundInput {
  name: string
  accountId: string
  target: string
  targetDate: string
  note: string
  linkKind: LinkKind
  linkId: string
}

export interface NewFund {
  account_id: string
  name: string
  target_amount_minor: Minor | null
  target_date: string | null
  note: string | null
  wishlist_item_id: string | null
  event_id: string | null
}

export const blankFund = (accountId = ''): FundInput => ({ name: '', accountId, target: '', targetDate: '', note: '', linkKind: 'none', linkId: '' })

export const fundToInput = (f: ReservedFund): FundInput => ({
  name: f.name,
  accountId: f.account_id,
  target: f.target_amount_minor === null ? '' : formatMinor(f.target_amount_minor),
  targetDate: f.target_date ?? '',
  note: f.note ?? '',
  linkKind: f.wishlist_item_id ? 'wishlist' : f.event_id ? 'event' : 'none',
  linkId: f.wishlist_item_id ?? f.event_id ?? '',
})

/** Mirrors the DB CHECKs; the server validates everything again. */
export function parseFund(i: FundInput): { ok: true; value: NewFund } | { ok: false; error: string } {
  const name = i.name.trim()
  if (!name) return { ok: false, error: 'Enter a name for the fund.' }
  if (name.length > FUND_NAME_MAX) return { ok: false, error: `The name must be ${FUND_NAME_MAX} characters or fewer.` }
  if (!i.accountId) return { ok: false, error: 'Choose the account the money is held on.' }
  let target: Minor | null = null
  if (i.target.trim()) {
    try {
      target = assertMinor(parseMinor(i.target.trim()))
    } catch {
      return { ok: false, error: 'Enter a valid target amount, e.g. 25000 or 1499.50, or leave it empty.' }
    }
    if (target <= 0) return { ok: false, error: 'The target amount must be greater than zero.' }
  }
  if (i.targetDate && !isCalendarDate(i.targetDate)) return { ok: false, error: 'Choose a valid target date, or leave it empty.' }
  const note = i.note.trim() || null
  if (note && note.length > NOTE_MAX) return { ok: false, error: `The note must be ${NOTE_MAX} characters or fewer.` }
  if (i.linkKind !== 'none' && !i.linkId) return { ok: false, error: i.linkKind === 'wishlist' ? 'Choose the wishlist item, or link to nothing.' : 'Choose the event, or link to nothing.' }
  return {
    ok: true,
    value: {
      account_id: i.accountId,
      name,
      target_amount_minor: target,
      target_date: i.targetDate || null,
      note,
      wishlist_item_id: i.linkKind === 'wishlist' ? i.linkId : null,
      event_id: i.linkKind === 'event' ? i.linkId : null,
    },
  }
}

/** Reserve / release entry form. `cap` is the most the form allows (UI rule; the server never checks balances). */
export interface EntryInput {
  amount: string
  date: string
  note: string
}
export interface NewEntry {
  kind: EntryKind
  amount_minor: Minor
  entry_date: string
  note: string | null
}

export const capMessage = (kind: EntryKind | 'spend', cap: Minor): string => {
  const peso = formatPeso(Math.max(0, cap))
  if (cap <= 0) return kind === 'reserve' ? 'This account has no free money to reserve.' : kind === 'release' ? 'This fund has nothing reserved to release.' : 'This fund has nothing reserved to spend.'
  return kind === 'reserve' ? `You can reserve at most ${peso}: the free money on this account.` : kind === 'release' ? `You can release at most ${peso}: what is reserved in this fund.` : `You can spend at most ${peso}: what is reserved in this fund.`
}

export function parseEntry(kind: EntryKind, i: EntryInput, cap: Minor): { ok: true; value: NewEntry } | { ok: false; error: string } {
  let amount: Minor
  try {
    amount = assertMinor(parseMinor(i.amount.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid amount, e.g. 500 or 250.50.' }
  }
  if (amount <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (amount > cap) return { ok: false, error: capMessage(kind, cap) }
  if (!isCalendarDate(i.date)) return { ok: false, error: 'Choose the date.' }
  const note = i.note.trim() || null
  if (note && note.length > NOTE_MAX) return { ok: false, error: `The note must be ${NOTE_MAX} characters or fewer.` }
  return { ok: true, value: { kind, amount_minor: amount, entry_date: i.date, note } }
}

/** The account's free money for the reserve cap: balance (pending items included) minus Reserved on the account. */
export const freeOf = (balance: Minor, reservedOnAccount: Minor): Minor => balance - reservedOnAccount

// ---------------------------------------------------------------------------------------------------------
// Prefill from a wishlist item or an event
// ---------------------------------------------------------------------------------------------------------
/** The name, and the target from the item's target amount or the event's budget (both stay editable). */
export const linkPrefill = (kind: LinkKind, ref: { name: string; target: Minor } | undefined): Pick<FundInput, 'name' | 'target'> | null =>
  kind === 'none' || !ref ? null : { name: ref.name.slice(0, FUND_NAME_MAX), target: formatMinor(ref.target) }

// ---------------------------------------------------------------------------------------------------------
// Spend from fund: the existing add-transaction flow, prefilled, with the link
// ---------------------------------------------------------------------------------------------------------
/** What the add-transaction form is opened with by "Spend from fund" (like ConfirmPrefill / WishlistPrefill). */
export interface FundPrefill {
  reservedFundId: string
  fundName: string
  /** The most the form allows: the fund's Reserved at the time it was opened (UI rule). */
  capMinor: Minor
  type: 'expense'
  accountId: string
  destinationAccountId: ''
  categoryId: ''
  amount: string
  date: string
  note: string
}

export const isFundPrefill = (p: unknown): p is FundPrefill => !!p && typeof p === 'object' && 'reservedFundId' in p && !('wishlistItemId' in p)

export function fundSpendPrefill(fund: Pick<ReservedFund, 'id' | 'name' | 'account_id'>, reserved: Minor, today: string): FundPrefill {
  return { reservedFundId: fund.id, fundName: fund.name, capMinor: reserved, type: 'expense', accountId: fund.account_id, destinationAccountId: '', categoryId: '', amount: reserved > 0 ? formatMinor(reserved) : '', date: today, note: fund.name }
}

/** The transaction a spend records: the parsed form plus the link (set at creation only). */
export const withFundLink = (t: NewTransaction, fundId: string): NewTransaction => ({ ...t, reserved_fund_id: fundId })

/** UX mirror of the server rule: an expense from the fund's account, no more than Reserved. */
export function fundSpendError(p: Pick<FundPrefill, 'accountId' | 'capMinor' | 'fundName'>, t: Pick<NewTransaction, 'type' | 'account_id' | 'amount_minor'>): string | null {
  if (t.type !== 'expense' || t.account_id !== p.accountId) return `Spending from "${p.fundName}" records an expense from the fund's account.`
  return t.amount_minor > p.capMinor ? capMessage('spend', p.capMinor) : null
}

export const fundPrefillNote = (p: Pick<FundPrefill, 'fundName'>) => `Spending from the fund "${p.fundName}". It counts as spending like any other expense and lowers what is reserved.`

// ---------------------------------------------------------------------------------------------------------
// Marks and permissions
// ---------------------------------------------------------------------------------------------------------
/**
 * Label for a linked expense in the list. `names` = fund names of the wallet (undefined for a snapshot saved before this feature,
 * which can only say "Fund"). A link whose fund is gone is "From a deleted fund". null = not linked.
 */
export function fundMarker(t: { reserved_fund_id?: string | null }, names: Readonly<Record<string, string>> | undefined): string | null {
  if (!t.reserved_fund_id) return null
  if (names === undefined) return 'Fund'
  const name = names[t.reserved_fund_id]
  return name === undefined ? FORMER_FUND : `Fund · ${name}`
}

/** The type and account of a fund-linked expense are locked (the form disables them; the server refuses the edit). */
export const isFundLocked = (t: { reserved_fund_id?: string | null } | null | undefined): boolean => !!t?.reserved_fund_id

/** Only the creator (while still a member) or the wallet owner deletes a fund (UX only; RLS enforces it). */
export const canDeleteFund = (f: Pick<ReservedFund, 'created_by'>, userId: string, isOwner: boolean): boolean => isOwner || (f.created_by !== null && f.created_by === userId)

/** Archived wallets accept fund writes but nothing can be spent from them. */
export const canSpendFrom = (walletArchived: boolean, reserved: Minor): boolean => !walletArchived && reserved > 0

export const accountInUseMessage = (funds: readonly Pick<ReservedFund, 'name'>[]): string => {
  const names = funds.slice(0, 3).map((f) => `"${f.name}"`)
  const list = names.join(', ') + (funds.length > 3 ? ` and ${funds.length - 3} more` : '')
  return `This account holds the reserved ${funds.length === 1 ? 'fund' : 'funds'} ${list}. Move ${funds.length === 1 ? 'it' : 'them'} to another account or delete ${funds.length === 1 ? 'it' : 'them'} first.`
}

/** "Wishlist · Laptop" / "Event · Trip", or null. A missing target (deleted meanwhile) reads as nothing. */
export function linkLabel(f: Pick<ReservedFund, 'wishlist_item_id' | 'event_id'>, items: ReadonlyMap<string, string>, events: ReadonlyMap<string, string>): string | null {
  if (f.wishlist_item_id) return items.has(f.wishlist_item_id) ? `Wishlist · ${items.get(f.wishlist_item_id)}` : null
  if (f.event_id) return events.has(f.event_id) ? `Event · ${events.get(f.event_id)}` : null
  return null
}
