import { accountBalance } from './balance'
import { add, assertMinor, sub, type Minor } from './money'
import { addDays, dayInMonthOf, DUE_LIST_CAP, monthEndDate, UPCOMING_DAYS } from './recurring'
import { transferDirection, type Transaction } from './transaction'

/**
 * Card statements, minimum payment and interest (spec 7.2). Pure. Every amount is integer minor units; rates are integer
 * basis points (1% = 100). The only rounding is mulBpsHalfUp(): an exact big-integer product divided by 10,000, half up.
 * Kept apart from any loan math on purpose (loans are not in this slice).
 */

/** Monthly interest rate bounds, in basis points: 0.01% to 10.00%. */
export const CARD_RATE_MIN_BPS = 1
export const CARD_RATE_MAX_BPS = 1000
/** Minimum-payment percentage bounds: 0.01% to 100.00%. */
export const CARD_MIN_PCT_MIN_BPS = 1
export const CARD_MIN_PCT_MAX_BPS = 10000
/** Track from may not be earlier than this (keeps the statement walk short; the database has the same CHECK). */
export const CARD_TRACK_FROM_MIN = '2000-01-01'
/** At most this many statements are shown per card (the most recent). Interest charges use every statement since Track from. */
export const STATEMENT_LIST_CAP = 12

/** What the statement math needs from a card's terms (spec 7.2). */
export interface CardTerms {
  /** 1 to 31; 29 to 31 fall on the month's last day. */
  statementDay: number
  /** The first statement date counted is the first statement date on or after this. */
  trackFrom: string
  /** Monthly rate in basis points, or null (no interest). */
  rateBps: number | null
  /** Minimum-payment percentage in basis points, or null. */
  minPctBps: number | null
  /** Minimum-payment amount, or null. */
  minAmount: Minor | null
}

/** Thrown when an input or a result leaves the safe-integer range: shown as "Can't compute", never as a clamped figure. */
export class CardMathError extends RangeError {}

/** amount × bps ÷ 10,000, rounded half up to a whole minor unit (amount >= 0). Exact: the product is a big integer. */
export function mulBpsHalfUp(amount: Minor, bps: number): Minor {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new CardMathError(`Not a valid amount: ${amount}`)
  if (!Number.isSafeInteger(bps) || bps < 0) throw new CardMathError(`Not a valid rate: ${bps}`)
  const r = (BigInt(amount) * BigInt(bps) + 5000n) / 10000n
  if (r > BigInt(Number.MAX_SAFE_INTEGER)) throw new CardMathError('Result is out of range')
  return Number(r)
}

/** The statement date in the month of `anchor`. */
const inMonth = (anchor: string, day: number) => dayInMonthOf(anchor, day)
/** The first day of the month after `date`'s month. */
const nextMonthStart = (date: string) => addDays(monthEndDate(date), 1)
/** The first day of the month before `date`'s month. */
const prevMonthStart = (date: string) => `${addDays(`${date.slice(0, 7)}-01`, -1).slice(0, 7)}-01`

/** The first statement date on or after `date`. */
export function statementOnOrAfter(day: number, date: string): string {
  const here = inMonth(date, day)
  return here >= date ? here : inMonth(nextMonthStart(date), day)
}

/** The latest statement date on or before `date` (the default for Track from). */
export function statementOnOrBefore(day: number, date: string): string {
  const here = inMonth(date, day)
  return here <= date ? here : inMonth(prevMonthStart(date), day)
}

/** The statement date one month after `statementDate`. */
export const nextStatementDate = (day: number, statementDate: string): string => inMonth(nextMonthStart(statementDate), day)
/** The statement date one month before `statementDate`. */
export const previousStatementDate = (day: number, statementDate: string): string => inMonth(prevMonthStart(statementDate), day)

/** The first date after `statementDate` that falls on the due day (29 to 31: the month's last day). */
export function statementDueDate(statementDate: string, dueDay: number): string {
  const here = inMonth(statementDate, dueDay)
  return here > statementDate ? here : inMonth(nextMonthStart(statementDate), dueDay)
}

/** Every statement date from Track from (moved to the first statement date on or after it) up to `today`, oldest first. */
export function statementDates(terms: Pick<CardTerms, 'statementDay' | 'trackFrom'>, today: string): string[] {
  const out: string[] = []
  const start = terms.trackFrom < CARD_TRACK_FROM_MIN ? CARD_TRACK_FROM_MIN : terms.trackFrom
  for (let d = statementOnOrAfter(terms.statementDay, start); d <= today && out.length < 1200; d = nextStatementDate(terms.statementDay, d)) out.push(d)
  return out
}

/** Minimum payment (spec 7.2): null without a percentage and an amount; otherwise max(balance × %, amount), never above the balance. */
export function minimumPayment(balance: Minor, terms: Pick<CardTerms, 'minPctBps' | 'minAmount'>): Minor | null {
  if (terms.minPctBps === null && terms.minAmount === null) return null
  if (balance <= 0) return 0
  const pct = terms.minPctBps === null ? 0 : mulBpsHalfUp(balance, terms.minPctBps)
  return Math.min(balance, Math.max(pct, terms.minAmount ?? 0))
}

export type StatementStatus = 'nothing' | 'paid_in_full' | 'minimum_paid' | 'open' | 'not_paid'

