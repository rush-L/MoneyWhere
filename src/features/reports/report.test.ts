import { describe, expect, it } from 'vitest'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import type { DashboardInputs } from '../dashboard/dashboard'
import { projectDashboard, projectReportRows } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import { accountBalance, owedDisplay } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { TransactionRow } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import {
  abbreviateMinor, breakdown, buildWalletNetWorth, buildWalletReport,canStepForward, chartSeries, clampEndMonth, combineReports, exceededLabel, lacksRollover, parseSelection,
  reportWindow, resolveSelection, windowLabel, type ReportAccount, type ReportInputs, type ReportWallet,
} from './report'

const OCT = '2026-10-01'
const W1: ReportWallet = { id: 'w1', name: 'Personal', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Family', currency: 'PHP' }
const cat = (id: string, name: string, parentId: string | null = null, kind: 'expense' | 'income' = 'expense', walletId = 'w1'): Category => ({ id, walletId, parentId, name, kind })
const cats = [cat('food', 'Food'), cat('groc', 'Groceries', 'food'), cat('fun', 'Fun'), cat('salary', 'Salary', null, 'income'), cat('gift', 'Gift', null, 'income')]
const bud = (categoryId: string, amountMinor: number, month = OCT, walletId = 'w1', rollover = false): Budget => ({ id: `${walletId}-${categoryId}-${month}`, walletId, categoryId, month, amountMinor, rollover })
const row = (id: string, o: Partial<TransactionRow> = {}): TransactionRow => ({
  id, type: 'expense', amount_minor: 10000, account_id: 'cash', destination_account_id: null, category_id: 'food', date: '2026-10-05',
  note: null, created_by: 'A', paid_by_user_id: 'A', version: 1, ...o,
})
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE',
  expected_version: null, mutation_id: null, base: null, payload: expense(), ...o,
})
const at = <T,>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`no item ${i}`); return v }
const build = (rows: TransactionRow[], budgets: Budget[] = [], months = [OCT], w = W1, categories = cats) => buildWalletReport(w, rows, categories, budgets, months)

describe('period window', () => {
  it('six months oldest to newest', () => {
    expect(reportWindow('2026-12-01')).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'])
  })
  it('crosses a year change', () => {
    expect(reportWindow('2027-02-01')).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01'])
    expect(windowLabel(reportWindow('2027-02-01'))).toBe('Sep 2026 – Feb 2027')
    expect(windowLabel(reportWindow('2026-12-01'))).toBe('Jul – Dec 2026')
  })
  it('never reaches into the future', () => {
    const now = new Date(2026, 11, 5)
    expect(clampEndMonth('2027-03-01', now)).toBe('2026-12-01')
    expect(clampEndMonth('2026-05-01', now)).toBe('2026-05-01')
    expect(canStepForward('2026-12-01', now)).toBe(false)
    expect(canStepForward('2026-11-01', now)).toBe(true)
    expect(canStepForward('2026-01-01', now)).toBe(true)
  })
})

