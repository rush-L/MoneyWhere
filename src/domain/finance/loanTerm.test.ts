import { describe, expect, it } from 'vitest'
import { EXTRA_REST_TOO_SMALL, EXTRA_TOO_LARGE, loanSchedule, stillOwed, type LoanExtra, type LoanScheduleInput } from './amortization'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const sh = (after: number, amount: number): LoanExtra => ({ after, amount, mode: 'shorten' })
const lo = (after: number, amount: number): LoanExtra => ({ after, amount, mode: 'lower' })
const P = 10_000_000

describe('loanSchedule: modes', () => {
  it('an explicit lower mode is the same as no mode (the existing results)', () => {
    for (const method of ['annuity', 'add_on'] as const)
      for (const rateBp of [0, 1200]) {
        if (method === 'add_on' && rateBp === 0) continue
        const base = { principal: P, rateBp, count: 12, method }
        const plain = loanSchedule({ ...base, extras: [{ after: 2, amount: 500_000 }, { after: 6, amount: 700_000 }] })
        const lower = loanSchedule({ ...base, extras: [lo(2, 500_000), lo(6, 700_000)] })
        expect(lower).toEqual(plain)
        expect(plain.lastPayment).toBe(12)
        expect(plain.paidOff).toBe(false)
      }
  })
  it('refuses an unknown mode', () => {
    expect(() => loanSchedule({ principal: P, rateBp: 0, count: 4, extras: [{ after: 1, amount: 5, mode: 'x' as 'lower' }] })).toThrow('The extra payment is not valid.')
  })

  it('annuity worked example: 100,000.00 at 12% in 12, 20,000.00 extra after 3 payments, shorten', () => {
    // Level payment A = 8,884.88 (88,488 minor... 888,488). After 3 payments the balance is 7,610,802; minus 2,000,000 = 5,610,802.
    // Payment 4: interest = 5,610,802 * 1% = 56,108.02 -> 56,108; principal 888,488 - 56,108 = 832,380; balance 4,778,422.
    // Payment 5: interest 47,784.22 -> 47,784; balance 3,937,718. Payment 6: 39,377 -> 3,088,607. Payment 7: 30,886 -> 2,231,005.
    // Payment 8: 22,310 -> 1,364,827. Payment 9: 13,648 -> 489,987. Payment 10: balance + interest = 489,987 + 4,900 = 494,887 <= A, so it is the last.
    const s = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(3, 2_000_000)] })
    expect(s.rows.slice(0, 3).map((r) => r.payment)).toEqual([888_488, 888_488, 888_488])
    expect(s.rows.slice(3, 9).map((r) => r.payment)).toEqual(Array(6).fill(888_488))
    expect(s.rows.slice(3, 9).map((r) => r.interest)).toEqual([56_108, 47_784, 39_377, 30_886, 22_310, 13_648])
    expect(s.rows.slice(3, 9).map((r) => r.balance)).toEqual([4_778_422, 3_937_718, 3_088_607, 2_231_005, 1_364_827, 489_987])
    expect(s.rows[9]).toEqual({ number: 10, payment: 494_887, interest: 4_900, principal: 489_987, balance: 0 })
    expect(s.rows.slice(10).every((r) => r.payment === 0 && r.interest === 0 && r.principal === 0 && r.balance === 0)).toBe(true)
    expect(s.lastPayment).toBe(10)
    expect(s.paidOff).toBe(false)
    expect(s.totalInterest).toBe(491_279)
    expect(s.rows[9]!.payment).toBeLessThanOrEqual(888_488)
    const base = loanSchedule({ principal: P, rateBp: 1200, count: 12 })
    expect(s.totalInterest).toBeLessThan(base.totalInterest)
    expect(sum(s.rows.map((r) => r.principal))).toBe(P - 2_000_000)
  })

  it('no rate: keeps the principal part, rounds the number of payments up, the last takes the rest', () => {
    // 1000 over 10 = 100 each. After 2 payments (balance 800), extra 250 -> balance 550: 6 more payments (5 x 100, then 50).
    const s = loanSchedule({ principal: 1000, rateBp: 0, count: 10, extras: [sh(2, 250)] })
    expect(s.rows.map((r) => r.payment)).toEqual([100, 100, 100, 100, 100, 100, 100, 50, 0, 0])
    expect(s.lastPayment).toBe(8)
    expect(s.rows.map((r) => r.balance)).toEqual([900, 800, 450, 350, 250, 150, 50, 0, 0, 0])
    // exact multiple: no part-size tail
    expect(loanSchedule({ principal: 1000, rateBp: 0, count: 10, extras: [sh(2, 300)] }).rows.map((r) => r.payment)).toEqual([100, 100, 100, 100, 100, 100, 100, 0, 0, 0])
  })

  it('add-on: due rows keep their interest, dropped rows have none, the total interest drops', () => {
    const base = loanSchedule({ principal: P, rateBp: 1200, count: 12, method: 'add_on' }) // ti = 100,000 per row
    const s = loanSchedule({ principal: P, rateBp: 1200, count: 12, method: 'add_on', extras: [sh(6, 2_000_000)] })
    // principal part = floor(10,000,000 / 12) = 833,333; balance after 6 = 5,000,002; minus 2,000,000 = 3,000,002 -> ceil(3,000,002 / 833,333) = 4 payments
    expect(s.lastPayment).toBe(10)
    expect(s.rows.slice(0, 10).map((r) => r.interest)).toEqual(base.rows.slice(0, 10).map((r) => r.interest))
    expect(s.rows.slice(10).every((r) => r.payment === 0 && r.interest === 0)).toBe(true)
    expect(s.rows[9]!.interest).toBe(base.rows[0]!.interest) // a shortened last row keeps ti, not the add-on remainder
    expect(s.rows[9]!.principal).toBe(3_000_002 - 3 * 833_333)
    expect(s.totalInterest).toBe(1_000_000)
    expect(s.totalInterest).toBeLessThan(base.totalInterest)
    expect(s.rows[6]!.principal).toBe(833_333)
  })

  it('zero rate down to a single payment', () => {
    // 100 over 4 = 25 each; after 0 payments an extra of 80 leaves 20 <= 25: one payment of 20
    const s = loanSchedule({ principal: 100, rateBp: 0, count: 4, extras: [sh(0, 80)] })
    expect(s.rows.map((r) => r.payment)).toEqual([20, 0, 0, 0])
    expect(s.lastPayment).toBe(1)
    // declining, down to one payment
    const d = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(0, 9_900_000)] })
    expect(d.lastPayment).toBe(1)
    expect(d.rows[0]).toEqual({ number: 1, payment: 101_000, interest: 1_000, principal: 100_000, balance: 0 })
  })

  it('refuses an extra above the balance and a plain P < N shortening', () => {
    expect(() => loanSchedule({ principal: 1000, rateBp: 1200, count: 4, extras: [sh(0, 1001)] })).toThrow(EXTRA_TOO_LARGE)
    expect(() => loanSchedule({ principal: 3, rateBp: 0, count: 5, extras: [sh(1, 1)] })).toThrow(EXTRA_REST_TOO_SMALL)
  })

  it('a 360-payment loan with shorten', () => {
    const base = loanSchedule({ principal: 1_000_000_000, rateBp: 600, count: 360 })
    const s = loanSchedule({ principal: 1_000_000_000, rateBp: 600, count: 360, extras: [sh(60, 200_000_000)] })
    expect(s.rows).toHaveLength(360)
    expect(s.lastPayment).toBeLessThan(360)
    expect(s.lastPayment).toBeGreaterThan(60)
    expect(s.rows[s.lastPayment - 1]!.balance).toBe(0)
    expect(s.rows.slice(s.lastPayment).every((r) => r.payment === 0)).toBe(true)
    expect(s.rows.slice(0, 60)).toEqual(base.rows.slice(0, 60))
    expect(s.rows[60]!.payment).toBe(base.rows[60]!.payment)
    expect(s.totalInterest).toBeLessThan(base.totalInterest)
  })

  it('is never later than before, and the last payment is not above the kept payment (property over a grid)', () => {
    let checked = 0
    for (const method of ['annuity', 'add_on'] as const)
      for (const rateBp of [0, 1, 1200, 9000]) {
        if (method === 'add_on' && rateBp === 0) continue
        for (const count of [2, 3, 12, 37, 120])
          for (const after of [0, 1, Math.floor(count / 2), count - 1])
            for (const frac of [1, 7, 33, 80, 99]) {
              const input: LoanScheduleInput = { principal: 5_000_000, rateBp, count, method }
              let base
              try {
                base = loanSchedule(input)
              } catch {
                continue
              }
              if (after > 0 && base.rows[after - 1]!.balance === 0) continue
              const bal = after === 0 ? input.principal : base.rows[after - 1]!.balance
              const amount = Math.max(1, Math.floor((bal * frac) / 100))
              if (amount >= bal) continue
              let s
              try {
                s = loanSchedule({ ...input, extras: [sh(after, amount)] })
              } catch (e) {
                expect((e as Error).message).toBe(EXTRA_REST_TOO_SMALL)
                continue
              }
              checked++
              expect(s.lastPayment).toBeLessThanOrEqual(count)
              expect(s.lastPayment).toBeGreaterThan(after)
              expect(s.rows[s.lastPayment - 1]!.balance).toBe(0)
              expect(s.rows.slice(s.lastPayment).every((r) => r.payment === 0 && r.interest === 0)).toBe(true)
              if (method === 'annuity' && rateBp > 0) {
                // every payment before the last one is the kept level payment; the last one is not above it unless it stayed the old last
                for (const row of s.rows.slice(after, s.lastPayment - 1)) expect(row.payment).toBe(base.rows[0]!.payment)
                if (s.lastPayment < count) expect(s.rows[s.lastPayment - 1]!.payment).toBeLessThanOrEqual(base.rows[0]!.payment)
              } else {
                const part = Math.floor(5_000_000 / count)
                for (const row of s.rows.slice(after, s.lastPayment - 1)) expect(row.principal).toBe(part)
                if (s.lastPayment < count) expect(s.rows[s.lastPayment - 1]!.principal).toBeLessThanOrEqual(part)
              }
              expect(s.totalInterest).toBeLessThanOrEqual(base.totalInterest)
            }
      }
    expect(checked).toBeGreaterThan(100)
  })

  it('the last payment is not above the level payment (annuity, shortened)', () => {
    for (const after of [0, 3, 6, 9]) {
      const base = loanSchedule({ principal: P, rateBp: 1200, count: 12 })
      const s = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(after, 1_500_000)] })
      const a = base.rows[0]!.payment
      expect(s.rows[s.lastPayment - 1]!.payment).toBeLessThanOrEqual(a)
    }
  })

  it('mixed choices: lower then shorten, shorten then lower (same and different positions)', () => {
    const input = { principal: P, rateBp: 1200, count: 12 }
    // different positions
    const ls = loanSchedule({ ...input, extras: [lo(2, 1_000_000), sh(5, 1_000_000)] })
    const lowered = loanSchedule({ ...input, extras: [lo(2, 1_000_000)] })
    expect(ls.rows.slice(0, 5)).toEqual(lowered.rows.slice(0, 5))
    expect(ls.rows[5]!.payment).toBe(lowered.rows[5]!.payment) // the lowered payment is the one kept
    expect(ls.lastPayment).toBeLessThan(12)
    const sl = loanSchedule({ ...input, extras: [sh(2, 1_000_000), lo(5, 500_000)] })
    const shortened = loanSchedule({ ...input, extras: [sh(2, 1_000_000)] })
    expect(sl.rows.slice(0, 5)).toEqual(shortened.rows.slice(0, 5))
    expect(sl.lastPayment).toBe(shortened.lastPayment) // lower spreads over the shortened term, the term stays
    expect(sl.rows[5]!.payment).toBeLessThan(shortened.rows[5]!.payment)
    expect(sl.rows[sl.lastPayment - 1]!.balance).toBe(0)
    expect(sl.rows.slice(sl.lastPayment).every((r) => r.payment === 0)).toBe(true)
    // same position, both orders
    const a = loanSchedule({ ...input, extras: [lo(4, 1_500_000), sh(4, 1_500_000)] })
    const b = loanSchedule({ ...input, extras: [sh(4, 1_500_000), lo(4, 1_500_000)] })
    expect(a.rows[a.lastPayment - 1]!.balance).toBe(0)
    expect(b.rows[b.lastPayment - 1]!.balance).toBe(0)
    expect(sum(a.rows.map((r) => r.principal))).toBe(P - 3_000_000)
    expect(sum(b.rows.map((r) => r.principal))).toBe(P - 3_000_000)
    expect(a.lastPayment).toBeLessThan(12)
    expect(b.lastPayment).toBeLessThan(12)
    expect(a).not.toEqual(b) // the order within a position matters (applied in array order)
    // no rate
    const z = loanSchedule({ principal: 1200, rateBp: 0, count: 12, extras: [sh(2, 200), lo(4, 100)] })
    expect(z.lastPayment).toBeLessThan(12)
    expect(sum(z.rows.map((r) => r.principal))).toBe(900)
  })

  it('payoff after a shorten', () => {
    const base = loanSchedule({ principal: P, rateBp: 1200, count: 12 })
    const first = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(3, 2_000_000)] })
    const owed = first.rows[4]!.balance // after payment 5
    const s = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(3, 2_000_000), sh(5, owed)] })
    expect(s.paidOff).toBe(true)
    expect(s.lastPayment).toBe(5)
    expect(s.rows.slice(0, 5)).toEqual(first.rows.slice(0, 5))
    expect(s.rows.slice(5).every((r) => r.payment === 0 && r.balance === 0)).toBe(true)
    expect(s.totalInterest).toBeLessThan(first.totalInterest)
    // payoff at position 0: nothing is due
    const all = loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [{ after: 0, amount: P }] })
    expect(all.paidOff).toBe(true)
    expect(all.lastPayment).toBe(0)
    expect(base.paidOff).toBe(false)
    // an extra after the payoff is refused
    expect(() => loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(3, 2_000_000), sh(5, owed), lo(7, 1)] })).toThrow(EXTRA_TOO_LARGE)
    // a mode on a payoff changes nothing
    expect(loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [sh(4, base.rows[3]!.balance)] })).toEqual(
      loanSchedule({ principal: P, rateBp: 1200, count: 12, extras: [lo(4, base.rows[3]!.balance)] }),
    )
  })

  it('deleting an extra (computing without it) restores the earlier schedule in either mode', () => {
    for (const mode of ['lower', 'shorten'] as const) {
      const first: LoanExtra = { after: 2, amount: 600_000, mode: 'lower' }
      const second: LoanExtra = { after: 6, amount: 900_000, mode }
      const input = { principal: P, rateBp: 1200, count: 12 }
      const both = loanSchedule({ ...input, extras: [first, second] })
      const only = loanSchedule({ ...input, extras: [first] })
      expect(both).not.toEqual(only)
      expect(loanSchedule({ ...input, extras: [first] })).toEqual(only)
      expect(loanSchedule({ ...input, extras: [] })).toEqual(loanSchedule(input))
    }
  })

  it('stillOwed with shorten extras', () => {
    const i = { principal: P, rateBp: 1200, count: 12, extras: [sh(3, 2_000_000), lo(5, 300_000)] }
    const s = loanSchedule(i)
    expect(stillOwed(i, 0)).toBe(P)
    expect(stillOwed(i, 3)).toBe(s.rows[2]!.balance - 2_000_000)
    expect(stillOwed(i, 4)).toBe(s.rows[3]!.balance)
    expect(stillOwed(i, 5)).toBe(s.rows[4]!.balance - 300_000)
    // after the term ends nothing is owed
    expect(stillOwed(i, s.lastPayment)).toBe(0)
    expect(stillOwed({ ...i, extras: [sh(3, 2_000_000)] }, 11)).toBe(0)
  })

  it('flags: lastPayment and paidOff without extras and with a lower payoff', () => {
    const s = loanSchedule({ principal: P, rateBp: 0, count: 5 })
    expect(s.lastPayment).toBe(5)
    expect(s.paidOff).toBe(false)
    const o = loanSchedule({ principal: P, rateBp: 0, count: 5, extras: [{ after: 2, amount: 6_000_000 }] })
    expect(o.paidOff).toBe(true)
    expect(o.lastPayment).toBe(2)
  })
})
