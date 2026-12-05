// Reserved funds (spec 12.3), offline layer: a queued linked expense lowers Reserved at once, the link rides on the outbox
// CREATE and is never sent by an edit, a replay after the fund was deleted still records the expense, a server refusal of a
// type / account change becomes BLOCKED with the fund message, and the snapshot goes with sign-out.
import type { SupabaseClient } from '@supabase/supabase-js'
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Account } from '../accounts/account'
import { buildDashboard, attentionAlerts } from '../dashboard/dashboard'
import { buildFunds, fundsKey, withFundLink, type FundEntry, type ReservedFund } from '../reserved/reserved'
import { createTransactionService } from '../transactions/transactionService'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'
import { dashboardKey, projectDashboard } from './localFinance'
import { describeSync } from './syncLabels'
import { classifyFailure, FUND_LINK_LOCKED_MESSAGE, FundLinkLockedError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { expense, freshStores, queued } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const fundRow: ReservedFund = { id: 'f1', wallet_id: 'w1', account_id: 'acc1', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'A', created_at: '2026-11-01T00:00:00Z' }
const entryRow: FundEntry = { id: 'e1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 100000, entry_date: '2026-11-02', note: null, created_by: 'A', created_at: '2026-11-02T00:00:00Z' }
const baseline = { funds: [fundRow], entries: [entryRow], linked: [] as TransactionRow[] }
const spend = (amount = 30000) => withFundLink(expense({ amount_minor: amount }), 'f1')
const serverRow = (id: string, o: Partial<TransactionRow> = {}): TransactionRow => ({
  id, type: 'expense', account_id: 'acc1', destination_account_id: null, category_id: 'cat1', amount_minor: 30000, date: '2026-10-10', note: null, created_by: 'A', paid_by_user_id: 'A', version: 3, reserved_fund_id: 'f1', ...o,
})

/** Minimal Supabase stand-in for insert and the mutation RPC. `funds`: the fund ids that still exist (the insert trigger drops the link of a missing one). */
function server(opts: { funds?: string[]; rpcError?: { code: string; message: string } } = {}) {
  const rows: Record<string, unknown>[] = []
  const rpcs: Record<string, unknown>[] = []
  const client = {
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        if (rows.some((r) => r.id === row.id)) return { error: { code: '23505', message: 'duplicate key' }, status: 409 }
        const fund = row.reserved_fund_id as string | null | undefined
        rows.push({ ...row, reserved_fund_id: fund && (opts.funds ?? ['f1']).includes(fund) ? fund : null }) // the server's insert trigger
        return { error: null, status: 201 }
      },
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: rows.some((r) => r.id === id) ? { id, created_by: 'A' } : null, error: null, status: 200 }) }) }),
    }),
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args)
      return opts.rpcError ? { data: null, error: opts.rpcError, status: 400 } : { data: { status: 'APPLIED', version: 4 }, error: null, status: 200 }
    },
  } as unknown as SupabaseClient
  return { rows, rpcs, svc: createTransactionService(client) }
}

describe('a queued linked expense', () => {
  it('lowers Reserved at once, and stops counting when it syncs into the baseline', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', spend(30000)))
    const items = await s.outbox.list('A')
    expect(buildFunds(baseline, items, 'w1').funds[0]).toMatchObject({ reserved: 70000, spent: 30000 })
    // synced: the server row is in the baseline and the item is gone
    expect(buildFunds({ ...baseline, linked: [serverRow('t1')] }, [], 'w1').funds[0]!.reserved).toBe(70000)
  })
  it('works offline: the item is in the outbox with the link, and replay sends it once', async () => {
    const s = await freshStores()
    const { rows, svc } = server()
    await s.outbox.enqueue(queued('t1', 'A', spend()))
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { reserved_fund_id: 'f1', type: 'expense' } })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 't1', reserved_fund_id: 'f1' })
    expect(await s.outbox.list('A')).toEqual([])
    await svc.send('t1', 'A', spend()) // a replay of the same id is idempotent
    expect(rows).toHaveLength(1)
  })
  it('an item queued before the feature (no link field) still syncs unchanged', async () => {
    const s = await freshStores()
    const { rows, svc } = server()
    await s.outbox.enqueue(queued('old', 'A', expense()))
    expect((await s.outbox.list('A'))[0]!.payload).not.toHaveProperty('reserved_fund_id')
    await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(rows[0]).toMatchObject({ id: 'old', reserved_fund_id: null })
  })
  it('replayed after the fund was deleted meanwhile, it is still recorded, without the link', async () => {
    const s = await freshStores()
    const { rows, svc } = server({ funds: [] })
    await s.outbox.enqueue(queued('t1', 'A', spend()))
    expect(await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(rows[0]).toMatchObject({ id: 't1', reserved_fund_id: null })
    expect(await s.outbox.list('A')).toEqual([])
  })
  it('editing it before it is sent keeps the link; an edit of a synced row never sends one', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', spend(30000)))
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 0, payload: expense({ amount_minor: 45000 }), base: serverRow('t1') })
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { amount_minor: 45000, reserved_fund_id: 'f1' } })
    const { rpcs, svc } = server()
    await s.outbox.edit({ id: 't2', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: { ...expense({ amount_minor: 1000 }), reserved_fund_id: 'f1' }, base: serverRow('t2'), mutation_id: 'm1' })
    const [, item2] = await s.outbox.list('A')
    expect(item2!.payload).not.toHaveProperty('reserved_fund_id')
    await sendItem(svc, item2!)
    expect(JSON.stringify(rpcs[0])).not.toContain('reserved_fund_id')
  })
  it('a queued edit of a synced linked expense moves Reserved by the new amount; a queued delete gives it back', async () => {
    const s = await freshStores()
    const t = serverRow('t1', { amount_minor: 30000 })
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: expense({ amount_minor: 50000 }), base: t })
    expect(buildFunds({ ...baseline, linked: [t] }, await s.outbox.list('A'), 'w1').funds[0]!.reserved).toBe(50000)
    const s2 = await freshStores()
    await s2.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, base: t })
    expect(buildFunds({ ...baseline, linked: [t] }, await s2.outbox.list('A'), 'w1').funds[0]!.reserved).toBe(100000)
  })
})

