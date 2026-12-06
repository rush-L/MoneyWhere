import {
  add,
  assertMinor,
  calculateBudgetStatus,
  parseMinor,
  spendingByTopCategory,
  sub,
  type BudgetLine,
  type CategoryRef,
  type Minor,
} from '../../domain/finance'

/** Events (spec 12.2): a budget for a set period of one wallet. Dates are YYYY-MM-DD strings, both ends included. */

export interface EventCategoryLimit {
  categoryId: string
  limitMinor: Minor
}

/** Repeat (spec 12.2): every year, or every N months (1 to 12). */
export type EventRepeat = { kind: 'yearly' } | { kind: 'months'; months: number }

export interface WalletEvent {
  id: string
  walletId: string
  name: string
  startDate: string
  endDate: string
  limitMinor: Minor
  categoryLimits: EventCategoryLimit[]
  /** Chosen accounts; empty = every account. */
  coverAccountIds: string[]
  /** Chosen top-level expense categories (subcategories roll up); empty = every category. */
  coverCategoryIds: string[]
  repeat: EventRepeat | null
  /** The event this one was created from ("Create next"), or null. */
  previousEventId: string | null
}

/** One adjustment of one event: an expense ADDED to it, or EXCLUDED from it. No creator is kept. */
export interface EventAdjustment {
  eventId: string
  transactionId: string
  kind: 'added' | 'excluded'
}
export interface EventAdjustmentRow {
  event_id: string
  transaction_id: string
  kind: string
}
export const ADJUSTMENT_COLUMNS = 'event_id, transaction_id, kind'
export const adjustmentFromRow = (r: EventAdjustmentRow): EventAdjustment => ({ eventId: r.event_id, transactionId: r.transaction_id, kind: r.kind === 'added' ? 'added' : 'excluded' })

export interface EventRow {
  id: string
  wallet_id: string
  name: string
  start_date: string
  end_date: string
  limit_minor: number
  repeat_kind?: string | null
  repeat_months?: number | null
  previous_event_id?: string | null
}
export interface EventLimitRow {
  event_id: string
  wallet_id: string
  category_id: string
  limit_minor: number
}

export const EVENT_COLUMNS = 'id, wallet_id, name, start_date, end_date, limit_minor, repeat_kind, repeat_months, previous_event_id'
export const EVENT_LIMIT_COLUMNS = 'event_id, wallet_id, category_id, limit_minor'
export interface EventCoverRow {
  event_id: string
  account_id?: string
  category_id?: string
}

export function repeatFromRow(kind: string | null | undefined, months: number | null | undefined): EventRepeat | null {
  if (kind === 'yearly') return { kind: 'yearly' }
  if (kind === 'months' && typeof months === 'number' && months >= 1 && months <= 12) return { kind: 'months', months }
  return null
}

export function eventFromRow(r: EventRow, limits: readonly EventLimitRow[], coverAccounts: readonly EventCoverRow[] = [], coverCategories: readonly EventCoverRow[] = []): WalletEvent {
  return {
    id: r.id,
    walletId: r.wallet_id,
    name: r.name,
    startDate: r.start_date,
    endDate: r.end_date,
    limitMinor: r.limit_minor,
    categoryLimits: limits
      .filter((l) => l.event_id === r.id)
      .map((l) => ({ categoryId: l.category_id, limitMinor: l.limit_minor }))
      .sort((a, b) => a.categoryId.localeCompare(b.categoryId)),
    coverAccountIds: coverAccounts.filter((c) => c.event_id === r.id && c.account_id).map((c) => c.account_id!).sort(),
    coverCategoryIds: coverCategories.filter((c) => c.event_id === r.id && c.category_id).map((c) => c.category_id!).sort(),
    repeat: repeatFromRow(r.repeat_kind, r.repeat_months),
    previousEventId: r.previous_event_id ?? null,
  }
}

/** "Repeats every year" / "Repeats every 3 months" (spec 12.2); null without a repeat. */
export function repeatLabel(r: EventRepeat | null): string | null {
  if (!r) return null
  if (r.kind === 'yearly') return 'Repeats every year'
  return r.months === 1 ? 'Repeats every month' : `Repeats every ${r.months} months`
}

