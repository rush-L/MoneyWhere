import { describe, expect, it } from 'vitest'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import { projectReportRows } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import type { TransactionRow } from '../transactions/transaction'
import { memberLabels } from '../wallets/membership'
import {
  buildWalletReport, canStepPeriod, chartSeries, combineReports, compareLastYear, hasMemberData, parsePeriod, periodKey, periodWindow, stepPeriod, windowLabel,
  type CombinedReport, type ReportAccount, type ReportInputs, type ReportMember, type ReportWallet,
} from './report'

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const W1: ReportWallet = { id: 'w1', name: 'Personal', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Family', currency: 'PHP' }
const cat = (id: string, name: string, kind: 'expense' | 'income' = 'expense', walletId = 'w1'): Category => ({ id, walletId, parentId: null, name, kind })
const cats = [cat('food', 'Food'), cat('fun', 'Fun'), cat('salary', 'Salary', 'income')]
const accounts: ReportAccount[] = [
  { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 },
  { id: 'bank', name: 'Bank', type: 'bank', openingBalanceMinor: 0 },
  { id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 },
]
const row = (id: string, o: Partial<TransactionRow> = {}): TransactionRow => ({
  id, type: 'expense', amount_minor: 10000, account_id: 'cash', destination_account_id: null, category_id: 'food', date: '2026-10-05',
  note: null, created_by: 'A', paid_by_user_id: 'A', version: 1, ...o,
})
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE',
  expected_version: null, mutation_id: null, base: null, payload: expense(), ...o,
})
const at = <T,>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`no item ${i}`); return v }
const members = (...m: [string, string | null][]): ReportMember[] => m.map(([userId, displayName], i) => ({ userId, displayName, role: i === 0 ? 'owner' : 'member', joinedAt: `2026-01-0${i + 1}T00:00:00Z` }))
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const OCT = '2026-10-01'
const NOV = '2026-11-01'

describe('period selector', () => {
  it('6 and 12 months end with the chosen month', () => {
    expect(periodWindow('6m', '2026-12-01', NOW)).toHaveLength(6)
    const w = periodWindow('12m', '2026-12-01', NOW)
    expect(w).toHaveLength(12)
    expect(w[0]).toBe('2026-01-01')
    expect(w[11]).toBe('2026-12-01')
    expect(periodWindow('12m', '2027-02-01', new Date(2027, 5, 1))[0]).toBe('2026-03-01') // across a year boundary
    expect(windowLabel(periodWindow('12m', '2027-02-01', new Date(2027, 5, 1)))).toBe('Mar 2026 – Feb 2027')
  })
  it('Year is January to December, and the current year ends with the current month', () => {
    const past = periodWindow('year', '2025-06-01', NOW)
    expect(past).toHaveLength(12)
    expect([past[0], past[11]]).toEqual(['2025-01-01', '2025-12-01'])
    expect(periodWindow('year', '2026-12-01', NOW)).toHaveLength(12)
    const early = periodWindow('year', '2026-03-01', new Date(2026, 2, 9))
    expect(early).toHaveLength(3)
    expect(early[2]).toBe('2026-03-01')
    expect(periodWindow('year', '2027-05-01', new Date(2026, 0, 2))).toEqual(['2026-01-01']) // a future end is clamped; January alone
    expect(windowLabel(['2026-01-01'])).toBe('Jan 2026')
  })
  it('steps one month (6 / 12) or one year (Year), never into the future', () => {
    expect(stepPeriod('6m', '2026-12-01', -1, NOW)).toBe('2026-11-01')
    expect(stepPeriod('12m', '2026-01-01', -1, NOW)).toBe('2025-12-01')
    expect(stepPeriod('6m', '2026-12-01', 1, NOW)).toBe('2026-12-01')
    expect(stepPeriod('year', '2026-12-01', -1, NOW)).toBe('2025-12-01')
    expect(periodWindow('year', stepPeriod('year', '2026-12-01', -1, NOW), NOW)[0]).toBe('2025-01-01')
    expect(stepPeriod('year', '2025-12-01', 1, NOW)).toBe('2026-12-01')
    expect(stepPeriod('year', '2026-12-01', 1, NOW)).toBe('2026-12-01')
    expect(canStepPeriod('6m', '2026-12-01', NOW)).toBe(false)
    expect(canStepPeriod('12m', '2026-11-01', NOW)).toBe(true)
    expect(canStepPeriod('year', '2026-12-01', NOW)).toBe(false)
    expect(canStepPeriod('year', '2025-12-01', NOW)).toBe(true)
  })
  it('the stored choice parses tolerantly and is per user', () => {
    expect(parsePeriod('6m')).toBe('6m')
    expect(parsePeriod('12m')).toBe('12m')
    expect(parsePeriod('year')).toBe('year')
    for (const bad of [null, '', 'weekly', '"6m"', '{"a":1}', '[', '12', 'YEAR']) expect(parsePeriod(bad)).toBeNull()
    expect(periodKey('u1')).not.toBe(periodKey('u2'))
    expect(periodKey('u1')).toContain('u1')
  })
})

