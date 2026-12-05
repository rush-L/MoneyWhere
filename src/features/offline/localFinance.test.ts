import { describe, expect, it } from 'vitest'
import type { Account } from '../accounts/account'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import type { DashboardInputs } from '../dashboard/dashboard'
import { pendingAccountUse, pendingCategoryUse, projectAccounts, projectDashboard } from './localFinance'
import type { OutboxItem } from './outbox/outbox'
import { localBalances, mergeLocal, reconcile } from './outbox/projection'
import type { TransactionRow } from '../transactions/transaction'
import { pendingDeleteBlock, type Category as Cat } from '../categories/category'
import { expense } from './testing'

const M = '2026-10-01'
const acct = (id: string, bal: number) => ({ id, currentBalanceMinor: bal }) as Account
const item = (id: string, payload = expense(), status: OutboxItem['status'] = 'PENDING', wallet_id = 'w1'): OutboxItem =>
  ({ seq: 1, id, user_id: 'A', wallet_id, created_at: '', status, attempt_count: 0, last_error: null, payload, op: 'CREATE', expected_version: null, mutation_id: null, base: null })
const income = (amount_minor: number) => expense({ type: 'income', account_id: 'cash', category_id: null, amount_minor })
const transfer = (amount_minor: number) => expense({ type: 'transfer', account_id: 'bpi', destination_account_id: 'gcash', category_id: null, amount_minor })
const cashExpense = (amount_minor: number, date = '2026-10-05') => expense({ account_id: 'cash', category_id: 'groceries', amount_minor, date })
const cat = (id: string, parentId: string | null = null) => ({ id, walletId: 'w1', parentId, name: id }) as Category
const food: Budget = { id: 'b', walletId: 'w1', categoryId: 'food', month: M, amountMinor: 800000, rollover: false }
const snap = (over: Partial<DashboardInputs> = {}): DashboardInputs => ({
  month: M, accounts: [acct('cash', 100000)], budgets: [food], categories: [cat('food'), cat('groceries', 'food')], spend: [], confirmed: [], ...over,
})
const bal = (items: OutboxItem[], accounts = [acct('cash', 100000)], confirmed: string[] = []) =>
  projectAccounts({ accounts, confirmed }, items, 'w1').map((a) => a.currentBalanceMinor)

describe('pending-aware balances (server baseline + outbox)', () => {
  it('pending expense: 1000 - 200 = 800', () => expect(bal([item('e', cashExpense(20000))])).toEqual([80000]))
  it('pending income: 1000 + 300 = 1300', () => expect(bal([item('i', income(30000))])).toEqual([130000]))
  it('pending transfer: A 1000 -> 800, B 500 -> 700', () => {
    expect(bal([item('t', transfer(20000))], [acct('bpi', 100000), acct('gcash', 50000)])).toEqual([80000, 70000])
  })
  it('SYNCING and FAILED (retryable) stay in the projection; BLOCKED never does', () => {
    const mk = (status: OutboxItem['status']) => bal([item('x', cashExpense(10000), status)])
    expect(mk('PENDING')).toEqual([90000])
    expect(mk('SYNCING')).toEqual([90000])
    expect(mk('FAILED')).toEqual([90000])
    expect(mk('BLOCKED')).toEqual([100000])
  })
  it('server already has the row (confirmed id): counted once, the server wins', () => {
    const items = [item('e', cashExpense(20000))]
    expect(bal(items, [acct('cash', 80000)], ['e'])).toEqual([80000]) // the baseline already includes it
    expect(bal(items, [acct('cash', 80000)], [])).toEqual([60000]) // without the id it would be counted twice
  })
  it("another wallet's items are ignored", () => {
    expect(bal([item('o', cashExpense(10000), 'PENDING', 'w2')])).toEqual([100000])
  })
  it('empty outbox: baseline unchanged', () => expect(bal([])).toEqual([100000]))
})

