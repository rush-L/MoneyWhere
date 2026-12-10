/**
 * Wishlist (spec 9.4): pure rules. No React, no Supabase. Everything is computed on the device from server rows plus the
 * outbox, like the other offline features, so a queued transfer or purchase counts at once.
 */
import { addDays, assertMinor, formatMinor, isCalendarDate, parseMinor, type Minor } from '../../domain/finance'
import type { Account } from '../accounts/account'
import { isCreditType } from '../accounts/account'
import type { Category } from '../categories/category'
import type { OutboxItem } from '../offline/outbox/outbox'
import { pendingEffect, type LocalTransaction } from '../offline/outbox/projection'
import type { InterestPrefill } from '../cards/cards'
import type { InstallmentPrefill } from '../installments/installments'
import type { ConfirmPrefill } from '../recurring/recurring'
import type { FundPrefill, FundsBaseline, ReservedFund } from '../reserved/reserved'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'

export type Decision = 'waiting' | 'planned' | 'cancelled'
export type ItemStatus = 'still_want' | 'waiting' | 'planned' | 'bought' | 'cancelled'

/** An item as stored (snake_case like the DB). Amounts are integer minor units. */
export interface WishlistItem {
  id: string
  wallet_id: string | null // null = private to its creator
  created_by: string | null // null once the creator deleted their account (Former member)
  name: string
  target_minor: Minor
  funding_account_id: string | null
  category_id: string | null
  target_date: string | null
  wait_until: string | null
  note: string | null
  /** One web address (http or https), spec 9.4 Link. Absent in a snapshot saved before links existed. */
  link?: string | null
  decision: Decision
  created_at: string
}

export const ITEM_COLUMNS = 'id, wallet_id, created_by, name, target_minor, funding_account_id, category_id, target_date, wait_until, note, link, decision, created_at'

/** A price someone saw for an item (spec 9.4 Price history). Never changes the target, Funded or the status. */
export interface PriceCheck {
  id: string
  item_id: string
  created_by: string | null // null once the person deleted their account
  price_minor: Minor
  seen_on: string
  note: string | null
  created_at: string
}
export const PRICE_COLUMNS = 'id, item_id, created_by, price_minor, seen_on, note, created_at'

/** The signed-in user's own private declaration (spec 9.4 Money-time conversion). Never shown to anyone else. */
export interface IncomeDeclaration {
  net_monthly_income_minor: Minor | null
  work_hours_per_week: number | null
}
export const DEFAULT_WORK_HOURS = 40
export const MAX_WORK_HOURS = 80

/** Everything the Wishlist tab needs for one wallet. */
export interface WishlistWalletData {
  wallet: Wallet
  accounts: Account[]
  categories: Category[]
  /** Pending outbox ids the server already had when this was saved (they are counted by the baseline). */
  confirmed: string[]
  /** Current members: user id -> label (self is "You"). Absent when the member list could not be loaded. */
  labels: [string, string][] | null
  /** The wallet's reserved funds (spec 12.3), for "Reserved ₱X" and Mark bought. Absent in a snapshot saved before they existed, or when they could not be loaded: nothing is shown then. */
  funds?: FundsBaseline
}

/** Per-user snapshot, saved when the tab last loaded and removed on sign-out like every snapshot. */
export interface WishlistSnapshot {
  items: WishlistItem[]
  /** Every server transaction the user can see that carries a wishlist link. */
  linked: TransactionRow[]
  wallets: WishlistWalletData[]
  declaration: IncomeDeclaration | null
  /** Price entries of every visible item. Absent in a snapshot saved before price history existed: no prices are shown then. */
  prices?: PriceCheck[]
}

export const wishlistKey = (userId: string) => `${userId}:wishlist`

export const NEEDS_CONNECTION = 'Adding, changing and deleting wishlist items needs an internet connection. Adding funds, withdrawing and marking bought still work offline.'
export const ALREADY_BOUGHT = 'This item was already bought.'
export const FORMER_ITEM = 'From a deleted wishlist item'
export const HINT_COVERS = "Your wallet's Total Balance covers this"
export const HINT_NOTE = 'Other plans and bills may need this money too.'
export const PRIVATE_LABEL = 'Private'

// ---------------------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------------------
export const STATUS_LABEL: Record<ItemStatus, string> = { still_want: 'Still want it?', waiting: 'Waiting', planned: 'Planned', bought: 'Bought', cancelled: 'Cancelled' }