describe('every report works for any window length', () => {
  it('12 months of income, spending, categories, budgets and net worth line up with the 6-month figures', () => {
    const rows = [row('e1', { date: '2026-01-10' }), row('e2', { date: '2026-10-10', amount_minor: 5000 }), row('i1', { type: 'income', category_id: 'salary', date: '2026-06-01', amount_minor: 90000 })]
    const budgets: Budget[] = [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: OCT, amountMinor: 20000, rollover: false }]
    const long = periodWindow('12m', '2026-12-01', NOW)
    const short = periodWindow('6m', '2026-12-01', NOW)
    const a = buildWalletReport(W1, rows, cats, budgets, long, accounts, members(['A', 'Ana']))
    const b = buildWalletReport(W1, rows, cats, budgets, short, accounts, members(['A', 'Ana']))
    expect(a.months).toHaveLength(12)
    expect(a.months.slice(6)).toEqual(b.months)
    expect(a.budgets).toHaveLength(12)
    expect(a.netWorth?.months).toHaveLength(12)
    expect(at(a.expense, 0).byMonth).toHaveLength(12)
    expect(a.months.reduce((t, m) => t + m.spent, 0)).toBe(15000)
  })
})

describe('same month last year (report 6)', () => {
  const rows = [
    row('e0', { date: '2025-10-03', amount_minor: 40000 }),
    row('i0', { type: 'income', category_id: 'salary', date: '2025-10-04', amount_minor: 100000 }),
    row('t0', { type: 'transfer', category_id: null, destination_account_id: 'bank', date: '2025-10-05', amount_minor: 999999, paid_by_user_id: null }),
    row('e1', { date: '2026-10-03', amount_minor: 30000 }),
    row('i1', { type: 'income', category_id: 'salary', date: '2026-10-04', amount_minor: 120000 }),
    row('e2', { date: '2026-11-03', amount_minor: 10000 }),
  ]
  const r = ok(combineReports([buildWalletReport(W1, rows, cats, [], ['2026-09-01', OCT, NOV, '2026-12-01'], accounts)], 'A'))
  it('compares income, spending and net with the same month a year earlier; transfers never count', () => {
    const ly = at(r.lastYear, 1)
    expect(ly).toMatchObject({ month: '2025-10-01', income: 100000, spent: 40000, net: 60000, noData: false })
    expect(compareLastYear(at(r.months, 1), ly)).toEqual({ income: 20000, spent: -10000, net: 30000 })
  })
  it('a month before the first transaction is No data, not zero; a month with data but no activity is a real zero', () => {
    expect(at(r.lastYear, 0)).toMatchObject({ month: '2025-09-01', noData: true }) // before 2025-10
    expect(compareLastYear(at(r.months, 0), at(r.lastYear, 0))).toBeNull()
    expect(at(r.lastYear, 3)).toMatchObject({ month: '2025-12-01', noData: false, income: 0, spent: 0 }) // after the first transaction: real zero
    expect(compareLastYear(at(r.months, 3), at(r.lastYear, 3))).toEqual({ income: 0, spent: 0, net: 0 })
  })
  it('uses the earliest transaction of the selected wallets and is No data for wallets without any', () => {
    const w2rows = [row('x1', { date: '2025-08-02', amount_minor: 1000 })]
    const sep = ['2026-09-01'] // Sep 2025 is before Personal's first transaction (Oct 2025) but after Family's (Aug 2025)
    const both = ok(combineReports([buildWalletReport(W1, rows, cats, [], sep, accounts), buildWalletReport(W2, w2rows, cats, [], sep, accounts)], 'A'))
    expect(at(both.lastYear, 0)).toMatchObject({ noData: false, spent: 0, income: 0 })
    expect(at(ok(combineReports([buildWalletReport(W1, rows, cats, [], sep, accounts)], 'A')).lastYear, 0).noData).toBe(true)
    const empty = ok(combineReports([buildWalletReport(W1, [], cats, [], [OCT], accounts)], 'A'))
    expect(at(empty.lastYear, 0).noData).toBe(true)
  })
})

