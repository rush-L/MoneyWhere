import { describe, expect, it } from 'vitest'
import { allSettled, computeEqual, computeExact, computePercentage, formatBp, leftoverRecipient, netBalances, parsePercentBp, positionOf, sameSplit, splitIsConsistent, suggestPayments, type Nets, type Participant, type SplitExpense, type SplitResult } from './split'

const A: Participant = { id: 'a', name: 'Alice' }
const B: Participant = { id: 'b', name: 'Bella' }
const C: Participant = { id: 'c', name: 'Charlie' }
const names: Record<string, string> = { a: 'Alice', b: 'Bella', c: 'Charlie', d: 'Dana' }
const nameOf = (id: string) => names[id] ?? id
const shares = (r: SplitResult) => {
  if (!r.ok) throw new Error(r.error)
  return Object.fromEntries(r.split.shares.map((s) => [s.user_id, s.amount_minor]))
}
const sum = (r: SplitResult) => (r.ok ? r.split.shares.reduce((t, s) => t + s.amount_minor, 0) : NaN)

describe('computeEqual', () => {
  it('divides evenly when it can', () => {
    const r = computeEqual(9000, [A, B, C], 'a')
    expect(shares(r)).toEqual({ a: 3000, b: 3000, c: 3000 })
    expect(r.ok && r.leftover).toBeNull()
  })
  it('gives the leftover centavos to the payer who takes part (1 centavo)', () => {
    const r = computeEqual(10000, [A, B, C], 'a') // 100.00 / 3
    expect(shares(r)).toEqual({ a: 3334, b: 3333, c: 3333 })
    expect(r.ok && r.leftover).toEqual({ userId: 'a', minor: 1 })
    expect(sum(r)).toBe(10000)
  })
  it('gives 2 leftover centavos to the payer too', () => {
    const r = computeEqual(10001, [A, B, C], 'b') // 100.01 / 3 -> 33.33 each, 2 left
    expect(shares(r)).toEqual({ a: 3333, b: 3335, c: 3333 })
    expect(sum(r)).toBe(10001)
  })
  it('gives the leftover to the first participant by name when the payer is not in the split', () => {
    const r = computeEqual(10000, [C, B], 'a') // Bella sorts before Charlie
    expect(shares(r)).toEqual({ b: 5000, c: 5000 })
    const r2 = computeEqual(10001, [C, B, A], 'x') // Alice first
    expect(shares(r2)).toEqual({ a: 3335, b: 3333, c: 3333 })
    const r3 = computeEqual(10001, [C, B], null)
    expect(shares(r3)).toEqual({ b: 5001, c: 5000 })
  })
  it('PHP 0.01 among 2: the payer takes it, the other has 0.00', () => {
    expect(shares(computeEqual(1, [A, B], 'b'))).toEqual({ a: 0, b: 1 })
    expect(shares(computeEqual(1, [A, B], 'c'))).toEqual({ a: 1, b: 0 })
  })
  it('one participant owns the whole amount (Bella paid for Alice)', () => {
    expect(shares(computeEqual(5000, [A], 'b'))).toEqual({ a: 5000 })
  })
  it('refuses nobody and a zero amount', () => {
    expect(computeEqual(100, [], 'a').ok).toBe(false)
    expect(computeEqual(0, [A], 'a').ok).toBe(false)
  })
  it('always adds up, for many sizes', () => {
    for (let amount = 1; amount < 300; amount += 7) for (const n of [1, 2, 3, 4, 7]) {
      const ps = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `N${i}` }))
      expect(sum(computeEqual(amount, ps, 'p1'))).toBe(amount)
    }
  })
  it('ties on the same name fall back to the id', () => {
    expect(leftoverRecipient([{ id: 'z', name: 'Sam' }, { id: 'y', name: 'Sam' }], null)).toBe('y')
  })
})