describe('per wallet, per month', () => {
  const rows = [
    row('e1', { amount_minor: 30000, category_id: 'groc' }), // subcategory rolls up into Food
    row('e2', { amount_minor: 20000, category_id: 'food' }),
    row('e3', { amount_minor: 5000, category_id: 'fun' }), // unbudgeted
    row('i1', { type: 'income', amount_minor: 90000, category_id: 'salary' }),
    row('i2', { type: 'income', amount_minor: 1000, category_id: null }), // uncategorized income
    row('t1', { type: 'transfer', amount_minor: 777000, category_id: null, destination_account_id: 'bank', paid_by_user_id: null }),
    row('e4', { amount_minor: 4000, category_id: 'fun', date: '2026-09-30' }), // another month
    row('e5', { amount_minor: 1500, created_by: null, paid_by_user_id: null }), // anonymized creator and payer count
  ]
  const r = build(rows, [bud('food', 60000), bud('fun', 4000)], ['2026-09-01', OCT])

  it('income, spent, net (income - spent), via the domain functions', () => {
    expect(r.months[1]).toMatchObject({ income: 91000, spent: 30000 + 20000 + 5000 + 1500, net: 91000 - 56500 })
  })
  it('negative net when spending is higher', () => expect(at(build([row('e', { amount_minor: 500 })]).months, 0).net).toBe(-500))
  it('transfers excluded; anonymized rows counted', () => {
    expect(at(r.months, 1).income).toBe(91000)
    expect(at(r.months, 1).spent).toBe(56500)
  })
  it('budget figures: budgeted spent only counts budgeted categories; remaining = budgeted - budgeted spent', () => {
    expect(r.months[1]).toMatchObject({ totalBudgeted: 64000, budgetedSpent: 51500 + 5000, totalRemaining: 64000 - 56500, budgetCount: 2, exceededCount: 1 })
    expect(exceededLabel(at(r.months, 1))).toBe('1 of 2 exceeded')
  })
  it('budgets only count in their own month; a month without budgets is "No budgets"', () => {
    expect(r.months[0]).toMatchObject({ totalBudgeted: 0, budgetCount: 0, exceededCount: 0, spent: 4000 })
    expect(exceededLabel(at(r.months, 0))).toBe('No budgets')
    expect(r.budgets[0]).toEqual([])
  })
  it('subcategory rolls up to its parent; one series per top-level category', () => {
    const food = r.expense.find((s) => s.name === 'Food')!
    expect(food.byMonth).toEqual([0, 51500])
    expect(r.expense.map((s) => s.name).sort()).toEqual(['Food', 'Fun'])
  })
  it('income categories are flat, with a separate Uncategorized income bucket', () => {
    expect(r.income.map((s) => [s.name, s.categoryId, s.byMonth[1]]).sort()).toEqual([['Salary', 'salary', 90000], ['Uncategorized income', null, 1000]])
  })
  it('empty months are zero everywhere and produce no series', () => {
    const e = build([], [], reportWindow(OCT))
    expect(e.months.every((m) => m.income === 0 && m.spent === 0 && m.net === 0 && m.budgetCount === 0)).toBe(true)
    expect(e.expense).toEqual([])
    expect(e.income).toEqual([])
  })
  it('budget lines carry the budget name and wallet', () => {
    expect(at(r.budgets, 1).map((b) => [b.name, b.walletName, b.line.over])).toEqual([['Fun', 'Personal', true], ['Food', 'Personal', false]])
  })
})

describe('several wallets', () => {
  const a = build([row('a1', { amount_minor: 10000 }), row('a2', { type: 'income', amount_minor: 5000, category_id: null })], [bud('food', 8000)])
  const catsB = [cat('food2', 'Food', null, 'expense', 'w2')]
  const b = build([row('b1', { amount_minor: 3000, category_id: 'food2' }), row('b2', { type: 'income', amount_minor: 700, category_id: null })], [bud('food2', 9000, OCT, 'w2')], [OCT], W2, catsB)

  it('totals are the sum of the per-wallet figures', () => {
    const c = combineReports([a, b])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(c.months[0]).toEqual({
      month: OCT, income: 5700, spent: 13000, net: 5700 - 13000, budgetedSpent: 13000, totalBudgeted: 17000, totalRemaining: 4000, exceededCount: 1, budgetCount: 2,
    })
    for (const k of ['income', 'spent', 'net', 'budgetedSpent', 'totalBudgeted', 'totalRemaining'] as const) expect(at(c.months, 0)[k]).toBe(at(a.months, 0)[k] + at(b.months, 0)[k])
  })
  it('categories stay separate per wallet and are labelled with the wallet', () => {
    const c = combineReports([a, b])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(c.expense.map((s) => s.label).sort()).toEqual(['Food · Family', 'Food · Personal'])
    expect(new Set(c.expense.map((s) => s.key)).size).toBe(2)
    expect(c.income.map((s) => s.label).sort()).toEqual(['Uncategorized income · Family', 'Uncategorized income · Personal'])
    expect(at(c.budgets, 0).map((x) => x.walletName).sort()).toEqual(['Family', 'Personal'])
  })
  it('a single wallet uses plain category names', () => {
    const c = combineReports([a])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(c.expense.map((s) => s.label)).toEqual(['Food'])
    expect(c.multiWallet).toBe(false)
  })
  it('refuses to add different currencies', () => {
    const other = { ...b, wallet: { ...W2, currency: 'USD' as never } }
    expect(combineReports([a, other])).toEqual({ kind: 'mixed-currency', currencies: ['PHP', 'USD'] })
  })
  it('nothing selected / empty flags', () => {
    expect(combineReports([])).toEqual({ kind: 'none' })
    const e = combineReports([build([])])
    expect(e).toMatchObject({ kind: 'ok', hasTransactions: false, hasBudgets: false })
  })
})

