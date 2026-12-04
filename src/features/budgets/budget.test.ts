import { describe, expect, it } from 'vitest'
import { summarizeBudgets } from '../../domain/finance'
import { budgetFromRow, budgetRows, currentMonth, defaultRollover, isMonth, monthLabel, notCarriedNote, parseBudget, shiftMonth, toRolloverBudget } from './budget'

describe('months', () => {
  it('shifts across year boundaries', () => {
    expect(shiftMonth('2026-12-01', 1)).toBe('2027-01-01')
    expect(shiftMonth('2026-01-01', -1)).toBe('2025-12-01')
    expect(shiftMonth('2026-10-01', 0)).toBe('2026-10-01')
  })
  it('labels', () => expect(monthLabel('2026-10-01')).toBe('October 2026'))
  it('currentMonth is first of the local month', () => expect(currentMonth(new Date(2026, 9, 31, 23, 59))).toBe('2026-10-01'))
  it('isMonth only accepts first-of-month', () => {
    expect(isMonth('2026-10-01')).toBe(true)
    for (const bad of ['2026-10-02', '2026-13-01', '2026-10', '', '2026-00-01']) expect(isMonth(bad)).toBe(false)
  })
})

describe('parseBudget', () => {
  const ok = { categoryId: 'food', month: '2026-10-01', amount: '8000' }
  const top = ['food']
  it('accepts and converts to minor units', () => expect(parseBudget(ok, top)).toEqual({ ok: true, value: { category_id: 'food', month: '2026-10-01', amount_minor: 800000, rollover: false } }))
  it('passes the owner rollover choice through', () => expect(parseBudget({ ...ok, rollover: true }, top)).toMatchObject({ ok: true, value: { rollover: true } }))
  it('rejects zero, negative, junk, fractions of a centavo', () => {
    for (const amount of ['0', '-5', 'abc', '', '1.234']) expect(parseBudget({ ...ok, amount }, top).ok).toBe(false)
  })
  it('rejects a non-top-level category and a bad month', () => {
    expect(parseBudget({ ...ok, categoryId: 'coffee' }, top).ok).toBe(false)
    expect(parseBudget({ ...ok, month: '2026-10-15' }, top).ok).toBe(false)
  })
})

describe('budgetFromRow', () => {
  it('maps columns', () => expect(budgetFromRow({ id: 'i', wallet_id: 'w', category_id: 'c', month: '2026-10-01', amount_minor: 5 })).toEqual({ id: 'i', walletId: 'w', categoryId: 'c', month: '2026-10-01', amountMinor: 5, rollover: false })) // a row without the field (saved before rollover) reads off
  it('reads the rollover setting', () => {
    const row = { id: 'i', wallet_id: 'w', category_id: 'c', month: '2026-10-01', amount_minor: 5 }
    expect(budgetFromRow({ ...row, rollover: true }).rollover).toBe(true)
    expect(budgetFromRow({ ...row, rollover: false }).rollover).toBe(false)
  })
})

describe('budgetRows', () => {
  const b = (id: string, categoryId: string, amountMinor: number) => ({ id, walletId: 'w', categoryId, month: '2026-11-01', amountMinor, rollover: false })
  it('pairs each budget with its status line, most used first', () => {
    const budgets = [b('b1', 'food', 100000), b('b2', 'bills', 50000), b('b3', 'fun', 20000)]
    const { lines } = summarizeBudgets(budgets, new Map([['food', 85000], ['bills', 10000], ['fun', 25000]]))
    const rows = budgetRows(budgets, lines)
    expect(rows.map((r) => r.budget.id)).toEqual(['b3', 'b1', 'b2']) // 125%, 85%, 20%
    expect(rows.map((r) => r.line.status)).toEqual(['exceeded', 'warning', 'normal'])
    expect(rows[0]!.line.categoryId).toBe(rows[0]!.budget.categoryId)
  })
  it('keeps zero-spend budgets and drops lines with no matching budget', () => {
    const budgets = [b('b1', 'food', 100000)]
    const { lines } = summarizeBudgets(budgets, new Map())
    expect(budgetRows(budgets, lines)).toHaveLength(1)
    expect(budgetRows([], lines)).toEqual([])
  })
})

describe('add-form default', () => {
  const mk = (categoryId: string, month: string, rollover: boolean) => ({ id: `${categoryId}${month}`, walletId: 'w', categoryId, month, amountMinor: 1, rollover })
  const all = [mk('food', '2026-09-01', true), mk('fun', '2026-09-01', false), mk('bills', '2026-08-01', true)]
  it("follows the same category's budget in the previous month", () => expect(defaultRollover(all, 'food', '2026-10-01')).toBe(true))
  it('is off when that budget has it off, when there is none, or only an older month has one', () => {
    expect(defaultRollover(all, 'fun', '2026-10-01')).toBe(false)
    expect(defaultRollover(all, 'transport', '2026-10-01')).toBe(false)
    expect(defaultRollover(all, 'bills', '2026-10-01')).toBe(false)
  })
  it('looks across a year boundary and ignores other categories', () => {
    expect(defaultRollover([mk('food', '2026-12-01', true)], 'food', '2027-01-01')).toBe(true)
    expect(defaultRollover([mk('food', '2026-12-01', true)], 'fun', '2027-01-01')).toBe(false)
  })
})

describe('not-carried notes (spec 12.1)', () => {
  const now = new Date(2026, 9, 15)
  it('current or a future month', () => {
    expect(notCarriedNote('2026-10-01', now)).toBe("Carries into next month's budget, if one is set")
    expect(notCarriedNote('2027-02-01', now)).toBe("Carries into next month's budget, if one is set")
  })
  it('a past month', () => expect(notCarriedNote('2026-09-01', now)).toBe('Leftover not carried: no budget in the next month'))
})

describe('toRolloverBudget', () => {
  it('reads a budget from an old snapshot (no rollover field) as off', () => {
    const old = { id: 'i', walletId: 'w', categoryId: 'c', month: '2026-10-01', amountMinor: 5 } as never
    expect(toRolloverBudget(old)).toEqual({ categoryId: 'c', month: '2026-10-01', amountMinor: 5, rollover: false })
  })
})