describe('computePercentage', () => {
  it('uses two-decimal percentages, rounds down and gives the leftover to the payer', () => {
    const r = computePercentage(10000, [{ ...A, bp: 3333 }, { ...B, bp: 3333 }, { ...C, bp: 3334 }], 'b')
    // 33.33% -> 3333, 33.33% -> 3333, 33.34% -> 3334 = 10000: no leftover
    expect(shares(r)).toEqual({ a: 3333, b: 3333, c: 3334 })
    const r2 = computePercentage(999, [{ ...A, bp: 3333 }, { ...B, bp: 6667 }], 'a') // 332.9967 -> 332, 666.0033 -> 666: 1 left
    expect(shares(r2)).toEqual({ a: 333, b: 666 })
    expect(r2.ok && r2.leftover).toEqual({ userId: 'a', minor: 1 })
    expect(r2.ok && r2.split.shares.map((s) => s.percentage_bp)).toEqual([3333, 6667])
  })
  it('the leftover goes to the first participant by name when the payer is out', () => {
    const r = computePercentage(1001, [{ ...C, bp: 5000 }, { ...B, bp: 5000 }], 'a') // 500 + 500, 1 left to Bella
    expect(shares(r)).toEqual({ b: 501, c: 500 })
  })
  it('refuses percentages that do not make 100, or are out of range', () => {
    expect(computePercentage(1000, [{ ...A, bp: 5000 }, { ...B, bp: 4999 }], 'a')).toEqual({ ok: false, error: 'Percentages must add up to 100% (now 99.99%).' })
    expect(computePercentage(1000, [{ ...A, bp: 10001 }], 'a').ok).toBe(false)
    expect(computePercentage(1000, [{ ...A, bp: -1 }, { ...B, bp: 10001 }], 'a').ok).toBe(false)
  })
  it('does not overflow on very large amounts', () => {
    const big = Number.MAX_SAFE_INTEGER
    const r = computePercentage(big, [{ ...A, bp: 3333 }, { ...B, bp: 6667 }], 'a')
    expect(sum(r)).toBe(big)
  })
  it('allows 0% and 100%', () => {
    expect(shares(computePercentage(500, [{ ...A, bp: 10000 }, { ...B, bp: 0 }], 'a'))).toEqual({ a: 500, b: 0 })
  })
})

describe('computeExact', () => {
  it('accepts amounts that add up exactly', () => {
    expect(shares(computeExact(10000, [{ id: 'a', amount: 2500 }, { id: 'b', amount: 7500 }]))).toEqual({ a: 2500, b: 7500 })
  })
  it('refuses a total that is short or over, with both figures named', () => {
    expect(computeExact(10000, [{ id: 'a', amount: 2500 }, { id: 'b', amount: 7400 }])).toEqual({ ok: false, error: 'The shares add up to ₱99.00, but the amount is ₱100.00.' })
    expect(computeExact(10000, [{ id: 'a', amount: 10001 }]).ok).toBe(false)
  })
  it('refuses a negative share and nobody', () => {
    expect(computeExact(10000, [{ id: 'a', amount: -1 }, { id: 'b', amount: 10001 }]).ok).toBe(false)
    expect(computeExact(10000, []).ok).toBe(false)
  })
})

describe('splitIsConsistent / sameSplit / percent text', () => {
  it('checks the sum, negatives and duplicates', () => {
    expect(splitIsConsistent(100, { method: 'exact', shares: [{ user_id: 'a', amount_minor: 60 }, { user_id: 'b', amount_minor: 40 }] })).toBe(true)
    expect(splitIsConsistent(100, { method: 'exact', shares: [{ user_id: 'a', amount_minor: 60 }] })).toBe(false)
    expect(splitIsConsistent(100, { method: 'exact', shares: [{ user_id: 'a', amount_minor: 50 }, { user_id: 'a', amount_minor: 50 }] })).toBe(false)
    expect(splitIsConsistent(100, { method: 'exact', shares: [{ user_id: null, amount_minor: 50 }, { user_id: null, amount_minor: 50 }] })).toBe(true) // several deleted accounts
    expect(splitIsConsistent(100, { method: 'exact', shares: [{ user_id: 'a', amount_minor: -10 }, { user_id: 'b', amount_minor: 110 }] })).toBe(false)
  })
  it('compares splits regardless of order', () => {
    const x = { method: 'equal' as const, shares: [{ user_id: 'a', amount_minor: 1 }, { user_id: 'b', amount_minor: 2 }] }
    expect(sameSplit(x, { ...x, shares: [...x.shares].reverse() })).toBe(true)
    expect(sameSplit(x, { ...x, method: 'exact' })).toBe(false)
    expect(sameSplit(null, undefined)).toBe(true)
    expect(sameSplit(x, null)).toBe(false)
  })
  it('parses and formats percentages with two decimals', () => {
    expect(parsePercentBp('33.33')).toBe(3333)
    expect(parsePercentBp('50')).toBe(5000)
    expect(parsePercentBp('100')).toBe(10000)
    expect(parsePercentBp('0.5')).toBe(50)
    for (const bad of ['', '100.01', '101', '-1', '1.234', 'abc', '1,5']) expect(parsePercentBp(bad)).toBeNull()
    expect([3333, 5000, 5050, 10000, 0, 1].map(formatBp)).toEqual(['33.33', '50', '50.5', '100', '0', '0.01'])
  })
})

