import { beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyFailure } from '../offline/sync/errors'
import { BudgetConflictError, BudgetError, createBudgetService } from './budgetService'
import { loadCarry } from './carry'

type Call = [string, ...unknown[]]

/** A chainable stand-in for the supabase-js query builder: records every call and resolves with `result`. */
function fakeClient(result: (calls: Call[]) => { data: unknown; error: unknown }) {
  const calls: Call[] = []
  const builder: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'gte', 'lt', 'order', 'range', 'returns', 'insert', 'update']) {
    builder[m] = (...a: unknown[]) => {
      calls.push([m, ...a])
      return builder
    }
  }
  builder.then = (res: (v: unknown) => unknown) => Promise.resolve(result(calls)).then(res)
  return { client: { from: (t: string) => { calls.push(['from', t]); return builder } } as never, calls }
}

describe('budget service rollover', () => {
  it('spendingRange reads expenses only, five columns, with the date bounds', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createBudgetService(client).spendingRange('w', '2026-07-01', '2026-10-01')
    expect(calls).toContainEqual(['select', 'id, type, amount_minor, category_id, date'])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w'])
    expect(calls).toContainEqual(['eq', 'type', 'expense'])
    expect(calls).toContainEqual(['gte', 'date', '2026-07-01'])
    expect(calls).toContainEqual(['lt', 'date', '2026-10-01'])
  })
  it('spendingRange pages past the 1000-row cap so spending is never cut off', async () => {
    let page = 0
    const { client } = fakeClient(() => ({ data: Array.from({ length: page++ === 0 ? 1000 : 3 }, (_, i) => ({ id: `r${page}-${i}` })), error: null }))
    expect(await createBudgetService(client).spendingRange('w', '2026-07-01', '2026-10-01')).toHaveLength(1003)
  })
  it('budgets are read with the rollover column; a row without it reads off', async () => {
    const row = { id: 'b', wallet_id: 'w', category_id: 'c', month: '2026-10-01', amount_minor: 5 }
    const { client, calls } = fakeClient(() => ({ data: [row, { ...row, id: 'b2', rollover: true }], error: null }))
    const list = await createBudgetService(client).listAll('w')
    expect(calls.find((c) => c[0] === 'select')?.[1]).toMatch(/rollover/)
    expect(list.map((b) => b.rollover)).toEqual([false, true])
  })
  it('budgets read with a version; a row without one has none', async () => {
    const row = { id: 'b', wallet_id: 'w', category_id: 'c', month: '2026-10-01', amount_minor: 5 }
    const { client, calls } = fakeClient(() => ({ data: [row, { ...row, id: 'b2', version: 3 }], error: null }))
    const list = await createBudgetService(client).listAll('w')
    expect(calls.find((c) => c[0] === 'select')?.[1]).toMatch(/version/)
    expect(list.map((b) => b.version)).toEqual([undefined, 3])
  })
})

/** A stand-in for the one RPC the write path uses. */
function rpcClient(result: { data?: unknown; error?: { code?: string; message: string } | null; status?: number }) {
  const rpc = vi.fn(async () => ({ data: null, error: null, status: 200, ...result }))
  return { client: { rpc } as never, rpc }
}

