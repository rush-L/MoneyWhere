import { describe, expect, it } from 'vitest'
import { accountFree, availableToSpend, fundBalance, fundBalances, fundProgress, overReservedAccounts, reservedByAccount, walletReserved, type EntryLike } from './reserved'

const e = (fund_id: string, kind: 'reserve' | 'release', amount_minor: number): EntryLike => ({ fund_id, kind, amount_minor })

describe('fundBalance', () => {
  it('is reserve - release - linked expenses', () => {
    expect(fundBalance([e('f', 'reserve', 100000), e('f', 'reserve', 50000), e('f', 'release', 20000)], 30000)).toEqual({ reserved: 100000, overspent: 0 })
    expect(fundBalance([], 0)).toEqual({ reserved: 0, overspent: 0 })
  })
  it('is never below zero: the shortfall is Overspent, and reserving more covers it first', () => {
    expect(fundBalance([e('f', 'reserve', 10000)], 25000)).toEqual({ reserved: 0, overspent: 15000 })
    expect(fundBalance([e('f', 'reserve', 10000), e('f', 'reserve', 15000)], 25000)).toEqual({ reserved: 0, overspent: 0 })
    expect(fundBalance([e('f', 'reserve', 10000), e('f', 'reserve', 20000)], 25000)).toEqual({ reserved: 5000, overspent: 0 })
  })
  it('refuses unsafe integers', () => {
    expect(() => fundBalance([e('f', 'reserve', Number.MAX_SAFE_INTEGER), e('f', 'reserve', 1)], 0)).toThrow(RangeError)
  })
})

describe('fundProgress', () => {
  it('is null without a target', () => {
    expect(fundProgress(500, null)).toBeNull()
    expect(fundProgress(500, undefined)).toBeNull()
  })
  it('is 0 at zero reserved with everything left', () => {
    expect(fundProgress(0, 100000)).toEqual({ percent: 0, full: false, left: 100000 })
  })
  it('rounds down: 99.99% is 99 and not full', () => {
    expect(fundProgress(9999, 10000)).toEqual({ percent: 99, full: false, left: 1 })
  })
  it('is full at exactly 100% and over, with nothing left', () => {
    expect(fundProgress(10000, 10000)).toEqual({ percent: 100, full: true, left: 0 })
    expect(fundProgress(25000, 10000)).toEqual({ percent: 250, full: true, left: 0 })
  })
  it('stays exact for large amounts', () => {
    expect(fundProgress(9007199254740990, 9007199254740991)?.percent).toBe(99)
  })
})

describe('wallet figures', () => {
  const funds = [{ id: 'f1', account_id: 'bpi' }, { id: 'f2', account_id: 'bpi' }, { id: 'f3', account_id: 'cash' }]
  const entries = [e('f1', 'reserve', 50000), e('f2', 'reserve', 30000), e('f3', 'reserve', 10000), e('f3', 'release', 2000)]
  const linked = [
    { type: 'expense', amount_minor: 20000, reserved_fund_id: 'f1' },
    { type: 'expense', amount_minor: 5000, reserved_fund_id: null },
    { type: 'income', amount_minor: 999999, reserved_fund_id: 'f1' }, // never counts
    { type: 'expense', amount_minor: 1, reserved_fund_id: 'gone' }, // a deleted fund
  ]
  const balances = fundBalances(funds, entries, linked)

  it('computes Reserved per fund from entries and linked expenses only', () => {
    expect(balances.get('f1')).toEqual({ reserved: 30000, overspent: 0 })
    expect(balances.get('f2')).toEqual({ reserved: 30000, overspent: 0 })
    expect(balances.get('f3')).toEqual({ reserved: 8000, overspent: 0 })
  })
  it('sums Reserved per account and per wallet', () => {
    const byAccount = reservedByAccount(funds, balances)
    expect(byAccount.get('bpi')).toBe(60000)
    expect(byAccount.get('cash')).toBe(8000)
    expect(walletReserved(balances)).toBe(68000)
  })
  it('Free = balance - reserved; an account without funds has Free = balance', () => {
    expect(accountFree(100000, 60000)).toBe(40000)
    expect(accountFree(70000, 0)).toBe(70000)
  })
  it('Available to spend = Total Balance - Reserved, negative when over-reserved', () => {
    expect(availableToSpend(500000, 68000)).toBe(432000)
    expect(availableToSpend(50000, 68000)).toBe(-18000)
  })
  it('lists over-reserved accounts only', () => {
    const byAccount = reservedByAccount(funds, balances)
    const accounts = [
      { id: 'bpi', name: 'BPI', currentBalanceMinor: 45000 },
      { id: 'cash', name: 'Cash', currentBalanceMinor: 8000 }, // exactly reserved: not over
      { id: 'wallet', name: 'GCash', currentBalanceMinor: 100 }, // no fund
    ]
    expect(overReservedAccounts(accounts, byAccount)).toEqual([{ accountId: 'bpi', name: 'BPI', overBy: 15000 }])
  })
  it('a fund shows ₱0 reserved and overspent when linked expenses exceed it, and the wallet figure counts the 0', () => {
    const b = fundBalances([{ id: 'f', account_id: 'a' }], [e('f', 'reserve', 1000)], [{ type: 'expense', amount_minor: 4000, reserved_fund_id: 'f' }])
    expect(b.get('f')).toEqual({ reserved: 0, overspent: 3000 })
    expect(walletReserved(b)).toBe(0)
  })
})
