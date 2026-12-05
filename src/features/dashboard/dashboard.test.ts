import { describe, expect, it, vi } from 'vitest'
import { summarizeBudgets } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Budget } from '../budgets/budget'
import { currentMonth } from '../budgets/budget'
import type { Category } from '../categories/category'
import type { Wallet } from '../wallets/wallet'
import { attentionAlerts, buildDashboard, pickWallet } from './dashboard'
import { createDashboardService } from './dashboardService'

const M = '2026-10-01'
const cat = (id: string, parentId: string | null = null): Category => ({ id, walletId: 'w', parentId, name: id, kind: 'expense' })
const cats = [cat('food'), cat('groceries', 'food'), cat('coffee', 'food'), cat('transport'), cat('bills')]
const bud = (categoryId: string, amountMinor: number, month = M, rollover = false): Budget => ({ id: `${categoryId}-${month}`, walletId: 'w', categoryId, month, amountMinor, rollover })
let n = 0
const exp = (category_id: string, amount_minor: number, date = '2026-10-05') => ({ id: `s${n++}`, type: 'expense' as const, amount_minor, category_id, date })
const acct = (currentBalanceMinor: number) => ({ currentBalanceMinor }) as Account
const wallet = (id: string) => ({ id }) as Wallet

describe('summarizeBudgets', () => {
  it('zero budgets and zero spending', () => {
    expect(summarizeBudgets([], new Map())).toEqual({ totalBudgeted: 0, totalSpent: 0, budgetedSpent: 0, totalRemaining: 0, lines: [] })
  })
  it('exact budget is exceeded', () => {
    const s = summarizeBudgets([{ categoryId: 'a', amountMinor: 100 }], new Map([['a', 100]]))
    expect(s.totalRemaining).toBe(0)
    expect(s.lines[0]).toMatchObject({ over: true, percentUsed: 100 })
  })
  it('over budget gives negative remaining', () => {
    expect(summarizeBudgets([{ categoryId: 'a', amountMinor: 1600000 }], new Map([['a', 1800000]])).totalRemaining).toBe(-200000)
  })
  it('ranks over-budget first, then by percent used; ties are deterministic', () => {
    const budgets = ['a', 'b', 'c', 'd', 'e'].map((categoryId) => ({ categoryId, amountMinor: 1000 }))
    const spent = new Map([['a', 840], ['b', 1062], ['c', 950], ['d', 0], ['e', 950]])
    expect(summarizeBudgets(budgets, spent).lines.map((l) => l.categoryId)).toEqual(['b', 'c', 'e', 'a', 'd'])
  })
})

describe('buildDashboard', () => {
  const base = { month: M, categories: cats }
  it('Food 8000 budget, Groceries 3000 + Coffee 500 → 3500 spent, 4500 remaining; balances summed', () => {
    const d = buildDashboard({ ...base, accounts: [acct(500000), acct(-20000)], budgets: [bud('food', 800000)], spend: [exp('groceries', 300000), exp('coffee', 50000)] })
    expect(d).toMatchObject({ totalBalance: 480000, totalBudgeted: 800000, totalSpent: 350000, totalRemaining: 450000, budgetCount: 1 })
    expect(d.attention[0]).toMatchObject({ name: 'food', spent: 350000, over: false })
  })
  it('ignores income, transfers and other months; unbudgeted expenses still count as spent', () => {
    const spend = [
      exp('food', 100),
      exp('bills', 50), // no budget for bills
      exp('food', 999, '2026-09-30'),
      exp('food', 999, '2026-11-01'),
      { id: 'i', type: 'income' as const, amount_minor: 5000, category_id: 'food', date: '2026-10-05' },
      { id: 't', type: 'transfer' as const, amount_minor: 5000, category_id: null, date: '2026-10-05' },
    ]
    const d = buildDashboard({ ...base, accounts: [], budgets: [bud('food', 1000)], spend })
    expect(d.totalSpent).toBe(150)
  })
  it('no budgets, no transactions: zeros and an empty attention list', () => {
    expect(buildDashboard({ ...base, accounts: [], budgets: [], spend: [] })).toMatchObject({ accountCount: 0, totalBalance: 0, totalSpent: 0, budgetCount: 0, attention: [] })
  })
  it('shows only the top three', () => {
    const budgets = ['food', 'transport', 'bills', 'groceries'].map((c) => bud(c, 1000))
    expect(buildDashboard({ ...base, accounts: [], budgets, spend: [exp('transport', 500)] }).attention).toHaveLength(3)
  })
})

