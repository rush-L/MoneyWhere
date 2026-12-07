import { describe, expect, it } from 'vitest'
import type { Participant } from '../../domain/finance'
import { buildSplit, EMPTY_SPLIT, type SplitFormState } from '../split/splitForm'
import type { SplitData } from '../../domain/finance'
import { convertFeePreview, convertFeeSplitState, FEE_SPLIT_NOT_SAVED, feeSplitPreview, feeSplitState } from './installmentSplit'

const people: Participant[] = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ben' }, { id: 'c', name: 'Cy' }]
const equal: SplitFormState = { ...EMPTY_SPLIT, choice: 'equal', included: ['a', 'b', 'c'] }

describe('feeSplitState', () => {
  it('Equal stays Equal among the same people', () => {
    expect(feeSplitState({ ...equal, included: ['a', 'c'] })).toMatchObject({ choice: 'equal', included: ['a', 'c'] })
  })
  it('Percentages carry over with the same percentages', () => {
    const p: SplitFormState = { ...EMPTY_SPLIT, choice: 'percentage', included: ['a', 'b'], percent: { a: '60', b: '40' } }
    expect(feeSplitState(p)).toMatchObject({ choice: 'percentage', included: ['a', 'b'], percent: { a: '60', b: '40' } })
  })
  it('Exact amounts become Equal among the same people, with no typed amounts', () => {
    const e: SplitFormState = { ...EMPTY_SPLIT, choice: 'exact', included: ['a', 'b'], exact: { a: '7000', b: '3000' }, exactBase: 1000000 }
    expect(feeSplitState(e)).toEqual({ ...EMPTY_SPLIT, choice: 'equal', included: ['a', 'b'] })
  })
  it('Not split, and keep, give no split', () => {
    expect(feeSplitState(EMPTY_SPLIT).choice).toBe('none')
    expect(feeSplitState({ ...EMPTY_SPLIT, choice: 'keep' }).choice).toBe('none')
  })
  it('does not share arrays with the purchase state', () => {
    const f = feeSplitState(equal)
    f.included.push('x')
    expect(equal.included).toEqual(['a', 'b', 'c'])
  })
})

describe('the fee split built from it', () => {
  it('leftover centavos go to the payer: fee 1.00 among 3', () => {
    const r = buildSplit(feeSplitState(equal), 100, 'b', people, null)
    expect(r.ok && r.split?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['a', 33], ['b', 34], ['c', 33]])
  })
  it('Exact purchase gives an Equal fee', () => {
    const e: SplitFormState = { ...EMPTY_SPLIT, choice: 'exact', included: ['a', 'b'], exact: { a: '7000', b: '3000' }, exactBase: 1000000 }
    const r = buildSplit(feeSplitState(e), 30001, 'a', people, null)
    expect(r.ok && r.split).toMatchObject({ method: 'equal' })
    expect(r.ok && r.split?.shares.map((s) => s.amount_minor)).toEqual([15001, 15000])
  })
  it('Not split gives no split', () => {
    expect(buildSplit(feeSplitState(EMPTY_SPLIT), 30000, 'a', people, null)).toEqual({ ok: true, split: null, leftover: null })
  })
  it('33.33 / 33.33 / 33.34 on an odd fee keeps the shares adding up to the fee', () => {
    const p: SplitFormState = { ...EMPTY_SPLIT, choice: 'percentage', included: ['a', 'b', 'c'], percent: { a: '33.33', b: '33.33', c: '33.34' } }
    const r = buildSplit(feeSplitState(p), 30001, 'a', people, null)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.split?.method).toBe('percentage')
      expect(r.split!.shares.reduce((t, s) => t + s.amount_minor, 0)).toBe(30001)
    }
  })
})

describe('feeSplitPreview', () => {
  it('names the method and the number of people', () => {
    expect(feeSplitPreview(equal, 30000)).toBe('Fee ₱300.00: split equally among 3')
    expect(feeSplitPreview({ ...EMPTY_SPLIT, choice: 'exact', included: ['a', 'b'] }, 30000)).toBe('Fee ₱300.00: split equally among 2')
    expect(feeSplitPreview({ ...EMPTY_SPLIT, choice: 'percentage', included: ['a', 'b'] }, 30000)).toBe('Fee ₱300.00: split by percentage among 2')
    expect(feeSplitPreview(EMPTY_SPLIT, 30000)).toBe('Fee ₱300.00: not split')
  })
  it('is null without a fee', () => {
    expect(feeSplitPreview(equal, 0)).toBeNull()
  })
})

