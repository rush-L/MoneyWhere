import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { freshStores } from '../offline/testing'
import type { Cache } from '../offline/db/cache'
import { loadLoggedOn, loadReminderSettings, saveReminderSettings, startOfLocalDay } from './reminderService'
import { DEFAULT_REMINDERS, loggedOnKey, REMINDERS_CHANGED, remindersKey } from './reminders'

let cache: Cache
beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})
beforeEach(async () => {
  cache = (await freshStores()).cache
})

const NOW = new Date(2026, 11, 5, 21, 0)
const TODAY = '2026-12-05'

/** A query builder that records the calls and answers with `rows`. */
function client(rows: { id: string }[] | null, error: unknown = null) {
  const calls: [string, ...unknown[]][] = []
  const q = {
    select: (...a: unknown[]) => (calls.push(['select', ...a]), q),
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), q),
    gte: (...a: unknown[]) => (calls.push(['gte', ...a]), q),
    limit: (...a: unknown[]) => (calls.push(['limit', ...a]), Promise.resolve({ data: rows, error })),
  }
  const from = vi.fn((t: string) => (calls.push(['from', t]), q))
  return { c: { from } as unknown as SupabaseClient, calls, from }
}

describe('reminder settings on this device', () => {
  it('default when nothing is saved; saved per user; a change is announced to the running centre', async () => {
    expect(await loadReminderSettings(cache, 'u1')).toEqual(DEFAULT_REMINDERS)
    const heard = vi.fn()
    const target = new EventTarget()
    vi.stubGlobal('window', target) // unit tests run without a DOM
    target.addEventListener(REMINDERS_CHANGED, heard)
    await saveReminderSettings(cache, 'u1', { log: { enabled: true, time: '07:00' }, leadDays: 5 })
    vi.unstubAllGlobals()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(await loadReminderSettings(cache, 'u1')).toEqual({ log: { enabled: true, time: '07:00' }, leadDays: 5 })
    expect(await loadReminderSettings(cache, 'u2')).toEqual(DEFAULT_REMINDERS) // another user on the device
    expect(remindersKey('u1').startsWith('u1:')).toBe(true) // purged on sign-out with every user snapshot
  })
  it('no cache: defaults, and saving says so', async () => {
    expect(await loadReminderSettings(null, 'u1')).toEqual(DEFAULT_REMINDERS)
    await expect(saveReminderSettings(null, 'u1', DEFAULT_REMINDERS)).rejects.toThrow('cannot be saved')
  })
})

describe('recorded today', () => {
  it('asks only for one id of a transaction created by the user since local midnight, and saves a yes', async () => {
    const { c, calls } = client([{ id: 't' }])
    expect(await loadLoggedOn(cache, c, 'u1', TODAY, NOW, true)).toBe(TODAY)
    expect(calls).toEqual([['from', 'transactions'], ['select', 'id'], ['eq', 'created_by', 'u1'], ['gte', 'created_at', startOfLocalDay(NOW)], ['limit', 1]])
    expect(await cache.get(loggedOnKey('u1'))).toBe(TODAY)
  })
  it('a saved yes of today needs no query; offline uses the saved answer; nothing found keeps it', async () => {
    const none = client([])
    expect(await loadLoggedOn(cache, none.c, 'u1', TODAY, NOW, true)).toBeNull()
    await cache.put(loggedOnKey('u1'), '2026-12-04')
    expect(await loadLoggedOn(cache, none.c, 'u1', TODAY, NOW, false)).toBe('2026-12-04')
    await cache.put(loggedOnKey('u1'), TODAY)
    const spy = client([{ id: 't' }])
    expect(await loadLoggedOn(cache, spy.c, 'u1', TODAY, NOW, true)).toBe(TODAY)
    expect(spy.from).not.toHaveBeenCalled()
  })
  it('a failed query never throws and falls back to the saved answer', async () => {
    const { c } = client(null, { message: 'boom' })
    expect(await loadLoggedOn(cache, c, 'u1', TODAY, NOW, true)).toBeNull()
  })
  it('start of the local day', () => {
    expect(startOfLocalDay(NOW)).toBe(new Date(2026, 11, 5).toISOString())
  })
})
