import { describe, expect, it } from 'vitest'
import { amortizationSchedule, EXTRA_REST_TOO_SMALL, EXTRA_TOO_LARGE, loanSchedule, MAX_LOAN_PAYMENTS, stillOwed, TOO_LARGE, TOO_SMALL, tryLoanSchedule, type LoanExtra } from './amortization'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const pays = (s: ReturnType<typeof loanSchedule>) => s.rows.map((r) => r.payment)

describe('loanSchedule: no interest', () => {
  it('equals the equal-installments split without extras (also when the principal is below the count)', () => {
    expect(pays(loanSchedule({ principal: 1000, rateBp: 0, count: 3 }))).toEqual([333, 333, 334])
    const s = loanSchedule({ principal: 2, rateBp: 0, count: 5 })
    expect(pays(s)).toEqual([0, 0, 0, 0, 2])
    expect(s.totalInterest).toBe(0)
    expect(s.rows.at(-1)!.balance).toBe(0)
  })
  it('recalculates the rest after an extra payment, keeping the term', () => {
    const s = loanSchedule({ principal: 1000, rateBp: 0, count: 4, extras: [{ after: 1, amount: 250 }] })
    // 250 first, then the balance 750 - 250 = 500 over the 3 remaining payments
    expect(pays(s)).toEqual([250, 166, 166, 168])
    expect(s.rows.map((r) => r.balance)).toEqual([750, 334, 168, 0])
    expect(s.total).toBe(750)
  })
  it('refuses a rest that cannot be spread', () => {
    expect(() => loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 0, amount: 97 }] })).toThrow(EXTRA_REST_TOO_SMALL)
    expect(tryLoanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 0, amount: 97 }] })).toEqual({ ok: false, error: EXTRA_REST_TOO_SMALL })
    // exactly one unit per remaining payment is fine
    expect(pays(loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 0, amount: 96 }] }))).toEqual([1, 1, 1, 1])
  })
})

