import { describe, expect, it } from 'vitest'
import { amortizationSchedule, formatRate, levelPayment, parseRateBp, TOO_LARGE, TOO_SMALL, tryAmortizationSchedule } from './amortization'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

describe('amortizationSchedule (spec 9.5)', () => {
  it('matches the worked example: 100,000.00 at 12% in 12 payments', () => {
    const s = amortizationSchedule(10_000_000, 1200, 12)
    expect(s.rows[0]).toEqual({ number: 1, payment: 888_488, interest: 100_000, principal: 788_488, balance: 9_211_512 })
    expect(s.rows.slice(1, 11).every((r) => r.payment === 888_488)).toBe(true)
    expect(s.rows[11]!.payment).toBe(888_485)
    expect(s.totalInterest).toBe(661_853)
    expect(s.total).toBe(10_661_853)
  })

  it.each([
    [10_000_000, 1200, 12], [100_000, 1, 2], [100_000, 10_000, 2], [123_457, 999, 60], [5_000_000_00, 3650, 60], [7, 1, 2], [9_999_999_999, 2475, 37],
  ])('principal parts add up exactly and the balance ends at 0 (%i, %i bp, %i)', (p, r, n) => {
    const s = amortizationSchedule(p, r, n)
    expect(s.rows).toHaveLength(n)
    expect(sum(s.rows.map((x) => x.principal))).toBe(p)
    expect(s.rows.at(-1)!.balance).toBe(0)
    expect(sum(s.rows.map((x) => x.payment))).toBe(s.total)
    expect(s.total - p).toBe(s.totalInterest)
    for (const x of s.rows) expect(x.payment).toBe(x.interest + x.principal)
    for (const x of s.rows.slice(0, -1)) {
      expect(x.payment).toBe(Number(levelPayment(p, r, n)))
      expect(x.principal).toBeGreaterThan(0)
    }
    // Interest never rises and principal parts never fall (declining balance).
    for (let k = 1; k < n - 1; k++) expect(s.rows[k]!.interest).toBeLessThanOrEqual(s.rows[k - 1]!.interest)
  })

  it('rounds the interest half up', () => {
    // 50 minor at 12% = 0.5 -> 1
    const s = amortizationSchedule(50, 1200, 2)
    expect(s.rows[0]!.interest).toBe(1)
  })

  it('refuses a schedule whose principal parts would be zero', () => {
    expect(() => amortizationSchedule(1, 1200, 2)).toThrow(TOO_SMALL)
    expect(() => amortizationSchedule(30, 10_000, 60)).toThrow(TOO_SMALL)
  })

  it('handles amounts near the safe limit without overflow, and refuses a total above it', () => {
    const big = Number.MAX_SAFE_INTEGER - 10
    expect(() => amortizationSchedule(big, 1, 2)).toThrow(TOO_LARGE)
    const s = amortizationSchedule(Math.floor(Number.MAX_SAFE_INTEGER / 2), 10_000, 2)
    expect(Number.isSafeInteger(s.total)).toBe(true)
    expect(sum(s.rows.map((x) => x.principal))).toBe(Math.floor(Number.MAX_SAFE_INTEGER / 2))
  })

  it('validates its inputs', () => {
    expect(() => amortizationSchedule(0, 1200, 12)).toThrow()
    expect(() => amortizationSchedule(100, 0, 12)).toThrow()
    expect(() => amortizationSchedule(100, 10_001, 12)).toThrow()
    expect(() => amortizationSchedule(100, 1200, 1)).toThrow()
    expect(() => amortizationSchedule(100, 1200, 361)).toThrow()
    expect(() => amortizationSchedule(1.5, 1200, 12)).toThrow()
    expect(tryAmortizationSchedule(1, 1200, 2)).toEqual({ ok: false, error: TOO_SMALL })
  })
})

describe('rates', () => {
  it.each([['12.5', 1250], ['12.50', 1250], ['12', 1200], ['0.01', 1], ['100', 10_000], ['', 0], ['0', 0], ['0.00', 0], [' 7.25 ', 725]])('parses "%s"', (s, bp) => expect(parseRateBp(s)).toBe(bp))
  it.each(['100.01', '12.555', '-1', '1e2', '12%', 'abc', '.5', '1000'])('refuses "%s"', (s) => expect(parseRateBp(s)).toBeNull())
  it('formats', () => {
    expect(formatRate(1250)).toBe('12.5%')
    expect(formatRate(1200)).toBe('12%')
    expect(formatRate(1)).toBe('0.01%')
    expect(formatRate(10_000)).toBe('100%')
  })
})
