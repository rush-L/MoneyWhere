// Transfer to another wallet (spec 10.1): every place that classifies a transfer reads the sides right. Domain helper, balances, card statements,
// month-end balances, Net Worth, Account analysis, the filter, the transactions CSV, the JSON export and the offline projection.
import { describe, expect, it } from 'vitest'
import { accountBalance, isWalletTransfer, monthEndBalances, transferDirection, type Transaction } from '../../domain/finance'
import { computeStatement } from '../../domain/finance/cardStatement'
import { buildWalletNetWorth, type ReportAccount, type ReportRow } from '../reports/report'
import { transactionsFile, type TransactionsWallet } from '../reports/reportCsv'
import { buildExport } from '../export/dataExport'
import { applyFilters, EMPTY_FILTERS, matchesSearch } from '../transactions/transactionFilter'
import { isPayment, type TransactionRow } from '../transactions/transaction'
import { localBalances, mergeLocal, pendingEffect } from '../offline/outbox/projection'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import type { Wallet } from '../wallets/wallet'
import type { WalletTransferInfo } from './walletTransfer'

const NOW = new Date('2026-12-16T09:00:00Z')
const tx = (o: Partial<Transaction> & { id: string }): Transaction => ({ type: 'transfer', amount_minor: 5000, account_id: 'x', destination_account_id: null, category_id: null, date: '2026-12-01', ...o })
const out = tx({ id: 'o', account_id: 'h1', wallet_transfer_leg: 'out' })
const inn = tx({ id: 'i', account_id: 't1', wallet_transfer_leg: 'in' })
const plain = tx({ id: 'p', account_id: 'h1', destination_account_id: 'h2' })

describe('transferDirection (the one rule)', () => {
  it('an ordinary transfer leaves its account and arrives at its destination', () => {
    expect(transferDirection(plain, 'h1')).toBe('out')
    expect(transferDirection(plain, 'h2')).toBe('in')
    expect(transferDirection(plain, 'zzz')).toBeNull()
  })
  it('the out side leaves its own account; the in side arrives at its own account (no destination)', () => {
    expect(transferDirection(out, 'h1')).toBe('out')
    expect(transferDirection(inn, 't1')).toBe('in')
    expect(transferDirection(inn, 'h1')).toBeNull()
    expect(transferDirection(out, 't1')).toBeNull()
  })
  it('an income or expense is no transfer, whatever its fields say', () => {
    expect(transferDirection({ ...inn, type: 'income' }, 't1')).toBeNull()
    expect(transferDirection({ ...out, type: 'expense' }, 'h1')).toBeNull()
  })
  it('isWalletTransfer tells the sides from every other row', () => {
    expect([out, inn, plain].map(isWalletTransfer)).toEqual([true, true, false])
    expect(isWalletTransfer({ wallet_transfer_leg: null })).toBe(false)
    expect(isWalletTransfer({})).toBe(false)
  })
})

describe('balances', () => {
  it('the in side credits its account once; the out side debits its account once', () => {
    expect(accountBalance('t1', 10000, [inn])).toBe(15000)
    expect(accountBalance('h1', 10000, [out])).toBe(5000)
    expect(accountBalance('h1', 10000, [inn])).toBe(10000)
    expect(accountBalance('t1', 10000, [out, inn, plain])).toBe(15000)
  })
  it('a credit card is paid by an in side (owed falls) and borrowed on by an out side', () => {
    expect(accountBalance('card', -20000, [tx({ id: 'c', account_id: 'card', wallet_transfer_leg: 'in' })])).toBe(-15000)
    expect(accountBalance('loan', 0, [tx({ id: 'l', account_id: 'loan', wallet_transfer_leg: 'out' })])).toBe(-5000)
  })
  it('month-end balances count a side from its date, and never before it', () => {
    const accounts = [{ id: 't1', type: 'cash', openingBalanceMinor: 0 }]
    expect(monthEndBalances(accounts, [inn], '2026-11-01')[0]!.balanceMinor).toBe(0)
    expect(monthEndBalances(accounts, [inn], '2026-12-01')[0]!.balanceMinor).toBe(5000)
  })
})