describe('convertFeeSplitState (spec 9.5, path 2)', () => {
  const data = (method: SplitData['method'], ...s: [string | null, number, number?][]): SplitData => ({ method, shares: s.map(([user_id, amount_minor, bp]) => ({ user_id, amount_minor, ...(bp !== undefined ? { percentage_bp: bp } : {}) })) })
  it('Equal and Percentage keep their participants (and percentages)', () => {
    expect(convertFeeSplitState(data('equal', ['a', 50], ['b', 50]), people)).toEqual({ state: { ...EMPTY_SPLIT, choice: 'equal', included: ['a', 'b'] }, notes: [] })
    expect(convertFeeSplitState(data('percentage', ['a', 70, 7000], ['b', 30, 3000]), people)).toEqual({ state: { ...EMPTY_SPLIT, choice: 'percentage', included: ['a', 'b'], percent: { a: '70', b: '30' } }, notes: [] })
  })
  it('Exact becomes Equal among the same people', () => {
    expect(convertFeeSplitState(data('exact', ['a', 700], ['c', 300]), people).state).toEqual({ ...EMPTY_SPLIT, choice: 'equal', included: ['a', 'c'] })
  })
  it('an unsplit expense gives Not split, without a note', () => {
    expect(convertFeeSplitState(null, people)).toEqual({ state: EMPTY_SPLIT, notes: [] })
  })
  it('a split not known on this device starts Not split with its note, never a guess', () => {
    expect(convertFeeSplitState(undefined, people)).toEqual({ state: EMPTY_SPLIT, notes: [FEE_SPLIT_NOT_SAVED] })
  })
  it('an unknown member list starts Not split', () => {
    expect(convertFeeSplitState(data('equal', ['a', 50], ['b', 50]), null).state).toEqual(EMPTY_SPLIT)
  })
  it('drops a former member and a deleted account with the notes; Equal is then among the rest', () => {
    const r = convertFeeSplitState(data('equal', ['a', 40], ['gone', 30], [null, 30]), people)
    expect(r.state).toEqual({ ...EMPTY_SPLIT, choice: 'equal', included: ['a'] })
    expect(r.notes).toEqual(["Former member is no longer a member and was left out of the fee's split.", "A deleted account is no longer a member and was left out of the fee's split."])
  })
  it('Percentage keeps the remaining percentages: the fee then does not add up (Y% still to assign) until fixed', () => {
    const r = convertFeeSplitState(data('percentage', ['a', 60, 6000], ['gone', 40, 4000]), people)
    expect(r.state).toMatchObject({ choice: 'percentage', included: ['a'], percent: { a: '60' } })
    expect(buildSplit(r.state, 30000, 'a', people, null).ok).toBe(false)
  })
  it('nobody left gives Not split with the notes', () => {
    const r = convertFeeSplitState(data('equal', ['gone', 50], [null, 50]), people)
    expect(r.state).toEqual(EMPTY_SPLIT)
    expect(r.notes).toHaveLength(2)
  })
  it('the fee shares use the usual rounding and leftover to the fee payer', () => {
    const r = convertFeeSplitState(data('exact', ['a', 700], ['b', 300], ['c', 1]), people)
    const built = buildSplit(r.state, 100, 'b', people, null)
    expect(built.ok && built.split?.shares.map((x) => [x.user_id, x.amount_minor])).toEqual([['a', 33], ['b', 34], ['c', 33]])
  })
  it('the preview names the chosen method as it will be saved', () => {
    expect(convertFeePreview({ ...EMPTY_SPLIT, choice: 'equal', included: ['a', 'b', 'c'] }, 30000)).toBe('Fee ₱300.00: split equally among 3')
    expect(convertFeePreview({ ...EMPTY_SPLIT, choice: 'exact', included: ['a', 'b'] }, 30000)).toBe('Fee ₱300.00: split by exact amounts among 2')
    expect(convertFeePreview(EMPTY_SPLIT, 30000)).toBe('Fee ₱300.00: not split')
    expect(convertFeePreview(equal, 0)).toBeNull()
  })
})