export interface Statement {
  statementDate: string
  /** The day after the previous statement date. */
  periodStart: string
  dueDate: string
  nextStatementDate: string
  /** What the card owed at the end of the statement date; 0 when it was paid off or in credit. */
  balance: Minor
  /** Transfers in and incomes on the card after the statement date through the due date. */
  paid: Minor
  /** balance - paid, never below 0. */
  left: Minor
  minimum: Minor | null
  status: StatementStatus
  /** left × rate (half up) when the card has a rate; the estimate before the due date, the charge after it. null without a rate. */
  interest: Minor | null
  /** When the interest charge is dated and falls due: the next statement date, or the day after the due date when that is later. */
  chargeDate: string
  /** The due date has passed (today is after it): paid, left and interest are final. */
  closed: boolean
}

type Row = Pick<Transaction, 'type' | 'amount_minor' | 'account_id' | 'date' | 'wallet_transfer_leg'> & { destination_account_id?: string | null }

/** Money into the card dated in (from, to]: transfers in and incomes. Expenses never count. */
function creditsBetween(cardId: string, rows: readonly Row[], from: string, to: string): Minor {
  let sum: Minor = 0
  for (const t of rows) {
    if (t.date <= from || t.date > to) continue
    if ((transferDirection(t, cardId) === 'in') || (t.type === 'income' && t.account_id === cardId)) sum = add(sum, t.amount_minor)
  }
  return sum
}

/**
 * One statement of one card (spec 7.2). `rows` are the card's transactions (server + counted pending), any order.
 * Throws CardMathError when a figure cannot be computed exactly.
 */
export function computeStatement(card: { id: string; openingBalanceMinor: Minor; dueDay: number }, terms: CardTerms, rows: readonly Row[], statementDate: string, today: string): Statement {
  const upTo = rows.filter((t) => t.date <= statementDate) as Transaction[]
  let signed: Minor
  try {
    signed = accountBalance(card.id, assertMinor(card.openingBalanceMinor), upTo)
  } catch (e) {
    throw new CardMathError(e instanceof Error ? e.message : 'Balance out of range')
  }
  const balance = signed < 0 ? -signed : 0
  const dueDate = statementDueDate(statementDate, card.dueDay)
  const next = nextStatementDate(terms.statementDay, statementDate)
  const dayAfterDue = addDays(dueDate, 1)
  let paid: Minor
  try {
    paid = creditsBetween(card.id, rows, statementDate, dueDate)
  } catch (e) {
    throw new CardMathError(e instanceof Error ? e.message : 'Payments out of range')
  }
  const left = paid >= balance ? 0 : sub(balance, paid)
  const minimum = minimumPayment(balance, terms)
  const closed = today > dueDate
  const status: StatementStatus =
    balance === 0 ? 'nothing' : left === 0 ? 'paid_in_full' : minimum !== null && paid >= minimum ? 'minimum_paid' : closed ? 'not_paid' : 'open'
  return {
    statementDate,
    periodStart: addDays(previousStatementDate(terms.statementDay, statementDate), 1),
    dueDate,
    nextStatementDate: next,
    balance,
    paid,
    left,
    minimum,
    status,
    interest: terms.rateBps === null ? null : mulBpsHalfUp(left, terms.rateBps),
    chargeDate: dayAfterDue > next ? dayAfterDue : next,
    closed,
  }
}

/** Every statement since Track from, oldest first. */
export const cardStatements = (card: { id: string; openingBalanceMinor: Minor; dueDay: number }, terms: CardTerms, rows: readonly Row[], today: string): Statement[] =>
  statementDates(terms, today).map((d) => computeStatement(card, terms, rows, d, today))

/** The key of one interest charge: the card and its statement date. */
export const interestKey = (accountId: string, statementDate: string) => `${accountId}|${statementDate}`

export interface InterestCharge {
  accountId: string
  statementDate: string
  /** The charge's date (Statement.chargeDate). */
  date: string
  amount: Minor
  overdue: boolean
}

export interface InterestLists {
  due: InterestCharge[]
  upcoming: InterestCharge[]
  /** Due charges older than the per-card cap: counted, never dropped. */
  earlierTotal: number
}

/**
 * Due and upcoming interest charges of one card (spec 7.2). A charge exists for a statement whose due date has passed with
 * something left and a non-zero interest. `handled` holds interestKey()s with a linked expense (server or outbox, any status)
 * or a Not charged mark. Due = date <= today; upcoming = today < date <= today + 7. At most DUE_LIST_CAP due charges listed.
 */
export function classifyInterest(accountId: string, statements: readonly Statement[], handled: ReadonlySet<string>, today: string): InterestLists {
  const horizon = addDays(today, UPCOMING_DAYS)
  const charges = statements
    .filter((s) => s.closed && s.left > 0 && s.interest !== null && s.interest > 0 && s.chargeDate <= horizon && !handled.has(interestKey(accountId, s.statementDate)))
    .map((s): InterestCharge => ({ accountId, statementDate: s.statementDate, date: s.chargeDate, amount: s.interest!, overdue: s.chargeDate < today }))
  const due = charges.filter((c) => c.date <= today)
  const hidden = Math.max(0, due.length - DUE_LIST_CAP)
  return { due: due.slice(hidden), upcoming: charges.filter((c) => c.date > today), earlierTotal: hidden }
}
