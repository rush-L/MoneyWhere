import {
  CARD_MIN_PCT_MAX_BPS, CARD_MIN_PCT_MIN_BPS, CARD_RATE_MAX_BPS, CARD_RATE_MIN_BPS, CARD_TRACK_FROM_MIN, CardMathError, cardStatements, classifyInterest,
  interestKey, statementOnOrBefore, STATEMENT_LIST_CAP, type CardTerms, type InterestCharge, type InterestLists, type Statement,
} from '../../domain/finance/cardStatement'
import { formatBp, formatMinor, formatPeso, isCalendarDate, parseMinor, parsePercentBp, shortDay, sub, type Minor } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { pendingEffect } from '../offline/outbox/projection'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'

/** Card terms as stored (spec 7.2), snake_case like the DB. */
export interface CardTermsRow {
  account_id: string
  statement_day: number
  track_from: string
  rate_bps: number | null
  min_pct_bps: number | null
  min_amount_minor: Minor | null
}
export const CARD_TERMS_COLUMNS = 'account_id, statement_day, track_from, rate_bps, min_pct_bps, min_amount_minor'

/** A "Not charged" mark. */
export interface InterestSkip {
  account_id: string
  statement_date: string
}

/** What a statement needs from a card's transactions. `version` lets the outbox projection tell a stale edit apart. */
export type CardTx = Pick<TransactionRow, 'id' | 'type' | 'amount_minor' | 'account_id' | 'destination_account_id' | 'wallet_transfer_leg' | 'date' | 'version' | 'interest_statement_date'>
export const CARD_TX_COLUMNS = 'id, type, amount_minor, account_id, destination_account_id, wallet_transfer_leg, date, version, interest_statement_date'

/** Saved with the recurring snapshot (per user and wallet). ABSENT in a snapshot saved before this feature: unknown, never "no terms". */
export interface CardSnapshot {
  terms: CardTermsRow[]
  skips: InterestSkip[]
  /** Every transaction of the cards that have terms (source or destination). */
  txs: CardTx[]
}

/** What the statement view needs from an account. */
export interface CardAccount {
  id: string
  name: string
  type: string
  openingBalanceMinor: Minor
  dueDay?: number | null
}

export const toDomainTerms = (t: CardTermsRow): CardTerms => ({
  statementDay: t.statement_day,
  trackFrom: t.track_from,
  rateBps: t.rate_bps,
  minPctBps: t.min_pct_bps,
  minAmount: t.min_amount_minor === null ? null : Number(t.min_amount_minor),
})

/** Messages are the same wherever they are shown. */
export const TERMS_NEED_CONNECTION = 'Changing card terms and marking interest as not charged need an internet connection. Confirming interest still works offline.'
export const CANT_COMPUTE = "Can't compute"

// ---------------------------------------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------------------------------------
export interface TermsFormInput {
  statementDay: string
  trackFrom: string
  rate: string
  minPct: string
  minAmount: string
}
export const emptyTermsForm = (): TermsFormInput => ({ statementDay: '', trackFrom: '', rate: '', minPct: '', minAmount: '' })
export const termsFormValues = (t: CardTermsRow): TermsFormInput => ({
  statementDay: String(t.statement_day),
  trackFrom: t.track_from,
  rate: t.rate_bps === null ? '' : formatBp(t.rate_bps),
  minPct: t.min_pct_bps === null ? '' : formatBp(t.min_pct_bps),
  minAmount: t.min_amount_minor === null ? '' : formatMinor(Number(t.min_amount_minor)),
})

/** The Track from a new statement day starts with: the latest statement date on or before today. */
export const defaultTrackFrom = (statementDay: string, today: string): string => {
  const d = Number(statementDay)
  return /^\d{1,2}$/.test(statementDay.trim()) && d >= 1 && d <= 31 ? statementOnOrBefore(d, today) : ''
}

export type TermsParse = { ok: true; value: Omit<CardTermsRow, 'account_id'> } | { ok: false; error: string }

