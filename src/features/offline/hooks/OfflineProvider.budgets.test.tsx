import 'fake-indexeddb/auto'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Budget } from '../../budgets/budget'
import { BudgetConflictError } from '../../budgets/budgetService'
import { OfflineProvider, useOffline } from './OfflineProvider'

const rpc = vi.fn()
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }))

type Ctx = ReturnType<typeof useOffline>
const box: { ctx: Ctx } = { ctx: undefined as never }
const Probe = () => {
  const v = useOffline()
  useEffect(() => {
    box.ctx = v
  })
  return null
}
const setOnline = (v: boolean) => Object.defineProperty(navigator, 'onLine', { value: v, configurable: true })
const applied = { data: { status: 'APPLIED', version: 1 }, error: null, status: 200 }
const down = { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 }
const value = { category_id: 'food', month: '2026-10-01', amount_minor: 800000, rollover: false }
const budget = (o: Partial<Budget> = {}): Budget => ({ id: 'b1', walletId: 'w1', categoryId: 'food', month: '2026-10-01', amountMinor: 800000, rollover: false, version: 2, ...o })

async function mount(user = 'A') {
  const r = render(<OfflineProvider userId={user}><Probe /></OfflineProvider>)
  await waitFor(() => expect(box.ctx?.cache).toBeTruthy())
  return r
}
const calls = () => rpc.mock.calls.map((c) => c[1] as Record<string, unknown>)

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  rpc.mockReset()
  box.ctx = undefined as never // a stale context from the previous test must not satisfy mount()
  setOnline(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  setOnline(true)
})

