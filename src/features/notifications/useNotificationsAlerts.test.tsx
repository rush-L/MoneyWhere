import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { freshStores } from '../offline/testing'
import type { Cache } from '../offline/db/cache'
import { deliverAlert } from './deviceAlertService'
import { loadReadState } from './notificationService'
import type { Notice } from './notifications'
import { useNotifications } from './useNotifications'

// The centre's computation is stubbed to a controllable list; this file tests only how the hook feeds device alerts.
let cache: Cache
let tick = 0
let listed: Notice[] = []
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => ({ cache, items: [], syncedTick: tick, online: false }) }))
vi.mock('./notificationData', () => ({ loadBaseline: vi.fn(async () => ({ userId: 'u1', today: '2026-12-09', walletsLoaded: true, wallets: [], wishlist: null })) }))
vi.mock('./notifications', async (orig) => {
  const m = await orig<typeof import('./notifications')>()
  return { ...m, buildNotifications: () => ({ notices: listed, missing: [], retain: { all: false, scopes: [] } }) }
})
vi.mock('./deviceAlertService', () => ({ deliverAlert: vi.fn(async () => null) }))

const wallet = { id: 'w1', name: 'Family', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as const
const n = (key: string): Notice => ({ key, group: 'bills', scope: 'w1', text: 'Rent is due', wallet, walletName: 'Family', urgent: false, overdue: false, date: null, target: 'dashboard' })
const alerted = () => vi.mocked(deliverAlert).mock.calls.map((c) => c[2].map((x) => x.key))

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})
beforeEach(async () => {
  cache = (await freshStores()).cache
  tick = 0
  listed = []
  vi.mocked(deliverAlert).mockClear()
})
afterEach(cleanup)

describe('useNotifications feeds device alerts', () => {
  it('hands each new unread key to deliverAlert once, records it as alerted, and never again', async () => {
    listed = [n('w1:a')]
    const { rerender } = renderHook(() => useNotifications('u1'))
    await waitFor(() => expect(alerted()).toEqual([['w1:a']]))
    await waitFor(async () => expect((await loadReadState(cache, 'u1')).alertedKeys).toEqual(['w1:a']))
    listed = [n('w1:a'), n('w1:b')]
    tick = 1 // a sync or Realtime change recomputes the centre
    rerender()
    await waitFor(() => expect(alerted()).toEqual([['w1:a'], ['w1:b']]))
    tick = 2
    rerender()
    await act(async () => {})
    expect(alerted()).toEqual([['w1:a'], ['w1:b']])
  })

  it('read keys are never handed over, and opening the centre hands over nothing', async () => {
    await cache.put('u1:notifications', { readKeys: ['w1:a'], lastSeen: 'T' })
    listed = [n('w1:a')]
    const { result } = renderHook(() => useNotifications('u1'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(async () => {})
    expect(alerted()).toEqual([])
    listed = [n('w1:a'), n('w1:c')]
    await act(async () => { await result.current.openCentre() })
    expect(alerted()).toEqual([])
    await waitFor(async () => expect((await loadReadState(cache, 'u1')).readKeys).toContain('w1:c'))
  })
})