describe('category views', () => {
  const mk = (n: number, total: number): { key: string; label: string; byMonth: number[]; total: number; archived: boolean } => ({ key: `k${n}`, label: `Cat ${n}`, byMonth: [total, 0], total, archived: false })
  const series = [mk(1, 100), mk(2, 700), mk(3, 300), mk(4, 500), mk(5, 200), mk(6, 50), mk(7, 20)]
  it('chart: top 5 by period total plus All other categories', () => {
    const c = chartSeries(series, ['2026-09-01', OCT])
    expect(c.columns.map((x) => x.label)).toEqual(['Cat 2', 'Cat 4', 'Cat 3', 'Cat 5', 'Cat 1', 'All other categories'])
    expect(c.rows[0]).toMatchObject({ month: '2026-09-01', name: 'Sep', c0: 700, other: 70 })
    expect(at(c.rows, 1).other).toBe(0)
  })
  it('chart: no "other" column when five or fewer', () => {
    expect(chartSeries(series.slice(0, 3), ['2026-09-01', OCT]).columns).toHaveLength(3)
  })
  it('breakdown lists every category, largest detail month first, ties by label then key', () => {
    const rows = breakdown([mk(3, 5), mk(1, 5), { ...mk(2, 5), key: 'a' }, { key: 'z', label: 'Zero', byMonth: [0, 9], total: 9, archived: false }], 0)
    expect(rows.map((r) => r.label)).toEqual(['Cat 1', 'Cat 2', 'Cat 3', 'Zero'])
    expect(rows[3]).toMatchObject({ amount: 0, total: 9 })
  })
})

describe('display helpers', () => {
  it('abbreviates with integer math', () => {
    expect([0, 99, 5000, 99999, 100000, 123456, 1250000, 100000000, 250000000000, -1250000].map(abbreviateMinor)).toEqual(
      ['₱0', '₱0', '₱50', '₱999', '₱1k', '₱1.2k', '₱12.5k', '₱1M', '₱2.5B', '-₱12.5k'],
    )
  })
  it('selection: default is every active wallet, saved ids the user no longer has are dropped', () => {
    const w = (id: string, archivedAt: string | null = null) => ({ id, archivedAt }) as Wallet
    const ws = [w('a'), w('b', '2026-01-01'), w('c')]
    expect(resolveSelection(null, ws)).toEqual(['a', 'c'])
    expect(resolveSelection(['b', 'gone', 'c'], ws)).toEqual(['b', 'c'])
    expect(resolveSelection([], ws)).toEqual([])
    expect(parseSelection(null)).toBeNull()
    expect(parseSelection('nonsense')).toBeNull()
    expect(parseSelection('[1]')).toBeNull()
    expect(parseSelection('["a"]')).toEqual(['a'])
  })
})