export function parseTermsForm(f: TermsFormInput, today: string): TermsParse {
  const dayText = f.statementDay.trim()
  const day = Number(dayText)
  if (!/^\d{1,2}$/.test(dayText) || day < 1 || day > 31) return { ok: false, error: 'Statement day must be a day of the month, 1 to 31.' }
  const from = f.trackFrom.trim() || statementOnOrBefore(day, today)
  if (!isCalendarDate(from) || from < CARD_TRACK_FROM_MIN) return { ok: false, error: 'Track from must be a date from 2000 onwards.' }
  let rate: number | null = null
  if (f.rate.trim()) {
    rate = parsePercentBp(f.rate)
    if (rate === null || rate < CARD_RATE_MIN_BPS || rate > CARD_RATE_MAX_BPS) return { ok: false, error: 'Interest rate must be a monthly percentage from 0.01 to 10, with up to two decimals.' }
  }
  let pct: number | null = null
  if (f.minPct.trim()) {
    pct = parsePercentBp(f.minPct)
    if (pct === null || pct < CARD_MIN_PCT_MIN_BPS || pct > CARD_MIN_PCT_MAX_BPS) return { ok: false, error: 'Minimum payment percentage must be from 0.01 to 100, with up to two decimals.' }
  }
  let min: Minor | null = null
  if (f.minAmount.trim()) {
    try {
      min = parseMinor(f.minAmount)
    } catch {
      return { ok: false, error: 'Minimum amount must be an amount like 500 or 500.00.' }
    }
    if (min < 0) return { ok: false, error: 'Minimum amount cannot be negative.' }
  }
  return { ok: true, value: { statement_day: day, track_from: from, rate_bps: rate, min_pct_bps: pct, min_amount_minor: min } }
}

// ---------------------------------------------------------------------------------------------------------
// Statements on the device: server rows + counted outbox items
// ---------------------------------------------------------------------------------------------------------

/** The card rows as this device sees them: server rows replaced or removed by pending edits/deletes, plus pending creates. */
export function projectCardRows(txs: readonly CardTx[], items: readonly OutboxItem[], walletId: string): CardTx[] {
  const e = pendingEffect(txs as TransactionRow[], items, walletId)
  const gone = new Set(e.superseded.map((r) => r.id))
  return [...txs.filter((t) => !gone.has(t.id)), ...e.added, ...e.overlaid.values()]
}

/** Interest charges that are handled: a server link, an outbox CREATE in any status, or a Not charged mark. */
export function handledInterest(snapshot: Pick<CardSnapshot, 'txs' | 'skips'>, items: readonly Pick<OutboxItem, 'op' | 'payload'>[]): Set<string> {
  const keys = new Set<string>()
  for (const t of snapshot.txs) if (t.interest_statement_date) keys.add(interestKey(t.account_id, t.interest_statement_date))
  for (const s of snapshot.skips) keys.add(interestKey(s.account_id, s.statement_date))
  for (const i of items) {
    const p = i.payload
    if ((i.op ?? 'CREATE') === 'CREATE' && p?.interest_statement_date) keys.add(interestKey(p.account_id, p.interest_statement_date))
  }
  return keys
}

export type CardView =
  | { ok: true; account: CardAccount; terms: CardTermsRow; statements: Statement[]; latest: Statement | null; interest: InterestLists; handled: Set<string>; skipped: Set<string> }
  | { ok: false; account: CardAccount; terms: CardTermsRow; error: string }

