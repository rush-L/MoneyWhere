import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../budgets/budget'
import type { DashboardInputs } from '../dashboard/dashboard'
import { createCache, purgeUserSnapshots, walletsKey } from '../offline/db/cache'
import { openOfflineDb } from '../offline/db/idb'
import { dashboardKey } from '../offline/localFinance'
import { freshStores } from '../offline/testing'
import { recurringKey } from '../recurring/recurring'
import { eventsKey } from '../events/eventData'
import { fundsKey } from '../reserved/reserved'
import type { Wallet } from '../wallets/wallet'
import { loadBaseline } from './notificationData'
import { activityOnOpen, ACTIVITY_COLUMNS, ACTIVITY_LIMIT, createNotificationService, loadReadState, NotificationError, saveReadState } from './notificationService'
import { buildNotifications, EMPTY_READ, notificationsKey, settleRead } from './notifications'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange // browsers provide it; the fake only exports it
})

const ME = '11111111-1111-4111-8111-111111111111'
const TRI = '22222222-2222-4222-8222-222222222222'
const wallet = (id: string, name: string, archivedAt: string | null = null): Wallet => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'x', archivedAt })

/** A chainable stand-in for the query builder that records what was asked. */
function fakeClient(rows: unknown[], opts: { error?: boolean; members?: Record<string, unknown[]> } = {}) {
  const calls: { from?: string; select?: string; in?: [string, unknown[]]; or?: string; gt?: [string, string]; limit?: number; rpc: string[] } = { rpc: [] }
  const q = {
    select: (c: string) => ((calls.select = c), q),
    in: (c: string, v: unknown[]) => ((calls.in = [c, v]), q),
    or: (f: string) => ((calls.or = f), q),
    gt: (c: string, v: string) => ((calls.gt = [c, v]), q),
    order: () => q,
    limit: (n: number) => ((calls.limit = n), q),
    returns: () => Promise.resolve(opts.error ? { data: null, error: { code: 'X', message: 'boom' } } : { data: rows, error: null }),
  }
  const client = {
    from: (t: string) => ((calls.from = t), q),
    rpc: (name: string, args: { p_wallet_id: string }) => {
      calls.rpc.push(`${name}:${args.p_wallet_id}`)
      return Promise.resolve(opts.members ? { data: opts.members[args.p_wallet_id] ?? [], error: null } : { data: null, error: { code: 'X', message: 'no' } })
    },
  } as unknown as SupabaseClient
  return { client, calls }
}