describe('reconciliation with the Dashboard (pending outbox items)', () => {
  const server: TransactionRow[] = [
    row('s1', { amount_minor: 300000, category_id: 'groc' }),
    row('s2', { type: 'income', amount_minor: 2000000, category_id: null }),
    row('s3', { type: 'transfer', amount_minor: 555000, category_id: null, destination_account_id: 'bank', paid_by_user_id: null }),
    row('s4', { amount_minor: 100000, category_id: 'food' }), // updated below
    row('s5', { amount_minor: 40000, category_id: 'food' }), // deleted below
    row('s6', { amount_minor: 25000, category_id: 'fun', created_by: null, paid_by_user_id: null }), // anonymized
    row('s7', { amount_minor: 99900, category_id: 'food', date: '2026-09-12' }), // another month
    row('s8', { amount_minor: 12300, category_id: 'food' }), // also in the outbox as a CREATE the server already has
  ]
  const budgets = [bud('food', 800000), bud('fun', 20000), bud('food', 500000, '2026-09-01')]
  const items: OutboxItem[] = [
    item('e1', { payload: expense({ category_id: 'groc', amount_minor: 50000 }) }),
    item('s4', { op: 'UPDATE', expected_version: 1, base: server[3], payload: expense({ category_id: 'fun', amount_minor: 150000 }), status: 'FAILED' }),
    item('s5', { op: 'DELETE', expected_version: 1, base: server[4], payload: null, status: 'SYNCING' }),
    item('b1', { payload: expense({ amount_minor: 77700, category_id: 'food' }), status: 'BLOCKED' }),
    item('c1', { payload: expense({ amount_minor: 88800, category_id: 'food' }), status: 'CONFLICT' }),
    item('c2', { op: 'UPDATE', expected_version: 1, base: server[0], payload: expense({ amount_minor: 1, category_id: 'food' }), status: 'CONFLICT' }),
    item('i1', { payload: expense({ type: 'income', category_id: null, account_id: 'cash', amount_minor: 30000 }) }),
    item('i2', { payload: expense({ type: 'income', category_id: 'salary', account_id: 'cash', amount_minor: 4000, date: '2026-09-02' }) }), // other month
    item('t1', { payload: expense({ type: 'transfer', category_id: null, account_id: 'a', destination_account_id: 'b', amount_minor: 666000 }) }),
    item('s8', { payload: expense({ category_id: 'food', amount_minor: 12300 }) }),
    item('o1', { wallet_id: 'w2', payload: expense({ amount_minor: 555 }) }), // another wallet's item
  ]
  const confirmed = ['s8']
  const inputs: ReportInputs = { transactions: server, categories: cats, budgets, confirmed }

  it('equals the Dashboard for the same wallet and month', () => {
    const months = reportWindow(OCT)
    const report = buildWalletReport(W1, projectReportRows(inputs, items, 'w1'), cats, budgets, months)
    const monthRows = (type: 'expense' | 'income') => server.filter((t) => t.type === type && t.date.startsWith('2026-10')).map(({ id, type: ty, amount_minor, category_id, date }) => ({ id, type: ty, amount_minor, category_id, date }))
    const dash: DashboardInputs = { month: OCT, accounts: [], budgets: budgets.filter((b) => b.month === OCT), spend: monthRows('expense'), income: monthRows('income'), categories: cats, confirmed }
    const d = projectDashboard(dash, items, 'w1')
    const m = at(report.months, months.indexOf(OCT))
    expect({ income: m.income, spent: m.spent, budgetedSpent: m.budgetedSpent, totalBudgeted: m.totalBudgeted, totalRemaining: m.totalRemaining }).toEqual({
      income: d.monthlyIncome, spent: d.totalSpent, budgetedSpent: d.budgetedSpent, totalBudgeted: d.totalBudgeted, totalRemaining: d.totalRemaining,
    })
    // and the figures are what we expect by hand: blocked/conflict ignored, update/delete applied, the synced create counted once
    expect(m.income).toBe(2000000 + 30000)
    expect(m.spent).toBe(300000 + 50000 + 150000 + 25000 + 12300)
    expect(m.budgetCount).toBe(d.budgetCount)
  })

  it('the September column matches a September Dashboard too (budget and pending income of that month)', () => {
    const months = reportWindow(OCT)
    const report = buildWalletReport(W1, projectReportRows(inputs, items, 'w1'), cats, budgets, months)
    const sep = '2026-09-01'
    const sepRows = (type: 'expense' | 'income') => server.filter((t) => t.type === type && t.date.startsWith('2026-09')).map(({ id, type: ty, amount_minor, category_id, date }) => ({ id, type: ty, amount_minor, category_id, date }))
    const d = projectDashboard({ month: sep, accounts: [], budgets: budgets.filter((b) => b.month === sep), spend: sepRows('expense'), income: sepRows('income'), categories: cats, confirmed }, items, 'w1')
    const m = at(report.months, months.indexOf(sep))
    expect([m.income, m.spent, m.budgetedSpent, m.totalBudgeted, m.totalRemaining]).toEqual([d.monthlyIncome, d.totalSpent, d.budgetedSpent, d.totalBudgeted, d.totalRemaining])
    expect(m.income).toBe(4000)
  })
})