/** Every card with terms, its statements (oldest first) and interest charges. A card whose figures leave the safe range shows Can't compute. */
export function cardViews(snapshot: CardSnapshot, accounts: readonly CardAccount[], items: readonly OutboxItem[], walletId: string, today: string): CardView[] {
  const mine = items.filter((i) => i.wallet_id === walletId)
  const rows = projectCardRows(snapshot.txs, mine, walletId)
  const handled = handledInterest(snapshot, mine)
  const skipped = new Set(snapshot.skips.map((s) => interestKey(s.account_id, s.statement_date)))
  const out: CardView[] = []
  for (const terms of snapshot.terms) {
    const account = accounts.find((a) => a.id === terms.account_id)
    if (!account || account.type !== 'credit_card' || !account.dueDay) continue
    try {
      const statements = cardStatements({ id: account.id, openingBalanceMinor: account.openingBalanceMinor, dueDay: account.dueDay }, toDomainTerms(terms), rows, today)
      out.push({ ok: true, account, terms, statements, latest: statements.at(-1) ?? null, interest: classifyInterest(account.id, statements, handled, today), handled, skipped })
    } catch (e) {
      if (!(e instanceof CardMathError)) throw e
      out.push({ ok: false, account, terms, error: CANT_COMPUTE })
    }
  }
  return out
}

/**
 * What is left of each card's latest statement's minimum payment (spec 13.1 report 20, Card minimum payments): minimum - paid toward it, never below zero. A card whose
 * statements can't be computed, without statements or without a minimum is left out: it has no known minimum.
 */
export function cardMinimumsLeft(views: readonly CardView[]): Map<string, Minor> {
  const out = new Map<string, Minor>()
  for (const v of views) {
    if (!v.ok || v.latest === null || v.latest.minimum === null) continue
    out.set(v.account.id, Math.max(0, sub(v.latest.minimum, v.latest.paid)))
  }
  return out
}

/** The most recent statements first, at most STATEMENT_LIST_CAP. */
export const recentStatements = (s: readonly Statement[]): Statement[] => s.slice(-STATEMENT_LIST_CAP).reverse()

// ---------------------------------------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------------------------------------
const STATUS: Record<Statement['status'], string> = { nothing: 'Nothing to pay', paid_in_full: 'Paid in full', minimum_paid: 'Minimum paid', open: '', not_paid: 'Not paid in full' }

/** "Paid in full", "Minimum paid · ₱X left", "₱X left to pay in full", "Not paid in full · ₱X left". */
export function statusText(s: Statement): string {
  if (s.status === 'open') return `${formatPeso(s.left)} left to pay in full`
  if (s.status === 'minimum_paid' || s.status === 'not_paid') return `${STATUS[s.status]} · ${formatPeso(s.left)} left`
  return STATUS[s.status]
}
/** "Statement 15 Nov · ₱12,345.67 · Minimum ₱500.00 · Due 5 Dec". */
export const statementLine = (s: Statement): string =>
  [`Statement ${shortDay(s.statementDate)}`, formatPeso(s.balance), ...(s.minimum === null ? [] : [`Minimum ${formatPeso(s.minimum)}`]), `Due ${shortDay(s.dueDate)}`].join(' · ')

/** The interest line under a statement, or null. */
export function interestText(s: Statement, handled: ReadonlySet<string>, skipped: ReadonlySet<string>, accountId: string, today: string): string | null {
  if (s.interest === null || s.balance === 0) return null
  const key = interestKey(accountId, s.statementDate)
  if (!s.closed) return s.interest > 0 ? `If not paid in full by ${shortDay(s.dueDate)}, interest of about ${formatPeso(s.interest)} will be charged on ${shortDay(s.chargeDate)}.` : null
  if (s.left === 0 || s.interest === 0) return 'No interest.'
  if (skipped.has(key)) return 'Interest marked as not charged.'
  if (handled.has(key)) return 'Interest recorded.'
  return `Interest of about ${formatPeso(s.interest)} ${s.chargeDate <= today ? 'is due since' : 'will be charged on'} ${shortDay(s.chargeDate)}.`
}

/** "Visa: interest · 15 Nov statement". */
export const interestTitle = (cardName: string, statementDate: string) => `${cardName}: interest · ${shortDay(statementDate)} statement`

/** The transaction-list marker of a linked interest expense. */
export const interestMarker = (t: { interest_statement_date?: string | null }): string | null => (t.interest_statement_date ? `Interest · ${shortDay(t.interest_statement_date)} statement` : null)

