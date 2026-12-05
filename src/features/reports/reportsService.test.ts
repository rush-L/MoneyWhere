import { describe, expect, it, vi } from 'vitest'
import { loadReports, reportsKey } from '../offline/localFinance'
import { freshStores } from '../offline/testing'
import type { ReportInputs } from './report'
import { createReportsService, ReportsError } from './reportsService'

const data: ReportInputs = { transactions: [], categories: [], budgets: [], accounts: [], confirmed: [] }
const deps = (over: { list?: () => Promise<never[]>; existing?: (ids: readonly string[]) => Promise<string[]> } = {}) => ({
  transactions: { list: vi.fn(over.list ?? (async () => [])), existingIds: vi.fn(over.existing ?? (async (ids: readonly string[]) => [...ids])) },
  categories: { list: vi.fn(async () => []) },
  budgets: { listAll: vi.fn(async () => []) },
  accounts: { list: vi.fn(async () => []) },
})

describe('reports service', () => {
  it('loads the wallet history, categories, all budgets and which pending ids the server has', async () => {
    const d = deps()
    const r = await createReportsService(d).load('w1', ['p1'])
    expect(r).toEqual({ ...data, confirmed: ['p1'] })
    expect(d.transactions.list).toHaveBeenCalledWith('w1')
    expect(d.budgets.listAll).toHaveBeenCalledWith('w1')
  })
  it('keeps (and caches) only the transaction fields the reports read: the five figures plus account and destination; no note, creator, payer or version', async () => {
    const full = { id: 't1', type: 'expense', amount_minor: 500, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, note: 'private note', created_by: 'u1', paid_by_user_id: 'u1', version: 3 }
    const r = await createReportsService(deps({ list: async () => [full] as never[] })).load('w1')
    expect(r.transactions).toEqual([{ id: 't1', type: 'expense', amount_minor: 500, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null }])
    const transfer = { ...full, id: 't2', type: 'transfer', category_id: null, destination_account_id: 'a2' }
    const r2 = await createReportsService(deps({ list: async () => [transfer] as never[] })).load('w1')
    expect(r2.transactions[0]).toMatchObject({ account_id: 'a1', destination_account_id: 'a2' })
  })
  it('keeps only id, name, type and opening balance of each account: no holder, balance, limit or flags', async () => {
    const acct = { id: 'a1', walletId: 'w1', name: 'Visa', type: 'credit_card', openingBalanceMinor: -500, holder: 'Private Holder', currency: 'PHP', currentBalanceMinor: -900, hasTransactions: true, creditLimitMinor: 90000, dueDay: 12 }
    const d = deps()
    d.accounts.list.mockResolvedValue([acct] as never[])
    const r = await createReportsService(d).load('w1')
    expect(r.accounts).toEqual([{ id: 'a1', name: 'Visa', type: 'credit_card', openingBalanceMinor: -500 }])
    expect(JSON.stringify(r)).not.toContain('Private Holder')
    expect(d.accounts.list).toHaveBeenCalledWith('w1')
  })
  it('wraps any failure in a user-safe ReportsError (all-or-nothing)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const svc = createReportsService(deps({ list: async () => { throw new Error('secret db detail') } }))
    await expect(svc.load('w1')).rejects.toThrow(ReportsError)
    await expect(svc.load('w1')).rejects.toThrow(/couldn't load your reports/)
    spy.mockRestore()
  })
})

describe('reports offline snapshot', () => {
  const failing = () => createReportsService({ ...deps(), transactions: { list: async () => { throw new Error('offline') }, existingIds: async () => [] } })
  const spy = () => vi.spyOn(console, 'error').mockImplementation(() => {})

  it('a successful load saves a per-user, per-wallet snapshot that is used when the server is unreachable', async () => {
    const { cache } = await freshStores()
    const ok = await loadReports(cache, createReportsService(deps()), 'u1', 'w1', [])
    expect(ok.stale).toBe(false)
    expect(await cache.get(reportsKey('u1', 'w1'))).toEqual(data)
    const s = spy()
    const off = await loadReports(cache, failing(), 'u1', 'w1', [])
    expect(off).toMatchObject({ data, stale: true })
    s.mockRestore()
  })
  it('a wallet without a snapshot fails (the page names it); snapshots are not shared across users or wallets', async () => {
    const { cache } = await freshStores()
    await loadReports(cache, createReportsService(deps()), 'u1', 'w1', [])
    const s = spy()
    await expect(loadReports(cache, failing(), 'u1', 'w2', [])).rejects.toThrow(ReportsError)
    await expect(loadReports(cache, failing(), 'u2', 'w1', [])).rejects.toThrow(ReportsError)
    s.mockRestore()
  })
  it('asks the server only about this wallet\'s unsynced ids that can count (never BLOCKED)', async () => {
    const { cache } = await freshStores()
    const d = deps()
    const it = (id: string, wallet_id: string, status: string) => ({ id, wallet_id, status }) as never
    await loadReports(cache, createReportsService(d), 'u1', 'w1', [it('a', 'w1', 'PENDING'), it('b', 'w1', 'BLOCKED'), it('c', 'w2', 'PENDING')])
    expect(d.transactions.existingIds).toHaveBeenCalledWith(['a'])
  })
})