describe('reconciliation with the Dashboard when budgets carry over (spec 12.1)', () => {
  const AUG = '2026-08-01'
  const SEP = '2026-09-01'
  const budgets = [bud('food', 400000, AUG, 'w1', true), bud('food', 500000, SEP, 'w1', true), bud('food', 800000, OCT, 'w1', true), bud('fun', 20000, OCT)]
  const server: TransactionRow[] = [
    row('a1', { amount_minor: 10000, category_id: 'food', date: '2026-08-12' }),
    row('p1', { amount_minor: 99900, category_id: 'groc', date: '2026-09-12' }),
    row('o1', { amount_minor: 30000, category_id: 'food' }),
    row('o2', { amount_minor: 5000, category_id: 'fun' }),
  ]
  // pending: an expense in the chain month September, a late edit of the August expense, one in October, and a blocked one that never counts
  const items: OutboxItem[] = [
    item('n1', { payload: expense({ category_id: 'food', amount_minor: 50000, date: '2026-09-20' }) }),
    item('a1', { op: 'UPDATE', expected_version: 1, base: server[0], payload: expense({ category_id: 'food', amount_minor: 60000, date: '2026-08-12' }), status: 'FAILED' }),
    item('n2', { payload: expense({ category_id: 'food', amount_minor: 7000 }) }),
    item('n3', { payload: expense({ category_id: 'food', amount_minor: 999999, date: '2026-09-25' }), status: 'BLOCKED' }),
  ]
  const inputs: ReportInputs = { transactions: server, categories: cats, budgets, confirmed: [] }
  const slim = (t: TransactionRow) => ({ id: t.id, type: t.type, amount_minor: t.amount_minor, category_id: t.category_id, date: t.date })
  const dashboard = (): DashboardInputs => ({
    month: OCT,
    accounts: [],
    budgets: budgets.filter((b) => b.month === OCT),
    spend: server.filter((t) => t.date.startsWith('2026-10')).map(slim),
    income: [],
    carry: { budgets, spend: server.filter((t) => t.date < OCT).map(slim) }, // what loadCarry reads: expenses from the chain start up to the month
    categories: cats,
    confirmed: [],
  })

  it('Reports equal the Dashboard for October, including the carry-in from the chained earlier months and the pending items', () => {
    const months = reportWindow(OCT)
    const report = buildWalletReport(W1, projectReportRows(inputs, items, 'w1'), cats, budgets, months)
    const d = projectDashboard(dashboard(), items, 'w1')
    const m = at(report.months, months.indexOf(OCT))
    expect({ spent: m.spent, budgetedSpent: m.budgetedSpent, totalBudgeted: m.totalBudgeted, totalRemaining: m.totalRemaining }).toEqual({
      spent: d.totalSpent, budgetedSpent: d.budgetedSpent, totalBudgeted: d.totalBudgeted, totalRemaining: d.totalRemaining,
    })
    // by hand: Aug leftover 400000 - 60000 = 340000; Sep limit 840000, spent 99900 + 50000 -> leftover 690100; Oct food limit 1490100, fun 20000
    expect(m.totalBudgeted).toBe(1490100 + 20000)
    expect(m.budgetedSpent).toBe(30000 + 7000 + 5000)
    expect(m.totalRemaining).toBe(1490100 + 20000 - 42000)
    const food = at(report.budgets, months.indexOf(OCT)).find((b) => b.categoryId === 'food')!
    expect(food.line).toMatchObject({ amount: 800000, carryIn: 690100, budget: 1490100 })
    expect(d.attention.find((l) => l.categoryId === 'food')).toMatchObject({ carryIn: 690100, budget: 1490100 })
  })
  it('the September column carries August the same way', () => {
    const months = reportWindow(OCT)
    const report = buildWalletReport(W1, projectReportRows(inputs, items, 'w1'), cats, budgets, months)
    const sep = at(report.budgets, months.indexOf(SEP)).find((b) => b.categoryId === 'food')!
    expect(sep.line).toMatchObject({ carryIn: 340000, budget: 840000, spent: 149900 })
  })
  it('a snapshot of budgets saved before the setting existed is flagged and reads as no carry', () => {
    const old = budgets.map((b) => { const c: Record<string, unknown> = { ...b }; delete c.rollover; return c as unknown as Budget })
    expect(lacksRollover(old)).toBe(true)
    expect(lacksRollover(budgets)).toBe(false)
    expect(lacksRollover([])).toBe(false)
    const report = buildWalletReport(W1, projectReportRows({ ...inputs, budgets: old }, [], 'w1'), cats, old, [OCT])
    expect(at(report.months, 0).totalBudgeted).toBe(800000 + 20000)
  })
})

