import { describe, expect, it } from 'vitest'
import {
  allocationBadge, allocationFigures, buildMonthlyView, destLabel, draftAmount, draftFromLine, fixedOf, formatBp, lineAmount, newDraft, noPlanNote, parseDrafts, parsePercent, parsePlanName, pctOf, reservedFromAllocation, reserveCheck, reserveKeepNote, reserveRows, rulePlanHint, shortNote, STARTERS,
  type Allocation, type DraftContext, type LineDraft, type PlanLine,
} from './incomePlans'

const line = (o: Partial<PlanLine> = {}): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 1000, fixed_minor: null, ...o })
const ctx: DraftContext = { categoryIds: new Set(['c1', 'c2']), keptCategoryIds: new Set(['old']), fundIds: new Set(['f1']) }

describe('line amounts', () => {
  it('rounds a percentage down and leaves the centavos Unallocated', () => {
    expect(lineAmount(10001, line({ pct_bp: 3333 }))).toBe(3333) // 3333.3333...
    const f = allocationFigures(10001, [line({ pct_bp: 3333 }), line({ pct_bp: 3333 }), line({ pct_bp: 3333 })])
    expect(f.planned).toBe(9999)
    expect(f.unallocated).toBe(2)
  })
  it('100% is exactly the income; 0.01% of 1 centavo is 0', () => {
    expect(allocationFigures(123457, [line({ pct_bp: 10000 })]).unallocated).toBe(0)
    expect(lineAmount(1, line({ pct_bp: 1 }))).toBe(0)
    expect(lineAmount(10000, line({ pct_bp: 1 }))).toBe(1)
  })
  it('is exact at the largest amount', () => {
    const big = 9007199254740991
    expect(lineAmount(big, line({ pct_bp: 10000 }))).toBe(big)
    expect(lineAmount(big, line({ pct_bp: 5000 }))).toBe(4503599627370495)
    expect(lineAmount(big, line({ pct_bp: 9999 }))).toBe(9006298534815516) // floor(big x 9999 / 10000), checked in BigInt
    expect(allocationFigures(big, [line({ pct_bp: 10000 })]).unallocated).toBe(0)
  })
  it('a fixed line is its amount', () => {
    expect(lineAmount(1000, line({ pct_bp: null, fixed_minor: 300000 }))).toBe(300000)
  })
  it('reports Unallocated, exactly equal, and over', () => {
    const lines = [line({ pct_bp: 5000 }), line({ pct_bp: null, fixed_minor: 50000 })]
    expect(allocationFigures(100000, lines)).toMatchObject({ planned: 100000, unallocated: 0, over: 0 })
    expect(allocationFigures(60000, lines)).toMatchObject({ planned: 80000, unallocated: -20000, over: 20000 })
    expect(allocationFigures(200000, lines)).toMatchObject({ planned: 150000, unallocated: 50000, over: 0 })
    expect(allocationFigures(100000, [])).toMatchObject({ planned: 0, unallocated: 100000 })
  })
  it('sums totals past the safe range without losing the over figure', () => {
    const big = 9007199254740991
    const f = allocationFigures(big, [line({ pct_bp: null, fixed_minor: big }), line({ pct_bp: null, fixed_minor: big, other_label: 'b' })])
    expect(f.over).toBe(big) // clamped, never a wrong small number
    expect(f.unallocated).toBeLessThan(0)
  })
  it('totals percentages and fixed amounts', () => {
    const lines = [line({ pct_bp: 2500 }), line({ pct_bp: 1000 }), line({ pct_bp: null, fixed_minor: 300000 })]
    expect(pctOf(lines)).toBe(3500)
    expect(fixedOf(lines)).toBe(300000)
  })
})

describe('percent text', () => {
  it('parses 0.01% to 100% in steps of 0.01', () => {
    expect(parsePercent('25')).toBe(2500)
    expect(parsePercent('12.5')).toBe(1250)
    expect(parsePercent('0.01')).toBe(1)
    expect(parsePercent('100')).toBe(10000)
    expect(parsePercent('25%')).toBe(2500)
    for (const bad of ['', '0', '0.00', '100.01', '101', '1.234', '-5', 'abc', '1,5']) expect(parsePercent(bad)).toBeNull()
  })
  it('formats basis points', () => {
    expect(formatBp(2500)).toBe('25%')
    expect(formatBp(1250)).toBe('12.5%')
    expect(formatBp(1)).toBe('0.01%')
    expect(formatBp(10000)).toBe('100%')
  })
})

