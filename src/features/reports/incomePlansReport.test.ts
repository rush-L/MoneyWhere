import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import { buildMonthlyView, type Allocation, type PlanLine } from '../incomePlans/incomePlans'
import { buildPlansReport, plansDestinationsFile, plansFileText, plansMonthsFile, resultLabel, type PlansReportWallet } from './incomePlansReport'
import type { ReportRow } from './report'

const M1 = '2026-10-01'
const M2 = '2026-11-01'
const MONTHS = [M1, M2]

const cat = (id: string, name: string, walletId = 'w1', parentId: string | null = null): Category => ({ id, walletId, parentId, name, kind: 'expense' }) as Category
const income = (id: string, amount: number, date: string): ReportRow => ({ id, type: 'income', amount_minor: amount, category_id: null, date })
const expense = (id: string, amount: number, categoryId: string, date: string): ReportRow => ({ id, type: 'expense', amount_minor: amount, category_id: categoryId, date })
const line = (o: Partial<PlanLine>): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: null, pct_bp: null, fixed_minor: null, ...o })
const alloc = (tx: string, amount: number, date: string, lines: PlanLine[]): Allocation => ({ id: `a-${tx}`, wallet_id: 'w1', transaction_id: tx, plan_id: null, plan_name: null, created_by: null, created_at: '', lines, income: { id: tx, amount_minor: amount, date, paid_by_user_id: null } })
const wallet = (o: Partial<PlansReportWallet> = {}): PlansReportWallet => ({ id: 'w1', name: 'Personal', rows: [], categories: [cat('food', 'Food')], allocations: [], funds: [{ id: 'f1', name: 'Emergency' }], entries: [], ...o })

const food = (pct: number) => line({ dest_kind: 'category', category_id: 'food', pct_bp: pct })
const savings = (label: string, pct: number) => line({ dest_kind: 'other', other_label: label, pct_bp: pct })
const fund = (fixed: number) => line({ dest_kind: 'fund', fund_id: 'f1', fixed_minor: fixed })