describe('Net Worth report (spec 13.1 report 5)', () => {
  const NOV = '2026-11-01'
  const accounts: ReportAccount[] = [
    { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 500000 },
    { id: 'bank', name: 'Bank', type: 'bank', openingBalanceMinor: 1000000 },
    { id: 'visa', name: 'Visa', type: 'credit_card', openingBalanceMinor: -100000 },
    { id: 'car', name: 'Car loan', type: 'loan', openingBalanceMinor: -2000000 },
  ]
  const months = [OCT, NOV]
  const nw = (rows: TransactionRow[], accts: ReportAccount[] | undefined = accounts, ms = months, w = W1) => buildWalletReport(w, rows, cats, [], ms, accts).netWorth
  const at2 = (r: ReturnType<typeof nw>, i: number) => at(r!.months, i).totals

  it('counts the opening balances and only transactions dated on or before each month end', () => {
    const rows = [
      row('a', { account_id: 'cash', amount_minor: 20000, date: '2026-10-31' }),
      row('b', { account_id: 'visa', amount_minor: 50000, date: '2026-11-01' }),
      row('c', { type: 'income', account_id: 'bank', category_id: null, amount_minor: 70000, date: '2026-11-30' }),
      row('d', { account_id: 'cash', amount_minor: 1, date: '2026-12-01' }),
    ]
    const r = nw(rows)
    expect(at2(r, 0)).toEqual({ totalBalance: 480000 + 1000000, owed: 2100000, netWorth: 1480000 - 2100000 })
    expect(at2(r, 1)).toEqual({ totalBalance: 480000 + 1070000, owed: 2150000, netWorth: 1550000 - 2150000 })
  })
  it('a payment moves Total Balance and Owed but not Net Worth; a card expense is spending that raises Owed', () => {
    const before = at2(nw([]), 0)
    const paid = at2(nw([row('p', { type: 'transfer', account_id: 'bank', destination_account_id: 'visa', category_id: null, amount_minor: 60000 })]), 0)
    expect(paid.totalBalance).toBe(before.totalBalance - 60000)
    expect(paid.owed).toBe(before.owed - 60000)
    expect(paid.netWorth).toBe(before.netWorth)
    const spent = at2(nw([row('x', { account_id: 'visa', amount_minor: 25000 })]), 0)
    expect(spent).toEqual({ totalBalance: before.totalBalance, owed: before.owed + 25000, netWorth: before.netWorth - 25000 })
    // borrowing cash from a loan: Total Balance up, Owed up, Net Worth unchanged
    const borrowed = at2(nw([row('l', { type: 'transfer', account_id: 'car', destination_account_id: 'cash', category_id: null, amount_minor: 100000 })]), 0)
    expect(borrowed).toEqual({ totalBalance: before.totalBalance + 100000, owed: before.owed + 100000, netWorth: before.netWorth })
  })
  it('an overpaid card gives a negative Owed, shown as In credit', () => {
    const r = nw([row('p', { type: 'transfer', account_id: 'bank', destination_account_id: 'visa', category_id: null, amount_minor: 300000 })], [accounts[1]!, accounts[2]!])
    expect(at2(r, 0).owed).toBe(-200000)
    expect(owedDisplay(at2(r, 0).owed)).toEqual({ state: 'in_credit', amount: 200000 })
  })
  it('the current month is today\'s balance, like the Dashboard, so a transaction dated after month end still counts', () => {
    const rows = [row('f', { account_id: 'cash', amount_minor: 1500, date: '2027-01-15' })]
    const r = buildWalletNetWorth(accounts, rows, [NOV, '2026-12-01'], new Date(2026, 11, 5))
    expect(at(r.months, 0).totals.totalBalance).toBe(1500000)
    expect(at(r.months, 1).totals.totalBalance).toBe(1500000 - 1500)
  })
  it('lists each account\'s month-end balance, and an account counts with its opening balance in every month', () => {
    const r = nw([row('a', { account_id: 'cash', amount_minor: 20000, date: '2026-11-10' })])
    expect(at(r!.months, 0).accounts.map((a) => [a.id, a.balanceMinor])).toEqual([['cash', 500000], ['bank', 1000000], ['visa', -100000], ['car', -2000000]])
    expect(at(r!.months, 1).accounts[0]!.balanceMinor).toBe(480000)
  })
  it('several wallets sum; shared wallets count in full', () => {
    const a = buildWalletReport(W1, [], cats, [], months, accounts)
    const b = buildWalletReport(W2, [row('x', { account_id: 'w2cash', amount_minor: 1000 })], cats, [], months, [{ id: 'w2cash', name: 'Cash', type: 'cash', openingBalanceMinor: 5000 }])
    const c = combineReports([a, b])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(at(c.netWorth.months, 0)).toMatchObject({ totalBalance: 1500000 + 4000, owed: 2100000, netWorth: 1500000 + 4000 - 2100000 })
    expect(c.netWorth.wallets.map((w) => w.walletName)).toEqual(['Personal', 'Family'])
    expect(c.netWorth).toMatchObject({ omitted: [], hasAccounts: true, hasCredit: true })
  })
  it('without a credit account Net Worth equals Total Balance and hasCredit is false', () => {
    const c = combineReports([buildWalletReport(W1, [], cats, [], months, [accounts[0]!, accounts[1]!])])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(c.netWorth.hasCredit).toBe(false)
    expect(at(c.netWorth.months, 1)).toMatchObject({ totalBalance: 1500000, owed: 0, netWorth: 1500000 })
  })
  it('a snapshot from before the report (no accounts, or rows without an account) is named and left out, never counted as zero; the other reports still work', () => {
    const oldRows = [{ id: 'o1', type: 'expense' as const, amount_minor: 10000, category_id: 'food', date: '2026-10-05' }]
    const old = buildWalletReport(W2, oldRows, cats, [bud('food', 50000, OCT, 'w2')], months) // no accounts at all
    const noAccountOnRows = buildWalletReport(W2, oldRows, cats, [], months, accounts) // accounts but old rows
    expect(old.netWorth).toBeNull()
    expect(noAccountOnRows.netWorth).toBeNull()
    const fresh = buildWalletReport(W1, [], cats, [], months, accounts)
    const c = combineReports([fresh, old])
    if (c.kind !== 'ok') throw new Error('expected ok')
    expect(c.netWorth.omitted).toEqual(['Family'])
    expect(c.netWorth.wallets.map((w) => w.walletId)).toEqual(['w1'])
    expect(at(c.netWorth.months, 0).totalBalance).toBe(1500000) // Family is not in it, not even as 0
    // spending, income and budgets from the old snapshot are intact
    expect(at(c.months, 0)).toMatchObject({ spent: 10000, totalBudgeted: 50000 })
    // only old wallets: no accounts at all
    const onlyOld = combineReports([old])
    if (onlyOld.kind !== 'ok') throw new Error('expected ok')
    expect(onlyOld.netWorth).toMatchObject({ omitted: ['Family'], hasAccounts: false, wallets: [] })
  })
  it('an empty accounts list is real data (no accounts yet), not an old snapshot', () => {
    expect(nw([], [])).not.toBeNull()
  })
  it('overflow is guarded', () => {
    const big: ReportAccount[] = [{ id: 'a', name: 'A', type: 'cash', openingBalanceMinor: Number.MAX_SAFE_INTEGER }, { id: 'b', name: 'B', type: 'cash', openingBalanceMinor: 1 }]
    expect(() => nw([], big)).toThrow(RangeError)
  })
})