describe('draft validation (mirrors the server)', () => {
  const ok = (ds: ReturnType<typeof newDraft>[]) => parseDrafts(ds, ctx)
  it('accepts valid lines and returns stored shapes', () => {
    const r = ok([
      newDraft({ kind: 'category', categoryId: 'c1', value: '25' }),
      newDraft({ kind: 'fund', fundId: 'f1', mode: 'fixed', value: '3000' }),
      newDraft({ kind: 'other', label: '  Investments ', value: '10' }),
    ])
    expect(r).toEqual({
      ok: true,
      value: [
        { dest_kind: 'category', category_id: 'c1', fund_id: null, other_label: null, pct_bp: 2500, fixed_minor: null },
        { dest_kind: 'fund', category_id: null, fund_id: 'f1', other_label: null, pct_bp: null, fixed_minor: 300000 },
        { dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Investments', pct_bp: 1000, fixed_minor: null },
      ],
    })
  })
  it('needs 1 to 20 lines', () => {
    expect(ok([]).ok).toBe(false)
    const many = Array.from({ length: 21 }, (_, i) => newDraft({ kind: 'other', label: `L${i}`, value: '1' }))
    expect(ok(many).ok).toBe(false)
    expect(ok(many.slice(0, 20)).ok).toBe(true)
  })
  it('refuses percentages over 100% and allows exactly 100%', () => {
    expect(ok([newDraft({ kind: 'other', label: 'a', value: '60' }), newDraft({ kind: 'other', label: 'b', value: '40.01' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'a', value: '60' }), newDraft({ kind: 'other', label: 'b', value: '40' })]).ok).toBe(true)
  })
  it('refuses duplicates (labels ignoring case and spaces), missing destinations and bad amounts', () => {
    expect(ok([newDraft({ kind: 'category', categoryId: 'c1', value: '5' }), newDraft({ kind: 'category', categoryId: 'c1', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'fund', fundId: 'f1', value: '5' }), newDraft({ kind: 'fund', fundId: 'f1', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'Savings', value: '5' }), newDraft({ kind: 'other', label: ' savings ', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'category', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'fund', fundId: 'nope', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: '', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'x'.repeat(41), value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'a', mode: 'fixed', value: '0' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'a', mode: 'fixed', value: '1.234' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'other', label: 'a', mode: 'fixed', value: '99999999999999999' })]).ok).toBe(false)
  })
  it('an archived category cannot start a line but an existing one stays; a deleted destination is kept, not added', () => {
    expect(ok([newDraft({ kind: 'category', categoryId: 'arch', value: '5' })]).ok).toBe(false)
    expect(ok([newDraft({ kind: 'category', categoryId: 'old', value: '5' })]).ok).toBe(true)
    const kept = draftFromLine(line({ dest_kind: 'fund', pct_bp: 500, other_label: null }))
    expect(kept.deleted).toBe(true)
    expect(ok([kept])).toEqual({ ok: true, value: [{ dest_kind: 'fund', category_id: null, fund_id: null, other_label: null, pct_bp: 500, fixed_minor: null }] })
  })
  it('round-trips a stored line through a draft', () => {
    const l = line({ dest_kind: 'other', pct_bp: 1250, other_label: 'Fun' })
    expect(parseDrafts([draftFromLine(l)], ctx)).toEqual({ ok: true, value: [l] })
    const f = line({ dest_kind: 'other', pct_bp: null, fixed_minor: 250050, other_label: 'Rent' })
    expect(parseDrafts([draftFromLine(f)], ctx)).toEqual({ ok: true, value: [f] })
  })
  it('names are 1 to 60 characters after trimming', () => {
    expect(parsePlanName('  Salary ')).toBe('Salary')
    expect(parsePlanName('   ')).toEqual({ error: expect.any(String) })
    expect(parsePlanName('x'.repeat(61))).toEqual({ error: expect.any(String) })
  })
  it('previews a draft amount only when it is valid', () => {
    expect(draftAmount(100000, newDraft({ value: '25' }))).toBe(25000)
    expect(draftAmount(100000, newDraft({ mode: 'fixed', value: '300' }))).toBe(30000)
    expect(draftAmount(100000, newDraft({ value: 'x' }))).toBeNull()
  })
})

describe('starters', () => {
  const byId = (id: string) => STARTERS.find((s) => s.id === id)!
  it('50/30/20 is Other Needs 50 / Wants 30 / Savings 20', () => {
    const r = parseDrafts(byId('rule-50-30-20').lines(), ctx)
    expect(r.ok && r.value.map((l) => [l.other_label, l.pct_bp])).toEqual([['Needs', 5000], ['Wants', 3000], ['Savings', 2000]])
  })
  it('Pay yourself first is Other Savings 20 and the rest stays Unallocated', () => {
    const r = parseDrafts(byId('pay-yourself-first').lines(), ctx)
    expect(r.ok && r.value.map((l) => [l.other_label, l.pct_bp])).toEqual([['Savings', 2000]])
  })
  it('Zero-based and Blank have no lines; Zero-based has the hint', () => {
    expect(byId('zero-based').lines()).toEqual([])
    expect(byId('blank').lines()).toEqual([])
    expect(byId('zero-based').hint).toBe('Give every peso a job until Unallocated is ₱0')
    expect(byId('blank').hint).toBeUndefined()
  })
})

describe('monthly view', () => {
  const alloc = (id: string, income: number, date: string, lines: PlanLine[], tx = `t-${id}`): Allocation => ({
    id, wallet_id: 'w', transaction_id: tx, plan_id: 'p', plan_name: 'Plan', created_by: 'u', created_at: '', lines, income: { id: tx, amount_minor: income, date, paid_by_user_id: null },
  })
  const cat = (id: string, pct: number) => line({ dest_kind: 'category', category_id: id, other_label: null, pct_bp: pct })
  const fund = (id: string, fixed: number) => line({ dest_kind: 'fund', fund_id: id, other_label: null, pct_bp: null, fixed_minor: fixed })
  const base = {
    month: '2026-11-01',
    spentByCategory: new Map([['food', 30000]]),
    categoryNames: new Map([['food', 'Food'], ['fun', 'Fun']]),
    budgets: [{ categoryId: 'food', month: '2026-11-01', amountMinor: 80000 }],
    funds: [{ id: 'f1', name: 'Emergency' }],
    entries: [] as { fund_id: string; kind: 'reserve' | 'release'; amount_minor: number; entry_date: string }[],
  }

  it('adds planned per destination across several incomes, with Income, Unallocated and incomes without a plan', () => {
    const v = buildMonthlyView({
      ...base,
      incomes: [{ id: 't-a', amount_minor: 100000, date: '2026-11-05' }, { id: 't-b', amount_minor: 50000, date: '2026-11-20' }, { id: 't-c', amount_minor: 20000, date: '2026-11-25' }, { id: 't-old', amount_minor: 99999, date: '2026-10-31' }],
      allocations: [alloc('a', 100000, '2026-11-05', [cat('food', 2500)]), alloc('b', 50000, '2026-11-20', [cat('food', 2000), line({ other_label: 'Savings', pct_bp: 1000 })]), alloc('old', 99999, '2026-10-31', [cat('food', 5000)], 't-old')],
    })
    expect(v.income).toBe(170000)
    expect(v.allocationCount).toBe(2)
    expect(v.planned).toBe(25000 + 10000 + 5000)
    expect(v.unallocated).toBe(100000 - 25000 + (50000 - 15000))
    expect(v.noPlanCount).toBe(1)
    expect(v.noPlanTotal).toBe(20000)
    const food = v.rows.find((r) => r.key === 'category:food')!
    expect(food).toMatchObject({ label: 'Food', planned: 35000, spent: 30000, left: 5000, budget: 80000 })
    expect(noPlanNote(v.noPlanCount, v.noPlanTotal)).toBe('1 income without a plan (₱200.00)')
  })
  it('a category over its plan is negative left; no budget is null', () => {
    const v = buildMonthlyView({ ...base, budgets: [], incomes: [], allocations: [alloc('a', 100000, '2026-11-05', [cat('food', 1000)])] })
    expect(v.rows[0]).toMatchObject({ planned: 10000, spent: 30000, left: -20000, budget: null })
  })
  it('a fund is planned vs reserve minus release dated in the month, and can be negative', () => {
    const a = [alloc('a', 100000, '2026-11-05', [fund('f1', 50000)])]
    const entries = [
      { fund_id: 'f1', kind: 'reserve' as const, amount_minor: 20000, entry_date: '2026-11-03' },
      { fund_id: 'f1', kind: 'release' as const, amount_minor: 5000, entry_date: '2026-11-30' },
      { fund_id: 'f1', kind: 'reserve' as const, amount_minor: 99999, entry_date: '2026-10-31' },
      { fund_id: 'f1', kind: 'reserve' as const, amount_minor: 99999, entry_date: '2026-12-01' },
    ]
    expect(buildMonthlyView({ ...base, incomes: [], allocations: a, entries }).rows[0]).toMatchObject({ kind: 'fund', planned: 50000, reserved: 15000, leftToReserve: 35000 })
    expect(buildMonthlyView({ ...base, incomes: [], allocations: a, entries: [{ fund_id: 'f1', kind: 'release', amount_minor: 700, entry_date: '2026-11-02' }] }).rows[0]).toMatchObject({ reserved: -700, leftToReserve: 50700 })
    expect(buildMonthlyView({ ...base, incomes: [], allocations: a, entries: [{ fund_id: 'f1', kind: 'reserve', amount_minor: 60000, entry_date: '2026-11-02' }] }).rows[0]).toMatchObject({ reserved: 60000, leftToReserve: 0 })
  })
  it('groups Other ignoring case, orders Categories, Funds, Other by planned, keeps deleted destinations as one row each', () => {
    const lines = [
      line({ other_label: 'Savings', pct_bp: 500 }),
      line({ other_label: 'savings ', pct_bp: 500 }),
      fund('f1', 1000),
      cat('fun', 100),
      cat('food', 1000),
      line({ dest_kind: 'category', category_id: null, other_label: null, pct_bp: 300 }),
      line({ dest_kind: 'fund', fund_id: null, other_label: null, pct_bp: null, fixed_minor: 99999 }),
    ]
    const v = buildMonthlyView({ ...base, incomes: [], allocations: [alloc('a', 100000, '2026-11-05', lines)] })
    expect(v.rows.map((r) => [r.kind, r.label, r.planned])).toEqual([
      ['category', 'Food', 10000],
      ['category', 'Deleted category', 3000],
      ['category', 'Fun', 1000],
      ['fund', 'Deleted fund', 99999],
      ['fund', 'Emergency', 1000],
      ['other', 'Savings', 10000],
    ])
    expect(v.rows.find((r) => r.label === 'Deleted category')).toMatchObject({ deleted: true, spent: null })
    expect(v.rows.find((r) => r.kind === 'other')).toMatchObject({ spent: null, reserved: null })
  })
  it('an over-allocated income lowers Unallocated below zero', () => {
    const v = buildMonthlyView({ ...base, incomes: [], allocations: [alloc('a', 1000, '2026-11-05', [line({ pct_bp: null, fixed_minor: 5000 })])] })
    expect(v.unallocated).toBe(-4000)
  })
  it('moves with the income date: an allocation counts in the month of its income', () => {
    const a = alloc('a', 100000, '2026-12-02', [cat('food', 1000)])
    expect(buildMonthlyView({ ...base, incomes: [], allocations: [a] }).allocationCount).toBe(0)
    expect(buildMonthlyView({ ...base, month: '2026-12-01', incomes: [], allocations: [a] }).allocationCount).toBe(1)
  })
})

describe('labels', () => {
  const names = { categories: new Map([['c', 'Food']]), archivedCategoryIds: new Set(['c']), funds: new Map([['f', 'Emergency']]) }
  it('names destinations, archived and deleted', () => {
    expect(destLabel(line({ dest_kind: 'category', category_id: 'c' }), names)).toBe('Food (Archived)')
    expect(destLabel(line({ dest_kind: 'category', category_id: null }), names)).toBe('Deleted category')
    expect(destLabel(line({ dest_kind: 'fund', fund_id: 'f' }), names)).toBe('Emergency')
    expect(destLabel(line({ dest_kind: 'fund', fund_id: null }), names)).toBe('Deleted fund')
    expect(destLabel(line({ other_label: 'Fun' }), names)).toBe('Fun')
  })
  it('badges an allocation', () => {
    expect(allocationBadge({ plan_id: 'p', plan_name: 'Normal Salary' })).toBe('Plan · Normal Salary')
    expect(allocationBadge({ plan_id: null, plan_name: null })).toBe('Plan')
    expect(allocationBadge({ plan_id: null, plan_name: 'Old' })).toBe('Plan · From a deleted plan')
  })
})

describe('Reserve now and automatic plans (spec 9.3, 12.4)', () => {
  const funds = new Map([['f1', { name: 'Emergency', accountId: 'cash', accountName: 'Cash' }], ['f2', { name: 'Christmas', accountId: 'cash', accountName: 'Cash' }], ['f3', { name: 'Trip', accountId: 'gcash', accountName: 'GCash' }]])
  const fund = (id: string, o: Partial<LineDraft> = {}) => newDraft({ kind: 'fund', fundId: id, mode: 'percent', value: '10', ...o })
  it('reserveRows: fund lines with a known fund and account and an amount over 0, in line order', () => {
    const free = new Map([['cash', 50000], ['gcash', 0]])
    const rows = reserveRows(123457, [newDraft({ kind: 'other', label: 'X', value: '5' }), fund('f3'), fund('f1', { mode: 'fixed', value: '300' }), fund('', { deleted: true }), fund('gone'), fund('f2', { value: '' })], funds, free)
    expect(rows).toEqual([
      { fundId: 'f3', name: 'Trip', accountId: 'gcash', accountName: 'GCash', amount: 12345 },
      { fundId: 'f1', name: 'Emergency', accountId: 'cash', accountName: 'Cash', amount: 30000 },
    ])
    expect(reserveRows(5, [fund('f1')], funds, free)).toEqual([]) // 10% of ₱0.05 is ₱0
    expect(reserveRows(100000, [fund('f1')], funds, new Map())).toEqual([]) // Free unknown: no box
  })
  it('reserveCheck sums the ticked rows per account against Free', () => {
    const rows = [
      { fundId: 'f1', name: 'Emergency', accountId: 'cash', accountName: 'Cash', amount: 30000 },
      { fundId: 'f2', name: 'Christmas', accountId: 'cash', accountName: 'Cash', amount: 25000 },
      { fundId: 'f3', name: 'Trip', accountId: 'gcash', accountName: 'GCash', amount: 100 },
    ]
    const free = new Map([['cash', 50000], ['gcash', -200]])
    expect(reserveCheck(rows, new Set(), free)).toEqual({ ticked: [], total: 0, short: new Map() })
    const one = reserveCheck(rows, new Set(['f1']), free)
    expect([one.total, one.short.size]).toEqual([30000, 0])
    const two = reserveCheck(rows, new Set(['f1', 'f2', 'f3', 'gone']), free)
    expect(two.ticked.map((r) => r.fundId)).toEqual(['f1', 'f2', 'f3'])
    expect(two.total).toBe(55100)
    expect(two.short).toEqual(new Map([['cash', 50000], ['gcash', 0]])) // two lines on one account summed; negative Free shown as ₱0
    expect(reserveCheck(rows, new Set(['f1', 'f2']), new Map([['cash', 55000]])).short.size).toBe(0) // exactly Free is allowed
    expect(shortNote('GCash', 0)).toBe('Only ₱0.00 free on GCash')
  })
  it('reservedFromAllocation sums only that allocation\'s reserve entries', () => {
    const e = [{ allocation_id: 'a1', kind: 'reserve', amount_minor: 100 }, { allocation_id: 'a1', kind: 'reserve', amount_minor: 250 }, { allocation_id: 'a2', kind: 'reserve', amount_minor: 9 }, { kind: 'reserve', amount_minor: 7 }]
    expect(reservedFromAllocation(e, 'a1')).toBe(350)
    expect(reservedFromAllocation(e, 'a9')).toBe(0)
    expect(reserveKeepNote(350)).toBe('The ₱3.50 reserved from this income stays reserved. Release it from the fund if you need to.')
  })
  it('the badge marks an automatic allocation; the rule hint names the plan', () => {
    expect(allocationBadge({ plan_id: 'p', plan_name: 'Salary', auto_applied: true })).toBe('Plan · Salary · automatic')
    expect(allocationBadge({ plan_id: 'p', plan_name: 'Salary' })).toBe('Plan · Salary')
    expect(allocationBadge({ plan_id: null, plan_name: 'Salary', auto_applied: true })).toBe('Plan · From a deleted plan · automatic')
    expect(rulePlanHint('Salary')).toBe('Plan "Salary" will be applied to this income when it is saved, if it fits the amount.')
    expect(rulePlanHint(null)).toBe("The rule's income plan will be applied to this income when it is saved, if it fits the amount.")
  })
})
