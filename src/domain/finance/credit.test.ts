import { describe, expect, it } from 'vitest'
import {
  addTotals, creditDisplay, creditLimitInfo, daysUntilDue, dueLabel, hasCreditAccount, isDueSoon, monthEndBalances, monthEndTotals, nextDueDate,
  owedDisplay, walletTotals,
} from './credit'
import { monthEndDate } from './recurring'
import type { Transaction } from './transaction'

const acct = (type: string, currentBalanceMinor: number) => ({ type, currentBalanceMinor })

describe('walletTotals', () => {
  it('Total Balance is assets only, Owed is minus the credit balances, Net Worth is everything', () => {
    const t = walletTotals([acct('cash', 100000), acct('bank', 50000), acct('credit_card', -30000), acct('loan', -120000)])
    expect(t).toEqual({ totalBalance: 150000, owed: 150000, netWorth: 0 })
    expect(t.netWorth).toBe(t.totalBalance - t.owed)
  })
  it('an overdrawn asset counts with its negative balance', () => {
    expect(walletTotals([acct('bank', -2000), acct('cash', 500)])).toEqual({ totalBalance: -1500, owed: 0, netWorth: -1500 })
  })
  it('an overpaid card reduces Owed; credit accounts in credit overall give a negative Owed', () => {
    expect(walletTotals([acct('credit_card', -1000), acct('credit_card', 400)]).owed).toBe(600)
    const t = walletTotals([acct('credit_card', 500), acct('cash', 100)])
    expect(t).toEqual({ totalBalance: 100, owed: -500, netWorth: 600 })
    expect(owedDisplay(t.owed)).toEqual({ state: 'in_credit', amount: 500 })
    expect(owedDisplay(600)).toEqual({ state: 'owed', amount: 600 })
    expect(owedDisplay(0)).toEqual({ state: 'paid_off', amount: 0 })
  })
  it('no credit account: Net Worth equals Total Balance (the old figure) and Owed is zero', () => {
    expect(walletTotals([acct('cash', 700), acct('e_wallet', 300)])).toEqual({ totalBalance: 1000, owed: 0, netWorth: 1000 })
    expect(walletTotals([])).toEqual({ totalBalance: 0, owed: 0, netWorth: 0 })
  })
  it('guards against overflow', () => {
    expect(() => walletTotals([acct('cash', Number.MAX_SAFE_INTEGER), acct('bank', 1)])).toThrow(RangeError)
  })
  it('sums per-wallet totals', () => {
    const a = walletTotals([acct('cash', 100), acct('credit_card', -40)])
    const b = walletTotals([acct('bank', 10), acct('loan', -5)])
    expect(addTotals(a, b)).toEqual({ totalBalance: 110, owed: 45, netWorth: 65 })
  })
  it('detects credit accounts', () => {
    expect(hasCreditAccount([acct('cash', 1)])).toBe(false)
    expect(hasCreditAccount([acct('cash', 1), acct('loan', 0)])).toBe(true)
  })
})

describe('creditDisplay', () => {
  it('owed, paid off, in credit', () => {
    expect(creditDisplay(-1200000)).toEqual({ state: 'owed', amount: 1200000 })
    expect(creditDisplay(0)).toEqual({ state: 'paid_off', amount: 0 })
    expect(creditDisplay(50000)).toEqual({ state: 'in_credit', amount: 50000 })
  })
})

describe('creditLimitInfo', () => {
  const limit = 1_000_000
  it('79.99% is normal, 80% is warning, 99.99% is warning, exactly 100% is over', () => {
    expect(creditLimitInfo(limit, -799_999).status).toBe('normal')
    expect(creditLimitInfo(limit, -800_000).status).toBe('warning')
    expect(creditLimitInfo(limit, -999_999).status).toBe('warning')
    expect(creditLimitInfo(limit, -1_000_000).status).toBe('over')
    expect(creditLimitInfo(limit, -1_000_001).status).toBe('over')
  })
  it('used and available; available goes negative over the limit', () => {
    expect(creditLimitInfo(limit, -250_000)).toMatchObject({ used: 250_000, available: 750_000, percentUsed: 25 })
    expect(creditLimitInfo(limit, -1_200_000)).toMatchObject({ used: 1_200_000, available: -200_000, status: 'over' })
  })
  it('a paid-off or in-credit card uses 0 and has the full limit available', () => {
    expect(creditLimitInfo(limit, 0)).toMatchObject({ used: 0, available: limit, status: 'normal' })
    expect(creditLimitInfo(limit, 40_000)).toMatchObject({ used: 0, available: limit, status: 'normal' })
  })
  it('is exact for amounts near the safe-integer bound', () => {
    const big = Number.MAX_SAFE_INTEGER
    expect(creditLimitInfo(big, -(big - 1)).status).toBe('warning')
    expect(creditLimitInfo(big, -big).status).toBe('over')
  })
})