/** Bought wins over the decision. Waiting ends on the wait-until date itself ("today or earlier" asks again). `today` is the device's local date. */
export function itemStatus(item: Pick<WishlistItem, 'decision' | 'wait_until'>, bought: boolean, today: string): ItemStatus {
  if (bought) return 'bought'
  if (item.decision === 'planned') return 'planned'
  if (item.decision === 'cancelled') return 'cancelled'
  return item.wait_until !== null && item.wait_until > today ? 'waiting' : 'still_want'
}

// ---------------------------------------------------------------------------------------------------------
// Linked transactions: server rows + outbox
// ---------------------------------------------------------------------------------------------------------
export interface LinkedView {
  /** What counts for Funded: server rows (edited or deleted by a pending item) plus live pending creates. BLOCKED/CONFLICT creates never count. */
  counted: LocalTransaction[]
  /** What the item view lists and what decides "bought": the same, plus rejected (BLOCKED/CONFLICT) creates so they stay visible. */
  listed: LocalTransaction[]
}

/**
 * The linked transactions of every item, as this device sees them. Built on pendingEffect, the single place that decides
 * what each outbox item does to the server rows, so Funded, Bought and the Total Balance hint agree with the transaction
 * list. Only rows that carry a wishlist link are kept.
 */
export function linkedView(server: readonly TransactionRow[], items: readonly OutboxItem[]): LinkedView {
  const e = pendingEffect(server, items)
  const rows = server.filter((t) => !e.deleted.has(t.id)).map((t): LocalTransaction => e.overlaid.get(t.id) ?? t)
  const has = (t: LocalTransaction) => !!t.wishlist_item_id
  return { counted: [...rows, ...e.added].filter(has), listed: [...rows, ...e.listed].filter(has) }
}

/** Items that have a purchase: a linked expense on the server or in this device's outbox, in any status. */
export const boughtIds = (view: LinkedView): Set<string> => new Set(view.listed.filter((t) => t.type === 'expense').map((t) => t.wishlist_item_id as string))

export interface ItemFigures {
  funded: Minor
  left: Minor
  /** Whole percent, never above 100 on display; computed with integers. */
  percent: number
  /** funded >= target: shown as Funded. */
  complete: boolean
}

/**
 * Funded = linked transfers into the funding account minus those out of it, never below zero. Only the item's own
 * funding account counts, so a linked transfer edited to other accounts stops counting. Left = target - funded, zero once reached.
 */
export function itemFigures(item: Pick<WishlistItem, 'id' | 'target_minor' | 'funding_account_id'>, counted: readonly Pick<TransactionRow, 'type' | 'amount_minor' | 'account_id' | 'destination_account_id' | 'wishlist_item_id'>[]): ItemFigures {
  let funded = 0
  const f = item.funding_account_id
  if (f) {
    for (const t of counted) {
      if (t.wishlist_item_id !== item.id || t.type !== 'transfer') continue
      if (t.destination_account_id === f) funded = assertMinor(funded + t.amount_minor)
      else if (t.account_id === f) funded = assertMinor(funded - t.amount_minor)
    }
  }
  funded = Math.max(0, funded)
  const percent = item.target_minor > 0 ? Number((BigInt(funded) * 100n) / BigInt(item.target_minor)) : 0
  return { funded, left: Math.max(0, item.target_minor - funded), percent, complete: funded >= item.target_minor }
}

// ---------------------------------------------------------------------------------------------------------
// Work time (spec 9.4 Money-time conversion). BigInt throughout: no float ever touches money.
// ---------------------------------------------------------------------------------------------------------
export type WorkTime =
  | { kind: 'none' } // no declaration
  | { kind: 'under_hour' }
  | { kind: 'hours'; hours: string }
  | { kind: 'weeks'; weeks: string; hours: string }

const group = (n: bigint) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
/** Round-half-up integer division of non-negative numbers. */
const roundDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d)

/**
 * Hourly rate = monthly income x 12 / 52 / weekly hours, so the hours an amount takes = amount x 52 x weekly hours / (income x 12),
 * computed exactly as one fraction. Under one hour shows "less than 1 work hour"; otherwise whole hours (nearest); from one full
 * work week also weeks to one decimal. A missing income is no declaration; missing hours default to 40.
 */