describe('spending and income by member (report 7)', () => {
  const people = members(['A', 'Ana'], ['B', 'Ben'], ['C', null])
  const rows = [
    row('e1', { amount_minor: 30000, paid_by_user_id: 'B', created_by: 'A' }), // Ben paid, Ana recorded it: counts for Ben
    row('e2', { amount_minor: 20000, paid_by_user_id: 'A', created_by: 'B' }),
    row('e3', { amount_minor: 5000, paid_by_user_id: null }), // anonymized payer
    row('e4', { amount_minor: 7000, paid_by_user_id: 'GONE' }), // left the wallet
    row('i1', { type: 'income', category_id: 'salary', amount_minor: 90000, paid_by_user_id: 'A', created_by: 'B' }), // received by Ana
    row('i2', { type: 'income', category_id: null, amount_minor: 1000, paid_by_user_id: 'C' }),
    row('t1', { type: 'transfer', category_id: null, destination_account_id: 'bank', amount_minor: 777000, paid_by_user_id: null }),
  ]
  const build = (userId = 'A') => ok(combineReports([buildWalletReport(W1, rows, cats, [], [OCT], accounts, people)], userId))
  const line = (s: { label: string; byMonth: number[] }[], label: string) => s.find((x) => x.label === label)?.byMonth[0]

  it('counts an expense under who paid and an income under who received it, never who recorded it', () => {
    const r = build()
    expect(line(r.members.expense, 'Ben')).toBe(30000)
    expect(line(r.members.expense, 'You')).toBe(20000)
    expect(line(r.members.income, 'You')).toBe(90000)
    expect(line(r.members.income, 'Member 2')).toBe(1000) // nameless C joined third: Member 2 (B is Member 1), as memberLabels numbers
  })
  it('a nameless member gets the label memberLabels gives (join order), not an id-based number', () => {
    const list = [
      { userId: 'Z', displayName: null, role: 'member' as const, joinedAt: '2026-01-02T00:00:00Z' },
      { userId: 'A', displayName: 'Ana', role: 'owner' as const, joinedAt: '2026-01-01T00:00:00Z' },
      { userId: 'B', displayName: null, role: 'member' as const, joinedAt: '2026-01-03T00:00:00Z' },
    ]
    const rr = [row('a', { paid_by_user_id: 'Z', amount_minor: 100 }), row('b', { paid_by_user_id: 'B', amount_minor: 200 })]
    const r = ok(combineReports([buildWalletReport(W1, rr, cats, [], [OCT], accounts, list)], 'A'))
    const expected = memberLabels(list.map((m) => ({ ...m, avatarUrl: null })), 'A')
    expect(line(r.members.expense, expected.get('Z') ?? '?')).toBe(100)
    expect(line(r.members.expense, expected.get('B') ?? '?')).toBe(200)
    expect(expected.get('Z')).toBe('Member 1') // joined first, though its id sorts last
    // several wallets: the label of the first selected wallet where the person is a current member
    const second = buildWalletReport(W2, [row('c', { paid_by_user_id: 'B', amount_minor: 50 })], cats, [], [OCT], accounts, [{ userId: 'B', displayName: null, role: 'member', joinedAt: '2026-01-01T00:00:00Z' }])
    const both = ok(combineReports([buildWalletReport(W1, rr, cats, [], [OCT], accounts, list), second], 'A'))
    expect(line(both.members.expense, 'Member 2')).toBe(250)
    const swapped = ok(combineReports([second, buildWalletReport(W1, rr, cats, [], [OCT], accounts, list)], 'A'))
    expect(line(swapped.members.expense, 'Member 1')).toBe(250)
  })
  it('a stored member without a join date is treated like an old snapshot', () => {
    expect(hasMemberData([{ userId: 'A', displayName: 'Ana' } as unknown as ReportMember], rows)).toBe(false)
  })
  it('merges everyone who is no longer a member (anonymized or left) into one Former member line; the current user is You', () => {
    const r = build()
    expect(r.members.expense.filter((s) => s.label === 'Former member')).toHaveLength(1)
    expect(line(r.members.expense, 'Former member')).toBe(12000)
    expect(build('B').members.expense.map((s) => s.label).sort()).toEqual(['Ana', 'You', 'Former member'].sort())
  })
  it('totals equal Total Spent and Monthly Income; transfers are excluded', () => {
    const r = build()
    const sum = (s: { byMonth: number[] }[]) => s.reduce((t, x) => t + (x.byMonth[0] ?? 0), 0)
    expect(sum(r.members.expense)).toBe(at(r.months, 0).spent)
    expect(sum(r.members.income)).toBe(at(r.months, 0).income)
    expect(at(r.months, 0).spent).toBe(62000)
  })
  it('the same user across selected wallets is one line; names come from any selected wallet\'s current members', () => {
    const w1 = buildWalletReport(W1, [row('a', { paid_by_user_id: 'B', amount_minor: 1000 }), row('f1', { paid_by_user_id: 'X', amount_minor: 100 })], cats, [], [OCT], accounts, members(['A', 'Ana']))
    const w2 = buildWalletReport(W2, [row('b', { paid_by_user_id: 'B', amount_minor: 2000 }), row('f2', { paid_by_user_id: 'X', amount_minor: 200 })], cats, [], [OCT], accounts, members(['A', 'Ana'], ['B', 'Ben'], ['X', 'Xavi']))
    const r = ok(combineReports([w1, w2], 'A'))
    expect(r.members.expense.filter((s) => s.label === 'Ben')).toHaveLength(1)
    expect(line(r.members.expense, 'Ben')).toBe(3000) // B is only a current member of w2, still named
    expect(line(r.members.expense, 'Xavi')).toBe(300) // X is a current member of a selected wallet (w2): not Former member in w1 either
    expect(r.members.expense.find((s) => s.label === 'Former member')).toBeUndefined()
  })
  it('uses the same chart grouping and breakdown as the category reports', () => {
    const r = build()
    const chart = chartSeries(r.members.expense, [OCT], 2)
    expect(chart.columns.map((c) => c.label)).toEqual(['Ben', 'You', 'All other categories'].slice(0, 3))
    expect(at(chart.rows, 0).other).toBe(12000)
  })
  it('a snapshot saved before the member reports is named and left out, never counted as Former member', () => {
    const oldRows = [{ id: 'o1', type: 'expense' as const, amount_minor: 5000, category_id: 'food', date: '2026-10-05', account_id: 'cash', destination_account_id: null }]
    const old = buildWalletReport(W2, oldRows, cats, [], [OCT], accounts) // no members, rows without paid_by_user_id
    const fresh = buildWalletReport(W1, rows, cats, [], [OCT], accounts, people)
    const r = ok(combineReports([fresh, old], 'A'))
    expect(r.members.omitted).toEqual(['Family'])
    expect(r.members.expense.reduce((t, s) => t + (s.byMonth[0] ?? 0), 0)).toBe(62000) // nothing of the old wallet
    expect(at(r.months, 0).spent).toBe(67000) // the other reports still count it
    // members present but rows lack the field = also old data
    expect(hasMemberData(people, oldRows)).toBe(false)
    expect(hasMemberData(undefined, rows)).toBe(false)
    expect(hasMemberData(people, rows)).toBe(true)
  })
  it('pending items count under the payer: a missing payer is the queued user, an explicit payer wins, BLOCKED never counts', () => {
    const base: ReportInputs = { transactions: [], categories: cats, budgets: [], accounts, members: people, confirmed: [] }
    const pending = [
      item('p1', { payload: expense({ category_id: 'food', amount_minor: 1000 }) }), // no payer: server sets the creator (item owner A)
      item('p2', { payload: expense({ category_id: 'food', amount_minor: 2000, paid_by_user_id: 'B' }) }),
      item('p3', { status: 'BLOCKED', payload: expense({ amount_minor: 400000 }) }),
      item('p4', { payload: expense({ type: 'income', category_id: 'salary', amount_minor: 3000 }) }),
    ]
    const projected = projectReportRows(base, pending, 'w1')
    expect(projected.every((t) => t.paid_by_user_id !== undefined)).toBe(true)
    const r = ok(combineReports([buildWalletReport(W1, projected, cats, [], [OCT], accounts, people)], 'A'))
    expect(line(r.members.expense, 'You')).toBe(1000)
    expect(line(r.members.expense, 'Ben')).toBe(2000)
    expect(line(r.members.income, 'You')).toBe(3000)
    expect(at(r.months, 0).spent).toBe(3000) // the same rows feed Total Spent
  })
  it('pending transfers have no payer and a pending edit keeps the server payer', () => {
    const server = [row('s1', { paid_by_user_id: 'B', amount_minor: 1000 })]
    const base: ReportInputs = { transactions: server, categories: cats, budgets: [], accounts, members: people, confirmed: [] }
    const edit = item('s1', { op: 'UPDATE', expected_version: 1, base: server[0]!, payload: expense({ category_id: 'food', amount_minor: 4000, date: '2026-10-05' }) })
    const r = ok(combineReports([buildWalletReport(W1, projectReportRows(base, [edit], 'w1'), cats, [], [OCT], accounts, people)], 'A'))
    expect(line(r.members.expense, 'Ben')).toBe(4000)
  })
})