/** What the event covers, in words: "All accounts and categories", or the chosen names ("Accounts: Cash · all categories"). */
export function coverText(e: Pick<WalletEvent, 'coverAccountIds' | 'coverCategoryIds'>, accounts: readonly { id: string; name: string }[], categories: readonly { id: string; name: string }[]): string {
  if (e.coverAccountIds.length === 0 && e.coverCategoryIds.length === 0) return 'All accounts and categories'
  const names = (ids: readonly string[], all: readonly { id: string; name: string }[], fallback: string) => ids.map((id) => all.find((x) => x.id === id)?.name ?? fallback).sort((a, b) => a.localeCompare(b)).join(', ')
  const a = e.coverAccountIds.length ? `Accounts: ${names(e.coverAccountIds, accounts, 'Account')}` : 'All accounts'
  const c = e.coverCategoryIds.length ? `Categories: ${names(e.coverCategoryIds, categories, 'Category')}` : 'all categories'
  return `${a} · ${c}`
}

// ---------------------------------------------------------------------------------------------------------
// Dates (calendar days as strings; Date.UTC is used only to count days, never to convert a time zone)
// ---------------------------------------------------------------------------------------------------------

/** The device's local calendar date, "YYYY-MM-DD" (the same local-date rule as the current month elsewhere). */
export function localDate(now = new Date()): string {
  return `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** A real calendar date in YYYY-MM-DD form ("2026-02-30" is not). */
export function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
}

const DAY = 86_400_000
const dayNumber = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / DAY

/** Whole days from `a` to `b` (b - a). */
export const daysBetween = (a: string, b: string): number => dayNumber(b) - dayNumber(a)

export function addDays(date: string, n: number): string {
  return new Date((dayNumber(date) + n) * DAY).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------------------

export type EventStatus = 'upcoming' | 'active' | 'ended'

/** From the device's local date, never stored: today < start Upcoming, start <= today <= end Active, today > end Ended. */
export function eventStatus(e: Pick<WalletEvent, 'startDate' | 'endDate'>, now = new Date()): EventStatus {
  const today = localDate(now)
  if (today < e.startDate) return 'upcoming'
  return today <= e.endDate ? 'active' : 'ended'
}

export const STATUS_LABEL: Record<EventStatus, string> = { upcoming: 'Upcoming', active: 'Active', ended: 'Ended' }

/** Whole days after today until the end date; 0 on the last day. Only meaningful while Active. */
export const daysLeft = (e: Pick<WalletEvent, 'endDate'>, now = new Date()): number => Math.max(0, daysBetween(localDate(now), e.endDate))

/** "N days left", "1 day left" or "Last day" (spec 12.2). */
export function daysLeftLabel(e: Pick<WalletEvent, 'endDate'>, now = new Date()): string {
  const n = daysLeft(e, now)
  return n === 0 ? 'Last day' : `${n} ${n === 1 ? 'day' : 'days'} left`
}

/** End now is offered for an Active event only (an Upcoming one is edited or deleted; an Ended one is already over). */
export const canEndNow = (e: Pick<WalletEvent, 'startDate' | 'endDate'>, now = new Date()): boolean => eventStatus(e, now) === 'active'

/** Inclusive window test on a transaction date. */
export const inWindow = (date: string, e: Pick<WalletEvent, 'startDate' | 'endDate'>): boolean => date >= e.startDate && date <= e.endDate

/** Active, Upcoming and Ended groups, each newest first (latest start date first, then id). */
export function groupEvents(events: readonly WalletEvent[], now = new Date()): Record<EventStatus, WalletEvent[]> {
  const out: Record<EventStatus, WalletEvent[]> = { active: [], upcoming: [], ended: [] }
  for (const e of events) out[eventStatus(e, now)].push(e)
  for (const list of Object.values(out)) list.sort((a, b) => (a.startDate === b.startDate ? a.id.localeCompare(b.id) : a.startDate < b.startDate ? 1 : -1))
  return out
}

/** The first event of the list that shares a day with start..end, ignoring `exceptId` (the event being edited). For form feedback only; the server decides. */
export function findOverlap(events: readonly WalletEvent[], start: string, end: string, exceptId?: string): WalletEvent | undefined {
  return [...events].sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : 0)).find((e) => e.id !== exceptId && e.startDate <= end && e.endDate >= start)
}

// ---------------------------------------------------------------------------------------------------------
// Progress and summary. Only the window filter and the summary breakdowns are new; the limit maths is the Budgets one.
// ---------------------------------------------------------------------------------------------------------

/** What an event needs from a transaction row. `paid_by_user_id` is null for a transfer and for an anonymized payer. */
export interface EventTx {
  id: string
  type: 'income' | 'expense' | 'transfer'
  amount_minor: Minor
  category_id: string | null
  date: string
  paid_by_user_id?: string | null
  /** Needed for an account cover. Rows saved before the cover existed lack it. */
  account_id?: string | null
}

const sumOf = (xs: readonly Minor[]): Minor => xs.reduce<Minor>((a, b) => add(a, b), 0)

/** The top-level category of a category id (itself when it has no parent); null when the id is unknown (a deleted or unloaded category). */
export function topCategoryOf(categoryId: string | null, categories: readonly CategoryRef[]): string | null {
  if (!categoryId) return null
  const c = categories.find((x) => x.id === categoryId)
  return c ? (c.parentId ?? c.id) : null
}

/** Whether an expense is inside the event's cover: its account and its top-level category (a subcategory through its parent). Empty = all. */
export function isCovered(e: Pick<WalletEvent, 'coverAccountIds' | 'coverCategoryIds'>, t: Pick<EventTx, 'account_id' | 'category_id'>, categories: readonly CategoryRef[]): boolean {
  if (e.coverAccountIds.length > 0 && !(t.account_id && e.coverAccountIds.includes(t.account_id))) return false
  if (e.coverCategoryIds.length > 0) {
    const top = topCategoryOf(t.category_id, categories)
    if (!top || !e.coverCategoryIds.includes(top)) return false
  }
  return true
}

/** Transaction id -> the id of the ONE event it counts toward. An expense missing from the map counts toward no event. */
export type EventLinks = ReadonlyMap<string, string>

/**
 * Linking (spec 12.2), computed, never stored. An EXPENSE counts toward an event when it was ADDED to it (any date, account or
 * category), or it is added to no event, dated in the event's days, covered, and not EXCLUDED from it. So it counts toward at most
 * one event. Income and transfers never count (an adjustment on one is kept but ignored here). Events are tried oldest first, so
 * even events that overlap (the server never allows it) cannot count one expense twice.
 */
export function linkExpenses(events: readonly WalletEvent[], adjustments: readonly EventAdjustment[], txs: readonly EventTx[], categories: readonly CategoryRef[]): EventLinks {
  const byId = new Map(events.map((e) => [e.id, e]))
  const added = new Map<string, string>()
  const excluded = new Set<string>()
  for (const a of adjustments) {
    if (!byId.has(a.eventId)) continue
    if (a.kind === 'added') added.set(a.transactionId, a.eventId)
    else excluded.add(`${a.eventId}|${a.transactionId}`)
  }
  const ordered = [...events].sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id.localeCompare(b.id)))
  const out = new Map<string, string>()
  for (const t of txs) {
    if (t.type !== 'expense') continue
    const to = added.get(t.id)
    if (to) {
      out.set(t.id, to)
      continue
    }
    for (const e of ordered) {
      if (inWindow(t.date, e) && isCovered(e, t, categories) && !excluded.has(`${e.id}|${t.id}`)) {
        out.set(t.id, e.id)
        break
      }
    }
  }
  return out
}

/** For each expense that counts toward an event: that event's name and whether the expense was ADDED to it ("Event: Trip" / "Event: Trip (added)"). */
export function eventTags(events: readonly WalletEvent[], adjustments: readonly EventAdjustment[], txs: readonly EventTx[], categories: readonly CategoryRef[]): Map<string, { name: string; added: boolean }> {
  const links = linkExpenses(events, adjustments, txs, categories)
  const name = new Map(events.map((e) => [e.id, e.name]))
  const added = new Set(adjustments.filter((a) => a.kind === 'added').map((a) => `${a.eventId}|${a.transactionId}`))
  const out = new Map<string, { name: string; added: boolean }>()
  for (const [txId, eventId] of links) out.set(txId, { name: name.get(eventId) ?? '', added: added.has(`${eventId}|${txId}`) })
  return out
}

/**
 * The expenses that count toward the event. `links` is the wallet-wide result of linkExpenses; without it the event is linked on its
 * own (its dates and cover, no adjustments), which is what an event with none reads as.
 */
export const eventExpenses = <T extends EventTx>(txs: readonly T[], e: WalletEvent, links?: EventLinks, categories: readonly CategoryRef[] = []): T[] => {
  const l = links ?? linkExpenses([e], [], txs, categories)
  return txs.filter((t) => t.type === 'expense' && l.get(t.id) === e.id)
}

export interface EventProgress {
  /** Spent vs the event budget, with the Budgets thresholds (spec 12). */
  total: ReturnType<typeof calculateBudgetStatus>
  /** One line per category limit (status of that category's spend against its limit), most used first. */
  limits: BudgetLine[]
  /** Spent per top-level category (subcategories rolled up), including categories without a limit. */
  spentByCategory: Map<string, Minor>
  /** Sum of the category limits is above the event budget: the note is shown, nothing is refused. */
  limitsExceedTotal: boolean
}

export const OVER_TOTAL_NOTE = 'Category limits add up to more than the event budget'

/** Event progress from the wallet's transaction rows (any dates and types: the window and type filters are applied here). */
export function eventProgress(e: WalletEvent, txs: readonly EventTx[], categories: readonly CategoryRef[], links?: EventLinks): EventProgress {
  const counted = eventExpenses(txs, e, links, categories)
  const spent = sumOf(counted.map((t) => t.amount_minor))
  const spentByCategory = spendingByTopCategory(counted, categories, () => true)
  const limits = e.categoryLimits
    .map((l): BudgetLine => ({ categoryId: l.categoryId, amount: l.limitMinor, carryIn: 0, ...calculateBudgetStatus(l.limitMinor, spentByCategory.get(l.categoryId) ?? 0) }))
    .sort((a, b) => {
      if (a.percentUsed !== b.percentUsed) return (b.percentUsed ?? Infinity) - (a.percentUsed ?? Infinity)
      return a.categoryId.localeCompare(b.categoryId)
    })
  return {
    total: calculateBudgetStatus(e.limitMinor, spent),
    limits,
    spentByCategory,
    limitsExceedTotal: sumOf(e.categoryLimits.map((l) => l.limitMinor)) > e.limitMinor,
  }
}

export interface EventSummary {
  progress: EventProgress
  /** Spent per top-level category, highest first; categories without spending are left out unless they have a limit. */
  byCategory: { categoryId: string; spent: Minor; line: BudgetLine | null }[]
  /** Expenses whose category is unknown (deleted or not loaded): counted in the total, shown on their own line. */
  uncategorized: Minor
  /** Spent per payer, highest first. A null payerId is an anonymized (former) member. */
  byPayer: { payerId: string | null; spent: Minor }[]
  /** Each day of the period up to today (the whole period once Ended), oldest first. Empty while Upcoming. */
  byDay: { date: string; spent: Minor }[]
  /** Spent divided by the number of days shown. Display only: truncated to a whole minor unit here, never used in a calculation. null when no day is shown. */
  dailyAverage: Minor | null
  /** The five largest expenses, ties broken by the earlier date, then id. */
  top: EventTx[]
  /** Income received in the period, apart from spending; it never offsets it. */
  income: Minor
}

export function eventSummary(e: WalletEvent, txs: readonly EventTx[], categories: readonly CategoryRef[], now = new Date(), links?: EventLinks): EventSummary {
  const progress = eventProgress(e, txs, categories, links)
  const expenses = eventExpenses(txs, e, links, categories)
  const lineOf = new Map(progress.limits.map((l) => [l.categoryId, l]))
  const ids = new Set([...progress.spentByCategory.keys(), ...lineOf.keys()])
  const byCategory = [...ids]
    .map((categoryId) => ({ categoryId, spent: progress.spentByCategory.get(categoryId) ?? 0, line: lineOf.get(categoryId) ?? null }))
    .filter((c) => c.spent > 0 || c.line)
    .sort((a, b) => b.spent - a.spent || a.categoryId.localeCompare(b.categoryId))
  const uncategorized = sub(progress.total.spent, sumOf([...progress.spentByCategory.values()]))

  const payers = new Map<string | null, Minor>()
  for (const t of expenses) payers.set(t.paid_by_user_id ?? null, add(payers.get(t.paid_by_user_id ?? null) ?? 0, t.amount_minor))
  const byPayer = [...payers].map(([payerId, spent]) => ({ payerId, spent })).sort((a, b) => b.spent - a.spent || String(a.payerId).localeCompare(String(b.payerId)))

  const today = localDate(now)
  const lastShown = today < e.endDate ? today : e.endDate
  const perDay = new Map<string, Minor>()
  for (const t of expenses) if (inWindow(t.date, e)) perDay.set(t.date, add(perDay.get(t.date) ?? 0, t.amount_minor)) // an expense added from outside the days has no day here
  const byDay: { date: string; spent: Minor }[] = []
  for (let d = e.startDate; d <= lastShown; d = addDays(d, 1)) byDay.push({ date: d, spent: perDay.get(d) ?? 0 })
  const shownSpent = sumOf(byDay.map((d) => d.spent))

  const top = [...expenses].sort((a, b) => b.amount_minor - a.amount_minor || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.id.localeCompare(b.id)).slice(0, 5)
  const income = sumOf(txs.filter((t) => t.type === 'income' && inWindow(t.date, e)).map((t) => t.amount_minor))

  return { progress, byCategory, uncategorized, byPayer, byDay, dailyAverage: byDay.length ? Math.floor(shownSpent / byDay.length) : null, top, income }
}

// ---------------------------------------------------------------------------------------------------------
// Form input
// ---------------------------------------------------------------------------------------------------------

export const EVENT_NAME_MAX = 60

export interface EventInput {
  name: string
  startDate: string
  endDate: string
  limit: string
  /** Category limits as typed; a row with no category and no amount is ignored. */
  categoryLimits: { categoryId: string; amount: string }[]
  /** Chosen accounts / top-level categories; empty (or absent) = all. */
  coverAccountIds?: string[]
  coverCategoryIds?: string[]
  repeat?: EventRepeat | null
}

export interface ParsedEvent {
  name: string
  start_date: string
  end_date: string
  limit_minor: Minor
  category_limits: { category_id: string; limit_minor: Minor }[]
  cover_accounts: string[]
  cover_categories: string[]
  repeat: EventRepeat | null
}

/** An amount greater than zero in minor units, or an error message. Same parser and overflow guard as budgets. */
export function parseEventAmount(raw: string, label = 'Budget'): Minor | string {
  let n: Minor
  try {
    n = assertMinor(parseMinor(raw.trim()))
  } catch {
    return 'Enter a valid amount, e.g. 8000 or 250.50.'
  }
  return n > 0 ? n : `${label} must be greater than zero.`
}

/** Mirrors the database checks. `topLevelIds` are the wallet's top-level expense categories (the server is the real guard). */
export function parseEvent(i: EventInput, topLevelIds: readonly string[]): { ok: true; value: ParsedEvent } | { ok: false; error: string } {
  const name = i.name.trim()
  if (name.length < 1 || name.length > EVENT_NAME_MAX) return { ok: false, error: `Name must be 1 to ${EVENT_NAME_MAX} characters.` }
  if (!isIsoDate(i.startDate)) return { ok: false, error: 'Choose the start date.' }
  if (!isIsoDate(i.endDate)) return { ok: false, error: 'Choose the end date.' }
  if (i.endDate < i.startDate) return { ok: false, error: 'The end date cannot be before the start date.' }
  const limit_minor = parseEventAmount(i.limit, 'Event budget')
  if (typeof limit_minor === 'string') return { ok: false, error: limit_minor }
  const coverCategories = [...new Set(i.coverCategoryIds ?? [])]
  const coverAccounts = [...new Set(i.coverAccountIds ?? [])]
  if (coverCategories.some((id) => !topLevelIds.includes(id))) return { ok: false, error: 'Choose only expense categories for the cover.' }
  const repeat = i.repeat ?? null
  if (repeat && repeat.kind === 'months' && !(Number.isInteger(repeat.months) && repeat.months >= 1 && repeat.months <= 12)) return { ok: false, error: 'Repeat every 1 to 12 months.' }
  const category_limits: ParsedEvent['category_limits'] = []
  for (const row of i.categoryLimits) {
    if (!row.categoryId && !row.amount.trim()) continue
    if (!topLevelIds.includes(row.categoryId)) return { ok: false, error: 'Choose a category for each category limit.' }
    if (coverCategories.length > 0 && !coverCategories.includes(row.categoryId)) return { ok: false, error: 'A category limit must be on a category this event covers.' }
    if (category_limits.some((l) => l.category_id === row.categoryId)) return { ok: false, error: 'A category can have only one limit.' }
    const amount = parseEventAmount(row.amount, 'Category limit')
    if (typeof amount === 'string') return { ok: false, error: amount }
    category_limits.push({ category_id: row.categoryId, limit_minor: amount })
  }
  return { ok: true, value: { name, start_date: i.startDate, end_date: i.endDate, limit_minor, category_limits, cover_accounts: coverAccounts, cover_categories: coverCategories, repeat } }
}

/** The event budget as a budget line, so the shared status words, percentage and meter can draw it (no carry-over for events). */
export const totalLine = (p: EventProgress): BudgetLine => ({ categoryId: 'event', amount: p.total.budget, carryIn: 0, ...p.total })