describe('card statements', () => {
  it('an in side on the card counts as a payment dated in the due window', () => {
    const card = { id: 'card', openingBalanceMinor: 0, dueDay: 5 }
    const terms = { statementDay: 15, trackFrom: '2026-01-01', rateBps: null, minPctBps: null, minAmount: null }
    const rows = [
      { type: 'expense' as const, amount_minor: 20000, account_id: 'card', date: '2026-11-10' },
      { type: 'transfer' as const, amount_minor: 5000, account_id: 'card', date: '2026-12-01', destination_account_id: null, wallet_transfer_leg: 'in' as const },
    ]
    const withSide = computeStatement(card, terms, rows, '2026-11-15', '2026-12-16')
    const without = computeStatement(card, terms, rows.slice(0, 1), '2026-11-15', '2026-12-16')
    expect(withSide.paid).toBe(5000)
    expect(without.paid).toBe(0)
  })
})

const accounts: ReportAccount[] = [
  { id: 'h1', name: 'GCash', type: 'cash', openingBalanceMinor: 100000 },
  { id: 't1', name: 'BPI', type: 'bank', openingBalanceMinor: 0 },
]
const reportRow = (r: Transaction): ReportRow => ({ ...r, paid_by_user_id: null, note: null, recurring_rule_id: null, interest_for_transaction_id: null })
const months = ['2026-11-01', '2026-12-01']

describe('Net Worth with the two wallets', () => {
  const H = buildWalletNetWorth(accounts.slice(0, 1), [reportRow(out)], months, NOW)
  const T = buildWalletNetWorth(accounts.slice(1), [reportRow(inn)], months, NOW)
  const none = buildWalletNetWorth(accounts, [], months, NOW)
  it('with one wallet selected the money really leaves or arrives', () => {
    expect(H.months[1]!.totals.netWorth).toBe(95000)
    expect(T.months[1]!.totals.netWorth).toBe(5000)
  })
  it('with both selected the sides cancel in Total Balance and Net Worth, month by month', () => {
    for (const i of [0, 1]) {
      expect(H.months[i]!.totals.totalBalance + T.months[i]!.totals.totalBalance).toBe(none.months[i]!.totals.totalBalance)
      expect(H.months[i]!.totals.netWorth + T.months[i]!.totals.netWorth).toBe(none.months[i]!.totals.netWorth)
    }
  })
})

describe('transactions CSV', () => {
  const w = (name: string, acc: ReportAccount[], rows: ReportRow[]): TransactionsWallet => ({ name, currency: 'PHP', accounts: acc, categories: [], members: [], rows })
  const f = transactionsFile([w('Household', accounts.slice(0, 1), [reportRow(out)]), w('Trip', accounts.slice(1), [reportRow(inn)])], months, 'A')
  const cells = f.rows.map((r) => r.map((c) => (typeof c === 'string' ? c : c.number)))
  it('lists each side with its own account, transfer_out / transfer_in, no destination, no payer and never the other wallet', () => {
    expect(cells).toEqual([
      ['2026-12-01', 'Household', 'GCash', '', 'transfer_out', '', '50.00', 'PHP', '', '', 'synced'],
      ['2026-12-01', 'Trip', 'BPI', '', 'transfer_in', '', '50.00', 'PHP', '', '', 'synced'],
    ])
  })
  it('an ordinary transfer keeps type transfer and its destination', () => {
    const p = transactionsFile([w('Household', [...accounts.slice(0, 1), { id: 'h2', name: 'Savings', type: 'bank', openingBalanceMinor: 0 }], [reportRow(plain)])], months, 'A')
    expect(p.rows[0]!.slice(2, 5)).toEqual(['GCash', 'Savings', 'transfer'])
  })
})

describe('filter and labels', () => {
  const lk = { accountName: (id: string) => ({ h1: 'GCash', t1: 'BPI' })[id] ?? 'Unknown', categoryName: () => '', parentCategoryName: () => null, parentCategoryId: () => null, payerLabel: () => 'You' }
  const row = (t: Transaction): TransactionRow => ({ ...t, note: null, created_by: 'me', paid_by_user_id: null, version: 1 }) as TransactionRow
  it('a side matches the account filter on its own account and the Transfer type, and the search by that account', () => {
    const rows = [row(out), row(inn)]
    expect(applyFilters(rows, { ...EMPTY_FILTERS, accountIds: ['h1'] }, lk).map((r) => r.id)).toEqual(['o'])
    expect(applyFilters(rows, { ...EMPTY_FILTERS, accountIds: ['t1'] }, lk).map((r) => r.id)).toEqual(['i'])
    expect(applyFilters(rows, { ...EMPTY_FILTERS, types: ['transfer'] }, lk)).toHaveLength(2)
    expect(matchesSearch(row(inn), 'bpi', lk)).toBe(true)
  })
  it('a side into a card is a Payment only through the label rule, never through the destination (it has none)', () => {
    expect(isPayment(row(inn), new Set(['t1']))).toBe(false)
  })
})

