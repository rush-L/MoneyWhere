import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { freshStores } from '../offline/testing'
import type { Cache } from '../offline/db/cache'
import { loadBaseline } from './notificationData'
import { REMINDERS_CHANGED } from './reminders'
import { useNotifications } from './useNotifications'

// Reminders (spec 16): the hook recomputes on a settings change and from one timer (log reminder time or next midnight).
let cache: Cache
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => ({ cache, items: [], syncedTick: 0, online: true }) }))
vi.mock('./notificationData', () => ({
  loadBaseline: vi.fn(async () => ({ userId: 'u1', today: '2026-12-09', walletsLoaded: true, wallets: [], wishlist: null, reminders: { log: { enabled: true, time: '20:00' }, leadDays: 3 }, time: '19:00', loggedOn: null })),
}))
vi.mock('./deviceAlertService', () => ({ deliverAlert: vi.fn(async () => null) }))

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})
beforeEach(async () => {
  cache = (await freshStores()).cache
  vi.mocked(loadBaseline).mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useNotifications and reminders', () => {
  it('a settings change on Profile reloads at once, passing whether the device is online', async () => {
    renderHook(() => useNotifications('u1'))
    await waitFor(() => expect(loadBaseline).toHaveBeenCalledTimes(1))
    expect(vi.mocked(loadBaseline).mock.calls[0]![5]).toBe(true)
    act(() => { window.dispatchEvent(new Event(REMINDERS_CHANGED)) })
    await waitFor(() => expect(loadBaseline).toHaveBeenCalledTimes(2))
  })
  it('the timer reloads at the log reminder time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 9, 19, 0) })
    renderHook(() => useNotifications('u1'))
    await waitFor(() => expect(loadBaseline).toHaveBeenCalledTimes(1))
    await act(async () => { await vi.advanceTimersByTimeAsync(59 * 60 * 1000) })
    expect(loadBaseline).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(60 * 1000 + 10) })
    await waitFor(() => expect(loadBaseline).toHaveBeenCalledTimes(2))
  })
})