describe('dashboard metrics: Total Spent vs Budgeted Spent vs Monthly Income', () => {
  const base = { month: M, categories: cats, accounts: [] as Account[], budgets: [bud('food', 800000)] }
  const inc = (amount_minor: number, date = '2026-10-05') => ({ id: `i${n++}`, type: 'income' as const, amount_minor, category_id: null, date })
  const xfer = (amount_minor: number, date = '2026-10-05') => ({ id: `t${n++}`, type: 'transfer' as const, amount_minor, category_id: null, date })
  const metrics = (d: ReturnType<typeof buildDashboard>) => ({ spent: d.totalSpent, budgeted: d.budgetedSpent, income: d.monthlyIncome })

  it('required scenario: 5,000 budgeted + 2,000 unbudgeted expense, 20,000 income, 3,000 transfer', () => {
    const d = buildDashboard({ ...base, spend: [exp('groceries', 500000), exp('bills', 200000), xfer(300000)], income: [inc(2000000)] })
    expect(metrics(d)).toEqual({ spent: 700000, budgeted: 500000, income: 2000000 })
  })
  it('case 1: only budgeted expenses', () => {
    expect(metrics(buildDashboard({ ...base, spend: [exp('groceries', 500000)] }))).toEqual({ spent: 500000, budgeted: 500000, income: 0 })
  })
  it('case 2: only unbudgeted expenses', () => {
    expect(metrics(buildDashboard({ ...base, spend: [exp('bills', 500000)] }))).toEqual({ spent: 500000, budgeted: 0, income: 0 })
  })
  it('case 3: no expenses', () => {
    expect(metrics(buildDashboard({ ...base, spend: [] }))).toEqual({ spent: 0, budgeted: 0, income: 0 })
  })
  it('case 4: income only counts as income, never as spending', () => {
    expect(metrics(buildDashboard({ ...base, spend: [], income: [inc(1500000), inc(250000)] }))).toEqual({ spent: 0, budgeted: 0, income: 1750000 })
  })
  it('case 5: transfers only count as neither spending nor income', () => {
    expect(metrics(buildDashboard({ ...base, spend: [xfer(300000)], income: [xfer(100000)] }))).toEqual({ spent: 0, budgeted: 0, income: 0 })
  })
  it('case 6: mixed month, other months excluded, subcategories roll up to their budget', () => {
    const d = buildDashboard({
      ...base,
      budgets: [bud('food', 800000), bud('transport', 300000)],
      spend: [
        exp('groceries', 300000), exp('coffee', 50000), // food (via subcategories): 3,500
        exp('transport', 100000), // budgeted: 1,000
        exp('bills', 70000), // unbudgeted: 700
        exp('food', 999, '2026-09-30'), exp('bills', 999, '2026-11-01'), // other months
        xfer(400000),
      ],
      income: [inc(3000000), inc(500000), inc(999, '2026-09-30')],
    })
    expect(metrics(d)).toEqual({ spent: 520000, budgeted: 450000, income: 3500000 })
    expect(d.totalBudgeted).toBe(1100000)
  })
  it('Budgeted Spent never exceeds Total Spent and the unbudgeted part is the difference', () => {
    const d = buildDashboard({ ...base, spend: [exp('groceries', 123456), exp('bills', 7890)] })
    expect(d.totalSpent - d.budgetedSpent).toBe(7890)
  })
  it('a snapshot cached before income existed still builds (income 0 until it revalidates)', () => {
    expect(buildDashboard({ ...base, spend: [exp('groceries', 100)] }).monthlyIncome).toBe(0)
  })
  it('Needs Attention keeps using the D2 thresholds', () => {
    const d = buildDashboard({ ...base, budgets: [bud('food', 1000)], spend: [exp('food', 800)] })
    expect(d.attention[0]).toMatchObject({ status: 'warning', over: false })
    expect(buildDashboard({ ...base, budgets: [bud('food', 1000)], spend: [exp('food', 1000)] }).attention[0]).toMatchObject({ status: 'exceeded', over: true })
  })
})

