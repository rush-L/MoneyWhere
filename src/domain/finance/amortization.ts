/**
 * Loan amortization (spec section 9.5, "Loan interest and amortization"). Pure: integer minor units only, no floating point.
 *
 * The rate is a nominal yearly rate in basis points (1250 = 12.5%), compounded monthly: monthly rate i = r / 120,000.
 *   Level payment A = P·i·(1+i)^N / ((1+i)^N − 1), as an exact fraction of whole numbers, rounded half up.
 *   Interest I_k = B_{k−1}·i rounded half up. Payments 1..N−1 are A (principal part A − I_k); the last repays the whole rest
 *   (principal part B_{N−1}, payment B_{N−1} + I_N), so every remainder lands in the last payment and the balance ends at 0.
 * Intermediate products use BigInt, so they never overflow. The database computes the same schedule (loan_amortization_schedule, superseded by
 * loan_schedule for loans) from the same numbers; a PGlite test compares both.
 *
 * Kept separate from any credit-card interest code on purpose (batch/32).
 */
import { assertMinor, type Minor } from './money'

/** A loan schedule may have 2 to 360 monthly payments (spec 9.5, Loan follow-ups). Card installments stay 2 to 60. */
export const MAX_LOAN_PAYMENTS = 360
export const MIN_RATE_BP = 1
export const MAX_RATE_BP = 10_000
/** 12 months × 10,000 basis points: i = r / RATE_DENOMINATOR. */
const D = 120_000n
const MAX = BigInt(Number.MAX_SAFE_INTEGER)

export interface AmortizationRow {
  /** 1..N */
  number: number
  payment: Minor
  interest: Minor
  principal: Minor
  /** What is still owed after this payment (0 after the last). */
  balance: Minor
}

export interface AmortizationSchedule {
  rows: AmortizationRow[]
  total: Minor
  totalInterest: Minor
  /** The number of the last payment that is due (0..count); rows after it are all 0. Equals the count unless an extra payment shortened the term or paid the loan off. */
  lastPayment: number
  /** True when an extra payment brought the balance to 0 (the loan is paid off). */
  paidOff: boolean
}

export class AmortizationError extends RangeError {}
export const TOO_SMALL = 'The amount is too small for this rate and number of payments.'
export const TOO_LARGE = 'The total of the payments is too large.'
export const EXTRA_TOO_LARGE = 'The extra payment is more than the amount still owed.'
export const EXTRA_REST_TOO_SMALL = 'After this extra payment the rest is too small to spread over the remaining payments. Pay it all off or pay less.'

/** Non-negative a / b rounded half up. */
const halfUp = (a: bigint, b: bigint) => (2n * a + b) / (2n * b)

/** The level payment A (before the last-payment adjustment). */
export function levelPayment(principal: Minor, rateBp: number, count: number): bigint {
  const r = BigInt(rateBp)
  const q = D + r
  const qn = q ** BigInt(count)
  const dn = D ** BigInt(count)
  return halfUp(BigInt(principal) * r * qn, D * (qn - dn))
}

/**
 * The full schedule. Throws AmortizationError (message safe to show) when it is refused: a principal part before the last below
 * one minor unit, a balance before the last payment that is not above zero, or a total above the largest safe amount.
 * rateBp must be 1..10,000 (0 is the plain equal-parts schedule of installments.ts, not this function).
 */
export function amortizationSchedule(principal: Minor, rateBp: number, count: number): AmortizationSchedule {
  assertMinor(principal)
  if (principal < 1) throw new AmortizationError('The principal must be greater than zero.')
  if (!Number.isInteger(rateBp) || rateBp < MIN_RATE_BP || rateBp > MAX_RATE_BP) throw new AmortizationError('The interest rate must be 0.01% to 100%.')
  if (!Number.isInteger(count) || count < 2 || count > MAX_LOAN_PAYMENTS) throw new AmortizationError('Payments must be 2 to 360')
  const r = BigInt(rateBp)
  const a = levelPayment(principal, rateBp, count)
  let b = BigInt(principal)
  let total = 0n
  let totalInterest = 0n
  const rows: AmortizationRow[] = []
  for (let k = 1; k <= count; k++) {
    const interest = halfUp(b * r, D)
    let payment: bigint
    let part: bigint
    if (k < count) {
      payment = a
      part = a - interest
      if (part < 1n) throw new AmortizationError(TOO_SMALL)
    } else {
      part = b
      payment = b + interest
    }
    b -= part
    if (k < count && b < 1n) throw new AmortizationError(TOO_SMALL)
    total += payment
    totalInterest += interest
    if (total > MAX) throw new AmortizationError(TOO_LARGE)
    rows.push({ number: k, payment: Number(payment), interest: Number(interest), principal: Number(part), balance: Number(b) })
  }
  return { rows, total: Number(total), totalInterest: Number(totalInterest), lastPayment: count, paidOff: false }
}

