import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createCache, purgeUserSnapshots } from '../offline/db/cache'
import { openOfflineDb } from '../offline/db/idb'
import { freshStores } from '../offline/testing'
import { deliverAlert, loadAlertSettings, saveAlertSettings, type AlertEnv } from './deviceAlertService'
import {
  ALERT_GROUPS, ALERT_TAG, alertBody, alertSettingsKey, alertStatus, DEFAULT_ALERTS, markAlerted, mayAlert, newForAlert, OPEN_MESSAGE, OPEN_URL, parseAlertSettings, setGroup, settleAlerts, type AlertSettings,
} from './deviceAlerts'
import source from '../../../public/notification-click.js?raw'
import { parseReadState, reconcileRead, settleRead, type Notice, type ReadState } from './notifications'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const wallet = { id: 'w1', name: 'Family', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as const
const n = (key: string, group: Notice['group'] = 'bills', text = 'Rent is due'): Notice => ({ key, group, scope: key.split(':')[0]!, text, wallet, walletName: 'Family', urgent: false, overdue: false, date: null, target: 'dashboard' })
const read = (readKeys: string[] = [], alertedKeys?: string[]): ReadState => (alertedKeys ? { readKeys, lastSeen: 'T', alertedKeys } : { readKeys, lastSeen: 'T' })
const ON: AlertSettings = { enabled: true, muted: [] }

describe('alert settings', () => {
  it('default is off with every group on; only stored values are accepted', () => {
    expect(parseAlertSettings(null)).toEqual(DEFAULT_ALERTS)
    expect(DEFAULT_ALERTS).toEqual({ enabled: false, muted: [] })
    expect(parseAlertSettings({ enabled: 'yes', muted: ['bills', 'nope', 3, 'activity'] })).toEqual({ enabled: false, muted: ['bills'] })
    expect(parseAlertSettings({ enabled: true, muted: ['splits', 'budgets'] })).toEqual({ enabled: true, muted: ['budgets', 'splits'] })
  })
  it('groups are the seven condition groups in order; activity is never alerted', () => {
    expect(ALERT_GROUPS).toEqual(['bills', 'budgets', 'wishlist', 'reserved', 'events', 'splits', 'reminders'])
  })
  it('setGroup mutes and unmutes one group', () => {
    const muted = setGroup(ON, 'splits', false)
    expect(muted.muted).toEqual(['splits'])
    expect(setGroup(setGroup(muted, 'bills', false), 'splits', true).muted).toEqual(['bills'])
  })
  it('status: unsupported, blocked, on only with permission granted, otherwise off', () => {
    expect(alertStatus(ON, 'unsupported')).toBe('unsupported')
    expect(alertStatus(ON, 'denied')).toBe('blocked')
    expect(alertStatus(ON, 'granted')).toBe('on')
    expect(alertStatus(ON, 'default')).toBe('off') // permission was reset in the browser
    expect(alertStatus(DEFAULT_ALERTS, 'granted')).toBe('off')
    expect(mayAlert(ON, 'granted', true)).toBe(true)
    expect(mayAlert(ON, 'granted', false)).toBe(false) // visible: the badge is enough
  })
})

describe('which notifications are new for an alert', () => {
  it('skips read keys, already alerted keys and activity', () => {
    const notices = [n('w1:a'), n('w1:b'), n('w1:c'), n('activity:w1:u2', 'activity')]
    expect(newForAlert(read(['w1:a'], ['w1:b']), notices).map((x) => x.key)).toEqual(['w1:c'])
  })
  it('markAlerted adds once and returns the same object when nothing changes', () => {
    const r = read([], ['w1:a'])
    expect(markAlerted(r, [n('w1:a')])).toBe(r)
    expect(markAlerted(read(), [n('w1:a'), n('w1:a')]).alertedKeys).toEqual(['w1:a'])
  })
  it('settleAlerts records everything listed and new, so nothing alerts twice or later in a burst', () => {
    const r = settleAlerts(read(['w1:a']), [n('w1:a'), n('w1:b')])
    expect(r.alertedKeys).toEqual(['w1:b'])
    expect(newForAlert(r, [n('w1:a'), n('w1:b')])).toEqual([])
    expect(newForAlert(r, [n('w1:a'), n('w1:b'), n('w1:c')]).map((x) => x.key)).toEqual(['w1:c'])
  })
  it('alerted keys are pruned like read keys and kept for a scope that failed to load', () => {
    const r = read(['w1:a'], ['w1:a', 'w2:b', 'wishlist:still:i1'])
    expect(reconcileRead(r, [n('w1:a')], { all: false, scopes: [] }).alertedKeys).toEqual(['w1:a'])
    expect(reconcileRead(r, [], { all: false, scopes: ['w2'] }).alertedKeys).toEqual(['w2:b'])
    expect(reconcileRead(r, [], { all: true, scopes: [] })).toBe(r)
    // a condition that clears and comes back alerts again
    const cleared = settleRead(r, { notices: [], missing: [], retain: { all: false, scopes: [] } }, false, 'T')
    expect(newForAlert(cleared, [n('w2:b')]).map((x) => x.key)).toEqual(['w2:b'])
  })
  it('read records saved before device alerts parse without alerted keys; new ones keep them', () => {
    expect(parseReadState({ readKeys: ['a'], lastSeen: 'T' })).toEqual({ readKeys: ['a'], lastSeen: 'T' })
    expect(parseReadState({ readKeys: ['a'], lastSeen: 'T', alertedKeys: ['b', 1] })).toEqual({ readKeys: ['a'], lastSeen: 'T', alertedKeys: ['b'] })
  })
})

describe('alert text', () => {
  it('counts per group in group order, never a name, wallet or amount', () => {
    const fresh = [n('w1:s', 'splits', 'You owe ₱1,250 in Family'), n('w1:a'), n('w1:b', 'bills', 'Visa: ₱12,000 owed. Due in 3 days.')]
    const body = alertBody(fresh, ON)!
    expect(body).toBe('2 new in Bills & dues · 1 in Splits')
    expect(body).not.toMatch(/₱|Family|Visa|Rent/)
  })
  it('leaves muted groups out; nothing to say when all are muted', () => {
    const fresh = [n('w1:s', 'splits'), n('w1:a')]
    expect(alertBody(fresh, setGroup(ON, 'bills', false))).toBe('1 new in Splits')
    expect(alertBody(fresh, { enabled: true, muted: ['bills', 'splits'] })).toBeNull()
    expect(alertBody([], ON)).toBeNull()
  })
})

const fakeEnv = (o: Partial<{ permission: AlertEnv extends { permission(): infer P } ? P : never; hidden: boolean }> = {}) => {
  const show = vi.fn(async () => {})
  const env: AlertEnv = { permission: () => o.permission ?? 'granted', request: async () => o.permission ?? 'granted', hidden: () => o.hidden ?? true, show }
  return { env, show }
}

describe('deliverAlert', () => {
  it('shows one alert while hidden with alerts on and permission granted', async () => {
    const { cache } = await freshStores()
    await saveAlertSettings(cache, 'u1', ON)
    const { env, show } = fakeEnv()
    expect(await deliverAlert(cache, 'u1', [n('w1:a'), n('w1:b', 'budgets')], () => true, env)).toBe('1 new in Bills & dues · 1 in Budgets')
    expect(show).toHaveBeenCalledExactlyOnceWith('MoneyWhere', '1 new in Bills & dues · 1 in Budgets')
  })
  it('shows nothing while visible, when off, muted, not permitted, unsupported, signed out or with nothing new', async () => {
    const { cache } = await freshStores()
    await saveAlertSettings(cache, 'u1', ON)
    await saveAlertSettings(cache, 'u2', DEFAULT_ALERTS)
    await saveAlertSettings(cache, 'u3', { enabled: true, muted: ['bills'] })
    const cases: [string, ReturnType<typeof fakeEnv>, () => boolean, Notice[]][] = [
      ['u1', fakeEnv({ hidden: false }), () => true, [n('w1:a')]],
      ['u2', fakeEnv(), () => true, [n('w1:a')]],
      ['u3', fakeEnv(), () => true, [n('w1:a')]],
      ['u1', fakeEnv({ permission: 'denied' }), () => true, [n('w1:a')]],
      ['u1', fakeEnv({ permission: 'default' }), () => true, [n('w1:a')]],
      ['u1', fakeEnv({ permission: 'unsupported' }), () => true, [n('w1:a')]],
      ['u1', fakeEnv(), () => false, [n('w1:a')]],
      ['u1', fakeEnv(), () => true, []],
      ['u9', fakeEnv(), () => true, [n('w1:a')]], // never set: off
    ]
    for (const [user, { env, show }, current, fresh] of cases) {
      expect(await deliverAlert(cache, user, fresh, current, env)).toBeNull()
      expect(show).not.toHaveBeenCalled()
    }
  })
})

describe('settings store (IndexedDB cache, per user and device)', () => {
  it('round-trips under `${userId}:device-alerts`; another user sees the default', async () => {
    const { cache } = await freshStores()
    expect(await loadAlertSettings(cache, 'u1')).toEqual(DEFAULT_ALERTS)
    await saveAlertSettings(cache, 'u1', { enabled: true, muted: ['events'] })
    expect(await loadAlertSettings(cache, 'u1')).toEqual({ enabled: true, muted: ['events'] })
    expect(await loadAlertSettings(cache, 'u2')).toEqual(DEFAULT_ALERTS)
    expect(alertSettingsKey('u1')).toBe('u1:device-alerts')
    expect(await loadAlertSettings(null, 'u1')).toEqual(DEFAULT_ALERTS)
    await expect(saveAlertSettings(null, 'u1', ON)).rejects.toThrow('Settings cannot be saved on this device.')
  })
  it('is removed by the sign-out purge; another user keeps theirs', async () => {
    const factory = new IDBFactory()
    const open = () => openOfflineDb(factory, 'alerts-signout')
    const cache = createCache(await open())
    await saveAlertSettings(cache, 'u1', ON)
    await saveAlertSettings(cache, 'u2', ON)
    await purgeUserSnapshots('u1', open)
    expect(await cache.get(alertSettingsKey('u1'))).toBeNull()
    expect(await loadAlertSettings(cache, 'u2')).toEqual(ON)
  })
})

describe('service worker: notification-click.js', () => {
  const run = (windows: { url: string; focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[]) => {
    let handler: ((e: unknown) => void) | undefined
    const openWindow = vi.fn(async () => null)
    const self = { location: { origin: 'https://app.example' }, clients: { matchAll: vi.fn(async () => windows), openWindow }, addEventListener: (type: string, h: (e: unknown) => void) => { if (type === 'notificationclick') handler = h } }
    new Function('self', source)(self)
    let done: Promise<unknown> = Promise.resolve()
    const close = vi.fn()
    handler!({ notification: { close }, waitUntil: (p: Promise<unknown>) => { done = p } })
    return { done: () => done, openWindow, close }
  }
  it('focuses an open app window and asks it to open the centre', async () => {
    const focus = vi.fn(async () => {})
    const postMessage = vi.fn()
    const r = run([{ url: 'https://other.example/', focus: vi.fn(async () => {}), postMessage: vi.fn() }, { url: 'https://app.example/', focus, postMessage }])
    await r.done()
    expect(r.close).toHaveBeenCalled()
    expect(focus).toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledWith({ type: OPEN_MESSAGE })
    expect(r.openWindow).not.toHaveBeenCalled()
  })
  it('opens the app at the centre URL when no window is open', async () => {
    const r = run([])
    await r.done()
    expect(r.openWindow).toHaveBeenCalledWith(OPEN_URL)
  })
  it('only handles taps: it adds no fetch or cache handling', () => {
    expect(source).not.toMatch(/addEventListener\(\s*['"](fetch|install|activate)/)
    expect(source).not.toMatch(/caches\./)
    expect(ALERT_TAG).toBe('moneywhere-notices')
  })
})
