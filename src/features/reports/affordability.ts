import { add, assertMinor, formatPeso, parseMinor, sub, type Minor } from '../../domain/finance'
import { monthLabel } from '../budgets/budget'
import type { ForecastReport } from './forecast'
import type { AffordBuffer } from './report'

/**
 * Can I afford this? (spec 13.1 report 20): whether an amount fits the selected wallets' money after what the Forecast already knows is coming. Pure and
 * read-only: it records nothing and is advice. Every sum goes through add/sub, so an unsafe integer makes the answer `{ kind: 'error' }`, never a wrong number.
 */

export type AffordVerdict = 'fits' | 'tight' | 'short'

export interface AffordInput {
  amount: Minor
  /** Index into the forecast months (0 = this month). */
  monthIndex: number
  buffer: AffordBuffer
}

/** The money up to the lowest point's month, as the breakdown lists it. Amounts are signed as they add up. */
export interface AffordBreakdown {
  /** Total Balance - Reserved. */
  spendableNow: Minor
  totalBalance: Minor
  reserved: Minor
  /** Card balances to pay (a deduction). */
  cardsToPay: Minor
  income: Minor
  /** Spending without loan interest (the interest is inside the loan payments). */
  spending: Minor
  loanPayments: Minor
  cardPayments: Minor
  reserving: Minor
  /** Free money by the end of the lowest point's month. */
  free: Minor
}

export interface AffordAnswer {
  kind: 'answer'
  verdict: AffordVerdict
  amount: Minor
  monthIndex: number
  /** Free money at the end of each forecast month before the purchase. */
  free: Minor[]
  lowestIndex: number
  lowestMonth: string
  /** Lowest free money from the chosen month on, minus the amount. */
  left: Minor
  /** The safety buffer in minor units (0 for None). */
  buffer: Minor
  bufferChoice: AffordBuffer
  /** The first later forecast month index in which it would fit with the buffer; null = not within the horizon. Only set when it doesn't fit. */
  fitsFrom: number | null
  fitsFromMonth: string | null
  /** The number of forecast months (for "Not within the next N months"). */
  horizonMonths: number
  breakdown: AffordBreakdown
  noHistory: boolean
  omitted: string[]
  historyOnly: string[]
  fundsMissing: string[]
  loadingFunds: boolean
}
export type AffordResult = AffordAnswer | { kind: 'error' }

export const AFFORD_OVERFLOW = "Can't compute this amount."

export function affordability(f: ForecastReport, input: AffordInput): AffordResult {
  try {
    const last = f.months.length - 1
    if (last < 0) return { kind: 'error' }
    const amount = assertMinor(input.amount)
    const monthIndex = Math.min(Math.max(0, Math.trunc(input.monthIndex)), last)
    const spendableNow = sub(f.todayTotalBalance, f.reservedNow)
    const base = sub(spendableNow, f.cardsToPay)
    // Per month deltas (this month: what is still expected).
    const deltas = f.months.map((m, i) => {
      const s = f.scheduled[i]
      const income = i === 0 ? f.remaining.income : m.income
      const spending = sub(i === 0 ? f.remaining.spent : m.spent, s?.interest ?? 0)
      const loanPayments = s?.loanPayments ?? 0
      const cardPayments = s?.cardPayments ?? 0
      const reserving = f.funds[i]?.reserving ?? 0
      return { income, spending, loanPayments, cardPayments, reserving, net: sub(sub(sub(sub(income, spending), loanPayments), cardPayments), reserving) }
    })
    const free: Minor[] = []
    let running = base
    for (const d of deltas) {
      running = add(running, d.net)
      free.push(running)
    }
    let lowestIndex = monthIndex
    for (let i = monthIndex; i <= last; i++) if ((free[i] ?? 0) < (free[lowestIndex] ?? 0)) lowestIndex = i
    const lowest = free[lowestIndex] ?? 0
    const left = sub(lowest, amount)
    const buffer = input.buffer === 'month' ? (f.months[1]?.spent ?? 0) : 0
    assertMinor(buffer)
    const verdict: AffordVerdict = left >= buffer ? 'fits' : left >= 0 ? 'tight' : 'short'
    let fitsFrom: number | null = null
    if (verdict !== 'fits') {
      // min over i >= k of free[i], built from the end, so the first k that works is the earliest.
      const suffixMin: Minor[] = []
      let m = Number.POSITIVE_INFINITY
      for (let i = last; i >= 0; i--) {
        m = Math.min(m, free[i] ?? 0)
        suffixMin[i] = m
      }
      for (let k = monthIndex + 1; k <= last; k++) {
        if (sub(suffixMin[k] ?? 0, amount) >= buffer) {
          fitsFrom = k
          break
        }
      }
    }
    const upTo = deltas.slice(0, lowestIndex + 1)
    const sumOf = (pick: (d: (typeof deltas)[number]) => Minor) => upTo.reduce((t, d) => add(t, pick(d)), 0)
    return {
      kind: 'answer',
      verdict,
      amount,
      monthIndex,
      free,
      lowestIndex,
      lowestMonth: f.months[lowestIndex]?.month ?? '',
      left,
      buffer,
      bufferChoice: input.buffer,
      fitsFrom,
      fitsFromMonth: fitsFrom === null ? null : (f.months[fitsFrom]?.month ?? null),
      horizonMonths: f.months.length,
      breakdown: {
        spendableNow,
        totalBalance: f.todayTotalBalance,
        reserved: f.reservedNow,
        cardsToPay: f.cardsToPay,
        income: sumOf((d) => d.income),
        spending: sumOf((d) => d.spending),
        loanPayments: sumOf((d) => d.loanPayments),
        cardPayments: sumOf((d) => d.cardPayments),
        reserving: sumOf((d) => d.reserving),
        free: lowest,
      },
      noHistory: f.basis.length === 0,
      omitted: f.omitted,
      historyOnly: f.historyOnly,
      fundsMissing: f.fundsMissing,
      loadingFunds: f.loadingFunds,
    }
  } catch (e) {
    if (e instanceof RangeError) return { kind: 'error' }
    throw e
  }
}

