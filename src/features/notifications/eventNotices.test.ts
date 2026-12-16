import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import { normalizeEventSnapshot, type EventSnapshot } from '../events/eventSnapshot'
import type { WalletEvent } from '../events/events'
import { expense } from '../offline/testing'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { Wallet } from '../wallets/wallet'
import { buildNotifications, eventNotices, GROUP_ORDER, GROUP_TITLE, type Baseline } from './notifications'

const W: Wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'x', archivedAt: null }
const category = (id: string, name: string): Category => ({ id, walletId: 'w1', parentId: null, name, kind: 'expense', archivedAt: null }) as Category
const ev = (o: Partial<WalletEvent> = {}): WalletEvent => ({
  id: 'e1', walletId: 'w1', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 10000, categoryLimits: [],
  coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
const row = (amount: number, o: Partial<EventSnapshot['spend'][number]> = {}): EventSnapshot['spend'][number] => ({ id: `r${amount}-${Math.random()}`, type: 'expense', amount_minor: amount, category_id: 'food', date: '2026-12-11', paid_by_user_id: 'u', account_id: 'a', ...o })
const snap = (events: WalletEvent[], spend: EventSnapshot['spend'] = []): EventSnapshot => ({ events, categories: [category('food', 'Food'), category('fun', 'Fun')], accounts: [], spend, labels: null, adjustments: [], adjusters: [], comparable: true })
const keys = (s: EventSnapshot, today: string, items: OutboxItem[] = []) => eventNotices(s, W, items, today).map((n) => n.key)

describe('Upcoming events: starts within 7 days', () => {
  const s = snap([ev()])
  it('day 7 yes, day 8 no, day 1 says tomorrow, day 0 is Active (no "starts")', () => {
    expect(keys(s, '2026-12-03')).toEqual(['w1:event:e1:starts-soon']) // 7 days
    expect(keys(s, '2026-12-02')).toEqual([]) // 8 days
    expect(eventNotices(s, W, [], '2026-12-09')[0]!.text).toBe('Trip starts tomorrow')
    expect(eventNotices(s, W, [], '2026-12-07')[0]!.text).toBe('Trip starts in 3 days')
    expect(keys(s, '2026-12-10')).toEqual([]) // Active, nothing spent
  })
  it('opens the event page and carries no amount in its key', () => {
    const n = eventNotices(s, W, [], '2026-12-07')[0]!
    expect(n).toMatchObject({ target: 'event', eventId: 'e1', group: 'events', urgent: false, date: '2026-12-10', scope: 'w1' })
    expect(n.key).not.toMatch(/\d{4,}/)
  })
  it('an Ended event notifies nothing', () => expect(keys(s, '2026-12-15', [])).toEqual([]))
})

describe('Active events: the total at 79 / 80 / 99 / 100 %', () => {
  const at = (spent: number) => keys(snap([ev()], [row(spent)]), '2026-12-12')
  it('79% nothing, 80% Warning, 99% Warning, 100% Exceeded', () => {
    expect(at(7900)).toEqual([])
    expect(at(8000)).toEqual(['w1:event:e1:80'])
    expect(at(9900)).toEqual(['w1:event:e1:80'])
    expect(at(10000)).toEqual(['w1:event:e1:exceeded'])
    expect(at(25000)).toEqual(['w1:event:e1:exceeded']) // Exceeded replaces the 80% notice
  })
  it('texts, and Exceeded is urgent', () => {
    const w = eventNotices(snap([ev()], [row(8000)]), W, [], '2026-12-12')[0]!
    const x = eventNotices(snap([ev()], [row(10000)]), W, [], '2026-12-12')[0]!
    expect([w.text, w.urgent]).toEqual(['Trip reached 80% of its budget', false])
    expect([x.text, x.urgent]).toEqual(['Trip is over budget', true])
  })
  it('only an Active event: an Upcoming or Ended one with spending in its days says nothing about the budget', () => {
    expect(keys(snap([ev()], [row(10000)]), '2026-12-15')).toEqual([])
    expect(keys(snap([ev()], [row(10000)]), '2026-12-01')).toEqual([])
  })
  it('the last day is still Active', () => expect(keys(snap([ev()], [row(10000)]), '2026-12-14')).toEqual(['w1:event:e1:exceeded']))
})

describe('Active events: category limits notify only when Exceeded', () => {
  const e = ev({ limitMinor: 1000000, categoryLimits: [{ categoryId: 'food', limitMinor: 1000 }] })
  const at = (spent: number) => eventNotices(snap([e], [row(spent)]), W, [], '2026-12-12')
  it('80% and 99% of a category limit say nothing, 100% does', () => {
    expect(at(800)).toEqual([])
    expect(at(999)).toEqual([])
    const [n] = at(1000)
    expect(n).toMatchObject({ key: 'w1:event:e1:cat:food:exceeded', text: 'Trip: Food is over its limit', urgent: true, target: 'event', eventId: 'e1' })
  })
  it('a total warning and a category exceeded are two separate notifications', () => {
    const both = ev({ limitMinor: 2000, categoryLimits: [{ categoryId: 'food', limitMinor: 1000 }] })
    expect(eventNotices(snap([both], [row(1700)]), W, [], '2026-12-12').map((n) => n.key).sort()).toEqual(['w1:event:e1:80', 'w1:event:e1:cat:food:exceeded'])
  })
})

describe('the same figures as the event page', () => {
  it('counts an added expense and ignores an excluded one, with the cover', () => {
    const inside = row(6000)
    const added = row(3000, { date: '2026-06-01' })
    const skipped = row(9000)
    const covered = ev({ coverAccountIds: ['a'] })
    const s = { ...snap([covered], [inside, added, skipped, row(9999, { account_id: 'other' })]), adjustments: [{ eventId: 'e1', transactionId: added.id, kind: 'added' as const }, { eventId: 'e1', transactionId: skipped.id, kind: 'excluded' as const }] }
    expect(keys(s, '2026-12-12')).toEqual(['w1:event:e1:80']) // 6000 + 3000 = 90%
  })
  it('pending outbox items count, BLOCKED ones do not', () => {
    const item = (status: OutboxItem['status']): OutboxItem => ({ seq: 1, id: 'p', user_id: 'A', wallet_id: 'w1', created_at: '', status, attempt_count: 0, last_error: null, payload: expense({ category_id: 'food', amount_minor: 8000, date: '2026-12-12', account_id: 'a' }), op: 'CREATE', expected_version: null, mutation_id: null, base: null })
    expect(keys(snap([ev()]), '2026-12-12', [item('PENDING')])).toEqual(['w1:event:e1:80'])
    expect(keys(snap([ev()]), '2026-12-12', [item('BLOCKED')])).toEqual([])
  })
  it('an old snapshot (no cover, no adjustments) reads like the original events', () => {
    const old = { events: [{ id: 'e1', walletId: 'w1', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 10000, categoryLimits: [] }], categories: [], spend: [row(8000, { account_id: 'x' })] } as never
    expect(keys(normalizeEventSnapshot(old), '2026-12-12')).toEqual(['w1:event:e1:80']) // the loader normalizes an old snapshot: no cover, no adjustments
  })
})

describe('in the centre', () => {
  it('Events sit between Reserved funds and Activity', () => {
    expect(GROUP_ORDER.slice(-5)).toEqual(['reserved', 'events', 'splits', 'reminders', 'activity'])
    expect(GROUP_TITLE.events).toBe('Events')
  })
  it('a wallet whose events could not be loaded is left out and named, never "nothing"; one without events asked for is not', () => {
    const wb = (events: EventSnapshot | null | undefined): Baseline['wallets'][number] => ({
      wallet: W,
      inputs: { month: '2026-12-01', accounts: [], budgets: [], spend: [], income: [], carry: { budgets: [], spend: [] }, categories: [], confirmed: [] },
      recurring: { rules: [], skips: [], links: [], accounts: [], categories: [] },
      funds: undefined,
      events,
    })
    const b = (events: EventSnapshot | null | undefined): Baseline => ({ userId: 'me', today: '2026-12-12', walletsLoaded: true, wallets: [wb(events)], wishlist: { items: [], linked: [] } as never })
    expect(buildNotifications(b(null), []).missing).toEqual(['Home'])
    expect(buildNotifications(b(null), []).retain.scopes).toEqual(['w1'])
    expect(buildNotifications(b(undefined), []).missing).toEqual([])
    expect(buildNotifications(b(snap([ev()], [row(10000)])), []).notices.map((n) => n.key)).toEqual(['w1:event:e1:exceeded'])
  })
})
