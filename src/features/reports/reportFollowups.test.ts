import { describe, expect, it } from 'vitest'
import { formatMinor } from '../../domain/finance'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import { projectReportRows } from '../offline/localFinance'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import type { TransactionRow } from '../transactions/transaction'
import { BOM, buildCsv, csvCell, csvFilename, guardFormula, moneyCell } from './csv'
import {
  buildWalletReport, canStepPeriod, combineReports, customRangeError, CUSTOM_TOO_LONG, hasNoteData, parseReportView, periodWindow, rangeMonths, serializeReportView, stepPeriod, windowLabel,
  type CombinedReport, type ReportAccount, type ReportInputs, type ReportMember, type ReportRow, type ReportWallet,
} from './report'
import { fileText, reportFiles, TRANSACTION_COLUMNS, transactionsFile, type TransactionsWallet } from './reportCsv'
import { equalShare, leftoverNote, shareOfTotals, shareReport } from './share'

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const W1: ReportWallet = { id: 'w1', name: 'Personal', currency: 'PHP' }
const W2: ReportWallet = { id: 'w2', name: 'Family', currency: 'PHP' }
const OCT = '2026-10-01'
const cat = (id: string, name: string, kind: 'expense' | 'income' = 'expense', parentId: string | null = null): Category => ({ id, walletId: 'w1', parentId, name, kind })
const cats = [cat('food', 'Food'), cat('groc', 'Groceries', 'expense', 'food'), cat('salary', 'Salary', 'income')]
const accounts: ReportAccount[] = [
  { id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100000 },
  { id: 'bank', name: 'Bank', type: 'bank', openingBalanceMinor: 0 },
  { id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 },
]
const people = (...ids: [string, string | null][]): ReportMember[] => ids.map(([userId, displayName], i) => ({ userId, displayName, role: i === 0 ? 'owner' : 'member', joinedAt: `2026-01-0${i + 1}T00:00:00Z` }))
const row = (id: string, o: Partial<TransactionRow> = {}): TransactionRow => ({
  id, type: 'expense', amount_minor: 10000, account_id: 'cash', destination_account_id: null, category_id: 'food', date: '2026-10-05',
  note: null, created_by: 'A', paid_by_user_id: 'A', version: 1, ...o,
})
const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE',
  expected_version: null, mutation_id: null, base: null, payload: expense({ account_id: 'cash' }), ...o,
})
const ok = (c: ReturnType<typeof combineReports>): CombinedReport => { if (c.kind !== 'ok') throw new Error(c.kind); return c }
const at = <T,>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`no item ${i}`); return v }