export function workTime(amountMinor: Minor, d: IncomeDeclaration | null): WorkTime {
  const income = d?.net_monthly_income_minor
  if (!income || income <= 0) return { kind: 'none' }
  const week = BigInt(d.work_hours_per_week && d.work_hours_per_week > 0 ? d.work_hours_per_week : DEFAULT_WORK_HOURS)
  const num = BigInt(amountMinor) * 52n * week // hours = num / den
  const den = BigInt(income) * 12n
  if (num < den) return { kind: 'under_hour' }
  const hours = group(roundDiv(num, den))
  if (num >= den * week) {
    const tenths = roundDiv(10n * num, den * week)
    return { kind: 'weeks', weeks: `${tenths / 10n}.${tenths % 10n}`, hours }
  }
  return { kind: 'hours', hours }
}

export function workTimeText(w: WorkTime): string | null {
  switch (w.kind) {
    case 'none': return null
    case 'under_hour': return 'less than 1 work hour'
    case 'hours': return `≈ ${w.hours} work ${w.hours === '1' ? 'hour' : 'hours'}`
    case 'weeks': return `≈ ${w.weeks} work weeks (${w.hours} h)`
  }
}

// ---------------------------------------------------------------------------------------------------------
// Advisory hint
// ---------------------------------------------------------------------------------------------------------
/** The wallet's Total Balance (including pending items) covers what is left. Only for an item with a wallet and something left. Never blocks anything. */
export const coversLeft = (item: Pick<WishlistItem, 'wallet_id'>, left: Minor, totalBalance: Minor | null): boolean =>
  item.wallet_id !== null && left > 0 && totalBalance !== null && totalBalance >= left

// ---------------------------------------------------------------------------------------------------------
// Actions and permissions (UX only; RLS and the triggers enforce)
// ---------------------------------------------------------------------------------------------------------
export interface Capabilities {
  /** Add funds: waiting or planned, with a wallet and a funding account, wallet active. */
  fund: boolean
  /** Withdraw: also for cancelled and bought items. */
  withdraw: boolean
  /** Mark bought: waiting or planned, wallet active (a cancelled item is reopened first). Without a wallet the person assigns one first. */
  buy: boolean
  /** Needs a wallet first. */
  needsWallet: boolean
}

export function capabilities(item: Pick<WishlistItem, 'wallet_id' | 'funding_account_id'>, status: ItemStatus, walletArchived: boolean): Capabilities {
  const open = item.wallet_id !== null && !walletArchived
  const live = status !== 'cancelled' && status !== 'bought'
  return {
    fund: open && live && item.funding_account_id !== null,
    withdraw: open && item.funding_account_id !== null,
    buy: !walletArchived && live,
    needsWallet: item.wallet_id === null && live,
  }
}

/** Creator (while still a member: an item you can see) or the wallet owner. A private item is its creator's alone. */
export function canManageItem(item: Pick<WishlistItem, 'wallet_id' | 'created_by'>, userId: string, isOwner: boolean): boolean {
  if (item.wallet_id === null) return item.created_by === userId
  return isOwner || (item.created_by !== null && item.created_by === userId)
}

/** A cancelled item is reopened before it can be bought (spec 9.4); "Spend from fund" then spends as a plain expense instead of a purchase. */
export const isWishlistItemOpen = (i: Pick<WishlistItem, 'decision'>): boolean => i.decision !== 'cancelled'

/** Wallet and funding account stay fixed once the item has linked transactions (server and outbox, any status). */
export const hasLinked = (itemId: string, view: LinkedView) => view.listed.some((t) => t.wishlist_item_id === itemId)

/** Asset account choices for an item's funding account. */
export const fundingChoices = (accounts: readonly Account[]) => accounts.filter((a) => !isCreditType(a.type))

// ---------------------------------------------------------------------------------------------------------
// Add / edit form
// ---------------------------------------------------------------------------------------------------------
export type WaitChoice = 'keep' | 'none' | '1' | '7' | '30' | 'custom'
export const WAIT_LABEL: Record<Exclude<WaitChoice, 'keep'>, string> = { none: 'No wait', '1': '1 day', '7': '7 days', '30': '30 days', custom: 'Pick a date' }

export interface ItemInput {
  name: string
  target: string
  walletId: string // '' = private
  fundingAccountId: string
  categoryId: string
  targetDate: string
  note: string
  link: string
  wait: WaitChoice
  waitDate: string
}