describe('Total Remaining = Total Budgeted - Budgeted Spent', () => {
  const remaining = (budgeted: number, spend: ReturnType<typeof exp>[]) => {
    const d = buildDashboard({ month: M, categories: cats, accounts: [], budgets: budgeted ? [bud('food', budgeted)] : [], spend })
    return { remaining: d.totalRemaining, spent: d.totalSpent, budgetedSpent: d.budgetedSpent, over: d.totalRemaining < 0 }
  }
  it('case 1: unbudgeted spending does not reduce remaining', () => {
    expect(remaining(800000, [exp('bills', 200000)])).toMatchObject({ remaining: 800000, spent: 200000, budgetedSpent: 0 })
  })
  it('case 2: budgeted spending reduces remaining; unbudgeted does not', () => {
    expect(remaining(800000, [exp('groceries', 200000), exp('bills', 100000)])).toMatchObject({ remaining: 600000, spent: 300000, budgetedSpent: 200000 })
  })
  it('case 3: all spending budgeted leaves zero', () => {
    expect(remaining(800000, [exp('groceries', 500000), exp('coffee', 300000)])).toMatchObject({ remaining: 0, spent: 800000, over: false })
  })
  it('case 4: budget exceeded gives negative remaining', () => {
    expect(remaining(800000, [exp('food', 900000)])).toMatchObject({ remaining: -100000, over: true })
  })
  it('case 5: no budget means zero remaining, whatever is spent', () => {
    expect(remaining(0, [exp('bills', 300000)])).toMatchObject({ remaining: 0, spent: 300000, budgetedSpent: 0 })
  })
})

describe('current month and wallet selection', () => {
  it('month is the local calendar month, first day, regardless of time of day', () => {
    expect(currentMonth(new Date(2026, 9, 1, 0, 0))).toBe('2026-10-01')
    expect(currentMonth(new Date(2026, 9, 31, 23, 59))).toBe('2026-10-01')
  })
  it('picks the saved wallet, else the first, else null', () => {
    const ws = [wallet('a'), wallet('b')]
    expect(pickWallet(ws, 'b')?.id).toBe('b')
    expect(pickWallet(ws, 'gone')?.id).toBe('a')
    expect(pickWallet(ws, null)?.id).toBe('a')
    expect(pickWallet([], 'a')).toBeNull()
  })
  it('never picks an archived wallet: a saved archived id falls back to the first active; all archived gives null', () => {
    const arch = (id: string) => ({ id, archivedAt: '2026-10-01T00:00:00Z' }) as Wallet
    expect(pickWallet([arch('a'), wallet('b'), wallet('c')], 'a')?.id).toBe('b')
    expect(pickWallet([wallet('a'), arch('b')], 'b')?.id).toBe('a')
    expect(pickWallet([arch('a'), arch('b')], 'a')).toBeNull()
  })
})