describe('custom range (spec 13.1 Period)', () => {
  const range = (from: string, to: string) => ({ from, to })
  it('From = To is one month and is allowed', () => {
    expect(rangeMonths(range('2026-10-01', '2026-10-01'))).toBe(1)
    expect(customRangeError(range('2026-10-01', '2026-10-01'), NOW)).toBeNull()
    expect(periodWindow('custom', '2026-10-01', NOW, 1)).toEqual(['2026-10-01'])
  })
  it('exactly 24 months is allowed, 25 is refused with the spec message', () => {
    expect(rangeMonths(range('2025-01-01', '2026-12-01'))).toBe(24)
    expect(customRangeError(range('2025-01-01', '2026-12-01'), NOW)).toBeNull()
    expect(rangeMonths(range('2024-12-01', '2026-12-01'))).toBe(25)
    expect(customRangeError(range('2024-12-01', '2026-12-01'), NOW)).toBe('Choose 24 months or fewer.')
    expect(CUSTOM_TOO_LONG).toBe('Choose 24 months or fewer.')
  })
  it('To after the current month is refused, and so is To before From', () => {
    expect(customRangeError(range('2026-11-01', '2027-01-01'), NOW)).toMatch(/current month/)
    expect(customRangeError(range('2026-12-01', '2026-11-01'), NOW)).toMatch(/on or after/)
    expect(customRangeError(range('2026-1-1', '2026-11-01'), NOW)).not.toBeNull()
  })
  it('a range across a year change keeps every month and labels it with both years', () => {
    const months = periodWindow('custom', '2026-02-01', NOW, rangeMonths(range('2025-11-01', '2026-02-01')))
    expect(months).toEqual(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01'])
    expect(windowLabel(months)).toBe('Nov 2025 – Feb 2026')
  })
  it('‹ › move by the range length; › is disabled when the next window would end after the current month', () => {
    expect(stepPeriod('custom', '2026-10-01', -1, NOW, 3)).toBe('2026-07-01')
    expect(stepPeriod('custom', '2026-07-01', 1, NOW, 3)).toBe('2026-10-01')
    expect(canStepPeriod('custom', '2026-09-01', NOW, 3)).toBe(true) // next window ends in December
    expect(canStepPeriod('custom', '2026-10-01', NOW, 3)).toBe(false) // would end in January
    expect(canStepPeriod('custom', '2026-12-01', NOW, 1)).toBe(false)
    expect(canStepPeriod('custom', '2026-11-01', NOW, 1)).toBe(true)
    // the other periods are unchanged
    expect(stepPeriod('6m', '2026-12-01', -1, NOW)).toBe('2026-11-01')
    expect(stepPeriod('year', '2026-12-01', -1, NOW)).toBe('2025-12-01')
    expect(canStepPeriod('6m', '2026-12-01', NOW)).toBe(false)
  })
  it('the remembered view round-trips, keeps the share toggle and still reads the old bare period', () => {
    const v = { period: 'custom' as const, range: range('2026-01-01', '2026-06-01'), share: true, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const }
    expect(parseReportView(serializeReportView(v), NOW)).toEqual(v)
    expect(parseReportView('12m', NOW)).toEqual({ period: '12m', range: null, share: false, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })
    expect(serializeReportView({ period: 'year', range: null, share: false, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })).toBe('year') // the format before custom ranges
    expect(parseReportView(serializeReportView({ period: '6m', range: null, share: true, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const }), NOW)).toEqual({ period: '6m', range: null, share: true, whoseShare: false, forecastHorizon: 3, forecastBudgets: false, affordBuffer: 'month' as const })
  })
  it('an invalid remembered range falls back to the default period (the toggle is kept)', () => {
    const stored = (o: object) => JSON.stringify({ period: 'custom', share: true, ...o })
    const fallback = { period: '6m', range: null, share: true, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const }
    expect(parseReportView(stored({ from: '2020-01-01', to: '2026-06-01' }), NOW)).toEqual(fallback) // 77 months
    expect(parseReportView(stored({ from: '2026-11-01', to: '2027-02-01' }), NOW)).toEqual(fallback) // reaches into the future
    expect(parseReportView(stored({ from: '2026-06-01', to: '2026-01-01' }), NOW)).toEqual(fallback)
    expect(parseReportView(stored({}), NOW)).toEqual(fallback) // custom without a range
    expect(parseReportView('{broken', NOW)).toEqual({ period: '6m', range: null, share: false, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })
    expect(parseReportView(null, NOW)).toEqual({ period: '6m', range: null, share: false, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })
    expect(parseReportView('"x"', NOW)).toEqual({ period: '6m', range: null, share: false, whoseShare: false, forecastHorizon: 3 as const, forecastBudgets: false, affordBuffer: 'month' as const })
    // valid at save time, in the future at a later "now" (clock moved back): default
    expect(parseReportView(stored({ from: '2026-10-01', to: '2026-12-01' }), new Date(2026, 9, 5))).toEqual(fallback)
  })
})

describe('My share arithmetic', () => {
  it('one member is 100%', () => {
    expect(equalShare(12345, 1)).toEqual({ share: 12345, remainder: 0 })
  })
  it('two and three members: divisible amounts leave nothing', () => {
    expect(equalShare(1000, 2)).toEqual({ share: 500, remainder: 0 })
    expect(equalShare(900, 3)).toEqual({ share: 300, remainder: 0 })
  })
  it('leaves 1 or 2 centavos, rounded toward zero, and the leftover is returned (share * n + remainder = amount)', () => {
    expect(equalShare(1001, 2)).toEqual({ share: 500, remainder: 1 })
    expect(equalShare(1001, 3)).toEqual({ share: 333, remainder: 2 })
    expect(equalShare(1000, 3)).toEqual({ share: 333, remainder: 1 })
  })
  it('a negative amount rounds toward zero too, not down', () => {
    expect(equalShare(-5, 2)).toEqual({ share: -2, remainder: -1 })
    expect(equalShare(-1001, 3)).toEqual({ share: -333, remainder: -2 })
    expect(equalShare(-1000, 2)).toEqual({ share: -500, remainder: 0 })
    expect(Object.is(equalShare(-1, 2).share, -0)).toBe(false) // never a negative zero
  })
  it('is exact at the safe-integer bound and refuses no members', () => {
    const max = Number.MAX_SAFE_INTEGER
    const { share, remainder } = equalShare(max, 3)
    expect(BigInt(share) * 3n + BigInt(remainder)).toBe(BigInt(max))
    expect(() => equalShare(100, 0)).toThrow(RangeError)
    expect(() => equalShare(1.5, 2)).toThrow(RangeError)
  })
  it('divides Total Balance, Owed and Net Worth each, with each leftover', () => {
    const { share, remainder } = shareOfTotals({ totalBalance: 1001, owed: -3, netWorth: 1004 }, 3)
    expect(share).toEqual({ totalBalance: 333, owed: -1, netWorth: 334 })
    expect(remainder).toEqual({ totalBalance: 2, owed: 0, netWorth: 2 })
  })
})

describe('My share over wallets', () => {
  const rowsFor = (n: number) => [row('o', { type: 'income', category_id: 'salary', amount_minor: n, date: '2026-10-02', account_id: 'bank' })]
  // saved data with no splits and no settlements (the server has none): the split balance is zero, so My share is the equal share (spec 13.1 report 14)
  const build = (w: ReportWallet, rows: TransactionRow[], members?: ReportMember[]) => buildWalletReport(w, rows, cats, [], [OCT], accounts, members, [], 'A', [])
  const six = people(['A', 'Ana'], ['B', 'Ben'], ['C', null])

  it('sums each wallet\'s share, using each wallet\'s own member count', () => {
    const a = build(W1, rowsFor(30000), people(['A', 'Ana'], ['B', 'Ben'])) // net worth 100000 + 30000 = 130000, 2 members
    const b = build(W2, rowsFor(60000), six) // 160000, 3 members
    const r = ok(combineReports([a, b], 'A'))
    const s = shareReport(r.netWorth, 0)
    expect(at(s.months, 0).netWorth).toBe(65000 + 53333)
    expect(at(s.months, 0).totalBalance).toBe(65000 + 53333)
    expect(s.wallets.map((w) => [w.walletName, w.memberCount, w.whole.netWorth, w.share.netWorth])).toEqual([['Personal', 2, 130000, 65000], ['Family', 3, 160000, 53333]])
    expect(r.netWorth.months[0]?.netWorth).toBe(290000) // the whole-wallet report is untouched
  })
  it('names the leftover centavos for the detail month and never drops them silently', () => {
    const r = ok(combineReports([build(W2, rowsFor(60000), six)], 'A')) // 160000 / 3 = 53333 rem 1
    const s = shareReport(r.netWorth, 0)
    expect(s.leftovers).toEqual([
      { walletName: 'Family', figure: 'Total Balance', amount: 1 },
      { walletName: 'Family', figure: 'Net Worth', amount: 1 },
    ])
    expect(leftoverNote(at(s.leftovers, 1), OCT)).toBe('₱0.01 of Family could not be split evenly (Net Worth, October 2026).')
  })
  it('a negative Net Worth rounds toward zero', () => {
    const debt = [row('d', { account_id: 'card', amount_minor: 100001, date: '2026-10-02', category_id: 'food' })]
    const w = buildWalletReport(W1, debt, cats, [], [OCT], [{ id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 }], people(['A', 'Ana'], ['B', 'Ben']), [], 'A', [])
    const s = shareReport(ok(combineReports([w], 'A')).netWorth, 0)
    expect(at(s.months, 0).netWorth).toBe(-50000) // -100001 / 2 = -50000.5 -> -50000, not -50001
    expect(s.leftovers.find((l) => l.figure === 'Net Worth')?.amount).toBe(1)
  })
  it('a wallet without a member list is named and left out, never divided by a guess', () => {
    const withMembers = build(W1, rowsFor(0), people(['A', 'Ana'], ['B', 'Ben']))
    const without = build(W2, rowsFor(60000)) // no members at all (a snapshot saved before they were kept)
    expect(without.memberCount).toBeNull()
    expect(build(W2, rowsFor(0), []).memberCount).toBeNull() // an empty list cannot divide either
    const s = shareReport(ok(combineReports([withMembers, without], 'A')).netWorth, 0)
    expect(s.omitted).toEqual(['Family'])
    expect(s.wallets.map((w) => w.walletName)).toEqual(['Personal'])
    expect(at(s.months, 0).netWorth).toBe(50000) // Family's money is not in the share
  })
  it('the member list is the current members, owner and signed-in user included: N is its length', () => {
    const w = build(W1, rowsFor(0), people(['owner', 'Ana'], ['me', 'Me'], ['x', 'Xi']))
    expect(w.memberCount).toBe(3)
  })
})

describe('CSV text', () => {
  it('starts with a byte-order mark, ends every line with CRLF and writes the header first', () => {
    const csv = buildCsv(['a', 'b'], [['x', moneyCell(150)]])
    expect(csv).toBe(`${BOM}a,b\r\nx,1.50\r\n`)
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(new TextEncoder().encode(csv).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]))
  })
  it('quotes cells with commas, quotes and line breaks (RFC 4180) and doubles inner quotes', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('cr\rlf')).toBe('"cr\rlf"')
    expect(csvCell('a,"b"\r\nc')).toBe('"a,""b""\r\nc"')
    expect(csvCell('')).toBe('')
    expect(buildCsv(['note'], [['one, two\nthree']])).toContain('"one, two\nthree"')
  })
  it('prefixes text that starts like a formula, but never an amount', () => {
    for (const t of ['=SUM(A1)', '+1', '-1', '@x', '\tx', '\rx']) expect(guardFormula(t)).toBe(`'${t}`)
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('-dash')).toBe("'-dash")
    expect(csvCell('\tx')).toBe("'\tx")
    expect(csvCell('\rx')).toBe('"\'\rx"') // prefixed, then quoted because of the carriage return
    expect(guardFormula('safe=1')).toBe('safe=1')
    expect(guardFormula("'=already")).toBe("'=already")
    expect(csvCell(moneyCell(-1250))).toBe('-12.50') // a number, not text: no prefix
    expect(csvCell(moneyCell(-5))).toBe('-0.05')
  })
  it('formats amounts as pesos with two decimals from minor units, including zero, negatives and the safe-integer bound', () => {
    const amount = (n: number) => csvCell(moneyCell(n))
    expect(amount(0)).toBe('0.00')
    expect(amount(5)).toBe('0.05')
    expect(amount(-5)).toBe('-0.05')
    expect(amount(123450)).toBe('1234.50')
    expect(amount(-123450)).toBe('-1234.50')
    expect(amount(100)).toBe('1.00')
    expect(amount(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91')
    expect(amount(-Number.MAX_SAFE_INTEGER)).toBe('-90071992547409.91')
    expect(() => moneyCell(Number.MAX_SAFE_INTEGER + 2)).toThrow(RangeError)
    // agrees with exact integer (BigInt) arithmetic on awkward values near the bound
    for (const n of [9007199254740900, 9007199254740899, 9007199254740901, 9007199254739999, 4503599627370496, 100000000000001]) {
      const exact = `${BigInt(n) / 100n}.${String(BigInt(n) % 100n).padStart(2, '0')}`
      expect(formatMinor(n)).toBe(exact)
    }
  })
  it('names files moneywhere-<report>-<from>-to-<to>.csv with YYYY-MM months and no wallet name', () => {
    expect(csvFilename('net-worth', '2026-01-01', '2026-06-01')).toBe('moneywhere-net-worth-2026-01-to-2026-06.csv')
    expect(csvFilename('transactions', '2025-11-01', '2026-02-01')).toBe('moneywhere-transactions-2025-11-to-2026-02.csv')
  })
})

