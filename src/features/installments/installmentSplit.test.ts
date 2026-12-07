import { describe, expect, it } from 'vitest'
import type { Participant } from '../../domain/finance'
import { buildSplit, EMPTY_SPLIT, type SplitFormState } from '../split/splitForm'
import { feeSplitPreview, feeSplitState } from './installmentSplit'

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