describe('loanSchedule: declining balance', () => {
  const grid: [number, number, number][] = []
  for (const p of [7, 999, 10_000_000, 123_456_789, 9_007_199_254_740_991])
    for (const r of [1, 1200, 3650, 10_000]) for (const n of [2, 12, 60, 61, 120, 359, 360]) grid.push([p, r, n])
  it('is identical to amortizationSchedule without extras (including 360 payments), and refuses the same inputs', () => {
    let compared = 0
    for (const [p, r, n] of grid) {
      let a: ReturnType<typeof amortizationSchedule> | string
      try {
        a = amortizationSchedule(p, r, n)
      } catch (e) {
        a = (e as Error).message
      }
      let b: ReturnType<typeof loanSchedule> | string
      try {
        b = loanSchedule({ principal: p, rateBp: r, count: n })
      } catch (e) {
        b = (e as Error).message
      }
      expect(b, `${p} ${r} ${n}`).toEqual(a)
      if (typeof a !== 'string') compared++
    }
    expect(compared).toBeGreaterThan(50)
  })
  it('an extra payment keeps the count, lowers the later payments and the total interest', () => {
    const base = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 })
    const s = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 5, amount: 2_000_000 }] })
    expect(s.rows).toHaveLength(12)
    expect(s.rows.slice(0, 5)).toEqual(base.rows.slice(0, 5))
    expect(s.rows[5]!.payment).toBeLessThan(base.rows[5]!.payment)
    expect(s.rows[5]!.interest).toBeLessThan(base.rows[5]!.interest) // payment 6 charges interest on the balance after the extra
    expect(s.totalInterest).toBeLessThan(base.totalInterest)
    expect(s.rows.at(-1)!.balance).toBe(0)
    expect(sum(s.rows.map((r) => r.principal))).toBe(10_000_000 - 2_000_000)
    for (const r of s.rows.slice(5, -1)) expect(r.payment).toBe(s.rows[5]!.payment)
  })
  it('payoff at the start, in the middle and just before the last payment', () => {
    const p = 10_000_000
    const all = loanSchedule({ principal: p, rateBp: 1200, count: 12, extras: [{ after: 0, amount: p }] })
    expect(all.rows.every((r) => r.payment === 0 && r.balance === 0)).toBe(true)
    expect(all.total).toBe(0)
    const base = loanSchedule({ principal: p, rateBp: 1200, count: 12 })
    const mid = loanSchedule({ principal: p, rateBp: 1200, count: 12, extras: [{ after: 4, amount: base.rows[3]!.balance }] })
    expect(mid.rows.slice(0, 4)).toEqual(base.rows.slice(0, 4))
    expect(mid.rows.slice(4).every((r) => r.payment === 0 && r.interest === 0 && r.balance === 0)).toBe(true)
    const late = loanSchedule({ principal: p, rateBp: 1200, count: 12, extras: [{ after: 11, amount: base.rows[10]!.balance }] })
    expect(late.rows[11]).toEqual({ number: 12, payment: 0, interest: 0, principal: 0, balance: 0 })
    expect(late.rows.slice(0, 11)).toEqual(base.rows.slice(0, 11))
  })
  it('refuses an extra above the balance, also at the position after a payoff', () => {
    expect(() => loanSchedule({ principal: 1000, rateBp: 1200, count: 4, extras: [{ after: 0, amount: 1001 }] })).toThrow(EXTRA_TOO_LARGE)
    expect(() => loanSchedule({ principal: 1000, rateBp: 1200, count: 4, extras: [{ after: 0, amount: 1000 }, { after: 2, amount: 1 }] })).toThrow(EXTRA_TOO_LARGE)
  })
  it('refuses a rest that cannot be spread with the extra message', () => {
    expect(() => loanSchedule({ principal: 100_000, rateBp: 1200, count: 3, extras: [{ after: 0, amount: 99_999 }] })).toThrow(EXTRA_REST_TOO_SMALL)
    expect(() => loanSchedule({ principal: 1, rateBp: 1200, count: 2 })).toThrow(TOO_SMALL)
  })
  it('several extras in order, and two at the same position', () => {
    const e: LoanExtra[] = [{ after: 1, amount: 100_000 }, { after: 1, amount: 50_000 }, { after: 6, amount: 300_000 }]
    const s = loanSchedule({ principal: 5_000_000, rateBp: 900, count: 12, extras: e })
    expect(sum(s.rows.map((r) => r.principal))).toBe(5_000_000 - 450_000)
    expect(s.rows.at(-1)!.balance).toBe(0)
    const swapped = loanSchedule({ principal: 5_000_000, rateBp: 900, count: 12, extras: [e[1]!, e[0]!, e[2]!] })
    expect(swapped).toEqual(s) // the order inside one position does not change the result
    expect(stillOwed({ principal: 5_000_000, rateBp: 900, count: 12, extras: e }, 1)).toBe(s.rows[0]!.balance - 150_000)
  })
})