/** The schedule, or the refusal message: for previews and form checks. */
export function tryAmortizationSchedule(principal: Minor, rateBp: number, count: number): { ok: true; value: AmortizationSchedule } | { ok: false; error: string } {
  try {
    return { ok: true, value: amortizationSchedule(principal, rateBp, count) }
  } catch (e) {
    if (e instanceof RangeError) return { ok: false, error: e.message }
    throw e
  }
}

export type InterestMethod = 'annuity' | 'add_on'

/** What an extra payment does to the rest: 'lower' keeps the term and lowers the payment (default); 'shorten' keeps the payment and shortens the term. */
export type TermMode = 'lower' | 'shorten'

/** An extra payment: `after` = the number of scheduled payments before it (0..count-1), `amount` the principal it pays. */
export interface LoanExtra {
  after: number
  amount: Minor
  /** Absent = 'lower'. */
  mode?: TermMode
}

export interface LoanScheduleInput {
  principal: Minor
  /** 0 (no interest) or 1..10,000. */
  rateBp: number
  count: number
  /** Default 'annuity'. 'add_on' needs a rate above 0. */
  method?: InterestMethod
  /** Applied in array order (the caller sorts: by position, then as recorded). */
  extras?: readonly LoanExtra[]
}

/**
 * A loan schedule with an interest method and extra payments (spec 9.5, Loan follow-ups and Loan safety and shortening the term);
 * the database computes exactly the same rows (loan_schedule). Rows 1..N; before row k every extra with after = k - 1 is taken off
 * the balance (more than the balance is refused), in array order. A balance of 0 pays the loan off: that row and every later one is
 * 0 (paidOff). E is the number of the last payment (N at first). After an extra with mode 'lower' (the default) the rest is
 * recalculated over the payments still in the term n = E - k + 1 (the term stays, the payment drops):
 *   annuity  new level payment from the balance, the rate and n;      none (rate 0)  floor(B / n) each, rest on the last;
 *   add-on   floor(B / n) of principal each, the interest of the remaining rows unchanged.
 * After an extra with mode 'shorten' the payment stays (annuity: the current level payment; otherwise the current principal part)
 * and E moves earlier to the payment that repays the balance (never later than before); payments after E are 0 (not needed), an
 * add-on payment still due keeps its interest and the last payment E takes the rest.
 * Throws AmortizationError (message safe to show).
 */