describe('Net Worth reconciles with the Dashboard for one wallet in the current month, with pending outbox items', () => {
  const accounts: ReportAccount[] = [
    { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 500000 },
    { id: 'bank', name: 'Bank', type: 'bank', openingBalanceMinor: 1000000 },
    { id: 'visa', name: 'Visa', type: 'credit_card', openingBalanceMinor: -100000 },
    { id: 'car', name: 'Car loan', type: 'loan', openingBalanceMinor: -2000000 },
  ]
  const server: TransactionRow[] = [
    row('s1', { account_id: 'cash', amount_minor: 20000 }),
    row('s2', { type: 'income', account_id: 'cash', category_id: null, amount_minor: 300000, date: '2026-10-06' }),
    row('s3', { account_id: 'visa', amount_minor: 150000, date: '2026-10-07' }),
    row('s4', { type: 'transfer', account_id: 'bank', destination_account_id: 'visa', category_id: null, amount_minor: 400000, date: '2026-10-09' }),
    row('s5', { account_id: 'visa', amount_minor: 5000 }), // updated below
    row('s6', { account_id: 'cash', amount_minor: 7000 }), // deleted below
    row('s7', { account_id: 'cash', amount_minor: 1000, date: '2026-09-12' }), // an earlier month
    row('s8', { account_id: 'cash', amount_minor: 3000 }), // also in the outbox; the server already has it
  ]
  const items: OutboxItem[] = [
    item('e1', { payload: expense({ account_id: 'visa', amount_minor: 25000 }) }),
    item('p1', { payload: expense({ type: 'transfer', category_id: null, account_id: 'cash', destination_account_id: 'car', amount_minor: 60000 }) }),
    item('s5', { op: 'UPDATE', expected_version: 1, base: server[4], payload: expense({ account_id: 'visa', amount_minor: 8000 }), status: 'FAILED' }),
    item('s6', { op: 'DELETE', expected_version: 1, base: server[5], payload: null, status: 'SYNCING' }),
    item('b1', { payload: expense({ account_id: 'cash', amount_minor: 99999 }), status: 'BLOCKED' }),
    item('c1', { payload: expense({ account_id: 'visa', amount_minor: 88888 }), status: 'CONFLICT' }),
    item('s8', { payload: expense({ account_id: 'cash', amount_minor: 3000 }) }),
    item('o1', { wallet_id: 'w2', payload: expense({ account_id: 'cash', amount_minor: 555 }) }),
  ]
  const confirmed = ['s8']
  // What the service stores: the allowlisted rows only.
  const stored = server.map(({ id, type, amount_minor, category_id, date, account_id, destination_account_id }) => ({ id, type, amount_minor, category_id, date, account_id, destination_account_id }))
  const inputs: ReportInputs = { transactions: stored, categories: cats, budgets: [], accounts, confirmed }

  it('Total Balance, Owed and Net Worth equal the Dashboard\'s', () => {
    const months = reportWindow(OCT)
    const report = buildWalletReport(W1, projectReportRows(inputs, items, 'w1'), cats, [], months, inputs.accounts)
    const dashAccounts = accounts.map((a): Account => ({
      id: a.id, name: a.name, type: a.type as Account['type'], walletId: 'w1', holder: null, currency: 'PHP', hasTransactions: true,
      openingBalanceMinor: a.openingBalanceMinor, currentBalanceMinor: accountBalance(a.id, a.openingBalanceMinor, server),
    }))
    const d = projectDashboard({ month: OCT, accounts: dashAccounts, budgets: [], spend: [], categories: cats, confirmed }, items, 'w1', '2026-10-20')
    const m = at(report.netWorth!.months, months.indexOf(OCT))
    expect(m.totals).toEqual({ totalBalance: d.totalBalance, owed: d.owed, netWorth: d.netWorth })
    // and by hand: pending create, payment, update and delete applied; BLOCKED, CONFLICT and another wallet's item ignored; s8 once
    expect(m.totals.totalBalance).toBe(500000 - 20000 + 300000 - 3000 + 1000000 - 400000 - 60000 - 1000)
    expect(m.totals.owed).toBe(-(-100000 - 150000 + 400000 - 8000 - 25000) + 2000000 - 60000)
    expect(m.totals.netWorth).toBe(m.totals.totalBalance - m.totals.owed)
  })
})

