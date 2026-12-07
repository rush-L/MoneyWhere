import { describe, expect, it } from 'vitest'
import { allSettled, computeEqual, computeExact, computePercentage, formatBp, leftoverRecipient, netBalances, pairBalances, pairDetail, parsePercentBp, positionOf, sameSplit, splitIsConsistent, suggestPayments, type Nets, type Participant, type SplitExpense, type SplitResult } from './split'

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
describe('pairBalances / pairDetail (spec 9.6)', () => {
  const ex = (id: string, payer: string | null, date: string | undefined, ...s: [string | null, number][]): SplitExpense => ({ id, method: 'exact', payer, ...(date ? { date } : {}), shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
  const st = (id: string, payer: string | null, receiver: string | null, amount_minor: number, date = '2026-11-01') => ({ id, payer_user_id: payer, receiver_user_id: receiver, amount_minor, date })
  const amountOf = (pairs: ReturnType<typeof pairBalances>, a: string | null, b: string | null) => pairs.find((p) => p.a === a && p.b === b)?.amount

  it('splits paid by either side net against each other; a positive pair means the second person owes the first', () => {
    const pairs = pairBalances([ex('t1', 'a', undefined, ['b', 3000]), ex('t2', 'b', undefined, ['a', 1200])], [])
    expect(pairs).toEqual([{ a: 'a', b: 'b', amount: 1800 }])
    expect(pairBalances([ex('t1', 'b', undefined, ['a', 500])], [])).toEqual([{ a: 'a', b: 'b', amount: -500 }])
  })
  it('settlements count in both directions', () => {
    const e = [ex('t1', 'a', undefined, ['b', 3000])]
    expect(pairBalances(e, [st('s1', 'b', 'a', 1000)])).toEqual([{ a: 'a', b: 'b', amount: 2000 }])
    expect(pairBalances(e, [st('s1', 'a', 'b', 500)])).toEqual([{ a: 'a', b: 'b', amount: 3500 }]) // a paid b: turns the balance further
    expect(pairBalances(e, [st('s1', 'b', 'a', 3000)])).toEqual([]) // zero pairs are dropped
  })
  it("the payer's own share and zero shares count in no pair", () => {
    expect(pairBalances([ex('t1', 'a', undefined, ['a', 4000], ['b', 0])], [])).toEqual([])
    expect(pairBalances([ex('t1', 'a', undefined, ['a', 4000], ['b', 1000])], [])).toEqual([{ a: 'a', b: 'b', amount: 1000 }])
  })
  it('a deleted account (null) is a party, sorted first, and keeps its own pair with each member', () => {
    const pairs = pairBalances([ex('t1', 'a', undefined, [null, 700], ['b', 300]), ex('t2', null, undefined, ['b', 200])], [st('s1', null, 'a', 100)])
    expect(pairs).toEqual([{ a: null, b: 'a', amount: -600 }, { a: null, b: 'b', amount: 200 }, { a: 'a', b: 'b', amount: 300 }])
    expect(amountOf(pairs, null, 'a')).toBe(-600) // a is owed 700 by the deleted account, who paid back 100
  })
  it('is returned in a fixed order whatever the input order', () => {
    const e = [ex('t1', 'c', undefined, ['a', 100], ['b', 200]), ex('t2', 'b', undefined, ['a', 300])]
    const keys = (p: ReturnType<typeof pairBalances>) => p.map((x) => `${x.a}${x.b}`)
    expect(keys(pairBalances(e, []))).toEqual(['ab', 'ac', 'bc'])
    expect(keys(pairBalances([...e].reverse(), []))).toEqual(['ab', 'ac', 'bc'])
  })
  it("property: each member's pairs add up to their net, and the pairs add up to zero", () => {
    const fixtures: [SplitExpense[], ReturnType<typeof st>[]][] = [
      [[ex('1', 'a', undefined, ['a', 1000], ['b', 2000], ['c', 3000])], []],
      [[ex('1', 'a', undefined, ['b', 2000], ['c', 3000]), ex('2', 'b', undefined, ['a', 700], ['c', 1]), ex('3', 'c', undefined, ['a', 5], ['b', 6])], [st('s1', 'b', 'a', 900), st('s2', 'a', 'c', 40)]],
      [[ex('1', null, undefined, ['a', 10], [null, 5], ['b', 20]), ex('2', 'a', undefined, [null, 33], [null, 2], ['b', 0])], [st('s1', null, 'b', 7), st('s2', 'a', null, 11)]],
      [[ex('1', 'a', undefined, ['b', 100]), ex('2', 'b', undefined, ['a', 100])], [st('s1', 'a', 'b', 50), st('s2', 'b', 'a', 50)]],
      [[], [st('s1', 'a', 'b', 999)]],
    ]
    for (const [e, s] of fixtures) {
      const nets = netBalances(e, s)
      const pairs = pairBalances(e, s)
      const sumFor = (id: string | null) => pairs.reduce((t, p) => (p.a === id ? t + p.amount : p.b === id ? t - p.amount : t), 0)
      for (const id of new Set([...nets.keys(), ...pairs.flatMap((p) => [p.a, p.b])])) expect(sumFor(id)).toBe(nets.get(id) ?? 0)
      expect(pairs.every((p) => p.amount !== 0 && Number.isSafeInteger(p.amount))).toBe(true)
    }
  })
  it('detail lists only the pair, newest first with ties by id, adding several shares of one person', () => {
    const e: SplitExpense[] = [
      { ...ex('t1', 'a', '2026-11-02', ['b', 1000], ['c', 9]), note: 'Dinner', category_id: 'cat1' },
      ex('t2', 'b', '2026-11-05', ['a', 400], ['a', 100], ['b', 77]),
      ex('t3', 'c', '2026-11-09', ['a', 5], ['b', 6]), // other people: not listed
      ex('t4', 'a', undefined, ['b', 50]),
      ex('t5', 'a', '2026-11-02', ['b', 25]),
    ]
    const s = [st('s1', 'b', 'a', 300, '2026-11-03'), st('s2', 'c', 'a', 1, '2026-11-04')]
    const d = pairDetail(e, s, 'a', 'b')
    expect(d.map((x) => `${x.kind}:${x.id}`)).toEqual(['expense:t2', 'settlement:s1', 'expense:t1', 'expense:t5', 'expense:t4'])
    expect(d[0]).toMatchObject({ creditor: 'b', debtor: 'a', amount: 500 })
    expect(d[2]).toMatchObject({ creditor: 'a', debtor: 'b', amount: 1000, note: 'Dinner', category_id: 'cat1' })
    expect(d[3]).toMatchObject({ note: null, category_id: null })
    expect(d[1]).toEqual({ kind: 'settlement', id: 's1', date: '2026-11-03', payer: 'b', receiver: 'a', amount: 300 })
    expect(pairDetail(e, s, 'b', 'a').map((x) => x.id)).toEqual(d.map((x) => x.id)) // same either way round
  })
  it('detail items add up to the pair amount', () => {
    const e = [ex('t1', 'a', '2026-11-02', ['b', 1000]), ex('t2', 'b', '2026-11-05', ['a', 400])]
    const s = [st('s1', 'b', 'a', 300)]
    const total = pairDetail(e, s, 'a', 'b').reduce((t, x) => t + (x.kind === 'expense' ? (x.creditor === 'a' ? x.amount : -x.amount) : x.payer === 'a' ? x.amount : -x.amount), 0)
    expect(total).toBe(pairBalances(e, s)[0]!.amount)
  })
  it('detail for a deleted account pairs the null party', () => {
    const d = pairDetail([ex('t1', 'a', '2026-11-02', [null, 70])], [st('s1', null, 'a', 20)], 'a', null)
    expect(d.map((x) => x.id)).toEqual(['t1', 's1']) // newest first
  })
})

describe('split incomes (spec 9.6): the receiver owes the other participants', () => {
  const tx = (id: string, type: 'expense' | 'income', payer: string | null, date: string | undefined, ...s: [string | null, number][]): SplitExpense => ({ id, type, method: 'exact', payer, ...(date ? { date } : {}), shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
  const st = (id: string, payer: string | null, receiver: string | null, amount_minor: number, date = '2026-11-01') => ({ id, payer_user_id: payer, receiver_user_id: receiver, amount_minor, date })

  it('nets are the opposite sign of an expense: Bella received 1000 split equally with Alice, so Bella owes Alice 500', () => {
    const income = tx('i1', 'income', 'b', undefined, ['a', 500], ['b', 500])
    const nets = netBalances([income], [])
    expect(nets.get('b')).toBe(-500)
    expect(nets.get('a')).toBe(500)
    const asExpense = netBalances([{ ...income, type: 'expense' }], [])
    expect(asExpense.get('b')).toBe(500)
    expect(asExpense.get('a')).toBe(-500)
  })
  it('a receiver who is not in the split owes every participant their share', () => {
    const nets = netBalances([tx('i1', 'income', 'b', undefined, ['a', 300], ['c', 700])], [])
    expect(nets.get('b')).toBe(-1000)
    expect(nets.get('a')).toBe(300)
    expect(nets.get('c')).toBe(700)
  })
  it('pairs: the participant is owed by the receiver (a positive pair means the second person owes the first)', () => {
    expect(pairBalances([tx('i1', 'income', 'b', undefined, ['a', 500], ['b', 500])], [])).toEqual([{ a: 'a', b: 'b', amount: 500 }])
    expect(pairBalances([tx('i1', 'income', 'a', undefined, ['b', 500])], [])).toEqual([{ a: 'a', b: 'b', amount: -500 }])
  })
  it('a split income and a split expense between the same two net against each other', () => {
    const e = [tx('e1', 'expense', 'a', undefined, ['b', 800]), tx('i1', 'income', 'a', undefined, ['b', 300])]
    expect(pairBalances(e, [])).toEqual([{ a: 'a', b: 'b', amount: 500 }])
    expect(netBalances(e, []).get('a')).toBe(500)
  })
  it('mixed expenses, incomes and settlements: nets add up to zero and each member pairs add up to their net', () => {
    const e: SplitExpense[] = [
      tx('e1', 'expense', 'a', undefined, ['a', 1000], ['b', 2000], ['c', 3000]),
      tx('i1', 'income', 'b', undefined, ['a', 700], ['c', 1]),
      tx('i2', 'income', 'c', undefined, ['a', 5], ['b', 6], ['c', 9]),
      tx('i3', 'income', null, undefined, ['a', 10], [null, 5], ['b', 20]),
      tx('e2', 'expense', null, undefined, ['b', 12]),
    ]
    const s = [st('s1', 'b', 'a', 900), st('s2', 'a', 'c', 40)]
    const nets = netBalances(e, s)
    expect([...nets.values()].reduce((t, n) => t + n, 0)).toBe(0)
    const pairs = pairBalances(e, s)
    const sumFor = (id: string | null) => pairs.reduce((t, p) => (p.a === id ? t + p.amount : p.b === id ? t - p.amount : t), 0)
    for (const id of new Set([...nets.keys(), ...pairs.flatMap((p) => [p.a, p.b])])) expect(sumFor(id)).toBe(nets.get(id) ?? 0)
  })
  it('the leftover centavo sits in the receiver own share and so moves nothing; equal split of 1001 among a, b with b receiving', () => {
    const r = computeEqual(1001, [A, B], 'b')
    if (!r.ok) throw new Error(r.error)
    expect(r.leftover).toEqual({ userId: 'b', minor: 1 })
    const nets = netBalances([{ type: 'income', payer: 'b', ...r.split }], [])
    expect(nets.get('a')).toBe(500)
    expect(nets.get('b')).toBe(-500)
  })
  it('detail: an income line carries its type and the direction (creditor is the participant)', () => {
    const e = [tx('i1', 'income', 'b', '2026-11-05', ['a', 500]), tx('e1', 'expense', 'a', '2026-11-02', ['b', 100])]
    const d = pairDetail(e, [], 'a', 'b')
    expect(d[0]).toMatchObject({ kind: 'expense', type: 'income', id: 'i1', creditor: 'a', debtor: 'b', amount: 500 })
    expect(d[1]).toMatchObject({ type: 'expense', id: 'e1', creditor: 'a', debtor: 'b', amount: 100 })
    const total = d.reduce((t, x) => t + (x.kind === 'expense' ? (x.creditor === 'a' ? x.amount : -x.amount) : 0), 0)
    expect(total).toBe(pairBalances(e, [])[0]!.amount)
  })
})
