import { describe, expect, it } from 'vitest'
import { calculateBudgetStatus, carryInByCategory, chainStartMonth, computeRollover, spentLookup, summarizeBudgets, type RolloverBudget, type Transaction } from './index'

const P = (pesos: number) => pesos * 100
const cats = [{ id: 'food', parentId: null }, { id: 'groc', parentId: 'food' }, { id: 'fun', parentId: null }]
const bud = (categoryId: string, month: string, pesos: number, rollover = true): RolloverBudget => ({ categoryId, month, amountMinor: P(pesos), rollover })
const spend = (category_id: string, pesos: number, date: string) => ({ type: 'expense' as Transaction['type'], category_id, amount_minor: P(pesos), date })
const run = (budgets: RolloverBudget[], rows: ReturnType<typeof spend>[], month: string) => computeRollover(budgets, spentLookup(rows, cats), month)
const food = (lines: ReturnType<typeof run>) => lines.find((l) => l.categoryId === 'food')!

describe('computeRollover', () => {
  it('a budget with no earlier month has no carry and limit = amount', () => {
    expect(food(run([bud('food', '2026-10-01', 8000)], [], '2026-10-01'))).toMatchObject({ amount: P(8000), carryIn: 0, limit: P(8000), rollover: true })
  })
  it('carries unspent money into the next month', () => {
    const l = food(run([bud('food', '2026-09-01', 8000), bud('food', '2026-10-01', 8000)], [spend('food', 7200, '2026-09-10')], '2026-10-01'))
    expect(l).toMatchObject({ carryIn: P(800), limit: P(8800) })
  })
  it('carries overspending as a negative amount', () => {
    const l = food(run([bud('food', '2026-09-01', 8000), bud('food', '2026-10-01', 8000)], [spend('food', 8300, '2026-09-10')], '2026-10-01'))
    expect(l).toMatchObject({ carryIn: -P(300), limit: P(7700) })
  })
  it('chains across consecutive months, each leftover including the carry before it', () => {
    const budgets = [bud('food', '2026-08-01', 1000), bud('food', '2026-09-01', 1000), bud('food', '2026-10-01', 1000)]
    const rows = [spend('food', 400, '2026-08-05'), spend('food', 1500, '2026-09-05')]
    // Aug leftover 600; Sep limit 1600, spent 1500, leftover 100; Oct carry 100
    expect(food(run(budgets, rows, '2026-09-01')).carryIn).toBe(P(600))
    expect(food(run(budgets, rows, '2026-10-01'))).toMatchObject({ carryIn: P(100), limit: P(1100) })
  })
  it('chains across a year boundary', () => {
    const budgets = [bud('food', '2026-12-01', 500), bud('food', '2027-01-01', 500)]
    expect(food(run(budgets, [spend('food', 100, '2026-12-31')], '2027-01-01')).carryIn).toBe(P(400))
  })
  it('ends at a month without a budget for the category', () => {
    const budgets = [bud('food', '2026-08-01', 1000), bud('food', '2026-10-01', 1000)] // no September
    expect(food(run(budgets, [], '2026-10-01')).carryIn).toBe(0)
  })
  it('ends at a month with rollover off: that month neither receives nor passes on more than its own leftover', () => {
    const budgets = [bud('food', '2026-08-01', 1000), bud('food', '2026-09-01', 1000, false), bud('food', '2026-10-01', 1000)]
    // Sep has rollover off: nothing from September reaches October, and August's money stops at September
    expect(food(run(budgets, [], '2026-10-01')).carryIn).toBe(0)
    expect(food(run(budgets, [], '2026-09-01')).carryIn).toBe(P(1000)) // August (on) still feeds September
  })
  it('never moves money to another category', () => {
    const budgets = [bud('food', '2026-09-01', 1000), bud('fun', '2026-10-01', 1000)]
    expect(run(budgets, [], '2026-10-01')[0]).toMatchObject({ categoryId: 'fun', carryIn: 0 })
  })
  it('counts subcategory spending toward the parent in the chain', () => {
    const l = food(run([bud('food', '2026-09-01', 1000), bud('food', '2026-10-01', 1000)], [spend('groc', 250, '2026-09-02')], '2026-10-01'))
    expect(l.carryIn).toBe(P(750))
  })
  it('editing a past expense changes every later month', () => {
    const budgets = [bud('food', '2026-08-01', 1000), bud('food', '2026-09-01', 1000), bud('food', '2026-10-01', 1000)]
    const before = [spend('food', 400, '2026-08-05')]
    const after = [spend('food', 900, '2026-08-05')]
    expect(food(run(budgets, before, '2026-10-01')).carryIn).toBe(P(600 + 1000))
    expect(food(run(budgets, after, '2026-10-01')).carryIn).toBe(P(100 + 1000))
    expect(food(run(budgets, after, '2026-09-01')).carryIn).toBe(P(100))
  })
  it('a past budget changed or removed updates later months', () => {
    const rows = [spend('food', 100, '2026-09-05')]
    expect(food(run([bud('food', '2026-09-01', 500), bud('food', '2026-10-01', 500)], rows, '2026-10-01')).carryIn).toBe(P(400))
    expect(food(run([bud('food', '2026-09-01', 900), bud('food', '2026-10-01', 500)], rows, '2026-10-01')).carryIn).toBe(P(800))
    expect(food(run([bud('food', '2026-10-01', 500)], rows, '2026-10-01')).carryIn).toBe(0)
    expect(food(run([bud('food', '2026-09-01', 500, false), bud('food', '2026-10-01', 500)], rows, '2026-10-01')).carryIn).toBe(0)
  })
  it('spending in the target month or later does not change its own carry-in', () => {
    const budgets = [bud('food', '2026-09-01', 1000), bud('food', '2026-10-01', 1000)]
    expect(food(run(budgets, [spend('food', 999, '2026-10-02'), spend('food', 999, '2026-11-02')], '2026-10-01')).carryIn).toBe(P(1000))
  })
  it('a budget saved before the setting existed (no rollover field) reads as off', () => {
    const old = { categoryId: 'food', month: '2026-09-01', amountMinor: P(1000) }
    expect(food(run([old, bud('food', '2026-10-01', 1000)], [], '2026-10-01')).carryIn).toBe(0)
    expect(food(run([old], [], '2026-09-01')).rollover).toBe(false)
  })
  it('flags rollover without a next-month budget (leftover not carried), and not when one exists', () => {
    expect(food(run([bud('food', '2026-10-01', 1000)], [], '2026-10-01')).notCarried).toBe(true)
    expect(food(run([bud('food', '2026-10-01', 1000), bud('food', '2026-11-01', 1000, false)], [], '2026-10-01')).notCarried).toBe(false)
    expect(food(run([bud('food', '2026-10-01', 1000, false)], [], '2026-10-01')).notCarried).toBe(false) // nothing to carry when off
  })
  it('handles a very long chain without recursion', () => {
    const budgets: RolloverBudget[] = []
    for (let i = 0; i < 3000; i++) budgets.push(bud('food', `${String(1000 + Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}-01`, 1))
    const last = budgets[budgets.length - 1]!
    expect(food(computeRollover(budgets, () => 0, last.month)).carryIn).toBe(P(2999))
  })
  it('stays exact in integer minor units', () => {
    const l = food(computeRollover([{ categoryId: 'food', month: '2026-09-01', amountMinor: 1, rollover: true }, { categoryId: 'food', month: '2026-10-01', amountMinor: 3, rollover: true }], () => 0, '2026-10-01'))
    expect(l).toMatchObject({ carryIn: 1, limit: 4 })
  })
  it('refuses to overflow safe integers', () => {
    const max = 9007199254740991
    expect(() => computeRollover([{ categoryId: 'food', month: '2026-09-01', amountMinor: max, rollover: true }, { categoryId: 'food', month: '2026-10-01', amountMinor: max, rollover: true }], () => 0, '2026-10-01')).toThrow()
  })
})