describe('archived categories and colours in Reports (spec 11.2)', () => {
  const archivedCats: Category[] = [
    { ...cat('food', 'Food'), color: 'blue' }, cat('groc', 'Groceries', 'food'), { ...cat('fun', 'Fun'), archivedAt: '2026-10-20T00:00:00Z' },
    cat('salary', 'Salary', null, 'income'), { ...cat('gift', 'Gift', null, 'income'), color: 'pink' },
  ]
  const rows = [
    row('e1', { amount_minor: 1000, category_id: 'fun' }), row('e2', { amount_minor: 100, category_id: 'food' }), row('e3', { amount_minor: 50, category_id: 'groc' }),
    row('i1', { type: 'income', amount_minor: 900, category_id: 'salary' }), row('i2', { type: 'income', amount_minor: 100, category_id: null }),
  ]
  const wr = buildWalletReport(W1, rows, archivedCats, [], [OCT])
  const plain = buildWalletReport(W1, rows, cats, [], [OCT])
  it('an archived category keeps its figures and is marked; the others are not', () => {
    const fun = wr.expense.find((s) => s.categoryId === 'fun')!
    expect(fun).toMatchObject({ archived: true, byMonth: [1000] })
    expect(wr.expense.find((s) => s.categoryId === 'food')).toMatchObject({ archived: false, color: 'blue' })
    expect(wr.months[0]).toEqual(plain.months[0]) // archiving changes no figure
  })
  it('lists archived categories after the active ones, even when larger', () => {
    const c = combineReports([wr])
    if (c.kind !== 'ok') throw new Error('expected a report')
    const rowsOut = breakdown(c.expense, 0)
    expect(rowsOut.map((r) => [r.label, r.archived])).toEqual([['Food', false], ['Fun', true]])
    expect(rowsOut[1]!.amount).toBeGreaterThan(rowsOut[0]!.amount)
  })
  it('a subcategory of an archived parent is archived; spending still rolls up unchanged', () => {
    const parentArchived = [{ ...cat('food', 'Food'), archivedAt: 'x' }, cat('groc', 'Groceries', 'food')]
    const r = buildWalletReport(W1, [row('e1', { amount_minor: 70, category_id: 'groc' })], parentArchived, [], [OCT])
    expect(r.expense[0]).toMatchObject({ categoryId: 'food', archived: true, byMonth: [70] })
  })
  it('a snapshot without the new fields reads as active and uncoloured; Uncategorized income has no swatch', () => {
    expect(plain.expense.every((s) => !s.archived && s.color === null)).toBe(true)
    const un = plain.income.find((s) => s.categoryId === null)!
    expect(un).toMatchObject({ archived: false })
    expect(un.color).toBeUndefined()
    const c = combineReports([wr])
    if (c.kind !== 'ok') throw new Error('expected a report')
    expect(c.income.find((s) => s.key.endsWith('uncategorized'))!.color).toBeUndefined()
    expect(c.income.find((s) => s.label === 'Salary')).toMatchObject({ archived: false, color: null })
  })
})
