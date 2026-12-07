// Split mode (spec 9.6, 14), offline layer: the split rides inside the outbox item and the same server write as the expense, a replay
// never duplicates shares, a departed participant makes the item BLOCKED (never retried, dropped or rewritten), pending splits count in
// balances while BLOCKED and CONFLICT ones do not, and the member-list and balances snapshots behave like the others.
import type { SupabaseClient } from '@supabase/supabase-js'
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import type { SplitData } from '../../domain/finance'
import { balancesCard, projectBalances, type SplitBaseline } from '../split/split'
import { createTransactionService } from '../transactions/transactionService'
import { loadMembersSnapshot } from '../wallets/membersSnapshot'
import type { Member } from '../wallets/membership'
import { membersKey } from './db/cache'
import { dashboardKey } from './localFinance'
import { describeSync } from './syncLabels'
import { classifyFailure, SPLIT_MEMBER_MESSAGE, SPLIT_SHARES_MESSAGE, SPLIT_TYPE_MESSAGE, SplitRefusedError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { expense, freshStores, queued } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const split: SplitData = { method: 'equal', shares: [{ user_id: 'A', amount_minor: 25000 }, { user_id: 'B', amount_minor: 25000 }] }
const splitExpense = (s: SplitData | null = split) => expense({ split: s })

/**
 * A server that applies the split together with the row, like the database: `shares` holds a transaction's shares, the insert fails with the
 * given error code when `refuse` says so (nothing is written then), and a duplicate id is a 23505 that writes nothing.
 */
function server(opts: { refuse?: string; rpcError?: { code: string; message: string } } = {}) {
  const rows = new Map<string, Record<string, unknown>>()
  const shares = new Map<string, number>()
  const rpcs: Record<string, unknown>[] = []
  const client = {
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        if (rows.has(row.id as string)) return { error: { code: '23505', message: 'duplicate key' }, status: 409 }
        if (opts.refuse) return { error: { code: opts.refuse, message: 'refused' }, status: 400 }
        rows.set(row.id as string, row)
        const si = row.split_input as SplitData | undefined
        if (si) shares.set(row.id as string, (shares.get(row.id as string) ?? 0) + si.shares.length)
        return { error: null, status: 201 }
      },
      select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: rows.has(id) ? { id, created_by: 'A' } : null, error: null, status: 200 }) }) }),
    }),
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args)
      return opts.rpcError ? { data: null, error: opts.rpcError, status: 400 } : { data: { status: 'APPLIED', version: 4 }, error: null, status: 200 }
    },
  } as unknown as SupabaseClient
  return { rows, shares, rpcs, svc: createTransactionService(client) }
}
const run = (s: Awaited<ReturnType<typeof freshStores>>, svc: ReturnType<typeof server>['svc']) => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })

describe('the split rides inside the transaction item', () => {
  it('is stored in the outbox payload and sent in the SAME insert as split_input', async () => {
    const s = await freshStores()
    const { rows, shares, svc } = server()
    await s.outbox.enqueue(queued('t1', 'A', splitExpense()))
    expect((await s.outbox.list('A'))[0]!.payload!.split).toEqual(split)
    expect(await run(s, svc)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(rows.get('t1')).toMatchObject({ id: 't1', split_input: split })
    expect(rows.get('t1')).not.toHaveProperty('split') // the database column is split_input
    expect(shares.get('t1')).toBe(2)
    expect(await s.outbox.list('A')).toEqual([])
  })
  it('a not-split expense sends no split_input at all, and an older item without the field still syncs', async () => {
    const s = await freshStores()
    const { rows, svc } = server()
    await s.outbox.enqueue(queued('t1', 'A', expense()))
    await s.outbox.enqueue(queued('t2', 'A', splitExpense(null)))
    await run(s, svc)
    expect(rows.get('t1')).not.toHaveProperty('split_input')
    expect(rows.get('t2')).not.toHaveProperty('split_input')
  })
  it('a replay after a lost response writes the shares once', async () => {
    const s = await freshStores()
    const { shares, svc } = server()
    await svc.send('t1', 'A', splitExpense()) // the first attempt committed; the response was lost
    await s.outbox.enqueue(queued('t1', 'A', splitExpense()))
    expect(await run(s, svc)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(shares.get('t1')).toBe(2)
  })
  it('an edit carries the split through the versioned mutation RPC: set, removed (null) or left alone (absent)', async () => {
    const s = await freshStores()
    const { rpcs, svc } = server()
    const base = { id: 't1', user_id: 'A', wallet_id: 'w1', date: '', created_by: 'A', paid_by_user_id: 'A', version: 3 } as never
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: splitExpense(), base })
    await s.outbox.edit({ id: 't2', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: splitExpense(null), base })
    await s.outbox.edit({ id: 't3', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: expense(), base })
    await run(s, svc)
    const sent = rpcs.map((r) => (r.p_payload as { split?: unknown }))
    expect(sent[0]!.split).toEqual(split)
    expect(sent[1]!.split).toBeNull()
    expect('split' in sent[2]!).toBe(false) // absent: the server keeps the stored split
  })
  it('an edit folded into an unsent create keeps its split unless it says otherwise', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', splitExpense()))
    const base = { id: 't1', version: 1 } as never
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 1, payload: expense({ amount_minor: 99 }), base })
    expect((await s.outbox.list('A'))[0]!.payload).toMatchObject({ amount_minor: 99, split: split })
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 1, payload: expense({ amount_minor: 99, split: null }), base })
    expect((await s.outbox.list('A'))[0]!.payload!.split).toBeNull()
  })
})

