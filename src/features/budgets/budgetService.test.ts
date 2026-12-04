import { describe, expect, it, vi } from 'vitest'
import { createBudgetService } from './budgetService'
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
  it('create sends the rollover setting, off by default', async () => {
    const { client, calls } = fakeClient(() => ({ data: null, error: null }))
    await createBudgetService(client).create('w', { category_id: 'c', month: '2026-10-01', amount_minor: 5 })
    await createBudgetService(client).create('w', { category_id: 'c', month: '2026-10-01', amount_minor: 5, rollover: true })
    const inserts = calls.filter((c) => c[0] === 'insert').map((c) => c[1] as { rollover: boolean })
    expect(inserts.map((i) => i.rollover)).toEqual([false, true])
  })
  it('update saves amount and rollover; no row updated means no permission', async () => {
    const ok = fakeClient(() => ({ data: [{ id: 'b' }], error: null }))
    await createBudgetService(ok.client).update('b', { amount_minor: 7, rollover: true })
    expect(ok.calls).toContainEqual(['update', { amount_minor: 7, rollover: true }])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const denied = fakeClient(() => ({ data: [], error: null }))
    await expect(createBudgetService(denied.client).update('b', { amount_minor: 7, rollover: true })).rejects.toThrow(/Only the wallet owner/)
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
