import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import { projectReportRows, projectReportSplits } from '../offline/localFinance'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import type { NewTransaction } from '../transactions/transaction'
import { buildWalletReport, combineReports, DEFAULT_VIEW, parseReportView, serializeReportView, type CombinedReport, type ReportInputs, type ReportMember, type ReportRow, type ReportSplit, type ReportWallet } from './report'
import { fileText, reportFiles } from './reportCsv'

const W1: ReportWallet = { id: 'w1', name: 'Family', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Trip', currency: 'PHP' }
const OCT = '2026-10-01'
const NOV = '2026-11-01'
const MONTHS = [OCT, NOV]
const cats: Category[] = [
  { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
  { id: 'fun', walletId: 'w1', parentId: null, name: 'Fun', kind: 'expense' },
  { id: 'pay', walletId: 'w1', parentId: null, name: 'Pay', kind: 'income' },
]
const people: ReportMember[] = [
  { userId: 'A', displayName: 'Alice', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' },
  { userId: 'B', displayName: 'Bella', role: 'member', joinedAt: '2026-01-02T00:00:00Z' },
  { userId: 'C', displayName: 'Carlo', role: 'member', joinedAt: '2026-01-03T00:00:00Z' },
]
const row = (id: string, amount_minor: number, paid_by_user_id: string | null, date = '2026-10-05', o: Partial<ReportRow> = {}): ReportRow => ({
  id, type: 'expense', amount_minor, category_id: 'food', date, account_id: 'cash', destination_account_id: null, paid_by_user_id, note: null, ...o,
})
const sp = (id: string, ...s: [string | null, number][]): ReportSplit => ({ id, type: 'expense', method: 'exact', shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const inputs = (transactions: ReportRow[], splits?: ReportSplit[], members: ReportMember[] = people): ReportInputs => ({
  transactions, categories: cats, budgets: [], accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 0 }], members, ...(splits ? { splits } : {}), confirmed: [],
})
const outbox = (id: string, payload: Partial<NewTransaction>, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null,
  payload: { type: 'expense', account_id: 'cash', destination_account_id: null, category_id: 'food', amount_minor: 3000, date: '2026-10-07', note: null, ...payload }, ...o,
})
const report = (data: ReportInputs, wallet = W1, items: OutboxItem[] = []) =>
  buildWalletReport(wallet, projectReportRows(data, items, wallet.id), data.categories, data.budgets, MONTHS, data.accounts, data.members, projectReportSplits(data, items, wallet.id))
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const run = (data: ReportInputs, items: OutboxItem[] = []) => ok(combineReports([report(data, W1, items)], 'A'))
const lines = (s: CombinedReport['members']['expenseByShare']) => Object.fromEntries(s.map((x) => [x.label, x.byMonth]))
const sumLines = (r: CombinedReport) => MONTHS.map((_, i) => r.members.expenseByShare.reduce((t, s) => t + (s.byMonth[i] ?? 0), 0))

describe('Reports: Whose share (spec 13.1 report 12)', () => {
  it('counts each participant by the stored share, leftover centavos as stored, and Who paid is unchanged', () => {
    // 10000 split three ways: the leftover centavo is on the first share exactly as stored
    const r = run(inputs([row('t1', 10000, 'A')], [sp('t1', ['A', 3334], ['B', 3333], ['C', 3333])]))
    expect(lines(r.members.expenseByShare)).toEqual({ You: [3334, 0], Bella: [3333, 0], Carlo: [3333, 0] })
    expect(lines(r.members.expense)).toEqual({ You: [10000, 0] })
  })
  it('a payer who is not in the split gets nothing from that expense', () => {
    const r = run(inputs([row('t1', 9000, 'A')], [sp('t1', ['B', 4500], ['C', 4500])]))
    expect(lines(r.members.expenseByShare)).toEqual({ Bella: [4500, 0], Carlo: [4500, 0] })
  })
  it('an unsplit expense stays fully under its payer', () => {
    const r = run(inputs([row('t1', 2500, 'B'), row('t2', 6000, 'A')], [sp('t2', ['A', 3000], ['B', 3000])]))
    expect(lines(r.members.expenseByShare)).toEqual({ Bella: [5500, 0], You: [3000, 0] })
  })
  it('the lines add up to Total Spent every month, across months and categories', () => {
    const r = run(inputs(
      [row('t1', 10001, 'A'), row('t2', 700, 'C', '2026-10-20', { category_id: 'fun' }), row('t3', 5555, 'B', '2026-11-03'), row('t4', 1234, null, '2026-11-09'), row('i1', 99999, 'A', '2026-10-02', { type: 'income', category_id: 'pay' })],
      [sp('t1', ['A', 3334], ['B', 3334], ['C', 3333]), sp('t3', ['A', 1], ['C', 5554])],
    ))
    expect(sumLines(r)).toEqual(r.months.map((m) => m.spent))
    expect(sumLines(r)).toEqual([10001 + 700, 5555 + 1234])
    expect(r.members.expense.reduce((t, s) => t + (s.byMonth[0] ?? 0), 0)).toBe(r.months[0]?.spent) // Who paid still adds up too
    expect(r.members.income.map((s) => s.byMonth)).toEqual([[99999, 0]]) // income by member unchanged
  })
  it('a share of a former member or a deleted account (null) is the Former member line', () => {
    const r = run(inputs([row('t1', 6000, 'A'), row('t2', 400, null)], [sp('t1', ['A', 2000], ['GONE', 2000], [null, 2000])]))
    expect(lines(r.members.expenseByShare)).toEqual({ You: [2000, 0], 'Former member': [4400, 0] })
    expect(sumLines(r)).toEqual([6400, 0])
  })
  it('pending, syncing and failed splits count with the expense; blocked and conflicted never do', () => {
    const pendingSplit = { split: { method: 'exact' as const, shares: [{ user_id: 'A', amount_minor: 1000 }, { user_id: 'B', amount_minor: 2000 }] } }
    const mk = (status: OutboxStatus) => run(inputs([row('t1', 100, 'A')], []), [outbox('n1', pendingSplit, { status })])
    for (const s of ['PENDING', 'SYNCING', 'FAILED'] as const) {
      const r = mk(s)
      expect(lines(r.members.expenseByShare), s).toEqual({ You: [1100, 0], Bella: [2000, 0] })
      expect(sumLines(r)).toEqual(r.months.map((m) => m.spent))
    }
    for (const s of ['BLOCKED', 'CONFLICT'] as const) expect(lines(mk(s).members.expenseByShare), s).toEqual({ You: [100, 0] })
  })
  it('a pending edit replaces the stored split, and a pending delete removes the expense', () => {
    const data = inputs([row('t1', 3000, 'A')], [sp('t1', ['A', 1000], ['B', 2000])])
    const edit = outbox('t1', { amount_minor: 3000, split: { method: 'exact', shares: [{ user_id: 'B', amount_minor: 3000 }] } }, { op: 'UPDATE', expected_version: 1, mutation_id: 'm1', base: { ...row('t1', 3000, 'A'), created_by: 'A', version: 1 } as never })
    expect(lines(run(data, [edit]).members.expenseByShare)).toEqual({ Bella: [3000, 0] })
    const del = outbox('t1', {}, { op: 'DELETE', expected_version: 1, mutation_id: 'm2', payload: null, base: { ...row('t1', 3000, 'A'), created_by: 'A', version: 1 } as never })
    expect(run(data, [del]).members.expenseByShare).toEqual([])
  })
  it('settlements change nothing: they are not in the reports data and the lines equal Total Spent', () => {
    const data = inputs([row('t1', 4000, 'A')], [sp('t1', ['A', 2000], ['B', 2000])])
    expect(Object.keys(data)).not.toContain('settlements')
    expect(sumLines(run(data))).toEqual([4000, 0])
  })
  it('transfers are never counted', () => {
    const r = run(inputs([row('x1', 5000, 'A', '2026-10-05', { type: 'transfer', category_id: null, destination_account_id: 'bank' })], []))
    expect(r.members.expenseByShare).toEqual([])
  })
  it('a snapshot without splits is named and left out of Whose share; it is never counted as unsplit', () => {
    const old = report(inputs([row('t1', 7000, 'B')], undefined), W2)
    const fresh = report(inputs([row('t2', 3000, 'C')], []))
    const r = ok(combineReports([fresh, old], 'A'))
    expect(r.members.shareOmitted).toEqual(['Trip'])
    expect(lines(r.members.expenseByShare)).toEqual({ Carlo: [3000, 0] })
    expect(lines(r.members.expense)).toEqual({ Carlo: [3000, 0], Bella: [7000, 0] }) // Who paid still has it
    expect(r.members.omitted).toEqual([])
  })
  it('an empty split list means the server has none: expenses are unsplit under their payers', () => {
    const r = run(inputs([row('t1', 1500, 'B')], []))
    expect(r.members.shareOmitted).toEqual([])
    expect(lines(r.members.expenseByShare)).toEqual({ Bella: [1500, 0] })
  })
  it('merges one person across wallets', () => {
    const a = report(inputs([row('t1', 2000, 'A')], [sp('t1', ['A', 1000], ['B', 1000])]))
    const b = report(inputs([row('t2', 600, 'B')], [sp('t2', ['A', 200], ['B', 400])]), W2)
    const r = ok(combineReports([a, b], 'A'))
    expect(lines(r.members.expenseByShare)).toEqual({ You: [1200, 0], Bella: [1400, 0] })
  })
  it('the Spending by member CSV follows the toggle; the other files do not', () => {
    const r = run(inputs([row('t1', 6000, 'A')], [sp('t1', ['B', 4000], ['C', 2000])]))
    const paid = reportFiles(r, null, false)
    const whose = reportFiles(r, null, true)
    expect(paid.spendingByMember.slug).toBe('spending-by-member')
    expect(fileText(paid.spendingByMember)).toContain('You,October 2026,60.00')
    expect(whose.spendingByMember.slug).toBe('spending-by-member-whose-share')
    expect(fileText(whose.spendingByMember)).toContain('Bella,October 2026,40.00')
    expect(fileText(whose.spendingByMember)).not.toContain('You,')
    expect(fileText(whose.incomeByMember)).toBe(fileText(paid.incomeByMember))
    expect(fileText(whose.spendingByCategory)).toBe(fileText(paid.spendingByCategory))
  })
  it('the stored view defaults to Who paid, round-trips Whose share and reads an old stored view', () => {
    const now = new Date(2026, 11, 5)
    expect(DEFAULT_VIEW.whoseShare).toBe(false)
    expect(parseReportView(null, now).whoseShare).toBe(false)
    expect(parseReportView('12m', now).whoseShare).toBe(false)
    expect(parseReportView(JSON.stringify({ period: '6m', share: true }), now)).toEqual({ period: '6m', range: null, share: true, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })
    const v = { period: '12m' as const, range: null, share: false, whoseShare: true, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const }
    expect(parseReportView(serializeReportView(v), now)).toEqual(v)
    expect(serializeReportView({ ...v, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })).toBe('12m')
  })
})

describe('Reports: Whose share for Income by member (spec 13.1 report 12)', () => {
  const inc = (id: string, amount_minor: number, receiver: string | null, date = '2026-10-05', o: Partial<ReportRow> = {}): ReportRow => row(id, amount_minor, receiver, date, { type: 'income', category_id: 'pay', ...o })
  const spi = (id: string, ...s: [string | null, number][]): ReportSplit => ({ ...sp(id, ...s), type: 'income' })
  const byShare = (r: CombinedReport) => lines(r.members.incomeByShare)
  const sumIncome = (r: CombinedReport) => MONTHS.map((_, i) => r.members.incomeByShare.reduce((t, s) => t + (s.byMonth[i] ?? 0), 0))

  it('counts a split income under each participant by stored share; Who received is unchanged', () => {
    const r = run(inputs([inc('i1', 10000, 'A')], [spi('i1', ['A', 3334], ['B', 3333], ['C', 3333])]))
    expect(byShare(r)).toEqual({ You: [3334, 0], Bella: [3333, 0], Carlo: [3333, 0] })
    expect(lines(r.members.income)).toEqual({ You: [10000, 0] })
  })
  it('a receiver who is not in the split gets nothing; an unsplit income stays fully under who received it', () => {
    const r = run(inputs([inc('i1', 9000, 'A'), inc('i2', 2500, 'B')], [spi('i1', ['B', 4500], ['C', 4500])]))
    expect(byShare(r)).toEqual({ Bella: [7000, 0], Carlo: [4500, 0] })
  })
  it('the lines add up to Monthly Income every month, with a former member and a deleted account on one line', () => {
    const r = run(inputs(
      [inc('i1', 10001, 'A'), inc('i2', 700, 'C', '2026-10-20'), inc('i3', 5555, 'B', '2026-11-03'), inc('i4', 1234, null, '2026-11-09'), row('e1', 99999, 'A')],
      [spi('i1', ['A', 3334], ['ghost', 3334], [null, 3333]), spi('i3', ['A', 1], ['C', 5554])],
    ))
    expect(sumIncome(r)).toEqual(r.months.map((m) => m.income))
    expect(sumIncome(r)).toEqual([10701, 6789])
    expect(byShare(r)['Former member']).toEqual([6667, 1234])
    expect(sumLines(r)).toEqual(r.months.map((m) => m.spent)) // the expense lines are untouched
  })
  it('pending income splits count (an edit replaces the stored one); blocked and conflicted never do', () => {
    const data = inputs([inc('i1', 3000, 'A')], [spi('i1', ['A', 1000], ['B', 2000])])
    const create = (status: OutboxStatus) => outbox('n1', { type: 'income', category_id: 'pay', amount_minor: 1000, split: { method: 'exact', shares: [{ user_id: 'B', amount_minor: 1000 }] } }, { status })
    for (const st of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(byShare(run(data, [create(st)])), st).toEqual({ You: [1000, 0], Bella: [3000, 0] })
    for (const st of ['BLOCKED', 'CONFLICT'] as const) expect(byShare(run(data, [create(st)])), st).toEqual({ You: [1000, 0], Bella: [2000, 0] })
  })
  it('an expense edited into an income without a split is unsplit, with a split it counts by share', () => {
    const data = inputs([row('t1', 3000, 'A', '2026-10-05')], [sp('t1', ['A', 1000], ['B', 2000])])
    const base = { ...row('t1', 3000, 'A', '2026-10-05'), version: 1 } as unknown as NonNullable<OutboxItem['base']>
    const edit = (split?: NewTransaction['split']) => outbox('t1', { type: 'income', category_id: 'pay', amount_minor: 3000, ...(split ? { split } : {}) }, { op: 'UPDATE', expected_version: 1, mutation_id: 'm1', base })
    expect(byShare(run(data, [edit()]))).toEqual({ You: [3000, 0] })
    expect(byShare(run(data, [edit({ method: 'exact', shares: [{ user_id: 'C', amount_minor: 3000 }] })]))).toEqual({ Carlo: [3000, 0] })
  })
  it('a snapshot whose splits have no type is treated as one without splits in BOTH reports', () => {
    const untyped = { id: 't1', method: 'exact', shares: [{ user_id: 'B', amount_minor: 1000 }] } as ReportSplit
    const old = report(inputs([row('t1', 1000, 'A'), inc('i1', 500, 'A')], [untyped]), W2)
    expect(projectReportSplits(inputs([], [untyped]), [], 'w1')).toBeUndefined()
    const fresh = report(inputs([inc('i2', 3000, 'C')], []))
    const r = ok(combineReports([fresh, old], 'A'))
    expect(r.members.shareOmitted).toEqual(['Trip'])
    expect(byShare(r)).toEqual({ Carlo: [3000, 0] })
    expect(lines(r.members.expenseByShare)).toEqual({})
    expect(lines(r.members.income)).toEqual({ Carlo: [3000, 0], You: [500, 0] }) // Who received still has it
  })
  it('the Income by member CSV follows the toggle; the transactions are untouched', () => {
    const r = run(inputs([inc('i1', 6000, 'A')], [spi('i1', ['B', 4000], ['C', 2000])]))
    const paid = reportFiles(r, null, false)
    const whose = reportFiles(r, null, true)
    expect(paid.incomeByMember.slug).toBe('income-by-member')
    expect(fileText(paid.incomeByMember)).toContain('You,October 2026,60.00')
    expect(whose.incomeByMember.slug).toBe('income-by-member-whose-share')
    expect(fileText(whose.incomeByMember)).toContain('Bella,October 2026,40.00')
    expect(fileText(whose.incomeByMember)).not.toContain('You,')
    expect(fileText(whose.incomeByCategory)).toBe(fileText(paid.incomeByCategory))
  })
})