describe('dashboard uses the same projection', () => {
  it('Food 8000 budget, server spending 3000 + pending 500 -> spent 3500, remaining 4500; balance 1000 -> 500', () => {
    const s = snap({ spend: [{ id: 's', type: 'expense', amount_minor: 300000, category_id: 'groceries', date: '2026-10-05' }] })
    expect(projectDashboard(s, [item('e', cashExpense(50000))], 'w1')).toMatchObject({ totalBalance: 50000, totalSpent: 350000, totalRemaining: 450000 })
  })
  it('dashboard total equals the sum of the Accounts page balances', () => {
    const accounts = [acct('cash', 100000), acct('bpi', 500000), acct('gcash', 0)]
    const items = [item('e', cashExpense(25000)), item('t', transfer(30000))]
    const page = projectAccounts({ accounts, confirmed: [] }, items, 'w1')
    expect(projectDashboard(snap({ accounts }), items, 'w1').totalBalance).toBe(page.reduce((t, a) => t + a.currentBalanceMinor, 0))
  })
  it('Transactions page balances (localBalances) match Accounts and Dashboard', () => {
    const accounts = [acct('cash', 100000)]
    const items = [item('e', cashExpense(25000))]
    const txPage = localBalances(accounts, [], items, 'w1').map((a) => a.currentBalanceMinor)
    expect(bal(items, accounts)).toEqual(txPage)
    expect(projectDashboard(snap({ accounts }), items, 'w1').totalBalance).toBe(txPage[0])
    expect(mergeLocal([], items, 'w1')).toHaveLength(1) // and the Transactions list shows it
  })
  it('offline transfer leaves the dashboard total unchanged and is not spending', () => {
    const accounts = [acct('bpi', 100000), acct('gcash', 50000)]
    expect(projectDashboard(snap({ accounts }), [item('t', transfer(20000))], 'w1')).toMatchObject({ totalBalance: 150000, totalSpent: 0 })
  })
  it('pending income raises the balance but is not spending', () => {
    expect(projectDashboard(snap(), [item('i', income(30000))], 'w1')).toMatchObject({ totalBalance: 130000, totalSpent: 0 })
  })
  it('Monthly Income: server income + pending income this month; transfers and other months excluded', () => {
    const s = snap({ income: [{ id: 'si', type: 'income', amount_minor: 2000000, category_id: null, date: '2026-10-02' }] })
    const items = [item('i', income(30000)), item('t', transfer(500000)), item('o', expense({ type: 'income', account_id: 'cash', category_id: null, amount_minor: 99, date: '2026-09-30' }))]
    expect(projectDashboard(s, items, 'w1')).toMatchObject({ monthlyIncome: 2030000, totalSpent: 0, budgetedSpent: 0 })
  })
  it('a server income row with the same id as a pending item is counted once; BLOCKED income never counts', () => {
    const s = snap({ income: [{ id: 'i', type: 'income', amount_minor: 30000, category_id: null, date: '2026-10-05' }] })
    expect(projectDashboard(s, [item('i', income(30000))], 'w1').monthlyIncome).toBe(30000)
    expect(projectDashboard(snap(), [item('b', income(30000), 'BLOCKED')], 'w1').monthlyIncome).toBe(0)
  })
  it('pending unbudgeted expense raises Total Spent but not Budgeted Spent', () => {
    const bills = expense({ account_id: 'cash', category_id: 'bills', amount_minor: 20000 })
    const s = snap({ categories: [cat('food'), cat('groceries', 'food'), cat('bills')] })
    expect(projectDashboard(s, [item('u', bills), item('g', cashExpense(50000))], 'w1')).toMatchObject({ totalSpent: 70000, budgetedSpent: 50000 })
  })
  it('BLOCKED expense changes neither balance nor spending', () => {
    expect(projectDashboard(snap(), [item('b', cashExpense(50000), 'BLOCKED')], 'w1')).toMatchObject({ totalBalance: 100000, totalSpent: 0 })
  })
  it('a server spending row with the same id is counted once', () => {
    const s = snap({ spend: [{ id: 'e', type: 'expense', amount_minor: 50000, category_id: 'groceries', date: '2026-10-05' }] })
    expect(projectDashboard(s, [item('e', cashExpense(50000))], 'w1').totalSpent).toBe(50000)
  })
  it("a pending expense from another month is not this month's spending", () => {
    expect(projectDashboard(snap(), [item('e', cashExpense(50000, '2026-09-30'))], 'w1').totalSpent).toBe(0)
  })
})