export function loanSchedule(i: LoanScheduleInput): AmortizationSchedule {
  const { principal, rateBp, count } = i
  const method: InterestMethod = i.method ?? 'annuity'
  const extras = i.extras ?? []
  assertMinor(principal)
  if (principal < 1) throw new AmortizationError('The principal must be greater than zero.')
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > MAX_RATE_BP) throw new AmortizationError('The interest rate must be 0.01% to 100%.')
  if (!Number.isInteger(count) || count < 2 || count > MAX_LOAN_PAYMENTS) throw new AmortizationError('Payments must be 2 to 360')
  if (method !== 'annuity' && method !== 'add_on') throw new AmortizationError('Unknown interest method.')
  if (method === 'add_on' && rateBp < 1) throw new AmortizationError('Add-on interest needs an interest rate.')
  for (const x of extras) {
    if (!Number.isInteger(x.after) || x.after < 0 || x.after > count - 1 || !Number.isSafeInteger(x.amount) || x.amount < 1) throw new AmortizationError('The extra payment is not valid.')
    if (x.mode !== undefined && x.mode !== 'lower' && x.mode !== 'shorten') throw new AmortizationError('The extra payment is not valid.')
  }
  const N = BigInt(count)
  const r = BigInt(rateBp)
  const declining = method === 'annuity' && rateBp > 0
  const addOn = method === 'add_on'
  if (addOn && principal < count) throw new AmortizationError(TOO_SMALL)
  const t = addOn ? halfUp(BigInt(principal) * r * N, D) : 0n
  const ti = addOn ? t / N : 0n
  let b = BigInt(principal)
  let end = count // E: the number of the current last payment
  let a = declining ? levelPayment(principal, rateBp, count) : 0n
  let part = declining ? 0n : BigInt(principal) / N
  let paidOff = false
  let extraApplied = false
  let total = 0n
  let totalInterest = 0n
  const rows: AmortizationRow[] = []
  const tooSmall = () => new AmortizationError(extraApplied ? EXTRA_REST_TOO_SMALL : TOO_SMALL)
  /** The last payment needed when the payment is kept, from payment k on with balance bal; never later than the current end. */
  const shortenEnd = (k: number, bal: bigint): number => {
    if (declining) {
      let bb = bal
      for (let j = k; j <= end; j++) {
        const interest = halfUp(bb * r, D)
        if (j === end || bb + interest <= a) return j
        const take = a - interest
        if (take < 1n) throw new AmortizationError(EXTRA_REST_TOO_SMALL)
        bb -= take
      }
      return end
    }
    if (part < 1n) throw new AmortizationError(EXTRA_REST_TOO_SMALL)
    return Math.min(end, k - 1 + Number((bal + part - 1n) / part))
  }
  for (let k = 1; k <= count; k++) {
    let hit = false
    for (const x of extras) {
      if (x.after !== k - 1) continue
      if (BigInt(x.amount) > b) throw new AmortizationError(EXTRA_TOO_LARGE)
      b -= BigInt(x.amount)
      extraApplied = true
      hit = true
      if (b === 0n) {
        paidOff = true
        end = k - 1
        continue
      }
      if ((x.mode ?? 'lower') === 'lower') {
        const n = end - k + 1
        if (declining) {
          if (n >= 2) a = levelPayment(Number(b), rateBp, n)
        } else {
          part = b / BigInt(n)
        }
      } else {
        end = shortenEnd(k, b)
      }
    }
    if (b === 0n || k > end) {
      rows.push({ number: k, payment: 0, interest: 0, principal: 0, balance: 0 })
      continue
    }
    let interest: bigint
    let take: bigint
    let payment: bigint
    if (declining) {
      interest = halfUp(b * r, D)
      if (k < end) {
        payment = a
        take = a - interest
        if (take < 1n) throw tooSmall()
      } else {
        take = b
        payment = b + interest
      }
    } else {
      if (hit && k < end && part < 1n) throw new AmortizationError(EXTRA_REST_TOO_SMALL)
      interest = addOn ? (k < count ? ti : t - (N - 1n) * ti) : 0n
      take = k < end ? part : b
      payment = take + interest
    }
    b -= take
    if (declining && k < end && b < 1n) throw tooSmall()
    total += payment
    totalInterest += interest
    if (total > MAX) throw new AmortizationError(TOO_LARGE)
    rows.push({ number: k, payment: Number(payment), interest: Number(interest), principal: Number(take), balance: Number(b) })
  }
  return { rows, total: Number(total), totalInterest: Number(totalInterest), lastPayment: end, paidOff }
}

/** The loan schedule, or the refusal message: for previews and form checks. */
export function tryLoanSchedule(i: LoanScheduleInput): { ok: true; value: AmortizationSchedule } | { ok: false; error: string } {
  try {
    return { ok: true, value: loanSchedule(i) }
  } catch (e) {
    if (e instanceof RangeError) return { ok: false, error: e.message }
    throw e
  }
}

/**
 * The principal still owed after k handled payments (k = 0: before any): the balance after payment k minus the extra payments
 * placed there (after = k), never below 0. Interest is not part of it.
 */
export function stillOwed(i: LoanScheduleInput, k: number): Minor {
  const before = (i.extras ?? []).filter((x) => x.after < k)
  const base = k === 0 ? i.principal : loanSchedule({ ...i, extras: before }).rows[k - 1]!.balance
  const placed = (i.extras ?? []).filter((x) => x.after === k).reduce((s, x) => s + x.amount, 0)
  return Math.max(0, base - placed)
}

/**
 * "12.5" / "12.50" / "12" / "0.01" -> basis points. String-based (no floats). Empty -> 0 (no interest). A leading "%" or a
 * trailing "%" is not accepted; the field label says "% per year". Returns null when it is not a valid rate.
 */
export function parseRateBp(s: string): number | null {
  const t = s.trim()
  if (t === '') return 0
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t)
  if (!m) return null
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  if (bp === 0) return 0
  return bp >= MIN_RATE_BP && bp <= MAX_RATE_BP ? bp : null
}

/** 1250 -> "12.5%", 1200 -> "12%", 1 -> "0.01%". */
export function formatRate(bp: number): string {
  const whole = Math.floor(bp / 100)
  const frac = String(bp % 100).padStart(2, '0').replace(/0+$/, '')
  return `${whole}${frac ? `.${frac}` : ''}%`
}