describe('nextDueDate / dueLabel', () => {
  it('due day today, tomorrow, later this month', () => {
    expect(nextDueDate(15, '2026-12-15')).toBe('2026-12-15')
    expect(dueLabel(15, -100, '2026-12-15')).toBe('Due today')
    expect(dueLabel(16, -100, '2026-12-15')).toBe('Due tomorrow')
    expect(dueLabel(20, -100, '2026-12-15')).toBe('Due in 5 days')
  })
  it('a day already past this month moves to next month', () => {
    expect(nextDueDate(10, '2026-06-15')).toBe('2026-07-10')
    expect(daysUntilDue(10, '2026-06-15')).toBe(25)
  })
  it('December rolls to January of the next year', () => {
    expect(nextDueDate(5, '2026-12-20')).toBe('2027-01-05')
    expect(daysUntilDue(5, '2026-12-20')).toBe(16)
  })
  it('day 29 to 31 falls on the last day of a short month', () => {
    expect(nextDueDate(31, '2026-02-10')).toBe('2026-02-28')
    expect(nextDueDate(30, '2028-02-10')).toBe('2028-02-29')
    expect(nextDueDate(31, '2026-04-10')).toBe('2026-04-30')
    expect(nextDueDate(31, '2026-04-30')).toBe('2026-04-30')
    // past the clamped day: next month, clamped again
    expect(nextDueDate(30, '2026-01-31')).toBe('2026-02-28')
    expect(nextDueDate(31, '2026-02-28')).toBe('2026-02-28')
    expect(nextDueDate(29, '2026-03-30')).toBe('2026-04-29')
  })
  it('no label when nothing is owed or no due day', () => {
    expect(dueLabel(15, 0, '2026-12-10')).toBeNull()
    expect(dueLabel(15, 5000, '2026-12-10')).toBeNull()
    expect(dueLabel(null, -100, '2026-12-10')).toBeNull()
  })
  it('due soon: within 7 days and owing', () => {
    expect(isDueSoon(22, -1, '2026-12-15')).toBe(true) // 7 days
    expect(isDueSoon(23, -1, '2026-12-15')).toBe(false) // 8 days
    expect(isDueSoon(15, -1, '2026-12-15')).toBe(true) // today
    expect(isDueSoon(15, 0, '2026-12-15')).toBe(false)
    expect(isDueSoon(null, -1, '2026-12-15')).toBe(false)
  })
})

describe('month-end balances', () => {
  const tx = (id: string, type: Transaction['type'], amount: number, account: string, date: string, dest: string | null = null): Transaction =>
    ({ id, type, amount_minor: amount, account_id: account, destination_account_id: dest, category_id: null, date })
  const accounts = [
    { id: 'cash', type: 'cash', openingBalanceMinor: 100_000 },
    { id: 'visa', type: 'credit_card', openingBalanceMinor: -20_000 },
  ]
  const txs = [
    tx('1', 'expense', 30_000, 'visa', '2026-10-31'),
    tx('2', 'transfer', 25_000, 'cash', '2026-11-01', 'visa'), // payment
    tx('3', 'income', 5_000, 'cash', '2026-11-30'),
    tx('4', 'expense', 1_000, 'cash', '2026-12-01'),
  ]
  it('counts only transactions dated on or before the last day of the month', () => {
    expect(monthEndDate('2026-10-01')).toBe('2026-10-31')
    const oct = monthEndBalances(accounts, txs, '2026-10-01')
    expect(oct.map((a) => a.balanceMinor)).toEqual([100_000, -50_000])
    const nov = monthEndBalances(accounts, txs, '2026-11-01')
    expect(nov.map((a) => a.balanceMinor)).toEqual([80_000, -25_000])
    const dec = monthEndBalances(accounts, txs, '2026-12-01')
    expect(dec.map((a) => a.balanceMinor)).toEqual([79_000, -25_000])
  })
  it('a payment moves Total Balance and Owed but not Net Worth', () => {
    const before = monthEndTotals(monthEndBalances(accounts, txs.slice(0, 1), '2026-11-01'))
    const after = monthEndTotals(monthEndBalances(accounts, txs.slice(0, 2), '2026-11-01'))
    expect(before).toEqual({ totalBalance: 100_000, owed: 50_000, netWorth: 50_000 })
    expect(after).toEqual({ totalBalance: 75_000, owed: 25_000, netWorth: 50_000 })
  })
  it('February month end in a leap year', () => {
    expect(monthEndDate('2028-02-01')).toBe('2028-02-29')
    const r = monthEndBalances(accounts, [tx('x', 'income', 1, 'cash', '2028-02-29'), tx('y', 'income', 1, 'cash', '2028-03-01')], '2028-02-01')
    expect(r[0]!.balanceMinor).toBe(100_001)
  })
})