describe('a split the server refuses', () => {
  it.each([
    ['MW011', SPLIT_MEMBER_MESSAGE, 'The split includes someone who is no longer a member'],
    ['MW012', SPLIT_SHARES_MESSAGE, "The split's shares do not add up to the amount"],
    ['MW013', SPLIT_TYPE_MESSAGE, 'Only an expense can be split'],
  ])('%s makes the create BLOCKED with the message, never retried and never dropped', async (code, message, text) => {
    expect(message).toBe(text)
    const s = await freshStores()
    const { rows, svc } = server({ refuse: code })
    await s.outbox.enqueue(queued('t1', 'A', splitExpense()))
    await s.outbox.enqueue(queued('t2', 'A', expense())) // an unrelated item
    expect(await run(s, svc)).toMatchObject({ synced: 0, stoppedBy: null }) // the run goes on past a BLOCKED item
    const [first] = await s.outbox.list('A')
    expect(first).toMatchObject({ id: 't1', status: 'BLOCKED', attempt_count: 1 })
    expect(first!.last_error).toContain(message)
    expect(first!.payload!.split).toEqual(split) // not rewritten
    expect(rows.size).toBe(0)
    await run(s, svc) // a later run never retries it
    expect((await s.outbox.list('A')).find((i) => i.id === 't1')).toMatchObject({ status: 'BLOCKED', attempt_count: 1 })
    expect(describeSync('BLOCKED', true, first!.last_error).text).toContain(`${message}.`)
    expect(describeSync('BLOCKED', true, first!.last_error).text).toMatch(/Dismiss it and enter the expense again/)
  })
  it('a departed participant on an EDIT is BLOCKED too, with the same message', async () => {
    const s = await freshStores()
    const { svc } = server({ rpcError: { code: 'MW011', message: 'the split includes someone who is no longer a member' } })
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: splitExpense(), base: { id: 't1', version: 3 } as never })
    await run(s, svc)
    const [i] = await s.outbox.list('A')
    expect(i).toMatchObject({ status: 'BLOCKED', op: 'UPDATE' })
    expect(i!.last_error).toContain(SPLIT_MEMBER_MESSAGE)
    expect(i!.payload!.split).toEqual(split)
  })
  it('the codes are permanent failures; the refusal error is an integrity error with the spec message', () => {
    for (const code of ['MW011', 'MW012', 'MW013']) expect(classifyFailure({ code, message: 'x', status: 400 })).toBe('permanent')
    expect(new SplitRefusedError('x')).toBeInstanceOf(Error)
    expect(classifyFailure(new SplitRefusedError(SPLIT_MEMBER_MESSAGE))).toBe('permanent')
  })
})