/** What a Wishlist item asks the card to check: its target minus what is reserved in its fund, never below zero. */
export const wishlistAffordAmount = (target: Minor, fundReserved: Minor): Minor => Math.max(0, sub(target, fundReserved))

export const AMOUNT_EMPTY = 'Enter an amount.'
export const AMOUNT_INVALID = 'Enter an amount like 1500 or 1500.50.'
export const AMOUNT_ZERO = 'The amount must be greater than zero.'

export type AmountParse = { ok: true; amount: Minor } | { ok: false; message: string }

/** The Amount field: greater than zero, in the existing amount format. Empty, invalid and zero give a message and no answer. */
export function parseAffordAmount(text: string): AmountParse {
  const t = text.trim()
  if (t === '') return { ok: false, message: AMOUNT_EMPTY }
  let amount: Minor
  try {
    amount = parseMinor(t)
  } catch (e) {
    return { ok: false, message: e instanceof RangeError ? AFFORD_OVERFLOW : AMOUNT_INVALID }
  }
  if (amount <= 0) return { ok: false, message: AMOUNT_ZERO }
  return { ok: true, amount }
}

// ---- sentences (exactly the wording of the spec) ----------------------------------------------------------------

export function answerSentence(a: AffordAnswer): string {
  const lowest = a.lowestIndex > a.monthIndex ? ` The lowest point is ${monthLabel(a.lowestMonth)}.` : ''
  if (a.verdict === 'fits') return `Fits: about ${formatPeso(a.left)} left after upcoming commitments.${lowest}`
  if (a.verdict === 'tight') return `It fits, but leaves about ${formatPeso(a.left)}, less than one month of spending (${formatPeso(a.buffer)}).${lowest}`
  return `Doesn't fit yet: about ${formatPeso(sub(0, a.left))} short.${lowest}`
}

/** Only for Tight and Doesn't fit yet. */
export function fitsFromSentence(a: AffordAnswer): string | null {
  if (a.verdict === 'fits') return null
  return a.fitsFromMonth !== null ? `It would fit in ${monthLabel(a.fitsFromMonth)}.` : `Not within the next ${a.horizonMonths} months at this pace.`
}

export const SHORT_GUIDANCE = "Waiting, saving up with a wishlist item or a reserved fund, or a smaller amount can help. Paying by card doesn't change this: a card balance is paid from the same money."
export const VERDICT_LABEL: Record<AffordVerdict, string> = { fits: 'Fits', tight: 'Tight', short: "Doesn't fit yet" }
export const VERDICT_TONE: Record<AffordVerdict, 'good' | 'caution' | 'info'> = { fits: 'good', tight: 'caution', short: 'info' }

export const AFFORD_ESTIMATE_NOTE = 'An estimate from your balances and the Forecast below; nothing is recorded.'
export const AFFORD_SHARED_NOTE = 'Shared wallets count in full (the whole wallet\'s money and commitments); the Whole wallets / My share toggle does not change it.'
export const AFFORD_NO_HISTORY_NOTE = "There isn't enough history to estimate usual income and spending, so only balances and scheduled items are counted."
export const AFFORD_HORIZON_HINT = 'Change the forecast length below to look further ahead.'
export const affordReservedNote = (reserved: Minor) => `${formatPeso(reserved)} already reserved in its fund isn't counted again.`

const list = (names: readonly string[]) => names.join(', ')

/** The notes under the answer, in order; only those that apply. */
export function affordNotes(a: AffordAnswer): string[] {
  const out = [AFFORD_ESTIMATE_NOTE, AFFORD_SHARED_NOTE]
  if (a.noHistory) out.push(AFFORD_NO_HISTORY_NOTE)
  if (a.omitted.length > 0) out.push(`Left out: ${list(a.omitted)} (no Net Worth data to forecast from).`)
  if (a.historyOnly.length > 0) out.push(`Forecast from history only for ${list(a.historyOnly)}: no scheduled items or card-installment deductions are counted, so each card's whole balance counts.`)
  for (const name of a.fundsMissing) out.push(`Reserved money in ${name} isn't known on this device yet, so the money left may be lower.`)
  if (a.loadingFunds) out.push('Reserved funds are still loading, so the money left may be lower.')
  return out
}
