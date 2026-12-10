import { describe, expect, it, vi } from 'vitest'
import type { Member } from '../wallets/membership'
import { loadReports, reportsKey } from '../offline/localFinance'
import { freshStores } from '../offline/testing'
import type { ReportInputs } from './report'
import { createReportsService, ReportsError } from './reportsService'

const data: ReportInputs = { transactions: [], categories: [], budgets: [], accounts: [], members: [], confirmed: [] }
const deps = (over: { list?: () => Promise<never[]>; existing?: (ids: readonly string[]) => Promise<string[]> } = {}) => ({
  transactions: { list: vi.fn(over.list ?? (async () => [])), existingIds: vi.fn(over.existing ?? (async (ids: readonly string[]) => [...ids])) },
  categories: { list: vi.fn(async () => []) },
  budgets: { listAll: vi.fn(async () => []) },
  accounts: { list: vi.fn(async () => []) },
  members: { listMembers: vi.fn(async (): Promise<Member[]> => []) },
})

describe('reports service', () => {
  it('loads the wallet history, categories, all budgets and which pending ids the server has', async () => {
    const d = deps()
    const r = await createReportsService(d).load('w1', ['p1'])
    expect(r).toEqual({ ...data, confirmed: ['p1'] })
    expect(d.transactions.list).toHaveBeenCalledWith('w1')
    expect(d.budgets.listAll).toHaveBeenCalledWith('w1')
  })
  it('keeps (and caches) only the transaction fields the reports read: the five figures, account, destination, payer, note and the two schedule links; no creator or version', async () => {
    const full = { id: 't1', type: 'expense', amount_minor: 500, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, note: 'private note', created_by: 'u1', paid_by_user_id: 'u1', version: 3 }
    const r = await createReportsService(deps({ list: async () => [full] as never[] })).load('w1')
    expect(r.transactions).toEqual([{ id: 't1', type: 'expense', amount_minor: 500, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, paid_by_user_id: 'u1', note: 'private note', recurring_rule_id: null, interest_for_transaction_id: null }])
    expect(JSON.stringify(r)).not.toMatch(/created_by|version/)
    const transfer = { ...full, id: 't2', type: 'transfer', category_id: null, destination_account_id: 'a2' }
    const r2 = await createReportsService(deps({ list: async () => [transfer] as never[] })).load('w1')
    expect(r2.transactions[0]).toMatchObject({ account_id: 'a1', destination_account_id: 'a2' })
  })
  it('keeps the recurring rule and interest-for payment links of a transaction, and a missing link as null (not undefined), so a snapshot can be told from one saved before the links', async () => {
    const base = { id: 't1', type: 'expense', amount_minor: 1, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, paid_by_user_id: 'u1', note: null }
    const r = await createReportsService(deps({ list: async () => [{ ...base, recurring_rule_id: 'r1' }, { ...base, id: 't2', interest_for_transaction_id: 'p1' }, { ...base, id: 't3' }] as never[] })).load('w1')
    expect(r.transactions.map((t) => [t.recurring_rule_id, t.interest_for_transaction_id])).toEqual([['r1', null], [null, 'p1'], [null, null]])
  })
  it('keeps a missing note as null (not undefined), so a saved snapshot can tell it from a snapshot saved before notes were kept', async () => {
    const r = await createReportsService(deps({ list: async () => [{ id: 't1', type: 'expense', amount_minor: 1, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, paid_by_user_id: 'u1', note: null }] as never[] })).load('w1')
    expect(r.transactions[0]?.note).toBeNull()
    expect(Object.keys(r.transactions[0] ?? {})).toContain('note')
  })
  it('the member list is the whole current membership: the owner and the signed-in member are both in it, so N = its length', async () => {
    const d = deps()
    d.members.listMembers.mockResolvedValue([
      { userId: 'owner', role: 'owner', joinedAt: '2026-01-01T00:00:00Z', displayName: 'Ana', avatarUrl: null },
      { userId: 'me', role: 'member', joinedAt: '2026-02-01T00:00:00Z', displayName: 'Me', avatarUrl: null },
      { userId: 'other', role: 'member', joinedAt: '2026-03-01T00:00:00Z', displayName: null, avatarUrl: null },
    ])
    const r = await createReportsService(d).load('w1')
    expect(r.members?.map((m) => m.userId)).toEqual(['owner', 'me', 'other'])
    expect(r.members?.some((m) => m.role === 'owner')).toBe(true)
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
  it('keeps a payer of null (anonymized) as null, never undefined, so a saved snapshot can tell it from a snapshot without payers', async () => {
    const r = await createReportsService(deps({ list: async () => [{ id: 't1', type: 'expense', amount_minor: 1, category_id: 'c1', date: '2026-10-02', account_id: 'a1', destination_account_id: null, paid_by_user_id: null }] as never[] })).load('w1')
    expect(r.transactions[0]?.paid_by_user_id).toBeNull()
  })
  it('keeps only the id, display name, role and join date of each current member: no email or avatar', async () => {
    const d = deps()
    d.members.listMembers.mockResolvedValue([
      { userId: 'u1', role: 'owner', joinedAt: '2026-01-01T00:00:00Z', displayName: 'Ana', avatarUrl: 'https://x.test/a.png', email: 'ana@example.test' } as unknown as Member,
      { userId: 'u2', role: 'member', joinedAt: '2026-02-01T00:00:00Z', displayName: null, avatarUrl: null },
    ])
    const r = await createReportsService(d).load('w1')
    expect(r.members).toEqual([{ userId: 'u1', displayName: 'Ana', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }, { userId: 'u2', displayName: null, role: 'member', joinedAt: '2026-02-01T00:00:00Z' }])
    expect(JSON.stringify(r)).not.toMatch(/ana@example|a.png|avatar|email/)
    expect(d.members.listMembers).toHaveBeenCalledWith('w1')
  })
  it('a failing member list fails the whole load (the saved snapshot, with its members, is used instead)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = deps()
    d.members.listMembers.mockRejectedValue(new Error('rpc down'))
    await expect(createReportsService(d).load('w1')).rejects.toThrow(ReportsError)
    spy.mockRestore()
  })
  it('keeps each wallet split as id, method and its shares (participant, amount, percentage) only: no payer or creator', async () => {
    const d = { ...deps(), splits: { expenses: vi.fn(async () => [{ id: 't1', method: 'percentage', payer: 'u1', created_by: 'u9', shares: [{ user_id: 'u1', amount_minor: 600, percentage_bp: 6000 }, { user_id: null, amount_minor: 400, percentage_bp: 4000 }] }] as never[]) } }
    const r = await createReportsService(d).load('w1')
    expect(r.splits).toEqual([{ id: 't1', method: 'percentage', shares: [{ user_id: 'u1', amount_minor: 600, percentage_bp: 6000 }, { user_id: null, amount_minor: 400, percentage_bp: 4000 }] }])
    expect(JSON.stringify(r.splits)).not.toMatch(/payer|created_by|u9/)
    expect(d.splits.expenses).toHaveBeenCalledWith('w1')
    const none = await createReportsService({ ...deps(), splits: { expenses: async () => [] } }).load('w1')
    expect(none.splits).toEqual([]) // an empty list is a real value (no splits), not "unknown"
  })
  it('a failing split read fails the whole load (the saved snapshot, with its splits, is used instead)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(createReportsService({ ...deps(), splits: { expenses: async () => { throw new Error('rls') } } }).load('w1')).rejects.toThrow(ReportsError)
    spy.mockRestore()
  })
  it('keeps each settlement as payer, receiver, amount and date only: no id, note or recorder', async () => {
    const full = { id: 's1', payer_user_id: 'u1', receiver_user_id: null, amount_minor: 1500, date: '2026-11-02', note: 'private note', created_by: 'u9', created_at: '2026-11-02T10:00:00Z' }
    const d = { ...deps(), settlements: { settlements: vi.fn(async () => [full]) } }
    const r = await createReportsService(d).load('w1')
    expect(r.settlements).toEqual([{ payer_user_id: 'u1', receiver_user_id: null, amount_minor: 1500, date: '2026-11-02' }])
    expect(JSON.stringify(r.settlements)).not.toMatch(/private note|u9|s1|created/)
    expect(d.settlements.settlements).toHaveBeenCalledWith('w1')
    const none = await createReportsService({ ...deps(), settlements: { settlements: async () => [] } }).load('w1')
    expect(none.settlements).toEqual([]) // an empty list is a real value (no settlements), not "unknown"
    expect(Object.keys(await createReportsService(deps()).load('w1'))).not.toContain('settlements') // not asked for: no key
  })
  it('a failing settlements read fails the whole load (the saved snapshot, with its settlements, is used instead)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(createReportsService({ ...deps(), settlements: { settlements: async () => { throw new Error('rls') } } }).load('w1')).rejects.toThrow(ReportsError)
    spy.mockRestore()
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
  it('a snapshot with settlements is used offline as saved, and one saved before settlements was kept loads without them', async () => {
    const { cache } = await freshStores()
    const saved = { ...data, splits: [], settlements: [{ payer_user_id: 'u1', receiver_user_id: 'u2', amount_minor: 100, date: '2026-11-02' }] }
    await cache.put(reportsKey('u1', 'w1'), saved)
    const s = spy()
    expect(await loadReports(cache, failing(), 'u1', 'w1', [])).toMatchObject({ data: saved, stale: true })
    await cache.put(reportsKey('u1', 'w1'), { ...data, splits: [] }) // saved before this change: no settlements key
    const old = await loadReports(cache, failing(), 'u1', 'w1', [])
    expect(old.stale).toBe(true)
    expect(old.data.settlements).toBeUndefined()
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