describe('dashboard service', () => {
  const deps = (over: Partial<Record<string, (...a: never[]) => Promise<never[]>>> = {}) => ({
    transactions: { existingIds: over.tx ?? (async () => []) },
    categories: { list: async () => cats },
    budgets: { listAll: over.listAll ?? (async () => [bud('food', 1000)]), spendingRange: over.range ?? (async () => []), spending: over.spend ?? (async () => []), income: over.income ?? (async () => []) },
    accounts: { list: async () => [acct(100)] },
  })
  it('maps loaded data', async () => {
    const d = await createDashboardService(deps() as never).load('w', M)
    expect(buildDashboard(d)).toMatchObject({ totalBalance: 100, totalBudgeted: 1000, totalSpent: 0, totalRemaining: 1000 })
  })
  it('saves the wallet funds in the snapshot, and a failed funds read hides only Reserved (never ₱0)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const funds = { funds: [], entries: [], linked: [] }
    const withFunds = await createDashboardService({ ...deps(), reserved: { baseline: async () => funds } } as never).load('w', M)
    expect(withFunds.funds).toEqual(funds)
    const failed = await createDashboardService({ ...deps(), reserved: { baseline: async () => { throw new Error('relation does not exist') } } } as never).load('w', M)
    expect(failed).not.toHaveProperty('funds')
    expect(buildDashboard(failed)).toMatchObject({ totalBalance: 100, reserved: null })
  })
  it('turns any failure into a safe message with no raw error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = deps({ spend: async () => { throw new Error('PGRST301 secret detail') } })
    await expect(createDashboardService(failing as never).load('w', M)).rejects.toThrow("We couldn't load your financial summary. Please try again.")
  })
  it('a failed income read fails the whole load (no partial totals)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = deps({ income: async () => { throw new Error('boom') } })
    await expect(createDashboardService(failing as never).load('w', M)).rejects.toThrow("We couldn't load your financial summary")
  })
})

describe('attentionAlerts', () => {
  const line = (over: boolean) => ({ categoryId: 'c', name: 'Food', over, percentUsed: over ? 120 : 10, spent: 0, budget: 0, remaining: 0 }) as never
  const data = (attention: never[], budgetCount = attention.length) => ({ attention, budgetCount, creditAttention: [] }) as never
  it('is empty when budgets are healthy and nothing is queued', () => {
    expect(attentionAlerts(data([line(false)]), [], 'w')).toEqual([])
  })
  it('flags no budgets, overspent lines, pending and sync issues for this wallet only', () => {
    const items = [{ wallet_id: 'w', status: 'PENDING' }, { wallet_id: 'w', status: 'FAILED' }, { wallet_id: 'other', status: 'PENDING' }]
    expect(attentionAlerts(data([]), items, 'w').map((a) => a.kind)).toEqual(['sync-issue', 'pending', 'no-budgets'])
    expect(attentionAlerts(data([line(true), line(false)]), [], 'w')).toMatchObject([{ kind: 'overspent', lines: [{ over: true }] }])
  })
})