describe('OfflineProvider budgets', () => {
  it('online with an empty queue goes straight to the RPC', async () => {
    rpc.mockResolvedValue(applied)
    await mount()
    expect(await act(() => box.ctx.saveBudget('w1', value))).toBe('synced')
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).toMatchObject({ p_op: 'CREATE', p_wallet_id: 'w1', p_expected_version: null, p_payload: { ...value } })
    expect(box.ctx.budgetItems).toEqual([])
  })
  it('online edit and delete send the version the user saw', async () => {
    rpc.mockResolvedValue(applied)
    await mount()
    expect(await act(() => box.ctx.editBudget('w1', budget(), { amount_minor: 5, rollover: true }))).toBe('synced')
    expect(await act(() => box.ctx.deleteBudget('w1', budget()))).toBe('synced')
    expect(calls().map((c) => [c.p_op, c.p_expected_version])).toEqual([['UPDATE', 2], ['DELETE', 2]])
  })
  it('a network failure queues the SAME ids, and the replay reuses them', async () => {
    rpc.mockResolvedValue(down)
    await mount()
    expect(await act(() => box.ctx.saveBudget('w1', value))).toBe('queued')
    await waitFor(() => expect(box.ctx.budgetItems).toHaveLength(1))
    await waitFor(() => expect(calls().length).toBeGreaterThanOrEqual(2)) // the sync run tried again
    const [first, replay] = calls()
    expect(replay!.p_budget_id).toBe(first!.p_budget_id)
    expect(replay!.p_mutation_id).toBe(first!.p_mutation_id)
    expect(box.ctx.budgetItems[0]).toMatchObject({ id: first!.p_budget_id, mutation_id: first!.p_mutation_id, op: 'CREATE' })
    rpc.mockResolvedValue({ data: { status: 'ALREADY_APPLIED', version: 1 }, error: null, status: 200 }) // the lost response committed
    await act(async () => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(box.ctx.budgetItems).toEqual([]))
  })
  it('offline queues without calling the server; folds into an open item; a delete of an unsent CREATE vanishes', async () => {
    setOnline(false)
    await mount()
    expect(await act(() => box.ctx.saveBudget('w1', value))).toBe('queued')
    await waitFor(() => expect(box.ctx.budgetItems).toHaveLength(1))
    const created = box.ctx.budgetItems[0]!
    const shown = budget({ id: created.id, version: undefined })
    expect(await act(() => box.ctx.editBudget('w1', shown, { amount_minor: 1234, rollover: true }))).toBe('queued')
    await waitFor(() => expect(box.ctx.budgetItems[0]!.payload).toMatchObject({ amount_minor: 1234, rollover: true, category_id: 'food' }))
    expect(box.ctx.budgetItems).toHaveLength(1)
    expect(await act(() => box.ctx.hasPendingChanges())).toBe(true)
    expect(await act(() => box.ctx.deleteBudget('w1', shown))).toBe('queued')
    await waitFor(() => expect(box.ctx.budgetItems).toEqual([]))
    expect(await act(() => box.ctx.hasPendingChanges())).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('offline edit and delete of a budget saved before versions are refused', async () => {
    setOnline(false)
    await mount()
    const old = budget({ version: undefined })
    await expect(act(() => box.ctx.editBudget('w1', old, { amount_minor: 1, rollover: false }))).rejects.toThrow('This budget was saved before offline changes were supported. Connect to the internet to change it.')
    await expect(act(() => box.ctx.deleteBudget('w1', old))).rejects.toThrow(/saved before offline changes/)
    expect(box.ctx.budgetItems).toEqual([])
  })
  it('an offline edit becomes an UPDATE at the seen version; a second delete turns it into a DELETE', async () => {
    setOnline(false)
    await mount()
    await act(() => box.ctx.editBudget('w1', budget(), { amount_minor: 9, rollover: true }))
    await waitFor(() => expect(box.ctx.budgetItems[0]).toMatchObject({ op: 'UPDATE', expected_version: 2 }))
    await act(() => box.ctx.deleteBudget('w1', budget()))
    await waitFor(() => expect(box.ctx.budgetItems[0]).toMatchObject({ op: 'DELETE', expected_version: 2 }))
    expect(box.ctx.items).toEqual([]) // never mixed into the transaction items
  })
  it('a conflict online is thrown with the safe message and nothing is queued', async () => {
    rpc.mockResolvedValue({ data: { status: 'CONFLICT', reason: 'version_mismatch', version: 5 }, error: null, status: 200 })
    await mount()
    await expect(act(() => box.ctx.editBudget('w1', budget(), { amount_minor: 1, rollover: false }))).rejects.toBeInstanceOf(BudgetConflictError)
    expect(box.ctx.budgetItems).toEqual([])
  })
  it('a real refusal online is thrown, not queued', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '23514', message: 'check' }, status: 400 })
    await mount()
    await expect(act(() => box.ctx.saveBudget('w1', value))).rejects.toThrow('Could not create the budget. Please try again.')
    expect(box.ctx.budgetItems).toEqual([])
  })
  it('items queued by another user are not shown to this one and do not block account deletion for them', async () => {
    setOnline(false)
    const a = await mount('A')
    await act(() => box.ctx.saveBudget('w1', value))
    await waitFor(() => expect(box.ctx.budgetItems).toHaveLength(1))
    a.unmount()
    box.ctx = undefined as never
    await mount('B')
    expect(box.ctx.budgetItems).toEqual([])
    expect(await act(() => box.ctx.hasPendingChanges())).toBe(false)
  })
  it('items persist across a remount and sync for the right user; discard drops a blocked one', async () => {
    setOnline(false)
    const a = await mount('A')
    await act(() => box.ctx.saveBudget('w1', value))
    await waitFor(() => expect(box.ctx.budgetItems).toHaveLength(1))
    a.unmount()
    box.ctx = undefined as never
    setOnline(true)
    rpc.mockResolvedValue({ data: null, error: { code: '23503', message: 'fk' }, status: 409 })
    await mount('A')
    await waitFor(() => expect(box.ctx.budgetItems[0]).toMatchObject({ status: 'BLOCKED', last_error: 'This category no longer exists.' }))
    await act(() => box.ctx.discardItem(box.ctx.budgetItems[0]!.id))
    await waitFor(() => expect(box.ctx.budgetItems).toEqual([]))
  })
})