describe('loanSchedule: add-on', () => {
  it('worked example: 100,000.00 at 12% in 12 payments', () => {
    const s = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, method: 'add_on' })
    expect(pays(s)).toEqual([...Array(11).fill(933_333), 933_337])
    expect(s.total).toBe(11_200_000)
    expect(s.totalInterest).toBe(1_200_000)
    expect(s.rows[0]).toEqual({ number: 1, payment: 933_333, interest: 100_000, principal: 833_333, balance: 9_166_667 })
  })
  it.each([[15, 1200, 10], [1000, 1, 7], [123_457, 10_000, 360], [9_999_999, 2475, 37], [360, 3650, 360]])('parts add up to P and T exactly and are never negative (%i, %i, %i)', (p, r, n) => {
    const s = loanSchedule({ principal: p, rateBp: r, count: n, method: 'add_on' })
    const t = Number((BigInt(2 * p) * BigInt(r) * BigInt(n) + 120_000n) / 240_000n) // not exact for large p; checked below for small ones
    expect(sum(s.rows.map((x) => x.principal))).toBe(p)
    expect(s.totalInterest).toBe(sum(s.rows.map((x) => x.interest)))
    if (p * r * n < 2 ** 52) expect(s.totalInterest).toBe(t)
    for (const x of s.rows) {
      expect(x.principal).toBeGreaterThanOrEqual(0)
      expect(x.interest).toBeGreaterThanOrEqual(0)
      expect(x.payment).toBe(x.principal + x.interest)
    }
    expect(s.rows.at(-1)!.balance).toBe(0)
  })
  it('T = 15 over 10 payments: 1 each and 6 on the last', () => {
    // P = 15 at 12% add-on over 10 months: T = 15 * 1200 * 10 / 120000 = 1.5 -> 2
    const s = loanSchedule({ principal: 15, rateBp: 1200, count: 10, method: 'add_on' })
    expect(s.totalInterest).toBe(2)
    expect(s.rows.map((r) => r.interest)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 2])
  })
  it('refuses a principal below the number of payments, and add-on without a rate', () => {
    expect(() => loanSchedule({ principal: 9, rateBp: 1200, count: 10, method: 'add_on' })).toThrow(TOO_SMALL)
    expect(() => loanSchedule({ principal: 1000, rateBp: 0, count: 10, method: 'add_on' })).toThrow()
  })
  it('an extra spreads the balance over the rest; the interest of the remaining payments is unchanged; payoff stops it', () => {
    const base = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, method: 'add_on' })
    const s = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, method: 'add_on', extras: [{ after: 6, amount: 1_000_000 }] })
    expect(s.rows.map((r) => r.interest)).toEqual(base.rows.map((r) => r.interest))
    expect(sum(s.rows.map((r) => r.principal))).toBe(9_000_000)
    expect(s.rows[6]!.principal).toBeLessThan(base.rows[6]!.principal)
    const off = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, method: 'add_on', extras: [{ after: 6, amount: base.rows[5]!.balance }] })
    expect(off.rows.slice(6).every((r) => r.payment === 0 && r.interest === 0)).toBe(true)
    expect(off.totalInterest).toBe(sum(base.rows.slice(0, 6).map((r) => r.interest)))
    expect(() => loanSchedule({ principal: 100, rateBp: 1200, count: 10, method: 'add_on', extras: [{ after: 0, amount: 95 }] })).toThrow(EXTRA_REST_TOO_SMALL)
  })
})

describe('loanSchedule: limits', () => {
  it('accepts 2 to 360 payments and refuses others', () => {
    expect(MAX_LOAN_PAYMENTS).toBe(360)
    expect(loanSchedule({ principal: 10_000_000, rateBp: 1, count: 360 }).rows).toHaveLength(360)
    expect(() => loanSchedule({ principal: 10_000_000, rateBp: 10_000, count: 360 })).toThrow(TOO_SMALL) // 100% over 30 years: the first principal part is below 1
    expect(loanSchedule({ principal: 100_000_000_000_000, rateBp: 10_000, count: 360 }).rows).toHaveLength(360)
    expect(() => loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 361 })).toThrow('Payments must be 2 to 360')
    expect(() => loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 1 })).toThrow()
  })
  it('refuses a total above the safe limit and handles a principal near it', () => {
    expect(() => loanSchedule({ principal: Number.MAX_SAFE_INTEGER, rateBp: 1200, count: 12, method: 'add_on' })).toThrow(TOO_LARGE)
    const p = Math.floor(Number.MAX_SAFE_INTEGER / 3)
    const s = loanSchedule({ principal: p, rateBp: 1, count: 360 })
    expect(Number.isSafeInteger(s.total)).toBe(true)
    expect(sum(s.rows.map((r) => r.principal))).toBe(p)
  })
  it('validates its inputs', () => {
    expect(() => loanSchedule({ principal: 0, rateBp: 0, count: 4 })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: -1, count: 4 })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: 10_001, count: 4 })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 4, amount: 1 }] })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: -1, amount: 1 }] })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 1, amount: 0 }] })).toThrow()
    expect(() => loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [{ after: 1.5, amount: 5 }] })).toThrow()
  })
})

describe('stillOwed', () => {
  it('is the principal before any payment, the balance after k, minus extras placed there', () => {
    const i = { principal: 1000, rateBp: 0, count: 4, extras: [{ after: 0, amount: 100 }, { after: 2, amount: 50 }] }
    expect(stillOwed(i, 0)).toBe(900)
    expect(stillOwed(i, 1)).toBe(900 - 225)
    expect(stillOwed(i, 2)).toBe(loanSchedule(i).rows[1]!.balance - 50)
    expect(stillOwed({ principal: 1000, rateBp: 0, count: 4, extras: [{ after: 0, amount: 1000 }] }, 0)).toBe(0)
    expect(stillOwed({ principal: 1000, rateBp: 1200, count: 4 }, 0)).toBe(1000)
  })
})
