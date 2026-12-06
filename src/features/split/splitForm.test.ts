import { describe, expect, it } from 'vitest'
import type { Participant, SplitData } from '../../domain/finance'
import { buildSplit, exactNeedsReentry, initialSplitState, parseMinorStrict, type SplitFormState } from './splitForm'

const A: Participant = { id: 'a', name: 'Alice' }
const B: Participant = { id: 'b', name: 'Bella' }
const C: Participant = { id: 'c', name: 'Charlie' }
const people = [A, B, C]
const state = (o: Partial<SplitFormState> = {}): SplitFormState => ({ choice: 'equal', included: ['a', 'b', 'c'], exact: {}, percent: {}, exactBase: null, ...o })
const stored = (m: Record<string, number>, method: SplitData['method'] = 'exact'): SplitData => ({ method, shares: Object.entries(m).map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const built = (b: ReturnType<typeof buildSplit>) => (b.ok ? Object.fromEntries((b.split?.shares ?? []).map((s) => [s.user_id, s.amount_minor])) : b.error)

describe('parseMinorStrict', () => {
  it('reads amounts and nothing else', () => {
    expect(parseMinorStrict('100.5')).toBe(10050)
    expect(parseMinorStrict(' 12 ')).toBe(1200)
    for (const bad of ['', 'x', '1.234', '1,000']) expect(parseMinorStrict(bad)).toBeNull()
  })
})

describe('initialSplitState', () => {
  it('a new expense in a Split wallet starts as Split equally among every current member', () => {
    expect(initialSplitState({ defaultEqual: true, existing: null, people })).toMatchObject({ choice: 'equal', included: ['a', 'b', 'c'] })
  })
  it('is Not split in a Shared Log wallet, for voice or linked entries, and while the members are unknown (offline, nothing saved)', () => {
    expect(initialSplitState({ defaultEqual: false, existing: null, people }).choice).toBe('none')
    expect(initialSplitState({ defaultEqual: true, existing: null, people: null }).choice).toBe('none')
    expect(initialSplitState({ defaultEqual: true, existing: null, people: [] }).choice).toBe('none')
  })
  it('editing keeps the stored split: method, people and typed shares', () => {
    const s = initialSplitState({ defaultEqual: false, existing: stored({ a: 2500, b: 7500 }), people })
    expect(s).toMatchObject({ choice: 'exact', included: ['a', 'b'], exact: { a: '25.00', b: '75.00' }, exactBase: 10000 })
    const p = initialSplitState({ defaultEqual: false, existing: { method: 'percentage', shares: [{ user_id: 'a', amount_minor: 3334, percentage_bp: 3334 }, { user_id: 'b', amount_minor: 6666, percentage_bp: 6666 }] }, people })
    expect(p).toMatchObject({ choice: 'percentage', percent: { a: '33.34', b: '66.66' } })
  })
  it('a split naming someone who left, a deleted account, or unknown members starts as Keep', () => {
    expect(initialSplitState({ defaultEqual: false, existing: stored({ a: 1, gone: 1 }), people }).choice).toBe('keep')
    expect(initialSplitState({ defaultEqual: false, existing: { method: 'equal', shares: [{ user_id: null, amount_minor: 2 }] }, people }).choice).toBe('keep')
    expect(initialSplitState({ defaultEqual: false, existing: stored({ a: 2 }), people: null }).choice).toBe('keep')
  })
  it('editing an unsplit expense starts as Not split, even in a Split wallet', () => {
    expect(initialSplitState({ defaultEqual: false, existing: null, people }).choice).toBe('none')
  })
})

describe('buildSplit', () => {
  it('Not split sends no split', () => {
    expect(buildSplit(state({ choice: 'none' }), 5000, 'a', people, null)).toEqual({ ok: true, split: null, leftover: null })
  })
  it('Split equally shows the stored shares with the leftover to the payer', () => {
    const b = buildSplit(state(), 10000, 'b', people, null)
    expect(built(b)).toEqual({ a: 3333, b: 3334, c: 3333 })
    expect(b.ok && b.leftover).toEqual({ userId: 'b', minor: 1 })
  })
  it('only the people who take part are in the split; the payer may be outside it', () => {
    expect(built(buildSplit(state({ included: ['a'] }), 5000, 'b', people, null))).toEqual({ a: 5000 })
    expect(built(buildSplit(state({ included: ['c', 'b'] }), 10001, 'a', people, null))).toEqual({ b: 5001, c: 5000 }) // payer outside: first by name (Bella)
  })
  it('changing the payer moves the leftover', () => {
    expect(built(buildSplit(state(), 10000, 'a', people, null))).toEqual({ a: 3334, b: 3333, c: 3333 })
    expect(built(buildSplit(state(), 10000, 'c', people, null))).toEqual({ a: 3333, b: 3333, c: 3334 })
  })
  it('refuses nobody and an amount that is not there yet', () => {
    expect(buildSplit(state({ included: [] }), 5000, 'a', people, null).ok).toBe(false)
    expect(buildSplit(state(), null, 'a', people, null)).toMatchObject({ ok: false })
    expect(buildSplit(state(), 0, 'a', people, null).ok).toBe(false)
  })
  it('Exact amounts must add up exactly', () => {
    const s = state({ choice: 'exact', included: ['a', 'b'], exact: { a: '25', b: '75' }, exactBase: 10000 })
    expect(built(buildSplit(s, 10000, 'a', people, null))).toEqual({ a: 2500, b: 7500 })
    expect(built(buildSplit({ ...s, exact: { a: '25', b: '74.99' } }, 10000, 'a', people, null))).toBe('The shares add up to ₱99.99, but the amount is ₱100.00.')
    expect(buildSplit({ ...s, exact: { a: '25', b: '' } }, 10000, 'a', people, null)).toMatchObject({ ok: false })
    expect(buildSplit({ ...s, exact: { a: '-1', b: '101' } }, 10000, 'a', people, null)).toMatchObject({ ok: false })
  })
  it('Exact asks for new amounts when the expense amount changed', () => {
    const s = state({ choice: 'exact', included: ['a', 'b'], exact: { a: '25', b: '75' }, exactBase: 10000 })
    expect(exactNeedsReentry(s, 12000)).toBe(true)
    expect(exactNeedsReentry(s, 10000)).toBe(false)
    expect(buildSplit(s, 12000, 'a', people, null)).toEqual({ ok: false, error: 'The amount changed. Enter each person’s share again.' })
    expect(exactNeedsReentry(state(), 12000)).toBe(false) // Equal recomputes by itself
  })
  it('Percentages take two decimals, add up to 100% and keep the basis points', () => {
    const s = state({ choice: 'percentage', included: ['a', 'b', 'c'], percent: { a: '33.33', b: '33.33', c: '33.34' } })
    const b = buildSplit(s, 10000, 'a', people, null)
    expect(built(b)).toEqual({ a: 3333, b: 3333, c: 3334 })
    expect(b.ok && b.split?.shares.map((x) => x.percentage_bp)).toEqual([3333, 3333, 3334])
    expect(buildSplit({ ...s, percent: { a: '50', b: '49.99', c: '0' } }, 10000, 'a', people, null)).toMatchObject({ ok: false })
    expect(buildSplit({ ...s, percent: { a: '33.333', b: '33.33', c: '33.34' } }, 10000, 'a', people, null)).toMatchObject({ ok: false })
  })
  it('Keep sends the stored split unchanged, only while the amount is unchanged', () => {
    const existing = stored({ a: 1000, gone: 2000 })
    expect(buildSplit(state({ choice: 'keep' }), 3000, 'a', people, existing)).toEqual({ ok: true, split: existing, leftover: null })
    expect(buildSplit(state({ choice: 'keep' }), 4000, 'a', people, existing)).toMatchObject({ ok: false })
    expect(buildSplit(state({ choice: 'keep' }), 3000, 'a', people, null)).toEqual({ ok: true, split: null, leftover: null })
  })
})