export interface NewItem {
  wallet_id: string | null
  name: string
  target_minor: Minor
  funding_account_id: string | null
  category_id: string | null
  target_date: string | null
  note: string | null
  link: string | null
  /** Absent when an edit keeps the waiting period as it is. */
  decision?: Decision
  wait_until?: string | null
}

export const blankItem = (): ItemInput => ({ name: '', target: '', walletId: '', fundingAccountId: '', categoryId: '', targetDate: '', note: '', link: '', wait: 'none', waitDate: '' })

export const itemToInput = (i: WishlistItem): ItemInput => ({
  name: i.name, target: formatMinor(i.target_minor), walletId: i.wallet_id ?? '', fundingAccountId: i.funding_account_id ?? '', categoryId: i.category_id ?? '',
  targetDate: i.target_date ?? '', note: i.note ?? '', link: i.link ?? '', wait: 'keep', waitDate: i.wait_until ?? '',
})

/** Mirrors the DB CHECKs. A funding account or category needs a wallet; the server validates everything again. `today` is the device's local date. */
export function parseItem(i: ItemInput, today: string): { ok: true; value: NewItem } | { ok: false; error: string } {
  const name = i.name.trim()
  if (!name) return { ok: false, error: 'Enter a name for the item.' }
  if (name.length > 80) return { ok: false, error: 'The name must be 80 characters or fewer.' }
  let target: Minor
  try {
    target = assertMinor(parseMinor(i.target.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid target amount, e.g. 25000 or 1499.50.' }
  }
  if (target <= 0) return { ok: false, error: 'The target amount must be greater than zero.' }
  if (!i.walletId && (i.fundingAccountId || i.categoryId)) return { ok: false, error: 'Choose a wallet to use a funding account or a category.' }
  if (i.targetDate && !isCalendarDate(i.targetDate)) return { ok: false, error: 'Choose a valid target date, or leave it empty.' }
  const note = i.note.trim() || null
  if (note && note.length > 500) return { ok: false, error: 'The note must be 500 characters or fewer.' }
  const link = parseLink(i.link)
  if (!link.ok) return link
  const value: NewItem = {
    wallet_id: i.walletId || null, name, target_minor: target, funding_account_id: i.fundingAccountId || null, category_id: i.categoryId || null,
    target_date: i.targetDate || null, note, link: link.value,
  }
  if (i.wait === 'none') {
    value.decision = 'planned'
    value.wait_until = null
  } else if (i.wait !== 'keep') {
    const until = i.wait === 'custom' ? i.waitDate : addDays(today, Number(i.wait))
    if (!isCalendarDate(until)) return { ok: false, error: 'Choose the date you want to wait until.' }
    if (until < today) return { ok: false, error: 'The waiting period cannot end in the past.' }
    value.decision = 'waiting'
    value.wait_until = until
  }
  return { ok: true, value }
}

// ---------------------------------------------------------------------------------------------------------
// Funding, withdrawing and buying: the existing add-transaction flow, prefilled, with the link
// ---------------------------------------------------------------------------------------------------------
export type WishlistMode = 'fund' | 'withdraw' | 'buy'

/** What the add-transaction form is opened with (like ConfirmPrefill for a recurring occurrence). */
export interface WishlistPrefill {
  wishlistItemId: string
  itemName: string
  mode: WishlistMode
  fundingAccountId: string
  date: string
  type: 'transfer' | 'expense'
  accountId: string
  destinationAccountId: string
  categoryId: string
  amount: string
  note: string
  /** The item's linked reserved fund (spec 12.3), on Mark bought only: an expense from the fund's account carries the fund link too. */
  reservedFundId?: string
  fundAccountId?: string
  fundName?: string
  /** Set only by "Spend from fund": the most the form allows (the fund's Reserved). Absent on a plain Mark bought, which is never capped. */
  capMinor?: Minor
}

/** What a page that opens the transaction form from elsewhere may carry. */
export type QuickPrefill = ConfirmPrefill | WishlistPrefill | InstallmentPrefill | FundPrefill | InterestPrefill
export const isWishlistPrefill = (p: QuickPrefill | null | undefined): p is WishlistPrefill => !!p && 'wishlistItemId' in p
/** Confirming a recurring occurrence (spec 9.3): neither a wishlist nor an installment prefill. */
export const isRecurringPrefill = (p: QuickPrefill | null | undefined): p is ConfirmPrefill => !!p && 'ruleId' in p

export function wishlistPrefill(item: WishlistItem, mode: WishlistMode, f: ItemFigures, today: string): WishlistPrefill {
  const funding = item.funding_account_id ?? ''
  const base = { wishlistItemId: item.id, itemName: item.name, mode, fundingAccountId: funding, date: today }
  if (mode === 'fund') return { ...base, type: 'transfer', accountId: '', destinationAccountId: funding, categoryId: '', amount: f.left > 0 ? formatMinor(f.left) : '', note: '' }
  if (mode === 'withdraw') return { ...base, type: 'transfer', accountId: funding, destinationAccountId: '', categoryId: '', amount: f.funded > 0 ? formatMinor(f.funded) : '', note: '' }
  return { ...base, type: 'expense', accountId: funding, destinationAccountId: '', categoryId: item.category_id ?? '', amount: formatMinor(item.target_minor), note: item.name }
}

/**
 * "Spend from fund" of a fund linked to this item (spec 12.3): Mark bought, from the fund's account, with Reserved as the suggested
 * amount and the cap. The expense carries both links.
 */
export function wishlistFundPrefill(item: WishlistItem, fund: Pick<ReservedFund, 'id' | 'name' | 'account_id'>, reserved: Minor, today: string): WishlistPrefill {
  const p = wishlistPrefill(item, 'buy', { funded: 0, left: 0, percent: 0, complete: false }, today)
  return { ...p, accountId: fund.account_id, amount: reserved > 0 ? formatMinor(reserved) : p.amount, reservedFundId: fund.id, fundAccountId: fund.account_id, fundName: fund.name, capMinor: reserved }
}

/** Mark bought on an item that has a fund: the expense carries the fund link when it is on the fund's account (no cap). */
export const withItemFund = (p: WishlistPrefill, fund: Pick<ReservedFund, 'id' | 'name' | 'account_id'> | undefined): WishlistPrefill =>
  fund && p.mode === 'buy' ? { ...p, reservedFundId: fund.id, fundAccountId: fund.account_id, fundName: fund.name } : p

/** The transaction a funding or purchase records: the parsed form plus the link (set at creation only). */
export const withWishlistLink = (t: NewTransaction, p: Pick<WishlistPrefill, 'wishlistItemId'>): NewTransaction => ({ ...t, wishlist_item_id: p.wishlistItemId })

/** UX mirror of the server rule: a funding transfer moves money into (fund) or out of (withdraw) the funding account. */
export function linkedTransferError(p: Pick<WishlistPrefill, 'mode' | 'fundingAccountId'>, t: Pick<NewTransaction, 'type' | 'account_id' | 'destination_account_id'>): string | null {
  if (p.mode === 'buy') return t.type === 'expense' ? null : 'Marking an item bought records an expense.'
  if (t.type !== 'transfer') return 'Adding funds or withdrawing records a transfer.'
  if (p.mode === 'fund' && t.destination_account_id !== p.fundingAccountId) return "Add funds moves money into the item's funding account."
  if (p.mode === 'withdraw' && t.account_id !== p.fundingAccountId) return "Withdraw moves money out of the item's funding account."
  return null
}

/** Dialog title and one-line note for the form. */
export const prefillTitle = (p: Pick<WishlistPrefill, 'mode'>) => (p.mode === 'fund' ? 'Add funds' : p.mode === 'withdraw' ? 'Withdraw' : 'Mark bought')
export const prefillNote = (p: Pick<WishlistPrefill, 'mode' | 'itemName'>) =>
  p.mode === 'buy'
    ? `Recording the purchase of "${p.itemName}". It counts as spending like any other expense.`
    : `${p.mode === 'fund' ? 'Funding' : 'Withdrawing from'} "${p.itemName}". This is a transfer between your accounts: it is not income or spending.`

// ---------------------------------------------------------------------------------------------------------
// Transaction list marks
// ---------------------------------------------------------------------------------------------------------
/**
 * Label for a linked transaction in the list. `names` = item names of the wallet (undefined for a snapshot saved before this
 * feature, which can only say "Wishlist"). A link whose item is gone is "From a deleted wishlist item". null = not linked.
 */
export function wishlistMarker(t: { wishlist_item_id?: string | null; type: string }, names: Readonly<Record<string, string>> | undefined): string | null {
  if (!t.wishlist_item_id) return null
  const name = names?.[t.wishlist_item_id]
  if (names === undefined) return t.type === 'transfer' ? 'Wishlist' : 'Wishlist purchase'
  if (name === undefined) return FORMER_ITEM
  return t.type === 'transfer' ? `Wishlist · ${name}` : `Wishlist purchase · ${name}`
}

// ---------------------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------------------
export interface Sections<T> {
  stillWant: T[]
  waiting: T[]
  planned: T[]
  closed: T[]
}

/** Planned, waiting and still-want are sorted by target date (items without one last), then name. Bought and cancelled go to the collapsed section. */
export function sectionItems<T extends { item: Pick<WishlistItem, 'name' | 'target_date'>; status: ItemStatus }>(rows: readonly T[]): Sections<T> {
  const cmp = (a: T, b: T) => {
    const da = a.item.target_date ?? '9999-99-99'
    const db = b.item.target_date ?? '9999-99-99'
    return da === db ? a.item.name.localeCompare(b.item.name) : da < db ? -1 : 1
  }
  const pick = (...s: ItemStatus[]) => rows.filter((r) => s.includes(r.status)).sort(cmp)
  return { stillWant: pick('still_want'), waiting: pick('waiting'), planned: pick('planned'), closed: pick('bought', 'cancelled') }
}

// ---------------------------------------------------------------------------------------------------------
// Ask me later (spec 9.4)
// ---------------------------------------------------------------------------------------------------------
export const ASK_LATER_DAYS = [1, 7, 30] as const
export type AskLaterDays = (typeof ASK_LATER_DAYS)[number]
export const ASK_LATER_LABEL: Record<AskLaterDays, string> = { 1: 'Tomorrow', 7: 'In 7 days', 30: 'In 30 days' }

/** The date "Still want it?" asks again: `days` after the device's local `today`. */
export const askLaterDate = (today: string, days: AskLaterDays): string => addDays(today, days)

// ---------------------------------------------------------------------------------------------------------
// Dashboard card (spec 13)
// ---------------------------------------------------------------------------------------------------------
export const CARD_MAX_ITEMS = 3

export interface CardRow {
  item: WishlistItem
  status: ItemStatus
  figures: ItemFigures
}

export interface WishlistCardData {
  count: number
  totalLeft: Minor
  shown: CardRow[]
  more: number
}

/**
 * The selected wallet's open items (Still want it?, Waiting, Planned) for the Dashboard card: Still want it? first, then target
 * date (none last), then name. Pending outbox items count like on the Wishlist tab. null when there are none.
 */
export function wishlistCard(snapshot: Pick<WishlistSnapshot, 'items' | 'linked'>, outbox: readonly OutboxItem[], walletId: string, today: string): WishlistCardData | null {
  const view = linkedView(snapshot.linked, outbox)
  const bought = boughtIds(view)
  const open = snapshot.items
    .filter((item) => item.wallet_id === walletId)
    .map((item): CardRow => ({ item, status: itemStatus(item, bought.has(item.id), today), figures: itemFigures(item, view.counted) }))
    .filter((r) => r.status === 'still_want' || r.status === 'waiting' || r.status === 'planned')
  if (open.length === 0) return null
  const date = (r: CardRow) => r.item.target_date ?? '9999-99-99'
  open.sort((a, b) => {
    if ((a.status === 'still_want') !== (b.status === 'still_want')) return a.status === 'still_want' ? -1 : 1
    const da = date(a)
    const db = date(b)
    return da === db ? a.item.name.localeCompare(b.item.name) : da < db ? -1 : 1
  })
  let totalLeft = 0
  for (const r of open) totalLeft = assertMinor(totalLeft + r.figures.left)
  return { count: open.length, totalLeft, shown: open.slice(0, CARD_MAX_ITEMS), more: Math.max(0, open.length - CARD_MAX_ITEMS) }
}

// ---------------------------------------------------------------------------------------------------------
// Link (spec 9.4)
// ---------------------------------------------------------------------------------------------------------
export const MAX_LINK_LENGTH = 2000
const LINK_RE = /^https?:\/\/\S+$/i

/** Mirrors the DB CHECK: http(s) only, no whitespace, at most 2,000 characters. Empty clears it. */
export function parseLink(raw: string): { ok: true; value: string | null } | { ok: false; error: string } {
  const v = raw.trim()
  if (!v) return { ok: true, value: null }
  if (v.length > MAX_LINK_LENGTH) return { ok: false, error: 'The link must be 2,000 characters or fewer.' }
  if (!LINK_RE.test(v)) return { ok: false, error: 'Enter a web address starting with https:// (or http://), without spaces.' }
  return { ok: true, value: v }
}

/** What "Open link" shows, and whether it may be rendered as a link at all. null = not a safe http(s) address (never rendered). */
export function linkTarget(link: string | null | undefined): { href: string; host: string } | null {
  if (!link || !LINK_RE.test(link) || link.length > MAX_LINK_LENGTH) return null
  try {
    const u = new URL(link)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return { href: u.href, host: u.host || link }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------
// Price history (spec 9.4)
// ---------------------------------------------------------------------------------------------------------
export const MAX_PRICE_NOTE = 80

export interface PriceInput {
  amount: string
  seenOn: string
  note: string
}
export interface NewPriceCheck {
  item_id: string
  price_minor: Minor
  seen_on: string
  note: string | null
}

export const blankPrice = (today: string): PriceInput => ({ amount: '', seenOn: today, note: '' })

/** Amount > 0, a seen date today or earlier (device's local date), a note of at most 80 characters. */
export function parsePrice(itemId: string, i: PriceInput, today: string): { ok: true; value: NewPriceCheck } | { ok: false; error: string } {
  let price: Minor
  try {
    price = assertMinor(parseMinor(i.amount.trim()))
  } catch {
    return { ok: false, error: 'Enter a valid price, e.g. 25000 or 1499.50.' }
  }
  if (price <= 0) return { ok: false, error: 'The price must be greater than zero.' }
  if (!isCalendarDate(i.seenOn)) return { ok: false, error: 'Choose the date you saw this price.' }
  if (i.seenOn > today) return { ok: false, error: 'The date seen cannot be in the future.' }
  const note = i.note.trim() || null
  if (note && note.length > MAX_PRICE_NOTE) return { ok: false, error: `The note must be ${MAX_PRICE_NOTE} characters or fewer.` }
  return { ok: true, value: { item_id: itemId, price_minor: price, seen_on: i.seenOn, note } }
}

export interface PriceSummary {
  /** Newest seen date first; a tie goes to the last logged. */
  entries: PriceCheck[]
  latest: PriceCheck | null
  /** Only with two or more entries. */
  lowest: Minor | null
}

const byNewest = (a: PriceCheck, b: PriceCheck) =>
  a.seen_on !== b.seen_on ? (a.seen_on < b.seen_on ? 1 : -1) : a.created_at !== b.created_at ? (a.created_at < b.created_at ? 1 : -1) : a.id < b.id ? 1 : -1

export function priceSummary(all: readonly PriceCheck[] | undefined, itemId: string): PriceSummary {
  const entries = (all ?? []).filter((p) => p.item_id === itemId).sort(byNewest)
  const lowest = entries.length >= 2 ? entries.reduce((m, p) => Math.min(m, p.price_minor), entries[0]!.price_minor) : null
  return { entries, latest: entries[0] ?? null, lowest }
}

/** UX mirror of the delete policy: the person who logged it, or whoever may delete the item (creator or wallet owner). */
export const canDeletePrice = (p: Pick<PriceCheck, 'created_by'>, userId: string, canManage: boolean): boolean =>
  canManage || (p.created_by !== null && p.created_by === userId)

/** "Use as target": the edit form with that price as the target amount. */
export const priceAsTarget = (item: WishlistItem, p: Pick<PriceCheck, 'price_minor'>): ItemInput => ({ ...itemToInput(item), target: formatMinor(p.price_minor) })

// ---------------------------------------------------------------------------------------------------------
// Dashboard card actions (spec 9.4): Keep / Drop / Ask me later on Still want it?, Add funds / Mark bought otherwise
// ---------------------------------------------------------------------------------------------------------
export interface CardActions {
  decide: boolean
  fund: boolean
  buy: boolean
}

export function cardActions(item: Pick<WishlistItem, 'wallet_id' | 'funding_account_id'>, status: ItemStatus, walletArchived: boolean): CardActions {
  if (status === 'still_want') return { decide: true, fund: false, buy: false }
  if (status !== 'waiting' && status !== 'planned') return { decide: false, fund: false, buy: false }
  const caps = capabilities(item, status, walletArchived)
  return { decide: false, fund: caps.fund, buy: caps.buy && item.wallet_id !== null }
}