const wallet: Wallet = { id: 'w1', name: 'Household', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'x', archivedAt: null }
describe('JSON export', () => {
  const info = (o: Partial<WalletTransferInfo>): WalletTransferInfo => ({ transaction_id: 'o', link_id: 'L', leg: 'out', state: 'both', other_wallet_id: 'w2', other_wallet_name: 'Trip', other_account_id: 't1', other_account_name: 'BPI', other_account_type: 'bank', can_manage: true, ...o })
  const build = (walletTransfers: WalletTransferInfo[]) => {
    const row = { ...out, note: null, created_by: 'me', paid_by_user_id: null, version: 1, wallet_transfer_id: 'L' } as TransactionRow
    const input = { wallet, members: [], accounts: [], categories: [], budgets: [], events: [], transactions: [row], walletTransfers, recurringRules: [], recurringSkips: [], wishlistItems: [], installmentPlans: [], reservedFunds: [], reservedFundEntries: [], reservedFundSkips: [] }
    const doc = buildExport({ userId: 'me', exportedAt: NOW, profile: { displayName: 'Me', avatarUrl: null } as never, wallets: [input], privateWishlistItems: [], wishlistPrices: [], incomeDeclaration: { netMonthlyIncomeMinor: null, workHoursPerWeek: null } as never })
    return JSON.stringify((doc as unknown as { wallets: { transactions: unknown[] }[] }).wallets[0]!.transactions[0])
  }
  it('lists the link id and direction, and the other wallet and account only for a member of both', () => {
    const both = JSON.parse(build([info({})])) as Record<string, unknown>
    expect(both).toMatchObject({ wallet_transfer_id: 'L', wallet_transfer_leg: 'out', wallet_transfer_other: { wallet_id: 'w2', wallet_name: 'Trip', account_id: 't1', account_name: 'BPI' } })
  })
  it('never gives the other wallet to a member of one wallet or after it was deleted', () => {
    for (const state of ['one', 'deleted'] as const) {
      const text = build([info({ state, other_wallet_id: null, other_wallet_name: null, other_account_id: null, other_account_name: null })])
      expect(JSON.parse(text)).toMatchObject({ wallet_transfer_id: 'L', wallet_transfer_leg: 'out', wallet_transfer_other: null })
      expect(text).not.toMatch(/Trip|BPI|w2/)
    }
    expect(JSON.parse(build([]))).toMatchObject({ wallet_transfer_other: null })
  })
})

describe('offline projection', () => {
  const server: TransactionRow[] = [{ ...inn, note: null, created_by: 'me', paid_by_user_id: null, version: 3, wallet_transfer_id: 'L' } as TransactionRow]
  const item = (o: Partial<OutboxItem>): OutboxItem => ({ seq: 1, id: 'i', user_id: 'me', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'UPDATE', expected_version: 3, mutation_id: 'm', base: server[0]!, payload: expense({ amount_minor: 1 }), ...o })
  const acct = [{ id: 't1', currentBalanceMinor: 5000 }] as never
  it('a queued edit or delete of a side changes nothing (the server will refuse it): the row and the balance stand', () => {
    for (const op of ['UPDATE', 'DELETE'] as const) {
      const items = [item({ op })]
      expect(pendingEffect(server, items, 'w1').doomed.has('i')).toBe(true)
      expect(mergeLocal(server, items, 'w1').map((r) => [r.id, r.amount_minor, r.sync])).toEqual([['i', 5000, 'CONFLICT']])
      expect(localBalances(acct, server, items, 'w1')[0]!.currentBalanceMinor).toBe(5000)
    }
  })
  it('a side already on the server is credited by the server balance exactly once', () => {
    expect(localBalances(acct, server, [], 'w1')[0]!.currentBalanceMinor).toBe(5000)
  })
})