describe('an edit the server refuses because the expense was spent from a fund', () => {
  const change = (o: Partial<NewTransaction>) => expense({ amount_minor: 30000, ...o })
  it('becomes BLOCKED with the fund message, is never retried, and the server version stands', async () => {
    expect(classifyFailure(new FundLinkLockedError())).toBe('permanent')
    const s = await freshStores()
    const { svc, rpcs } = server({ rpcError: { code: 'MW009', message: 'this expense was spent from a reserved fund: its account and type cannot change' } })
    const t = serverRow('t1')
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: change({ account_id: 'acc2' }), base: t, mutation_id: 'm1' })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    const [item] = await s.outbox.list('A')
    expect(item).toMatchObject({ status: 'BLOCKED', last_error: FUND_LINK_LOCKED_MESSAGE, op: 'UPDATE' })
    expect(describeSync('BLOCKED', true, item!.last_error).text).toContain(FUND_LINK_LOCKED_MESSAGE)
    await run()
    expect(rpcs).toHaveLength(1) // never retried
    // a BLOCKED edit changes nothing: Reserved still follows the server row
    expect(buildFunds({ ...baseline, linked: [t] }, await s.outbox.list('A'), 'w1').funds[0]!.reserved).toBe(70000)
  })
  it('online, the service reports it with the same message', async () => {
    const { svc } = server({ rpcError: { code: 'MW009', message: 'x' } })
    await expect(svc.update('t1', 3, change({ type: 'income' }))).rejects.toThrow(FUND_LINK_LOCKED_MESSAGE)
  })
})

describe('the Dashboard figures', () => {
  const accounts = [{ id: 'acc1', name: 'BPI', type: 'bank', currentBalanceMinor: 500000 }, { id: 'acc2', name: 'Card', type: 'credit_card', currentBalanceMinor: -20000 }] as unknown as Account[]
  const inputs = { month: '2026-11-01', accounts, budgets: [], spend: [], categories: [], confirmed: [] as string[] }
  const wallet = 'w1'

  it('a snapshot saved before funds existed shows no Reserved figure, never ₱0', () => {
    expect(projectDashboard(inputs, [], wallet, '2026-11-10').reserved).toBeNull()
  })
  it('a wallet without funds shows nothing either', () => {
    expect(projectDashboard({ ...inputs, funds: { funds: [], entries: [], linked: [] } }, [], wallet, '2026-11-10').reserved).toBeNull()
  })
  it('shows Reserved and Available to spend (Total Balance - Reserved); a queued linked expense lowers Reserved but also the balance', async () => {
    const s = await freshStores()
    const d0 = projectDashboard({ ...inputs, funds: baseline }, [], wallet, '2026-11-10')
    expect(d0.reserved).toMatchObject({ reserved: 100000, available: 400000, byAccount: { acc1: 100000 }, overReserved: [] })
    await s.outbox.enqueue(queued('t1', 'A', spend(30000)))
    const d1 = projectDashboard({ ...inputs, funds: baseline }, await s.outbox.list('A'), wallet, '2026-11-10')
    expect(d1.totalBalance).toBe(470000)
    expect(d1.reserved).toMatchObject({ reserved: 70000, available: 400000 }) // spending reserved money leaves Available unchanged
  })
  it('lists an over-reserved account in Needs attention', () => {
    const d = projectDashboard({ ...inputs, accounts: [{ ...accounts[0]!, currentBalanceMinor: 60000 }, accounts[1]!], funds: baseline }, [], wallet, '2026-11-10')
    expect(d.reserved).toMatchObject({ available: -40000, overReserved: [{ accountId: 'acc1', name: 'BPI', overBy: 40000 }] })
    expect(attentionAlerts(d, [], wallet)).toContainEqual({ kind: 'over-reserved', items: [{ accountId: 'acc1', name: 'BPI', overBy: 40000 }] })
  })
  it('buildDashboard without fund figures hides the section', () => {
    expect(buildDashboard({ ...inputs, categories: [] }, '2026-11-10').reserved).toBeNull()
  })
})

describe('sign-out', () => {
  it('removes the funds and dashboard snapshots of that user only', async () => {
    const s = await freshStores()
    await s.cache.put(fundsKey('A', 'w1'), baseline)
    await s.cache.put(dashboardKey('A', 'w1', '2026-11-01'), { funds: baseline })
    await s.cache.put(fundsKey('B', 'w1'), baseline)
    await s.cache.clearUser('A')
    expect(await s.cache.get(fundsKey('A', 'w1'))).toBeNull()
    expect(await s.cache.get(dashboardKey('A', 'w1', '2026-11-01'))).toBeNull()
    expect(await s.cache.get(fundsKey('B', 'w1'))).not.toBeNull()
  })
})
