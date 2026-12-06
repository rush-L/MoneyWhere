import { describe, expect, it } from 'vitest'
import type { Participant, SplitData } from '../../domain/finance'
import { buildSplit, stillToAssign } from '../split/splitForm'
import { leftOutNote, templateNeedsUpdate, templateSplitState, TEMPLATE_NOT_SAVED } from './recurringSplit'

const A: Participant = { id: 'a', name: 'Alice' }
const B: Participant = { id: 'b', name: 'Bella' }
const C: Participant = { id: 'c', name: 'Charlie' }
const people = [A, B, C]
const shares = (method: SplitData['method'], ...rows: [string | null, number, number?][]): SplitData => ({
  method,
  shares: rows.map(([user_id, amount_minor, bp]) => ({ user_id, amount_minor, ...(bp !== undefined ? { percentage_bp: bp } : {}) })),
})
const equal3 = shares('equal', ['a', 3334], ['b', 3333], ['c', 3333])
const built = (t: SplitData | null | undefined, ppl: Participant[] | null, amount: number, payer: string | null) => {
  const { state } = templateSplitState(t, ppl)
  return buildSplit(state, amount, payer, ppl ?? [], null)
}
const byUser = (b: ReturnType<typeof buildSplit>) => (b.ok ? Object.fromEntries((b.split?.shares ?? []).map((s) => [s.user_id, s.amount_minor])) : b.error)

describe('templateSplitState', () => {
  it('a template of current members starts as the same method with everyone, no notes', () => {
    const r = templateSplitState(equal3, people)
    expect(r.state).toMatchObject({ choice: 'equal', included: ['a', 'b', 'c'] })
    expect(r.notes).toEqual([])
    expect(byUser(built(equal3, people, 10000, 'a'))).toEqual({ a: 3334, b: 3333, c: 3333 })
  })
  it('Equal is recomputed for the form amount, and the leftover goes to the form payer', () => {
    expect(byUser(built(equal3, people, 10000, 'b'))).toEqual({ a: 3333, b: 3334, c: 3333 })
    expect(byUser(built(equal3, people, 20000, 'a'))).toEqual({ a: 6668, b: 6666, c: 6666 })
  })
  it('a participant who left is dropped with a note and Equal is recomputed among the rest', () => {
    const t = shares('equal', ['a', 5000], ['gone', 5000])
    const r = templateSplitState(t, people)
    expect(r.notes).toEqual([leftOutNote('Former member')])
    expect(r.notes[0]).toBe('Former member is no longer a member and was left out of this split.')
    expect(r.state.included).toEqual(['a'])
    expect(byUser(built(t, people, 10000, 'a'))).toEqual({ a: 10000 })
    expect(byUser(built(shares('equal', ['a', 4000], ['b', 3000], ['gone', 3000]), people, 10001, 'a'))).toEqual({ a: 5001, b: 5000 })
  })
  it('several leavers are numbered; a null user is the Deleted account', () => {
    const r = templateSplitState(shares('equal', ['a', 3000], ['x', 3000], ['y', 2000], [null, 2000]), people)
    expect(r.notes).toEqual([leftOutNote('Former member 1'), leftOutNote('Former member 2'), leftOutNote('Deleted account')])
    expect(templateSplitState(shares('equal', ['a', 5000], [null, 5000]), people).notes).toEqual([leftOutNote('Deleted account')])
  })
  it('Exact keeps the remaining amounts; the section shows what is still to assign and building the split refuses', () => {
    const t = shares('exact', ['a', 6000], ['b', 2500], ['gone', 1500])
    const { state, notes } = templateSplitState(t, people)
    expect(notes).toHaveLength(1)
    expect(state.exact).toEqual({ a: '60.00', b: '25.00' })
    expect(stillToAssign(state, 10000, people)).toBe('₱15.00 still to assign')
    expect(byUser(built(t, people, 10000, 'a'))).toMatch(/add up to ₱85\.00, but the amount is ₱100\.00/)
    // a changed amount asks for the amounts again
    expect(byUser(built(t, people, 12000, 'a'))).toMatch(/enter each person/i)
  })
  it('Exact whose participants are all current is accepted as it is', () => {
    const t = shares('exact', ['a', 6000], ['b', 4000])
    expect(byUser(built(t, people, 10000, 'a'))).toEqual({ a: 6000, b: 4000 })
  })
  it('Percentage keeps the remaining percentages; the section shows the percent still to assign and building the split refuses', () => {
    const t = shares('percentage', ['a', 5000, 5000], ['b', 2500, 2500], ['gone', 2500, 2500])
    const { state } = templateSplitState(t, people)
    expect(state.percent).toEqual({ a: '50', b: '25' })
    expect(stillToAssign(state, 10000, people)).toBe('25% still to assign')
    expect(byUser(built(t, people, 10000, 'a'))).toMatch(/add up to 100%/)
    const ok = shares('percentage', ['a', 6667, 6667], ['b', 3333, 3333])
    expect(byUser(built(ok, people, 10001, 'b'))).toEqual({ a: 6667, b: 3334 })
  })
  it('nobody left is Not split with the notes', () => {
    const r = templateSplitState(shares('equal', ['x', 5000], [null, 5000]), people)
    expect(r.state.choice).toBe('none')
    expect(r.notes).toHaveLength(2)
  })
  it('no template is Not split without a note', () => {
    expect(templateSplitState(null, people)).toMatchObject({ state: { choice: 'none' }, notes: [] })
  })
  it('a snapshot from before templates (undefined, not null) is Not split with its own note', () => {
    expect(templateSplitState(undefined, people)).toMatchObject({ state: { choice: 'none' }, notes: [TEMPLATE_NOT_SAVED] })
    expect(TEMPLATE_NOT_SAVED).toBe("This rule's split isn't saved on this device yet.")
  })
  it('without a saved member list it is Not split', () => {
    expect(templateSplitState(equal3, null)).toMatchObject({ state: { choice: 'none' }, notes: [] })
  })
})

describe('templateNeedsUpdate', () => {
  it('is true when a participant is not a current member or was deleted, and only when the member list is known', () => {
    const ids = new Set(['a', 'b', 'c'])
    expect(templateNeedsUpdate(equal3, ids)).toBe(false)
    expect(templateNeedsUpdate(shares('equal', ['a', 5000], ['gone', 5000]), ids)).toBe(true)
    expect(templateNeedsUpdate(shares('equal', ['a', 5000], [null, 5000]), ids)).toBe(true)
    expect(templateNeedsUpdate(shares('equal', ['a', 5000], ['gone', 5000]), null)).toBe(false)
    expect(templateNeedsUpdate(null, ids)).toBe(false)
    expect(templateNeedsUpdate(undefined, ids)).toBe(false)
  })
})