describe('reconciliation after sync', () => {
  it('server value is authoritative; a difference from the displayed projection is reported, never corrected', () => {
    const shown = new Map(bal([item('e', cashExpense(20000))]).map((b) => ['cash', b]))
    const serverAfterSync = [acct('cash', 75000)] // e.g. a wallet member also spent
    expect(reconcile(shown, serverAfterSync)).toEqual([{ accountId: 'cash', expected: 80000, server: 75000 }])
    expect(serverAfterSync[0]!.currentBalanceMinor).toBe(75000)
    expect(reconcile(shown, [acct('cash', 80000)])).toEqual([])
  })
})

describe('Realtime refresh = a new server baseline under the SAME outbox', () => {
  const mine = [item('mine', cashExpense(50000))] // A's pending offline expense
  it("B's online expense arrives (baseline 1000 -> 900): A's pending 500 is still applied -> 400", () => {
    expect(bal(mine, [acct('cash', 100000)])).toEqual([50000])
    expect(bal(mine, [acct('cash', 90000)])).toEqual([40000])
  })
  it("the same refresh also contains A's own row (it synced meanwhile): counted once, server wins", () => {
    expect(bal(mine, [acct('cash', 40000)], ['mine'])).toEqual([40000])
  })
  it('dashboard and accounts stay consistent after the refresh', () => {
    const s = snap({ accounts: [acct('cash', 90000)], spend: [] })
    const d = projectDashboard(s, mine, 'w1')
    expect(d.totalBalance).toBe(bal(mine, [acct('cash', 90000)])[0])
  })
})