describe('report CSV files equal the tables', () => {
  const budgets: Budget[] = [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: OCT, amountMinor: 20000, rollover: false }]
  const rows = [
    row('e1', { amount_minor: 12000, category_id: 'groc' }),
    row('e2', { amount_minor: 3000, category_id: 'food', paid_by_user_id: 'B', date: '2026-11-03' }),
    row('i1', { type: 'income', amount_minor: 50000, category_id: 'salary', account_id: 'bank', date: '2026-10-02' }),
    row('t1', { type: 'transfer', amount_minor: 7000, category_id: null, account_id: 'bank', destination_account_id: 'cash', paid_by_user_id: null }),
  ]
  const months = [OCT, '2026-11-01']
  const report = ok(combineReports([buildWalletReport(W1, rows, cats, budgets, months, accounts, people(['A', 'Ana'], ['B', 'Ben']), [], 'A', [])], 'A'))
  const files = reportFiles(report, null)
  const parse = (text: string) => text.slice(1).split('\r\n').filter(Boolean).map((l) => l.split(','))

  it('Income vs spending: one row per month with the screen\'s Income, Spent and Net', () => {
    expect(files.incomeVsSpending.header).toEqual(['Month', 'Income', 'Spent', 'Net'])
    expect(parse(fileText(files.incomeVsSpending))).toEqual([
      ['Month', 'Income', 'Spent', 'Net'],
      ...report.months.map((m) => [m.month === OCT ? 'October 2026' : 'November 2026', formatMinor(m.income), formatMinor(m.spent), formatMinor(m.net)]),
    ])
    expect(parse(fileText(files.incomeVsSpending))[1]).toEqual(['October 2026', '500.00', '120.00', '380.00'])
  })
  it('category reports: one row per category and month with its wallet, and the rows add up to the monthly totals', () => {
    const f = files.spendingByCategory
    expect(f.header).toEqual(['Wallet', 'Category', 'Month', 'Amount'])
    expect(f.rows).toHaveLength(report.expense.length * 2)
    const sum = (m: string) => f.rows.filter((r) => r[2] === m).reduce((t, r) => t + Number(String((r[3] as { number: string }).number).replace('.', '')), 0)
    expect(sum('October 2026')).toBe(at(report.months, 0).spent)
    expect(sum('November 2026')).toBe(at(report.months, 1).spent)
    expect(parse(fileText(f))[1]).toEqual(['Personal', 'Food', 'October 2026', '120.00']) // the subcategory counts toward its parent, as on screen
  })
  it('member reports: one row per person and month, "You" and the member name', () => {
    const lines = parse(fileText(files.spendingByMember))
    expect(lines[0]).toEqual(['Member', 'Month', 'Amount'])
    expect(lines).toContainEqual(['You', 'October 2026', '120.00'])
    expect(lines).toContainEqual(['Ben', 'November 2026', '30.00'])
    expect(parse(fileText(files.incomeByMember))).toContainEqual(['You', 'October 2026', '500.00'])
  })
  it('budget performance writes No budgets for a month without budgets, as the table does', () => {
    const lines = parse(fileText(files.budgetPerformance))
    expect(lines[1]).toEqual(['October 2026', '200.00', '120.00', '80.00', '0 of 1 exceeded'])
    expect(lines[2]).toEqual(['November 2026', '', '', '', 'No budgets'])
  })
  it('Net Worth follows the Whole wallets / My share toggle', () => {
    const whole = reportFiles(report, null).netWorth
    expect(whole.slug).toBe('net-worth')
    expect(whole.header).toEqual(['Month end', 'Total Balance', 'Owed', 'Net Worth'])
    const s = shareReport(report.netWorth, 1)
    const half = reportFiles(report, s).netWorth
    expect(half.slug).toBe('net-worth-my-share')
    const wholeNet = report.netWorth.months.map((m) => formatMinor(m.netWorth))
    const halfNet = s.months.map((m) => formatMinor(m.netWorth))
    expect(parse(fileText(whole)).slice(1).map((r) => r[3])).toEqual(wholeNet)
    expect(parse(fileText(half)).slice(1).map((r) => r[3])).toEqual(halfNet)
    expect(halfNet).not.toEqual(wholeNet)
    expect(halfNet[0]).toBe(formatMinor(Math.trunc(at(report.netWorth.months, 0).netWorth / 2)))
  })
  it('Net Worth has no Owed column when there is no credit account (as on screen)', () => {
    const noCredit = ok(combineReports([buildWalletReport(W1, [], cats, [], [OCT], accounts.filter((a) => a.type !== 'credit_card'), people(['A', 'Ana']))], 'A'))
    expect(reportFiles(noCredit, null).netWorth.header).toEqual(['Month end', 'Total Balance', 'Net Worth'])
  })
  it('Account analysis: one row per account and month with the table\'s columns', () => {
    const f = files.accountAnalysis
    expect(f.header).toEqual(['Wallet', 'Account', 'Month', 'Income', 'Expenses', 'Transfers in', 'Transfers out', 'Net change', 'Balance'])
    expect(f.rows).toHaveLength(3 * 2)
    const bankOct = parse(fileText(f)).find((r) => r[1] === 'Bank' && r[2] === 'October 2026')
    expect(bankOct).toEqual(['Personal', 'Bank', 'October 2026', '500.00', '0.00', '0.00', '70.00', '430.00', '430.00'])
  })
})