describe('dashboard rollover (spec 12.1)', () => {
  const AUG = '2026-08-01'
  const SEP = '2026-09-01'
  const chain = [bud('food', 1000, AUG, true), bud('food', 1000, SEP, true), bud('food', 1000, M, true), bud('transport', 500, M)]
  const month = chain.filter((b) => b.month === M)
  const base = { month: M, categories: cats, accounts: [] as Account[] }

  it('Total Budgeted is the sum of limits and the card shows amount, carry and limit', () => {
    // Aug leftover 600, Sep limit 1600 spent 1500 -> leftover 100 carries into October
    const spend = [exp('food', 400, '2026-08-05'), exp('food', 1500, '2026-09-05'), exp('groceries', 300, '2026-10-05')]
    const d = buildDashboard({ ...base, budgets: month, spend, carry: { budgets: chain, spend: [] } })
    expect(d).toMatchObject({ carryAvailable: true, totalBudgeted: 1100 + 500, budgetedSpent: 300, totalRemaining: 1600 - 300, totalSpent: 300 })
    expect(d.attention.find((l) => l.categoryId === 'food')).toMatchObject({ amount: 1000, carryIn: 100, budget: 1100, remaining: 800 })
  })
  it('a carried overspend can leave a zero or negative limit: exceeded with no percentage', () => {
    const d = buildDashboard({ ...base, budgets: month, spend: [exp('food', 1000 + 400, '2026-09-05')], carry: { budgets: chain.filter((b) => b.month !== AUG), spend: [] } })
    // Sep: limit 1000, spent 1400 -> carry -400, Oct limit 600
    expect(d.attention.find((l) => l.categoryId === 'food')).toMatchObject({ carryIn: -400, budget: 600, status: 'normal' })
    const z = buildDashboard({ ...base, budgets: month, spend: [exp('food', 2000, '2026-09-05')], carry: { budgets: chain.filter((b) => b.month !== AUG), spend: [] } })
    expect(z.attention.find((l) => l.categoryId === 'food')).toMatchObject({ budget: 0, status: 'exceeded', over: true, percentUsed: null })
    expect(z.attention[0]!.categoryId).toBe('food') // no-percentage lines come first
  })
  it('without rollover data (a snapshot from before the feature) the carry is unavailable, not zero', () => {
    const d = buildDashboard({ ...base, budgets: month, spend: [] })
    expect(d.carryAvailable).toBe(false)
    expect(d.totalBudgeted).toBe(1500) // amounts only; the page says the carry is unavailable
  })
  it('a budget with rollover off in the previous month brings no carry', () => {
    const d = buildDashboard({ ...base, budgets: month, spend: [], carry: { budgets: [bud('food', 1000, SEP, false), ...month], spend: [] } })
    expect(d.attention.find((l) => l.categoryId === 'food')).toMatchObject({ carryIn: 0, budget: 1000 })
  })

  const range = vi.fn<(w: string, from: string, to: string) => Promise<never[]>>(async () => [])
  const rsDeps = (budgets: Budget[]) => ({
    transactions: { existingIds: async () => [] },
    categories: { list: async () => cats },
    budgets: { listAll: async () => budgets, spendingRange: range, spending: async () => [], income: async () => [] },
    accounts: { list: async () => [] },
  })
  it('loads every budget and the expense range from the chain start up to the month', async () => {
    range.mockClear()
    const d = await createDashboardService(rsDeps(chain) as never).load('w', M)
    expect(range).toHaveBeenCalledWith('w', AUG, M)
    expect(d.budgets).toEqual(month)
    expect(d.carry?.budgets).toEqual(chain)
  })
  it('does not read earlier months when no carry chain reaches the month', async () => {
    range.mockClear()
    const d = await createDashboardService(rsDeps(month) as never).load('w', M)
    expect(range).not.toHaveBeenCalled()
    expect(d.carry).toEqual({ budgets: month, spend: [] })
  })
  it('a failed chain read fails the whole load (never a silent zero carry)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    range.mockRejectedValueOnce(new Error('boom'))
    await expect(createDashboardService(rsDeps(chain) as never).load('w', M)).rejects.toThrow("We couldn't load your financial summary")
  })
})