describe('activity query', () => {
  it('selects only id, wallet_id, created_by and created_at, from transactions, scoped to the wallets, others only, after last seen', async () => {
    const { client, calls } = fakeClient([])
    await createNotificationService(client).activitySince(ME, ['w1', 'w2'], '2026-12-01T00:00:00.000Z')
    expect(calls.from).toBe('transactions')
    expect(calls.select).toBe('id, wallet_id, created_by, created_at')
    expect(ACTIVITY_COLUMNS).toBe('id, wallet_id, created_by, created_at')
    expect(calls.in).toEqual(['wallet_id', ['w1', 'w2']])
    expect(calls.or).toBe(`created_by.is.null,created_by.neq.${ME}`) // other members and anonymized former members, never the user
    expect(calls.gt).toEqual(['created_at', '2026-12-01T00:00:00.000Z'])
  })
  it('does not query at all without covered wallets, and refuses an id that is not a UUID (it goes into a filter)', async () => {
    const { client, calls } = fakeClient([])
    const svc = createNotificationService(client)
    expect(await svc.activitySince(ME, [], 'x')).toEqual({ rows: [], truncated: false })
    expect(calls.from).toBeUndefined()
    await expect(svc.activitySince('a,b.eq.1', ['w1'], 'x')).rejects.toBeInstanceOf(NotificationError)
    expect(calls.from).toBeUndefined()
  })
  it('a server error becomes a user-safe NotificationError (no server text)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient([], { error: true })
    await expect(createNotificationService(client).activitySince(ME, ['w1'], 'x')).rejects.toThrow(new NotificationError('Could not load activity. Please try again.'))
    spy.mockRestore()
  })
  it('activity(): one line per member per wallet with names from the current members; own rows never; former members anonymized', async () => {
    const rows = [
      { id: '1', wallet_id: 'w2', created_by: TRI, created_at: 't' }, { id: '2', wallet_id: 'w2', created_by: TRI, created_at: 't' },
      { id: '3', wallet_id: 'w2', created_by: ME, created_at: 't' }, { id: '4', wallet_id: 'w2', created_by: null, created_at: 't' },
    ]
    const members = { w2: [{ user_id: ME, role: 'owner', joined_at: '1', display_name: 'Me', avatar_url: null }, { user_id: TRI, role: 'member', joined_at: '2', display_name: 'Trisha', avatar_url: null }] }
    const { client, calls } = fakeClient(rows, { members })
    const { notices: out, truncated } = await createNotificationService(client).activity(ME, [wallet('w1', 'Home'), wallet('w2', 'Family')], 'since')
    expect(truncated).toBe(false)
    expect(out.map((x) => x.text).sort()).toEqual(['A former member added 1 transaction in Family', 'Trisha added 2 transactions in Family'])
    expect(calls.rpc).toEqual(['list_wallet_members:w2']) // only wallets that have activity are looked up
  })
  it('activity(): when the member list cannot be read the name is neutral, not a guess', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient([{ id: '1', wallet_id: 'w2', created_by: TRI, created_at: 't' }])
    const { notices: out } = await createNotificationService(client).activity(ME, [wallet('w2', 'Family')], 'since')
    expect(out.map((x) => x.text)).toEqual(['Another member added 1 transaction in Family'])
    spy.mockRestore()
  })
})

describe('activity row limit', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), wallet_id: 'w2', created_by: TRI, created_at: 't' }))
  const members = { w2: [{ user_id: TRI, role: 'member', joined_at: '1', display_name: 'Trisha', avatar_url: null }] }

  it('asks for ACTIVITY_LIMIT + 1 rows so it can tell whether there are more', async () => {
    const { client, calls } = fakeClient([])
    await createNotificationService(client).activitySince(ME, ['w2'], 'x')
    expect(ACTIVITY_LIMIT).toBe(500)
    expect(calls.limit).toBe(ACTIVITY_LIMIT + 1)
  })
  it('exactly ACTIVITY_LIMIT rows is not truncated', async () => {
    const { client } = fakeClient(many(ACTIVITY_LIMIT))
    const r = await createNotificationService(client).activitySince(ME, ['w2'], 'x')
    expect(r.truncated).toBe(false)
    expect(r.rows).toHaveLength(ACTIVITY_LIMIT)
  })
  it('ACTIVITY_LIMIT + 1 rows is truncated and the extra (oldest) row is dropped', async () => {
    const { client } = fakeClient(many(ACTIVITY_LIMIT + 1))
    const r = await createNotificationService(client).activitySince(ME, ['w2'], 'x')
    expect(r.truncated).toBe(true)
    expect(r.rows).toHaveLength(ACTIVITY_LIMIT)
    expect(r.rows.at(-1)?.id).toBe(String(ACTIVITY_LIMIT - 1))
  })
  it('activityOnOpen passes truncated through, counts only the kept rows, and still moves last seen to now', async () => {
    const { client } = fakeClient(many(ACTIVITY_LIMIT + 1), { members })
    const r = await activityOnOpen(createNotificationService(client), { userId: ME, wallets: [wallet('w2', 'Family')], lastSeen: 'T0', online: true, now: 'T1' })
    expect(r.lastSeen).toBe('T1')
    expect(r.activity).toMatchObject({ kind: 'ready', truncated: true, notices: [{ text: `Trisha added ${ACTIVITY_LIMIT} transactions in Family` }] })
  })
})