describe('chainStartMonth', () => {
  it('is null when no budget of the month has a carry chain', () => {
    expect(chainStartMonth([bud('food', '2026-10-01', 10)], '2026-10-01')).toBeNull()
    expect(chainStartMonth([bud('food', '2026-09-01', 10, false), bud('food', '2026-10-01', 10)], '2026-10-01')).toBeNull()
  })
  it('is the earliest month any category chain needs', () => {
    const budgets = [bud('food', '2026-07-01', 10), bud('food', '2026-08-01', 10), bud('food', '2026-09-01', 10), bud('fun', '2026-09-01', 10), bud('food', '2026-10-01', 10), bud('fun', '2026-10-01', 10)]
    expect(chainStartMonth(budgets, '2026-10-01')).toBe('2026-07-01')
    expect(chainStartMonth(budgets, '2026-09-01')).toBe('2026-07-01')
    expect(chainStartMonth(budgets, '2026-07-01')).toBeNull()
  })
  it('stops at the first month without a budget', () => {
    expect(chainStartMonth([bud('food', '2026-07-01', 10), bud('food', '2026-09-01', 10), bud('food', '2026-10-01', 10)], '2026-10-01')).toBe('2026-09-01')
  })
})

describe('summarizeBudgets with carry-over', () => {
  const budgets = [bud('food', '2026-09-01', 8000), bud('food', '2026-10-01', 8000), bud('fun', '2026-10-01', 1000, false)]
  const rows = [spend('food', 7200, '2026-09-10'), spend('food', 2000, '2026-10-10'), spend('fun', 100, '2026-10-12'), spend('groc', 50, '2026-10-13')]
  const lines = computeRollover(budgets, spentLookup(rows, cats), '2026-10-01')
  const s = summarizeBudgets(budgets.filter((b) => b.month === '2026-10-01'), new Map([['food', P(2050)], ['fun', P(100)]]), carryInByCategory(lines))
  it('Total Budgeted is the sum of limits and Total Remaining is Total Budgeted - Budgeted Spent', () => {
    expect(s.totalBudgeted).toBe(P(8800 + 1000))
    expect(s.budgetedSpent).toBe(P(2150))
    expect(s.totalRemaining).toBe(P(8800 + 1000 - 2150))
    expect(s.totalSpent).toBe(P(2150))
  })
  it('lines carry amount, carry-in and limit, and status uses the limit', () => {
    const f = s.lines.find((l) => l.categoryId === 'food')!
    expect(f).toMatchObject({ amount: P(8000), carryIn: P(800), budget: P(8800), spent: P(2050), remaining: P(6750) })
    expect(f.percentUsed).toBeCloseTo((2050 * 100) / 8800, 10)
    expect(s.lines.find((l) => l.categoryId === 'fun')).toMatchObject({ carryIn: 0, budget: P(1000) })
  })
  it('without carry-in nothing changes', () => {
    const t = summarizeBudgets([{ categoryId: 'food', amountMinor: P(100) }], new Map([['food', P(10)]]))
    expect(t).toMatchObject({ totalBudgeted: P(100), totalRemaining: P(90) })
    expect(t.lines[0]).toMatchObject({ amount: P(100), carryIn: 0, budget: P(100) })
  })
  it('exactly 100% of the limit is Exceeded, and thresholds use the limit', () => {
    const at = (spent: number) => summarizeBudgets([{ categoryId: 'a', amountMinor: P(100) }], new Map([['a', P(spent)]]), new Map([['a', P(100)]])).lines[0]!.status
    expect(at(159)).toBe('normal') // 79.5% of 200
    expect(at(160)).toBe('warning') // exactly 80% of 200
    expect(at(199)).toBe('warning')
    expect(at(200)).toBe('exceeded')
  })
  it('a carried overspend equal to the amount gives a limit of zero: Exceeded, no percentage, over by the spending', () => {
    const l = summarizeBudgets([{ categoryId: 'a', amountMinor: P(100) }], new Map([['a', P(30)]]), new Map([['a', -P(100)]])).lines[0]!
    expect(l).toMatchObject({ budget: 0, status: 'exceeded', over: true, percentUsed: null, remaining: -P(30) })
  })
  it('a carried overspend larger than the amount gives a negative limit: Exceeded, over by the difference', () => {
    const t = summarizeBudgets([{ categoryId: 'a', amountMinor: P(100) }], new Map(), new Map([['a', -P(250)]]))
    expect(t.lines[0]).toMatchObject({ budget: -P(150), status: 'exceeded', over: true, percentUsed: null, remaining: -P(150) })
    expect(t.totalBudgeted).toBe(-P(150))
    expect(t.totalRemaining).toBe(-P(150))
  })
  it('orders no-percentage lines first, then by percentage', () => {
    const t = summarizeBudgets(
      [{ categoryId: 'a', amountMinor: P(100) }, { categoryId: 'b', amountMinor: P(100) }, { categoryId: 'c', amountMinor: P(100) }],
      new Map([['a', P(150)], ['b', P(0)], ['c', P(0)]]),
      new Map([['c', -P(100)]]),
    )
    expect(t.lines.map((l) => l.categoryId)).toEqual(['c', 'a', 'b'])
  })
})

describe('calculateBudgetStatus with a limit of zero or below', () => {
  it('zero limit: exceeded from the start with no percentage', () => {
    expect(calculateBudgetStatus(0, 0)).toEqual({ budget: 0, spent: 0, remaining: 0, percentUsed: null, status: 'exceeded', over: true })
  })
  it('negative limit: remaining is limit - spent', () => {
    expect(calculateBudgetStatus(-500, 200)).toMatchObject({ remaining: -700, percentUsed: null, status: 'exceeded', over: true })
  })
  it('a positive limit keeps its exact thresholds', () => {
    expect(calculateBudgetStatus(5, 4).status).toBe('warning')
    expect(calculateBudgetStatus(5, 5).status).toBe('exceeded')
  })
})