describe('transactions CSV', () => {
  const tw = (o: Partial<TransactionsWallet> = {}): TransactionsWallet => ({
    name: 'Personal', currency: 'PHP', accounts, categories: cats, members: people(['A', 'Ana'], ['B', 'Ben']),
    rows: [], ...o,
  })
  const months = [OCT, '2026-11-01']
  const cells = (f: ReturnType<typeof transactionsFile>) => f.rows.map((r) => r.map((c) => (typeof c === 'string' ? c : c.number)))

  it('has exactly the listed columns and no ids, recorded-by, email or avatar', () => {
    const f = transactionsFile([tw({ rows: [row('SECRET-ID', { note: 'x', created_by: 'creator-9' })] })], months, 'A')
    expect(f.header).toEqual(['date', 'wallet', 'account', 'destination_account', 'type', 'category', 'amount', 'currency', 'paid_or_received_by', 'note', 'status'])
    expect([...TRANSACTION_COLUMNS]).toEqual(f.header)
    const text = fileText(f)
    expect(text).not.toMatch(/SECRET-ID|creator-9|avatar|email|@/)
    expect(f.rows.every((r) => r.length === 11)).toBe(true)
  })
  it('lists the period\'s transactions oldest first and skips other months', () => {
    const f = transactionsFile([tw({ rows: [
      row('b', { date: '2026-11-02' }), row('a', { date: '2026-10-02' }), row('z', { date: '2026-12-01' }), row('y', { date: '2026-09-30' }), row('c', { date: '2026-10-02' }),
    ] })], months, 'A')
    expect(cells(f).map((r) => r[0])).toEqual(['2026-10-02', '2026-10-02', '2026-11-02'])
  })
  it('names accounts and the category as stored (a subcategory by its own name), and a transfer has no category, payer or amount sign', () => {
    const f = transactionsFile([tw({ rows: [
      row('e', { category_id: 'groc', amount_minor: 12345, note: 'weekly', date: '2026-10-03' }),
      row('t', { type: 'transfer', category_id: 'food', account_id: 'bank', destination_account_id: 'cash', paid_by_user_id: null, date: '2026-10-04', amount_minor: 500 }),
      row('i', { type: 'income', category_id: null, account_id: 'bank', date: '2026-10-05', paid_by_user_id: 'B' }),
    ] })], months, 'A')
    expect(cells(f)).toEqual([
      ['2026-10-03', 'Personal', 'Cash', '', 'expense', 'Groceries', '123.45', 'PHP', 'You', 'weekly', 'synced'],
      ['2026-10-04', 'Personal', 'Bank', 'Cash', 'transfer', '', '5.00', 'PHP', '', '', 'synced'],
      ['2026-10-05', 'Personal', 'Bank', '', 'income', '', '100.00', 'PHP', 'Ben', '', 'synced'],
    ])
  })
  it('payer is You, a current member\'s name or Former member', () => {
    const f = transactionsFile([tw({ rows: [
      row('1', { paid_by_user_id: 'A', date: '2026-10-01' }), row('2', { paid_by_user_id: 'B', date: '2026-10-02' }),
      row('3', { paid_by_user_id: null, date: '2026-10-03' }), row('4', { paid_by_user_id: 'left-the-wallet', date: '2026-10-04' }),
    ] })], months, 'A')
    expect(cells(f).map((r) => r[8])).toEqual(['You', 'Ben', 'Former member', 'Former member'])
  })
  it('escapes notes with quotes, commas and newlines and guards formula-like text but not amounts', () => {
    const f = transactionsFile([tw({ name: '=Wallet', rows: [row('1', { note: 'a "b", c\nd', amount_minor: -1250 }), row('2', { note: '=HYPERLINK("x")', date: '2026-10-06' })] })], months, 'A')
    const text = fileText(f)
    expect(text).toContain('"a ""b"", c\nd"')
    expect(text).toContain('\'=Wallet')
    expect(text).toContain('"\'=HYPERLINK(""x"")"')
    expect(text).toContain(',-12.50,') // the amount is not prefixed
    expect(text.startsWith(BOM)).toBe(true)
  })
  it('lists pending, syncing and failed outbox items as pending with the note from the payload, and leaves blocked and conflicted out', () => {
    const base: ReportInputs = { transactions: [row('s1', { note: 'server note', date: '2026-10-01' })], categories: cats, budgets: [], accounts, members: people(['A', 'Ana']), confirmed: [] }
    const mk = (id: string, status: OutboxStatus, note: string) => item(id, { status, payload: expense({ account_id: 'cash', category_id: 'food', note, date: '2026-10-09', paid_by_user_id: null }) })
    const items = [mk('p1', 'PENDING', 'queued'), mk('p2', 'SYNCING', 'sending'), mk('p3', 'FAILED', 'failed once'), mk('p4', 'BLOCKED', 'blocked'), mk('p5', 'CONFLICT', 'conflict')]
    const f = transactionsFile([tw({ rows: projectReportRows(base, items, 'w1') })], months, 'A')
    const out = cells(f)
    expect(out.map((r) => [r[9], r[10]])).toEqual([['server note', 'synced'], ['queued', 'pending'], ['sending', 'pending'], ['failed once', 'pending']])
    expect(out.at(1)?.[8]).toBe('You') // the queued user, as the server will set it
  })
  it('a pending edit shows the edited note, still as one row', () => {
    const server = row('s1', { note: 'old', date: '2026-10-01' })
    const base: ReportInputs = { transactions: [server], categories: cats, budgets: [], accounts, members: people(['A', 'Ana']), confirmed: [] }
    const edit = item('s1', { op: 'UPDATE', expected_version: 1, base: server, payload: expense({ account_id: 'cash', category_id: 'food', note: 'new', date: '2026-10-01' }) })
    const out = cells(transactionsFile([tw({ rows: projectReportRows(base, [edit], 'w1') })], months, 'A'))
    expect(out.map((r) => [r[9], r[10]])).toEqual([['new', 'pending']])
  })
  it('a snapshot saved before notes were kept is named and left out, never written without notes', () => {
    const noNotes = [{ id: 'o1', type: 'expense' as const, amount_minor: 5000, category_id: 'food', date: '2026-10-05', account_id: 'cash', destination_account_id: null, paid_by_user_id: 'A' }] satisfies ReportRow[]
    expect(hasNoteData(noNotes)).toBe(false)
    const first = at(noNotes, 0)
    expect(hasNoteData([...noNotes, { ...first, id: 'o2', note: null }])).toBe(false)
    expect(hasNoteData([{ ...first, note: null }])).toBe(true)
    const f = transactionsFile([tw({ rows: [row('new')] }), tw({ name: 'Family', rows: noNotes })], months, 'A')
    expect(f.omitted).toEqual(['Family'])
    expect(cells(f)).toHaveLength(1)
    expect(fileText(f)).not.toContain('Family')
    // a pending row alone (it carries its note from the payload) does not make a no-notes snapshot complete
    const mixed = projectReportRows({ transactions: noNotes, categories: cats, budgets: [], accounts, members: people(['A', 'Ana']), confirmed: [] }, [item('p1')], 'w1')
    expect(transactionsFile([tw({ rows: mixed })], months, 'A').omitted).toEqual(['Personal'])
  })
  it('also leaves out a wallet whose snapshot has no members or accounts, and writes nothing for it', () => {
    const f = transactionsFile([tw({ members: undefined, rows: [row('1')] }), tw({ name: 'B', accounts: undefined, rows: [row('2')] })], months, 'A')
    expect(f.omitted).toEqual(['Personal', 'B'])
    expect(f.rows).toEqual([])
  })
  it('several wallets are interleaved by date, wallet name per row', () => {
    const f = transactionsFile([tw({ name: 'One', rows: [row('1', { date: '2026-10-05' })] }), tw({ name: 'Two', rows: [row('2', { date: '2026-10-02' }), row('3', { date: '2026-10-05' })] })], months, 'A')
    expect(cells(f).map((r) => [r[0], r[1]])).toEqual([['2026-10-02', 'Two'], ['2026-10-05', 'One'], ['2026-10-05', 'Two']])
  })
})