describe('account analysis (report 8)', () => {
  const rows = [
    row('i1', { type: 'income', category_id: 'salary', account_id: 'bank', amount_minor: 50000, date: '2026-10-02' }),
    row('e1', { account_id: 'cash', amount_minor: 12000, date: '2026-10-03' }),
    row('t1', { type: 'transfer', category_id: null, account_id: 'bank', destination_account_id: 'cash', amount_minor: 20000, date: '2026-10-04', paid_by_user_id: null }),
    row('e2', { account_id: 'card', amount_minor: 30000, date: '2026-10-05' }),
    row('t2', { type: 'transfer', category_id: null, account_id: 'cash', destination_account_id: 'card', amount_minor: 10000, date: '2026-10-06', paid_by_user_id: null }), // installment payment: a transfer
    row('e3', { account_id: 'cash', amount_minor: 1000, date: '2026-11-02' }),
  ]
  const months = [OCT, NOV]
  const r = ok(combineReports([buildWalletReport(W1, rows, cats, [], months, accounts)], 'A'))
  const acct = (id: string) => { const a = r.accounts.find((x) => x.id === id); if (!a) throw new Error(id); return a }

  it('splits income, expenses and transfers in and out per account and month', () => {
    expect(at(acct('cash').months, 0)).toMatchObject({ income: 0, expenses: 12000, transfersIn: 20000, transfersOut: 10000, net: -2000 })
    expect(at(acct('bank').months, 0)).toMatchObject({ income: 50000, expenses: 0, transfersIn: 0, transfersOut: 20000, net: 30000 })
    expect(at(acct('card').months, 0)).toMatchObject({ expenses: 30000, transfersIn: 10000, transfersOut: 0, net: -20000 })
  })
  it('each transfer appears once as out and once as in, and never as income or spending', () => {
    const all = r.accounts.flatMap((a) => a.months)
    const sum = (k: 'transfersIn' | 'transfersOut' | 'income' | 'expenses') => all.filter((m) => m.month === OCT).reduce((t, m) => t + m[k], 0)
    expect(sum('transfersIn')).toBe(sum('transfersOut'))
    expect(sum('transfersIn')).toBe(30000)
    expect(sum('income')).toBe(at(r.months, 0).income)
    expect(sum('expenses')).toBe(at(r.months, 0).spent)
  })
  it('net change = income - expenses + in - out, and equals the change in month-end balance', () => {
    for (const a of r.accounts) {
      const [oct, nov] = [at(a.months, 0), at(a.months, 1)]
      for (const m of [oct, nov]) expect(m.net).toBe(m.income - m.expenses + m.transfersIn - m.transfersOut)
      expect(nov.balance - oct.balance).toBe(nov.net)
    }
  })
  it('the month-end balance is the Net Worth report\'s, and a credit account is owed (negative)', () => {
    const nw = at(r.netWorth.wallets, 0).byMonth
    for (const a of r.accounts) a.months.forEach((m, i) => expect(m.balance).toBe(nw[i]?.find((x) => x.id === a.id)?.balanceMinor))
    expect(at(acct('card').months, 0).balance).toBe(-20000)
    expect(at(acct('card').months, 0).balance).toBeLessThan(0) // shown as Owed
  })
  it('a wallet from before the Net Worth report has no account analysis and is named', () => {
    const oldRows = [{ id: 'o', type: 'expense' as const, amount_minor: 100, category_id: 'food', date: OCT }]
    const c = ok(combineReports([buildWalletReport(W1, rows, cats, [], months, accounts), buildWalletReport(W2, oldRows, cats, [], months)], 'A'))
    expect(c.netWorth.omitted).toEqual(['Family'])
    expect(c.accounts.every((a) => a.walletId === 'w1')).toBe(true)
  })
})