/** The expense's type and account are locked (spec 7.2). */
export const isInterestLocked = (t: { interest_statement_date?: string | null } | null | undefined): boolean => !!t?.interest_statement_date

// ---------------------------------------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------------------------------------
/** What Confirm opens the add-expense form with. */
export interface InterestPrefill {
  interestAccountId: string
  statementDate: string
  cardName: string
  date: string
  type: 'expense'
  accountId: string
  destinationAccountId: ''
  categoryId: ''
  amount: string
  note: string
}
export const isInterestPrefill = (p: unknown): p is InterestPrefill => !!p && typeof p === 'object' && 'interestAccountId' in p

export const interestPrefill = (c: InterestCharge, cardName: string): InterestPrefill => ({
  interestAccountId: c.accountId,
  statementDate: c.statementDate,
  cardName,
  date: c.date,
  type: 'expense',
  accountId: c.accountId,
  destinationAccountId: '',
  categoryId: '',
  amount: formatMinor(c.amount),
  note: `Interest · ${cardName} · ${shortDay(c.statementDate)} statement`,
})

export const withInterestLink = (t: NewTransaction, p: Pick<InterestPrefill, 'statementDate'>): NewTransaction => ({ ...t, interest_statement_date: p.statementDate })

/** The form keeps the card and the type fixed; this guards the save anyway. */
export const interestLinkError = (p: Pick<InterestPrefill, 'interestAccountId' | 'cardName'>, t: Pick<NewTransaction, 'type' | 'account_id'>): string | null =>
  t.type !== 'expense' || t.account_id !== p.interestAccountId ? `Interest for ${p.cardName} is recorded as an expense on that card.` : null

export const interestPrefillNote = (p: Pick<InterestPrefill, 'cardName' | 'statementDate'>) =>
  `Confirming interest for the ${shortDay(p.statementDate)} statement of ${p.cardName}. Change the amount to match your bank's statement; pick a category.`

// ---------------------------------------------------------------------------------------------------------
// Statement day in the account form (spec 7.2, Statement day in the account form)
// ---------------------------------------------------------------------------------------------------------
export type StatementDayPlan =
  | { ok: true; action: 'none' }
  | { ok: true; action: 'insert' | 'update'; value: Omit<CardTermsRow, 'account_id'> }
  | { ok: false; error: string }

export const STATEMENT_DAY_REMOVE = 'Turn off card terms to remove the statement day.'

/**
 * What saving the account form does to the card terms. A Credit Card only: blank with no terms does nothing; a day with no
 * terms creates terms with only that day and the default Track from; a changed day changes it and resets Track from; the
 * same day changes nothing; blank while terms exist is refused. A statement day needs a due day.
 */
export function planStatementDay(text: string, type: string, dueDay: number | null, terms: CardTermsRow | undefined, today: string): StatementDayPlan {
  if (type !== 'credit_card') return { ok: true, action: 'none' }
  const t = text.trim()
  if (!t) return terms ? { ok: false, error: STATEMENT_DAY_REMOVE } : { ok: true, action: 'none' }
  const day = Number(t)
  if (!/^\d{1,2}$/.test(t) || day < 1 || day > 31) return { ok: false, error: 'Statement day must be a day of the month, 1 to 31.' }
  if (dueDay === null) return { ok: false, error: 'A statement day needs a due day. Set the due day too.' }
  if (terms?.statement_day === day) return { ok: true, action: 'none' }
  const trackFrom = statementOnOrBefore(day, today)
  return terms
    ? { ok: true, action: 'update', value: { statement_day: day, track_from: trackFrom, rate_bps: terms.rate_bps, min_pct_bps: terms.min_pct_bps, min_amount_minor: terms.min_amount_minor } }
    : { ok: true, action: 'insert', value: { statement_day: day, track_from: trackFrom, rate_bps: null, min_pct_bps: null, min_amount_minor: null } }
}