describe('pendingAccountUse (which accounts pending transactions reference)', () => {
  const use = (items: OutboxItem[], confirmed: string[] = [], wallet = 'w1') => [...pendingAccountUse({ confirmed }, items, wallet)].sort()
  const edit = (id: string, payload: ReturnType<typeof expense>, base: Partial<TransactionRow>, status: OutboxItem['status'] = 'PENDING'): OutboxItem =>
    ({ ...item(id, payload, status), op: 'UPDATE', expected_version: 1, mutation_id: 'm', base: { id, version: 1, type: 'expense', account_id: 'cash', ...base } as TransactionRow })
  const remove = (id: string): OutboxItem =>
    ({ ...item(id, expense(), 'PENDING'), op: 'DELETE', payload: null, expected_version: 1, mutation_id: 'm', base: { id, version: 1, type: 'expense', account_id: 'cash' } as TransactionRow })

  it('nothing pending, nothing referenced', () => expect(use([])).toEqual([]))
  it('a pending income or expense references its account', () => {
    expect(use([item('e', cashExpense(100))])).toEqual(['cash'])
  })
  it('a pending transfer references both the source and the destination', () => {
    expect(use([item('t', transfer(100))])).toEqual(['bpi', 'gcash'])
  })
  it('PENDING, SYNCING and FAILED items count; BLOCKED and CONFLICT never do (same rule as balances)', () => {
    for (const s of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(use([item('x', cashExpense(1), s)])).toEqual(['cash'])
    for (const s of ['BLOCKED', 'CONFLICT'] as const) expect(use([item('x', cashExpense(1), s)])).toEqual([])
  })
  it('another wallet\'s items are ignored', () => expect(use([item('x', cashExpense(1), 'PENDING', 'w2')])).toEqual([]))
  it('an item the server already has is not listed (the account reports hasTransactions itself)', () => {
    expect(use([item('e', cashExpense(100))], ['e'])).toEqual([])
  })
  it('a pending edit that moves a transaction onto an account references the new account', () => {
    expect(use([edit('e', expense({ account_id: 'bank', category_id: 'groceries' }), { account_id: 'cash' })])).toEqual(['bank'])
  })
  it('a pending delete references nothing: the server row still marks its account as used', () => {
    expect(use([remove('e')])).toEqual([])
  })
  it('each pending item is counted exactly as the balance projection counts it', () => {
    // Same items through localBalances: the accounts whose balance moves are the accounts referenced.
    const items = [item('t', transfer(100)), item('b', cashExpense(5), 'BLOCKED')]
    const moved = projectAccounts({ accounts: [acct('bpi', 1000), acct('gcash', 1000), acct('cash', 1000)], confirmed: [] }, items, 'w1').filter((a) => a.currentBalanceMinor !== 1000).map((a) => a.id).sort()
    expect(use(items)).toEqual(moved)
  })
})

describe('pendingCategoryUse (which categories pending expenses and incomes use)', () => {
  const use = (items: OutboxItem[], confirmed: string[] = [], wallet = 'w1') => [...pendingCategoryUse({ confirmed }, items, wallet)].sort()
  const spend = (category_id: string) => expense({ account_id: 'cash', category_id })
  const edit = (id: string, payload: ReturnType<typeof expense>): OutboxItem =>
    ({ ...item(id, payload), op: 'UPDATE', expected_version: 1, mutation_id: 'm', base: { id, version: 1, type: 'expense', account_id: 'cash', category_id: 'old' } as TransactionRow })
  const remove = (id: string): OutboxItem =>
    ({ ...item(id, expense()), op: 'DELETE', payload: null, expected_version: 1, mutation_id: 'm', base: { id, version: 1, type: 'expense', account_id: 'cash', category_id: 'old' } as TransactionRow })

  it('nothing pending, nothing used', () => expect(use([])).toEqual([]))
  it('a pending expense uses its category, whether top-level or a subcategory', () => {
    expect(use([item('a', spend('food')), item('b', spend('coffee'))])).toEqual(['coffee', 'food'])
  })
  it('PENDING, SYNCING and FAILED count; BLOCKED and CONFLICT never do', () => {
    for (const s of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(use([item('x', spend('food'), s)])).toEqual(['food'])
    for (const s of ['BLOCKED', 'CONFLICT'] as const) expect(use([item('x', spend('food'), s)])).toEqual([])
  })
  it('a pending income uses its income category, so that category cannot be deleted under it', () => {
    expect(use([item('i', expense({ type: 'income', account_id: 'cash', category_id: 'salary' }))])).toEqual(['salary'])
    expect(use([item('n', income(100))])).toEqual([]) // an income without a category uses none
  })
  it('a transfer is never a category reference, even if its payload names a category', () => {
    expect(use([item('t', expense({ type: 'transfer', account_id: 'bpi', destination_account_id: 'gcash', category_id: 'food' }))])).toEqual([])
  })
  it('another wallet\'s expenses are ignored', () => expect(use([item('x', spend('food'), 'PENDING', 'w2')])).toEqual([]))
  it('an expense the server already has is not listed', () => expect(use([item('e', spend('food'))], ['e'])).toEqual([]))
  it('a pending edit that moves an expense into a category uses the new category, not the old one', () => {
    expect(use([edit('e', spend('coffee'))])).toEqual(['coffee'])
  })
  it('a pending delete uses nothing', () => expect(use([remove('e')])).toEqual([]))
  it('does not report categories nobody uses', () => expect(use([item('a', spend('food'))])).not.toContain('bills'))

  it('the delete guard reads the queue it is given, so a later check sees a newly queued expense', () => {
    const cats: Cat[] = [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }, { id: 'coffee', walletId: 'w1', parentId: 'food', name: 'Coffee', kind: 'expense' }]
    const food = cats[0]!
    const queueAtRender: OutboxItem[] = []
    const queueAtClick: OutboxItem[] = [item('late', spend('coffee'))] // queued after the page rendered
    expect(pendingDeleteBlock(food, cats, pendingCategoryUse({ confirmed: [] }, queueAtRender, 'w1'))).toBeNull()
    expect(pendingDeleteBlock(food, cats, pendingCategoryUse({ confirmed: [] }, queueAtClick, 'w1'))).toBe('subcategory')
  })
})

describe('rollover with pending items (spec 12.1)', () => {
  const AUG = '2026-08-01'
  const SEP = '2026-09-01'
  const b = (month: string, rollover = true): Budget => ({ ...food, id: `b-${month}`, month, amountMinor: 100000, rollover })
  const all = [b(AUG), b(SEP), b(M)]
  const srv = (id: string, amount_minor: number, date: string) => ({ id, type: 'expense' as const, amount_minor, category_id: 'groceries', date })
  const carry = { budgets: all, spend: [srv('a', 30000, '2026-08-10'), srv('s', 120000, '2026-09-10')] }
  const s = snap({ budgets: [b(M)], carry })
  const line = (d: ReturnType<typeof projectDashboard>) => d.attention.find((l) => l.categoryId === 'food')!
  it('server baseline: Aug leftover 700, Sep limit 1700 spent 1200 -> carry 500 into October', () => {
    expect(line(projectDashboard(s, [], 'w1'))).toMatchObject({ carryIn: 50000, budget: 150000 })
  })
  it('a pending expense in an earlier month moves the carry at once', () => {
    expect(line(projectDashboard(s, [item('p', cashExpense(20000, '2026-09-20'))], 'w1'))).toMatchObject({ carryIn: 30000, budget: 130000 })
  })
  it('a pending expense in the month itself changes spent, not the carry', () => {
    expect(line(projectDashboard(s, [item('p', cashExpense(20000, '2026-10-02'))], 'w1'))).toMatchObject({ carryIn: 50000, spent: 20000, remaining: 130000 })
  })
  it('BLOCKED pending items never move the carry', () => {
    expect(line(projectDashboard(s, [item('p', cashExpense(20000, '2026-09-20'), 'BLOCKED')], 'w1'))).toMatchObject({ carryIn: 50000 })
  })
  it('a row the server already counted is not counted twice', () => {
    const synced = snap({ budgets: [b(M)], carry, confirmed: ['p'] })
    const withRow = { ...synced, carry: { ...carry, spend: [...carry.spend, srv('p', 20000, '2026-09-20')] } }
    expect(line(projectDashboard(withRow, [item('p', cashExpense(20000, '2026-09-20'))], 'w1'))).toMatchObject({ carryIn: 30000 })
  })
  it('a snapshot without rollover data still projects, with the carry unavailable', () => {
    const old = projectDashboard(snap({ budgets: [b(M)] }), [], 'w1')
    expect(old.carryAvailable).toBe(false)
    expect(old.totalBudgeted).toBe(100000)
  })
})

describe('pending items move Owed, Net Worth and the credit limit status', () => {
  const visa = { id: 'visa', name: 'Visa', type: 'credit_card', currentBalanceMinor: -70000, creditLimitMinor: 100000, dueDay: 20 } as Account
  const cash = { id: 'cash', name: 'Cash', type: 'cash', currentBalanceMinor: 200000 } as Account
  const cardSpend = (amount_minor: number) => expense({ account_id: 'visa', category_id: 'groceries', amount_minor, date: '2026-10-05' })
  const payment = (amount_minor: number) => expense({ type: 'transfer', account_id: 'cash', destination_account_id: 'visa', category_id: null, amount_minor })
  const go = (items: OutboxItem[]) => projectDashboard(snap({ accounts: [cash, visa] }), items, 'w1', '2026-10-15')

  it('without pending items the figures are the baseline', () => {
    expect(go([])).toMatchObject({ totalBalance: 200000, owed: 70000, netWorth: 130000, creditAttention: [{ kind: 'due-soon', label: 'Due in 5 days' }] })
  })
  it('a pending card expense raises Owed and lowers Net Worth, and can push the card over its limit', () => {
    const d = go([item('e', cardSpend(35000))])
    expect(d).toMatchObject({ totalBalance: 200000, owed: 105000, netWorth: 95000 })
    expect(d.creditAttention[0]).toMatchObject({ kind: 'over-limit', overBy: 5000 })
  })
  it('a pending payment lowers Owed and Total Balance equally and leaves Net Worth alone', () => {
    const d = go([item('p', payment(30000))])
    expect(d).toMatchObject({ totalBalance: 170000, owed: 40000, netWorth: 130000 })
  })
  it('a paid-off card drops its due-soon entry; BLOCKED items change nothing', () => {
    expect(go([item('p', payment(70000))]).creditAttention).toEqual([])
    expect(go([item('p', payment(70000), 'BLOCKED')])).toMatchObject({ owed: 70000, netWorth: 130000 })
  })
})
