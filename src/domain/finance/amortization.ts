/**
 * Loan amortization (spec section 9.5, "Loan interest and amortization"). Pure: integer minor units only, no floating point.
 *
 * The rate is a nominal yearly rate in basis points (1250 = 12.5%), compounded monthly: monthly rate i = r / 120,000.
 *   Level payment A = P·i·(1+i)^N / ((1+i)^N − 1), as an exact fraction of whole numbers, rounded half up.
 *   Interest I_k = B_{k−1}·i rounded half up. Payments 1..N−1 are A (principal part A − I_k); the last repays the whole rest
 *   (principal part B_{N−1}, payment B_{N−1} + I_N), so every remainder lands in the last payment and the balance ends at 0.
 * Intermediate products use BigInt, so they never overflow. The database computes the same schedule (loan_amortization_schedule)
 * from the same three numbers; a PGlite test compares both.
 *
 * Kept separate from any credit-card interest code on purpose (batch/32).
 */
import { assertMinor, type Minor } from './money'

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
}

export class AmortizationError extends RangeError {}
export const TOO_SMALL = 'The amount is too small for this rate and number of payments.'
export const TOO_LARGE = 'The total of the payments is too large.'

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
  if (!Number.isInteger(count) || count < 2 || count > 60) throw new AmortizationError('Payments must be 2 to 60')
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
  return { rows, total: Number(total), totalInterest: Number(totalInterest) }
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