describe('buildPlansReport', () => {
  it('one wallet and month equals the monthly view', () => {
    const w = wallet({
      rows: [income('i1', 100000, '2026-10-05'), income('i2', 50000, '2026-10-06'), expense('e1', 20000, 'food', '2026-10-07')],
      allocations: [alloc('i1', 100000, '2026-10-05', [food(5000), savings('Savings', 2000)])],
      entries: [{ fund_id: 'f1', kind: 'reserve', amount_minor: 100, entry_date: '2026-10-08' }],
    })
    const r = buildPlansReport([w], [M1], false)
    const v = buildMonthlyView({ month: M1, incomes: w.rows.filter((x) => x.type === 'income'), allocations: w.allocations, spentByCategory: new Map([['food', 20000]]), categoryNames: new Map([['food', 'Food']]), budgets: [], funds: w.funds, entries: w.entries })
    expect(r.months[0]).toMatchObject({ income: v.income, planned: v.planned, unallocated: v.unallocated, withoutPlanCount: v.noPlanCount, withoutPlan: v.noPlanTotal, allocationCount: 1 })
    expect(r.months[0]).toMatchObject({ income: 150000, planned: 70000, unallocated: 30000, withoutPlanCount: 1, withoutPlan: 50000 })
    expect(r.destinations.map((d) => [d.label, d.months[0]?.planned, d.months[0]?.actual])).toEqual([['Food', 50000, 20000], ['Savings', 20000, null]])
  })

  it('several months sum and period actual counts only months with a planned amount', () => {
    const w = wallet({
      rows: [income('i1', 100000, '2026-10-05'), expense('e1', 10000, 'food', '2026-10-07'), expense('e2', 99999, 'food', '2026-11-07')],
      allocations: [alloc('i1', 100000, '2026-10-05', [food(5000)])],
    })
    const r = buildPlansReport([w], MONTHS, false)
    expect(r.months[1]).toMatchObject({ planned: 0, allocationCount: 0 })
    const d = r.destinations[0]!
    expect(d.months[1]).toBeNull()
    expect(d.periodPlanned).toBe(50000)
    expect(d.periodActual).toBe(10000) // November spending has no plan line: not counted
    const two = wallet({ rows: [income('i1', 100000, '2026-10-05'), income('i3', 200000, '2026-11-05')], allocations: [alloc('i1', 100000, '2026-10-05', [food(5000)]), alloc('i3', 200000, '2026-11-05', [food(1000)])] })
    const r2 = buildPlansReport([two], MONTHS, false)
    expect(r2.destinations[0]!.periodPlanned).toBe(70000)
    expect(r2.months.map((m) => m.planned)).toEqual([50000, 20000])
  })

  it('two wallets add up, keep categories separate and label with the wallet', () => {
    const a = wallet({ rows: [income('i1', 100000, '2026-10-05')], allocations: [alloc('i1', 100000, '2026-10-05', [food(5000)])] })
    const b = wallet({ id: 'w2', name: 'Family', categories: [cat('food', 'Food', 'w2')], rows: [income('j1', 40000, '2026-10-05')], allocations: [{ ...alloc('j1', 40000, '2026-10-05', [food(5000)]), wallet_id: 'w2' }] })
    const r = buildPlansReport([a, b], [M1], true)
    expect(r.months[0]).toMatchObject({ income: 140000, planned: 70000, allocationCount: 2 })
    expect(r.destinations.map((d) => d.label)).toEqual(['Food · Personal', 'Food · Family'])
  })

  it('Other labels group case-insensitively within a wallet and stay separate across wallets', () => {
    const a = wallet({ rows: [income('i1', 100000, '2026-10-05'), income('i2', 100000, '2026-10-06')], allocations: [alloc('i1', 100000, '2026-10-05', [savings('Savings', 1000)]), alloc('i2', 100000, '2026-10-06', [savings('savings', 2000)])] })
    const b = wallet({ id: 'w2', name: 'Family', rows: [income('j1', 100000, '2026-10-05')], allocations: [{ ...alloc('j1', 100000, '2026-10-05', [savings('SAVINGS', 500)]), wallet_id: 'w2' }] })
    const r = buildPlansReport([a, b], [M1], true)
    expect(r.destinations.map((d) => [d.label, d.periodPlanned, d.periodActual])).toEqual([['Savings · Personal', 30000, null], ['SAVINGS · Family', 5000, null]])
  })

  it('deleted category and fund are planned only; a fund can have a negative reserved amount', () => {
    const w = wallet({
      rows: [income('i1', 100000, '2026-10-05')],
      allocations: [alloc('i1', 100000, '2026-10-05', [line({ dest_kind: 'category', category_id: null, pct_bp: 1000 }), line({ dest_kind: 'fund', fund_id: null, pct_bp: 500 }), fund(10000)])],
      entries: [{ fund_id: 'f1', kind: 'release', amount_minor: 3000, entry_date: '2026-10-09' }],
    })
    const r = buildPlansReport([w], [M1], false)
    const by = Object.fromEntries(r.destinations.map((d) => [d.name, d]))
    expect(by['Deleted category']).toMatchObject({ deleted: true, periodPlanned: 10000, periodActual: null })
    expect(by['Deleted fund']).toMatchObject({ deleted: true, periodPlanned: 5000, periodActual: null })
    expect(by['Emergency']!.months[0]).toMatchObject({ planned: 10000, actual: -3000, leftToReserve: 13000 })
    expect(resultLabel(by['Deleted fund']!, by['Deleted fund']!.months[0]!)).toBe('No actual')
    expect(resultLabel(by['Emergency']!, by['Emergency']!.months[0]!)).toBe('Left to reserve ₱130.00')
  })

  it('results read Left, Over by and Reserved as planned', () => {
    const w = wallet({
      rows: [income('i1', 100000, '2026-10-05'), expense('e1', 70000, 'food', '2026-10-07')],
      allocations: [alloc('i1', 100000, '2026-10-05', [food(5000), fund(10000)])],
      entries: [{ fund_id: 'f1', kind: 'reserve', amount_minor: 10000, entry_date: '2026-10-09' }],
    })
    const [c, f] = buildPlansReport([w], [M1], false).destinations
    expect(resultLabel(c!, c!.months[0]!)).toBe('Over by ₱200.00')
    expect(resultLabel(f!, f!.months[0]!)).toBe('Reserved as planned')
  })

  it('counts pending projected income and expense rows', () => {
    // projectReportRows hands over server and pending rows alike
    const w = wallet({ rows: [income('i1', 100000, '2026-10-05'), { ...income('p1', 25000, '2026-10-06'), sync: 'pending' }, { ...expense('p2', 4000, 'food', '2026-10-06'), sync: 'pending' }], allocations: [alloc('i1', 100000, '2026-10-05', [food(5000)])] })
    const r = buildPlansReport([w], [M1], false)
    expect(r.months[0]).toMatchObject({ income: 125000, withoutPlanCount: 1, withoutPlan: 25000 })
    expect(r.destinations[0]!.months[0]!.actual).toBe(4000)
  })

  it('orders Categories, Funds, Other, each by planned amount in the detail month', () => {
    const w = wallet({
      categories: [cat('food', 'Food'), cat('fun', 'Fun')],
      rows: [income('i1', 100000, '2026-10-05')],
      allocations: [alloc('i1', 100000, '2026-10-05', [savings('Zed', 9000), savings('Save', 1000), fund(500), line({ dest_kind: 'category', category_id: 'fun', pct_bp: 1000 }), food(2000)])],
    })
    expect(buildPlansReport([w], [M1], false).destinations.map((d) => d.label)).toEqual(['Food', 'Fun', 'Emergency', 'Zed', 'Save'])
  })
})

describe('Income plans CSV', () => {
  const w = wallet({
    rows: [income('i1', 100000, '2026-10-05'), income('i2', 1050, '2026-10-06'), expense('e1', 12345, 'food', '2026-10-07')],
    allocations: [alloc('i1', 100000, '2026-10-05', [food(5000), savings('Save, "more"', 1000)])],
  })
  const r = buildPlansReport([w], MONTHS, false)

  it('months file: header, rows, money with two decimals', () => {
    const f = plansMonthsFile(r, 'PHP')
    expect(f.slug).toBe('income-plans')
    expect(f.header).toEqual(['month', 'income', 'planned', 'unallocated', 'without_plan_count', 'without_plan', 'currency'])
    expect(plansFileText(f).split('\r\n').slice(0, 3)).toEqual(['﻿month,income,planned,unallocated,without_plan_count,without_plan,currency', '2026-10,1010.50,600.00,400.00,1,10.50,PHP', '2026-11,0.00,0.00,0.00,0,0.00,PHP'])
  })

  it('destinations file: one row per destination and month with a plan, empty actual for Other', () => {
    const f = plansDestinationsFile(r, 'PHP')
    expect(f.slug).toBe('income-plan-destinations')
    expect(f.header).toEqual(['month', 'wallet', 'destination', 'kind', 'planned', 'actual', 'currency'])
    expect(plansFileText(f).split('\r\n').slice(1)).toEqual(['2026-10,Personal,Food,category,500.00,123.45,PHP', '2026-10,Personal,"Save, ""more""",other,100.00,,PHP', ''])
  })
})
