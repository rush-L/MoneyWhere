// setEventChoice in the provider (spec 12.2, 14): direct after a synced save, queued after a queued one or on a network failure.
import 'fake-indexeddb/auto'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHOICE_CONFLICT, EventError } from '../../events/eventService'
import type { EventChoiceBase, EventChoicePayload } from '../outbox/eventChoiceOutbox'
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
const ok = (r: string) => ({ data: r, error: null, status: 200 })
const down = { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 }
const add: EventChoicePayload = { choice: 'add', event_id: 'xmas', date_event_id: 'trip' }
const base: EventChoiceBase = { added_to: null, excluded_from: [] }
const choiceCalls = () => rpc.mock.calls.filter((c) => c[0] === 'set_event_choice').map((c) => c[1] as Record<string, unknown>)

async function mount(user = 'A') {
  const r = render(<OfflineProvider userId={user}><Probe /></OfflineProvider>)
  await waitFor(() => expect(box.ctx?.cache).toBeTruthy())
  return r
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  rpc.mockReset()
  box.ctx = undefined as never
  setOnline(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  setOnline(true)
})

describe('OfflineProvider setEventChoice', () => {
  it('after a synced save, online: one direct call with the base, nothing queued', async () => {
    rpc.mockResolvedValue(ok('APPLIED'))
    await mount()
    expect(await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'synced'))).toBe('synced')
    expect(choiceCalls()).toEqual([{ p_wallet_id: 'w1', p_transaction_id: 't1', p_choice: 'add', p_event_id: 'xmas', p_date_event_id: 'trip', p_base_added_to: null, p_base_excluded: false }])
    expect(box.ctx.eventChoiceItems).toEqual([])
  })
  it('a conflict throws the conflict text and queues nothing', async () => {
    rpc.mockResolvedValue(ok('CONFLICT'))
    await mount()
    const e = await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'synced').catch((x: unknown) => x))
    expect(e).toBeInstanceOf(EventError)
    expect((e as Error).message).toBe(CHOICE_CONFLICT)
    expect(box.ctx.eventChoiceItems).toEqual([])
  })
  it('after a queued save the choice is queued without calling the server (offline)', async () => {
    setOnline(false)
    await mount()
    expect(await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'queued'))).toBe('queued')
    await waitFor(() => expect(box.ctx.eventChoiceItems).toHaveLength(1))
    expect(choiceCalls()).toEqual([])
    expect(box.ctx.eventChoiceItems[0]).toMatchObject({ transaction_id: 't1', wallet_id: 'w1', user_id: 'A', payload: add, status: 'PENDING' })
  })
  it('a network failure on the direct call queues it, and the sync run sends it again', async () => {
    rpc.mockResolvedValueOnce(down).mockResolvedValue(ok('UNCHANGED'))
    await mount()
    expect(await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'synced'))).toBe('queued')
    await waitFor(() => expect(choiceCalls().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(box.ctx.eventChoiceItems).toEqual([]))
    const [first, replay] = choiceCalls()
    expect(replay).toEqual(first)
  })
  it('a refusal (not allowed) is thrown with the plain message', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'not allowed' }, status: 403 })
    await mount()
    const e = await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'synced').catch((x: unknown) => x))
    expect((e as Error).message).toBe('Only the wallet owner, or a member the owner allowed, can adjust event expenses.')
  })
  it('a second choice for the same expense folds into the waiting one; going back to the start drops it', async () => {
    setOnline(false)
    await mount()
    await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'queued'))
    await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: { ...add, event_id: 'trip' }, base }, 'synced'))
    await waitFor(() => expect(box.ctx.eventChoiceItems.map((i) => i.payload.event_id)).toEqual(['trip']))
    expect(await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: { choice: 'date', event_id: null, date_event_id: 'trip' }, base }, 'queued'))).toBe('unchanged')
    await waitFor(() => expect(box.ctx.eventChoiceItems).toEqual([]))
  })
  it('deleting the expense on the device drops its waiting choice', async () => {
    setOnline(false)
    await mount()
    await act(() => box.ctx.setEventChoice('w1', { transactionId: 't1', payload: add, base }, 'queued'))
    const row = { id: 't1', created_by: 'A', version: 1, type: 'expense', account_id: 'a', destination_account_id: null, category_id: 'food', amount_minor: 100, date: '2026-12-01', note: null } as unknown as Parameters<Ctx['deleteTransaction']>[1]
    expect(await act(() => box.ctx.deleteTransaction('w1', row))).toBe('queued')
    await waitFor(() => expect(box.ctx.eventChoiceItems).toEqual([]))
    expect(box.ctx.items.map((i) => i.op)).toEqual(['DELETE'])
  })
})