describe('credit accounts on the Dashboard (spec 7.1, 8.1)', () => {
  const base = { month: M, categories: cats, budgets: [] as Budget[], spend: [] }
  const mk = (id: string, type: Account['type'], currentBalanceMinor: number, extra: Partial<Account> = {}) => ({ id, name: id, type, currentBalanceMinor, ...extra }) as Account
  const TODAY = '2026-10-15'

  it('Total Balance is assets only; Owed and Net Worth come from the credit accounts', () => {
    const d = buildDashboard({ ...base, accounts: [mk('cash', 'cash', 500000), mk('visa', 'credit_card', -120000), mk('car', 'loan', -300000)] }, TODAY)
    expect(d).toMatchObject({ totalBalance: 500000, owed: 420000, netWorth: 80000, hasCredit: true })
  })
  it('no credit account: hasCredit is false and Net Worth equals Total Balance', () => {
    const d = buildDashboard({ ...base, accounts: [mk('cash', 'cash', 500000), mk('bank', 'bank', 25000)] }, TODAY)
    expect(d).toMatchObject({ totalBalance: 525000, owed: 0, netWorth: 525000, hasCredit: false, creditAttention: [] })
  })
  it('an overpaid card reduces Owed; in credit overall gives a negative Owed', () => {
    expect(buildDashboard({ ...base, accounts: [mk('a', 'credit_card', -1000), mk('b', 'credit_card', 400)] }, TODAY).owed).toBe(600)
    expect(buildDashboard({ ...base, accounts: [mk('a', 'credit_card', 50000)] }, TODAY)).toMatchObject({ owed: -50000, netWorth: 50000 })
  })
  it('a card expense is spending; a payment (transfer) is not', () => {
    const spend = [exp('groceries', 20000), { id: 'p', type: 'transfer' as const, amount_minor: 90000, category_id: null, date: '2026-10-06' }]
    const d = buildDashboard({ ...base, budgets: [bud('food', 800000)], accounts: [mk('visa', 'credit_card', -20000)], spend }, TODAY)
    expect(d.totalSpent).toBe(20000)
  })
  it('Needs attention: a card over its limit, including exactly at 100%', () => {
    const at = buildDashboard({ ...base, accounts: [mk('visa', 'credit_card', -100000, { creditLimitMinor: 100000 })] }, TODAY)
    expect(at.creditAttention).toEqual([{ kind: 'over-limit', accountId: 'visa', name: 'visa', used: 100000, limit: 100000, overBy: 0 }])
    const over = buildDashboard({ ...base, accounts: [mk('visa', 'credit_card', -130000, { creditLimitMinor: 100000 })] }, TODAY)
    expect(over.creditAttention[0]).toMatchObject({ kind: 'over-limit', overBy: 30000 })
    const warn = buildDashboard({ ...base, accounts: [mk('visa', 'credit_card', -80000, { creditLimitMinor: 100000 })] }, TODAY)
    expect(warn.creditAttention).toEqual([])
  })
  it('Needs attention: something owed and due within 7 days, never when paid off or without a due day', () => {
    const due = (bal: number, dueDay: number | null, type: Account['type'] = 'credit_card') => buildDashboard({ ...base, accounts: [mk('x', type, bal, { dueDay })] }, TODAY).creditAttention
    expect(due(-5000, 22)).toMatchObject([{ kind: 'due-soon', owed: 5000, label: 'Due in 7 days' }])
    expect(due(-5000, 23)).toEqual([])
    expect(due(-5000, 15, 'loan')).toMatchObject([{ label: 'Due today' }])
    expect(due(0, 16)).toEqual([])
    expect(due(2000, 16)).toEqual([])
    expect(due(-5000, null)).toEqual([])
  })
  it('over-limit entries come before due-soon entries and attentionAlerts reports them', () => {
    const d = buildDashboard({ ...base, accounts: [mk('loan', 'loan', -5000, { dueDay: 16 }), mk('visa', 'credit_card', -150000, { creditLimitMinor: 100000, dueDay: 16 })] }, TODAY)
    expect(d.creditAttention.map((c) => [c.kind, c.accountId])).toEqual([['over-limit', 'visa'], ['due-soon', 'loan'], ['due-soon', 'visa']])
    expect(attentionAlerts(d, [], 'w').map((a) => a.kind)).toContain('credit')
  })
  it('a snapshot saved before this change (no limit or due day on the accounts) shows no credit alerts', () => {
    const d = buildDashboard({ ...base, accounts: [mk('visa', 'credit_card', -150000)] }, TODAY)
    expect(d.creditAttention).toEqual([])
    expect(d.owed).toBe(150000)
  })
})