describe('read state store (IndexedDB cache, per user)', () => {
  it('round-trips under `${userId}:notifications`; a user with no record starts empty', async () => {
    const { cache } = await freshStores()
    expect(await loadReadState(cache, 'u1')).toEqual(EMPTY_READ)
    await saveReadState(cache, 'u1', { readKeys: ['w1:a'], lastSeen: 'T' })
    expect(await loadReadState(cache, 'u1')).toEqual({ readKeys: ['w1:a'], lastSeen: 'T' })
    expect(await cache.get(notificationsKey('u1'))).toEqual({ readKeys: ['w1:a'], lastSeen: 'T' })
    expect(notificationsKey('u1')).toBe('u1:notifications')
  })
  it('another user on the same device never sees it', async () => {
    const { cache } = await freshStores()
    await saveReadState(cache, 'u1', { readKeys: ['w1:a'], lastSeen: 'T' })
    expect(await loadReadState(cache, 'u2')).toEqual(EMPTY_READ)
  })
  it('is removed by the sign-out purge, and another user\'s record is untouched', async () => {
    const factory = new IDBFactory()
    const open = () => openOfflineDb(factory, 'notif-signout')
    const db = await open()
    const cache = createCache(db)
    await saveReadState(cache, 'u1', { readKeys: ['w1:a'], lastSeen: 'T' })
    await saveReadState(cache, 'u1x', { readKeys: ['w9:z'], lastSeen: 'T9' }) // an id that merely starts the same
    await saveReadState(cache, 'u2', { readKeys: ['w2:b'], lastSeen: 'T2' })
    await purgeUserSnapshots('u1', open)
    expect(await cache.get(notificationsKey('u1'))).toBeNull()
    expect(await cache.get(notificationsKey('u1x'))).toEqual({ readKeys: ['w9:z'], lastSeen: 'T9' })
    expect(await cache.get(notificationsKey('u2'))).toEqual({ readKeys: ['w2:b'], lastSeen: 'T2' })
  })
  it('a save requested after the user is no longer current does not write, even after a purge; a normal save still does', async () => {
    const factory = new IDBFactory()
    const open = () => openOfflineDb(factory, 'notif-late-save')
    const db = await open()
    const cache = createCache(db)
    let current = true
    await saveReadState(cache, 'u1', { readKeys: ['w1:a'], lastSeen: 'T' }, () => current)
    expect(await cache.get(notificationsKey('u1'))).toEqual({ readKeys: ['w1:a'], lastSeen: 'T' })
    current = false // signed out
    await purgeUserSnapshots('u1', open)
    await saveReadState(cache, 'u1', { readKeys: ['w1:late'], lastSeen: 'T2' }, () => current)
    expect(await cache.get(notificationsKey('u1'))).toBeNull()
  })
  it('without IndexedDB (cache null) it is in memory only and does not fail', async () => {
    expect(await loadReadState(null, 'u1')).toEqual(EMPTY_READ)
    await expect(saveReadState(null, 'u1', EMPTY_READ)).resolves.toBeUndefined()
  })
})