const exp = (payer: string | null, ...s: [string | null, number][]): SplitExpense => ({ id: crypto.randomUUID(), method: 'exact', payer, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const settle = (payer: string | null, receiver: string | null, amount_minor: number) => ({ payer_user_id: payer, receiver_user_id: receiver, amount_minor })
const net = (n: Nets, id: string | null) => n.get(id) ?? 0
const total = (n: Nets) => [...n.values()].reduce((t, x) => t + x, 0)

describe('netBalances', () => {
  it('the payer is owed the others\' shares; their own share moves nothing (payer in the split)', () => {
    const n = netBalances([exp('a', ['a', 3334], ['b', 3333], ['c', 3333])], [])
    expect([net(n, 'a'), net(n, 'b'), net(n, 'c')]).toEqual([6666, -3333, -3333])
  })
  it('the payer need not take part (Bella paid for Alice)', () => {
    const n = netBalances([exp('b', ['a', 5000])], [])
    expect([net(n, 'a'), net(n, 'b')]).toEqual([-5000, 5000])
  })
  it('a payer who is the only participant has no effect', () => {
    expect(netBalances([exp('a', ['a', 5000])], []).size).toBe(0)
  })
  it('combines several expenses and settlements, and the nets add up to zero', () => {
    const n = netBalances(
      [exp('a', ['a', 2000], ['b', 2000], ['c', 2000]), exp('b', ['a', 1500], ['b', 500]), exp('c', ['a', 700], ['c', 300])],
      [settle('b', 'a', 1000), settle('c', 'a', 400)],
    )
    expect(total(n)).toBe(0)
    // a: +4000 -1500 -700 +... settlements received -1400 = 400; b: -2000 +1500 +1000 = 500; c: -2000 +700 +400 = -900
    expect([net(n, 'a'), net(n, 'b'), net(n, 'c')]).toEqual([400, 500, -900])
  })
  it('a settlement larger than the debt turns the balance around', () => {
    const base = netBalances([exp('a', ['a', 0], ['b', 3000])], [])
    expect([net(base, 'a'), net(base, 'b')]).toEqual([3000, -3000])
    const exact = netBalances([exp('a', ['b', 3000])], [settle('b', 'a', 3000)])
    expect(allSettled(exact)).toBe(true)
    const over = netBalances([exp('a', ['b', 3000])], [settle('b', 'a', 4000)])
    expect([net(over, 'a'), net(over, 'b')]).toEqual([-1000, 1000]) // now a owes b
    expect(positionOf(over, 'a')).toEqual({ state: 'owes', amount: 1000 })
    expect(positionOf(over, 'b')).toEqual({ state: 'owed', amount: 1000 })
  })
  it('former members keep their balance; a deleted account (null) is its own bucket and the rest still add up', () => {
    const n = netBalances([exp('a', ['a', 1000], ['gone', 2000], [null, 3000]), exp(null, ['a', 500], ['b', 700])], [settle(null, 'a', 100)])
    expect(total(n)).toBe(0)
    expect(net(n, 'gone')).toBe(-2000)
    expect(net(n, null)).toBe(-3000 + 1200 + 100) // owes 3000 to a, is owed 500+700 by a and b, paid 100 to a
    expect(net(n, 'a')).toBe(5000 - 500 - 100)
  })
  it('zero-amount shares and several null participants are fine', () => {
    const n = netBalances([exp('a', ['a', 100], ['b', 0], [null, 50], [null, 50])], [])
    expect(net(n, 'a')).toBe(100)
    expect(net(n, null)).toBe(-100)
    expect(n.has('b')).toBe(false)
  })
  it('all zero is all settled', () => {
    expect(allSettled(netBalances([], []))).toBe(true)
    expect(positionOf(netBalances([], []), 'a')).toEqual({ state: 'settled' })
  })
  it('refuses unsafe sums', () => {
    expect(() => netBalances([exp('a', ['b', Number.MAX_SAFE_INTEGER]), exp('a', ['b', 1])], [])).toThrow(RangeError)
  })
})

describe('suggestPayments', () => {
  const nets = (o: Record<string, number>): Nets => new Map(Object.entries(o))
  it('is empty when everything is settled', () => {
    expect(suggestPayments(nets({ a: 0, b: 0 }), nameOf)).toEqual([])
    expect(suggestPayments(new Map(), nameOf)).toEqual([])
  })
  it('one debtor pays one creditor', () => {
    expect(suggestPayments(nets({ a: 3000, b: -3000 }), nameOf)).toEqual([{ from: 'b', to: 'a', amount: 3000 }])
  })
  it('matches the largest debtor with the largest creditor and clears every net', () => {
    const n = nets({ a: 5000, b: 1000, c: -4000, d: -2000 })
    const p = suggestPayments(n, nameOf)
    expect(p).toEqual([{ from: 'c', to: 'a', amount: 4000 }, { from: 'd', to: 'a', amount: 1000 }, { from: 'd', to: 'b', amount: 1000 }])
    const after = new Map(n)
    for (const x of p) { after.set(x.from, (after.get(x.from) ?? 0) + x.amount); after.set(x.to, (after.get(x.to) ?? 0) - x.amount) }
    expect([...after.values()].every((v) => v === 0)).toBe(true)
  })
  it('uses at most (people - 1) payments for a simple chain', () => {
    expect(suggestPayments(nets({ a: 3000, b: 0, c: -3000 }), nameOf)).toHaveLength(1)
    expect(suggestPayments(nets({ a: 6000, b: -2000, c: -2000, d: -2000 }), nameOf)).toHaveLength(3)
  })
  it('breaks ties by display name, then user id, deterministically', () => {
    const p = suggestPayments(nets({ b: -1000, c: -1000, a: 1000, d: 1000 }), nameOf)
    expect(p).toEqual([{ from: 'b', to: 'a', amount: 1000 }, { from: 'c', to: 'd', amount: 1000 }])
    const reversed = suggestPayments(new Map([...nets({ b: -1000, c: -1000, a: 1000, d: 1000 })].reverse()), nameOf)
    expect(reversed).toEqual(p)
    const same = () => 'Sam'
    expect(suggestPayments(nets({ y: -1000, x: -1000, p: 2000 }), same)).toEqual([{ from: 'x', to: 'p', amount: 1000 }, { from: 'y', to: 'p', amount: 1000 }])
  })
  it('leaves a deleted account out: nobody can settle with it', () => {
    const n: Nets = new Map<string | null, number>([['a', 3000], [null, -3000]])
    expect(suggestPayments(n, nameOf)).toEqual([])
    const m: Nets = new Map<string | null, number>([['a', 5000], ['b', -2000], [null, -3000]])
    expect(suggestPayments(m, nameOf)).toEqual([{ from: 'b', to: 'a', amount: 2000 }])
  })
  it('former members (ids not among the members) are still suggested', () => {
    expect(suggestPayments(nets({ a: 1000, ghost: -1000 }), nameOf)).toEqual([{ from: 'ghost', to: 'a', amount: 1000 }])
  })
})