describe('budget service writes (apply_budget_mutation)', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
  const v = { amount_minor: 7, rollover: true }
  it('create sends the callers ids and the whitelisted payload, rollover off by default', async () => {
    const { client, rpc } = rpcClient({ data: { status: 'APPLIED', version: 1 } })
    await createBudgetService(client).create('w', { category_id: 'c', month: '2026-10-01', amount_minor: 5 }, 'bid', 'mid')
    expect(rpc).toHaveBeenCalledWith('apply_budget_mutation', { p_mutation_id: 'mid', p_op: 'CREATE', p_budget_id: 'bid', p_wallet_id: 'w', p_expected_version: null, p_payload: { category_id: 'c', month: '2026-10-01', amount_minor: 5, rollover: false } })
  })
  it('update and remove send the expected version', async () => {
    const { client, rpc } = rpcClient({ data: { status: 'APPLIED', version: 3 } })
    await createBudgetService(client).update('w', 'b', 2, v, 'm1')
    await createBudgetService(client).remove('w', 'b', 3, 'm2')
    expect(rpc).toHaveBeenNthCalledWith(1, 'apply_budget_mutation', expect.objectContaining({ p_op: 'UPDATE', p_expected_version: 2, p_payload: v, p_mutation_id: 'm1' }))
    expect(rpc).toHaveBeenNthCalledWith(2, 'apply_budget_mutation', expect.objectContaining({ p_op: 'DELETE', p_expected_version: 3, p_payload: null }))
  })
  it('maps outcomes to safe messages', async () => {
    const svc = (data: unknown) => createBudgetService(rpcClient({ data }).client)
    await expect(svc({ status: 'CONFLICT', reason: 'duplicate', id: 'x' }).create('w', { category_id: 'c', month: 'm', amount_minor: 1 })).rejects.toThrow('A budget for that category and month already exists.')
    await expect(svc({ status: 'FORBIDDEN' }).create('w', { category_id: 'c', month: 'm', amount_minor: 1 })).rejects.toThrow('Only the wallet owner can change budgets.')
    await expect(svc({ status: 'FORBIDDEN' }).update('w', 'b', 1, v)).rejects.toThrow('Only the wallet owner can change budgets.')
    await expect(svc({ status: 'CONFLICT', reason: 'version_mismatch', version: 2 }).update('w', 'b', 1, v)).rejects.toBeInstanceOf(BudgetConflictError)
    await expect(svc({ status: 'CONFLICT', reason: 'not_found' }).update('w', 'b', 1, v)).rejects.toThrow('Someone changed this budget first. Your change was not saved; the latest version is shown.')
    await expect(svc({ status: 'CONFLICT', reason: 'version_mismatch' }).remove('w', 'b', 1)).rejects.toThrow('Someone changed this budget, so it was not deleted. The latest version is shown.')
  })
  it('a replay and an already-deleted budget are success', async () => {
    await createBudgetService(rpcClient({ data: { status: 'ALREADY_APPLIED', version: 1 } }).client).update('w', 'b', 1, v)
    await createBudgetService(rpcClient({ data: { status: 'ALREADY_GONE' } }).client).remove('w', 'b', 1)
  })
  it('mutate throws the raw failure, and the service keeps it as the cause so a network failure can be told apart', async () => {
    const { client } = rpcClient({ error: { message: 'TypeError: Failed to fetch' }, status: 0 })
    await expect(createBudgetService(client).mutate({ mutationId: 'm', op: 'DELETE', id: 'b', walletId: 'w', expectedVersion: 1, payload: null })).rejects.toMatchObject({ message: 'TypeError: Failed to fetch', status: 0 })
    const e = await createBudgetService(client).remove('w', 'b', 1).catch((x) => x)
    expect(e).toBeInstanceOf(BudgetError)
    expect(classifyFailure(e.cause)).toBe('network')
    const denied = await createBudgetService(rpcClient({ error: { code: '23514', message: 'check' }, status: 400 }).client).create('w', { category_id: 'c', month: 'm', amount_minor: 0 }).catch((x) => x)
    expect(classifyFailure(denied.cause)).toBe('permanent')
  })
})

describe('loadCarry', () => {
  const bud = (month: string, rollover = true) => ({ id: month, walletId: 'w', categoryId: 'food', month, amountMinor: 1, rollover })
  it('reads the chain months only, from the earliest chain month up to the target month', async () => {
    const spendingRange = vi.fn(async () => [])
    const c = await loadCarry({ listAll: async () => [bud('2026-08-01'), bud('2026-09-01'), bud('2026-10-01')], spendingRange }, 'w', '2026-10-01')
    expect(spendingRange).toHaveBeenCalledWith('w', '2026-08-01', '2026-10-01')
    expect(c.budgets).toHaveLength(3)
  })
  it('makes no range read when nothing carries into the month', async () => {
    const spendingRange = vi.fn(async () => [])
    const c = await loadCarry({ listAll: async () => [bud('2026-09-01', false), bud('2026-10-01')], spendingRange }, 'w', '2026-10-01')
    expect(spendingRange).not.toHaveBeenCalled()
    expect(c.spend).toEqual([])
  })
  it('lets a failed read through, so the caller never treats the carry as zero', async () => {
    await expect(loadCarry({ listAll: async () => [bud('2026-09-01'), bud('2026-10-01')], spendingRange: async () => { throw new Error('offline') } }, 'w', '2026-10-01')).rejects.toThrow('offline')
  })
})