describe('loadBaseline: offline and failures', () => {
  const NOW = new Date(2026, 11, 5, 10, 0, 0)
  const month = currentMonth(NOW)
  const down = { from: () => { throw new TypeError('Failed to fetch') }, rpc: () => { throw new TypeError('Failed to fetch') } } as unknown as SupabaseClient
  const dash: DashboardInputs = { month, accounts: [], budgets: [], spend: [], income: [], carry: { budgets: [], spend: [] }, categories: [], confirmed: [] }

  it('uses the saved snapshots when the server is unreachable; a wallet with none is named and left out, never "nothing due"', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cache } = await freshStores()
    await cache.put(walletsKey('u1'), [wallet('w1', 'Home'), wallet('w2', 'Family'), wallet('w3', 'Old', '2026-01-01T00:00:00Z')])
    await cache.put(dashboardKey('u1', 'w1', month), dash)
    await cache.put(recurringKey('u1', 'w1'), { rules: [], skips: [], links: [], accounts: [], categories: [] })
    await cache.put(fundsKey('u1', 'w1'), { funds: [], entries: [], linked: [] }) // a snapshot saved before scheduled reserving: no skips, no schedule fields
    await cache.put(eventsKey('u1', 'w1'), { events: [], categories: [], spend: [], labels: null }) // a snapshot saved before the event follow-ups: read as no cover and no adjustments
    const b = await loadBaseline(cache, down, 'u1', [], NOW)
    expect(b.today).toBe('2026-12-05')
    expect(b.walletsLoaded).toBe(true)
    expect(b.wallets.map((w) => [w.wallet.name, w.inputs !== null && w.recurring !== null && w.funds !== null && w.events !== null])).toEqual([['Home', true], ['Family', false]]) // the archived wallet is not covered
    expect(b.wishlist).toBeNull()
    const c = buildNotifications(b, [])
    expect(c.missing).toEqual(['Family', 'Wishlist'])
    expect(c.retain.scopes).toEqual(['w2', 'wishlist'])
    spy.mockRestore()
  })
  it('a wallet whose funds were never saved is named and left out, with its keys kept, even when everything else is saved', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cache } = await freshStores()
    await cache.put(walletsKey('u1'), [wallet('w1', 'Home')])
    await cache.put(dashboardKey('u1', 'w1', month), dash)
    await cache.put(recurringKey('u1', 'w1'), { rules: [], skips: [], links: [], accounts: [], categories: [] })
    const c = buildNotifications(await loadBaseline(cache, down, 'u1', [], NOW), [])
    expect(c.missing).toEqual(['Home', 'Wishlist'])
    expect(c.retain.scopes).toEqual(['w1', 'wishlist'])
    spy.mockRestore()
  })
  it('with no saved wallet list and no server, nothing is known: every read key is kept', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cache } = await freshStores()
    const b = await loadBaseline(cache, down, 'u1', [], NOW)
    expect(b.walletsLoaded).toBe(false)
    const read = { readKeys: ['w1:a', 'wishlist:b'], lastSeen: 'T' }
    expect(settleRead(read, buildNotifications(b, []), false, 'now')).toBe(read)
    spy.mockRestore()
  })
})

describe('opening the centre: activity and last seen', () => {
  const W = [wallet('w2', 'Family')]
  const row = { id: '1', wallet_id: 'w2', created_by: TRI, created_at: 't' }
  const open = (svc: Parameters<typeof activityOnOpen>[0], o: { lastSeen?: string | null; online?: boolean } = {}) =>
    activityOnOpen(svc, { userId: ME, wallets: W, lastSeen: 'lastSeen' in o ? (o.lastSeen ?? null) : 'T0', online: o.online ?? true, now: 'T1' })

  it('shows the activity since the previous last seen and then moves last seen to now', async () => {
    const { client, calls } = fakeClient([row, row], { members: { w2: [{ user_id: TRI, role: 'member', joined_at: '1', display_name: 'Trisha', avatar_url: null }] } })
    const r = await open(createNotificationService(client))
    expect(calls.gt).toEqual(['created_at', 'T0']) // the PREVIOUS last seen
    expect(r.lastSeen).toBe('T1')
    expect(r.activity).toMatchObject({ kind: 'ready', truncated: false, notices: [{ text: 'Trisha added 2 transactions in Family' }] })
  })
  it('a first look (never seen) lists nothing and queries nothing: it starts from now, no backlog', async () => {
    const { client, calls } = fakeClient([row])
    const r = await open(createNotificationService(client), { lastSeen: null })
    expect(r).toEqual({ activity: { kind: 'ready', notices: [], truncated: false }, lastSeen: null })
    expect(calls.from).toBeUndefined()
  })
  it('offline: the note instead of lines, no query, and last seen stays so nothing is skipped', async () => {
    const { client, calls } = fakeClient([row])
    const r = await open(createNotificationService(client), { online: false })
    expect(r).toEqual({ activity: { kind: 'offline' }, lastSeen: null })
    expect(calls.from).toBeUndefined()
  })
  it('a failed fetch leaves last seen where it was', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient([], { error: true })
    expect(await open(createNotificationService(client))).toEqual({ activity: { kind: 'error' }, lastSeen: null })
    spy.mockRestore()
  })
})