describe('pending splits in balances', () => {
  const baseline: SplitBaseline = { expenses: [], settlements: [] }
  it('a queued split counts at once and stops counting when it is BLOCKED or CONFLICT', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', { ...splitExpense(), paid_by_user_id: 'A' }))
    let items = await s.outbox.list('A')
    expect(projectBalances(baseline, [], items, 'w1')).toMatchObject({ pending: true })
    expect(projectBalances(baseline, [], items, 'w1').nets.get('A')).toBe(25000) // A paid, B's share is owed to A
    expect(projectBalances(baseline, [], items, 'w1').nets.get('B')).toBe(-25000)
    await s.outbox.markBlocked('t1', 'x')
    items = await s.outbox.list('A')
    expect(projectBalances(baseline, [], items, 'w1')).toMatchObject({ pending: false })
    expect(projectBalances(baseline, [], items, 'w1').nets.size).toBe(0)
  })
  it('after it syncs into the baseline it is counted once', async () => {
    const synced: SplitBaseline = { expenses: [{ id: 't1', type: 'expense', method: 'equal', payer: 'A', shares: split.shares }], settlements: [] }
    expect(projectBalances(synced, [], [], 'w1').nets.get('A')).toBe(25000)
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', { ...splitExpense(), paid_by_user_id: 'A' }))
    expect(projectBalances(synced, [{ id: 't1' }], await s.outbox.list('A'), 'w1').nets.get('A')).toBe(25000) // the server already has it
  })
})

describe('snapshots', () => {
  const member = (userId: string, name: string): Member => ({ userId, role: 'member', joinedAt: '2026-01-01', displayName: name, avatarUrl: null })
  const list = [member('A', 'Alice'), member('B', 'Bella')]

  it('saves the member list when it loads, and offers it when the server is not reachable', async () => {
    const s = await freshStores()
    expect(await loadMembersSnapshot(s.cache, { listMembers: async () => list }, 'A', 'w1')).toEqual({ members: list, fromSnapshot: false })
    await new Promise((r) => setTimeout(r, 20))
    const offline = await loadMembersSnapshot(s.cache, { listMembers: async () => { throw new Error('offline') } }, 'A', 'w1')
    expect(offline).toEqual({ members: list, fromSnapshot: true })
  })
  it('without a saved list there is nothing to offer: a new expense is Not split only', async () => {
    const s = await freshStores()
    expect(await loadMembersSnapshot(s.cache, { listMembers: async () => { throw new Error('offline') } }, 'A', 'w1')).toBeNull()
    expect(await loadMembersSnapshot(null, { listMembers: async () => { throw new Error('offline') } }, 'A', 'w1')).toBeNull()
  })
  it('is per user and per wallet, and removed on sign-out with the other snapshots', async () => {
    const s = await freshStores()
    await s.cache.put(membersKey('A', 'w1'), list)
    await s.cache.put(membersKey('A', 'w2'), [member('A', 'Alice')])
    await s.cache.put(membersKey('B', 'w1'), list)
    expect(await s.cache.get(membersKey('A', 'w2'))).toHaveLength(1)
    await s.cache.clearUser('A')
    expect(await s.cache.get(membersKey('A', 'w1'))).toBeNull()
    expect(await s.cache.get(membersKey('A', 'w2'))).toBeNull()
    expect(await s.cache.get(membersKey('B', 'w1'))).toEqual(list) // another user's snapshot is untouched
  })
  it('a dashboard snapshot saved before Split mode says "Balances need a connection", never "All settled up"', async () => {
    const old = { month: '2026-11', accounts: [], budgets: [], spend: [], categories: [], confirmed: [] } // no `splits`
    const s = await freshStores()
    await s.cache.put(dashboardKey('A', 'w1', '2026-11'), old)
    const saved = await s.cache.get<{ splits?: SplitBaseline; confirmed: string[] }>(dashboardKey('A', 'w1', '2026-11'))
    expect(balancesCard('split', saved!.splits, [], [], 'w1', 'A')).toEqual({ kind: 'needs-connection' })
  })
  it('a snapshot that has the balances works offline and counts pending items', async () => {
    const s = await freshStores()
    const withSplits = { month: '2026-11', accounts: [], budgets: [], spend: [], categories: [], confirmed: [], splits: { expenses: [{ id: 'e1', type: 'expense', method: 'equal', payer: 'B', shares: split.shares }], settlements: [] } }
    await s.cache.put(dashboardKey('A', 'w1', '2026-11'), withSplits)
    const saved = await s.cache.get<typeof withSplits>(dashboardKey('A', 'w1', '2026-11'))
    expect(balancesCard('split', saved!.splits as SplitBaseline, [], [], 'w1', 'A')).toMatchObject({ position: { state: 'owes', amount: 25000 }, pending: false })
    await s.outbox.enqueue(queued('t2', 'A', { ...splitExpense(), paid_by_user_id: 'A' }))
    expect(balancesCard('split', saved!.splits as SplitBaseline, [], await s.outbox.list('A'), 'w1', 'A')).toMatchObject({ position: { state: 'settled' }, pending: true }) // owes 250, is owed 250
  })
})
