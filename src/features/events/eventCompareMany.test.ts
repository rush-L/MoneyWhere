import { describe, expect, it } from 'vitest'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import { compareEvents, defaultCompareSelection, seriesOf } from './eventCompareMany'
import { eventLinks, eventRows, type EventSnapshot } from './eventSnapshot'
import { eventSummary, linkExpenses, type EventAdjustment, type EventTx, type WalletEvent } from './events'

const NOW = new Date(2026, 11, 20, 12, 0, 0) // 20 Dec 2026, device local
const cats = [{ id: 'food', parentId: null }, { id: 'groc', parentId: 'food' }, { id: 'fun', parentId: null }, { id: 'rent', parentId: null }]
const ev = (id: string, startDate: string, endDate: string, o: Partial<WalletEvent> = {}): WalletEvent => ({
  id, walletId: 'w', name: id.toUpperCase(), startDate, endDate, limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
const tx = (id: string, date: string, amount_minor: number, category_id: string | null = 'food', account_id = 'cash'): EventTx => ({ id, type: 'expense', amount_minor, category_id, date, paid_by_user_id: 'me', account_id })
const adj = (eventId: string, transactionId: string, kind: 'added' | 'excluded'): EventAdjustment => ({ eventId, transactionId, kind })

describe('defaultCompareSelection', () => {
  it('is the newest six Active or Ended events, newest start first; Upcoming ones are left out', () => {
    const events = [
      ev('e1', '2026-01-01', '2026-01-05'), ev('e2', '2026-02-01', '2026-02-05'), ev('e3', '2026-03-01', '2026-03-05'), ev('e4', '2026-04-01', '2026-04-05'),
      ev('e5', '2026-05-01', '2026-05-05'), ev('e6', '2026-06-01', '2026-06-05'), ev('e7', '2026-07-01', '2026-07-05'),
      ev('act', '2026-12-18', '2026-12-25'), ev('up', '2027-01-01', '2027-01-05'),
    ]
    expect(defaultCompareSelection(events, NOW)).toEqual(['act', 'e7', 'e6', 'e5', 'e4', 'e3'])
  })
  it('is short when there are fewer, and empty with only Upcoming events', () => {
    expect(defaultCompareSelection([ev('a', '2026-01-01', '2026-01-02')], NOW)).toEqual(['a'])
    expect(defaultCompareSelection([ev('up', '2027-01-01', '2027-01-05')], NOW)).toEqual([])
  })
})

describe('seriesOf', () => {
  const a = ev('a', '2024-12-01', '2024-12-05')
  const b = ev('b', '2025-12-01', '2025-12-05', { previousEventId: 'a' })
  const c = ev('c', '2026-12-01', '2026-12-05', { previousEventId: 'b' })
  const other = ev('x', '2026-06-01', '2026-06-05')
  const all = [a, other, c, b]
  it('follows the previous and next links both ways from any member, newest start first', () => {
    for (const from of ['a', 'b', 'c']) expect(seriesOf(from, all).map((e) => e.id)).toEqual(['c', 'b', 'a'])
  })
  it('an event with no links is its own series, and an unknown id gives nothing', () => {
    expect(seriesOf('x', all).map((e) => e.id)).toEqual(['x'])
    expect(seriesOf('zzz', all)).toEqual([])
  })
  it('cannot loop on a cycle', () => {
    const p = ev('p', '2026-01-01', '2026-01-02', { previousEventId: 'q' })
    const q = ev('q', '2026-02-01', '2026-02-02', { previousEventId: 'p' })
    expect(seriesOf('p', [p, q]).map((e) => e.id)).toEqual(['q', 'p'])
  })
  it('a missing previous event is skipped', () => {
    expect(seriesOf('b', [ev('b', '2025-12-01', '2025-12-05', { previousEventId: 'gone' })]).map((e) => e.id)).toEqual(['b'])
  })
})

describe('compareEvents', () => {
  const trip = ev('trip', '2026-12-01', '2026-12-10', { limitMinor: 50000, categoryLimits: [{ categoryId: 'food', limitMinor: 20000 }] })
  const xmas = ev('xmas', '2026-12-20', '2026-12-31', { limitMinor: 1000 })
  const rows = [
    tx('t1', '2026-12-02', 12000, 'groc'), tx('t2', '2026-12-03', 3000, 'fun'), tx('t3', '2026-12-04', 700, null),
    tx('x1', '2026-12-21', 1500, 'food'), tx('x2', '2026-12-22', 9000, 'rent'),
  ]
  const links = linkExpenses([trip, xmas], [], rows, cats)

  it('totals are each event summary, newest first, with days inclusive', () => {
    const cmp = compareEvents([trip, xmas], rows, cats, links, NOW)
    expect(cmp.totals.map((t) => t.event.id)).toEqual(['xmas', 'trip'])
    for (const t of cmp.totals) {
      const s = eventSummary(t.event, rows, cats, NOW, links)
      expect(t.spent).toBe(s.progress.total.spent)
      expect(t.budget).toBe(s.progress.total.budget)
      expect(t.remaining).toBe(s.progress.total.remaining)
      expect(t.percentUsed).toBe(s.progress.total.percentUsed)
      expect(t.dailyAverage).toBe(s.dailyAverage)
    }
    const [x, t] = cmp.totals
    expect(t).toMatchObject({ days: 10, status: 'ended', spent: 15700, over: false, remaining: 34300 })
    expect(x).toMatchObject({ days: 12, status: 'active', spent: 10500, over: true, remaining: -9500 })
  })
  it('category rows have every top-level category with spending or a limit, ordered by their total, with limits', () => {
    const withLimitOnly = ev('lim', '2026-11-01', '2026-11-05', { categoryLimits: [{ categoryId: 'rent', limitMinor: 4000 }] })
    const cmp = compareEvents([trip, xmas, withLimitOnly], rows, cats, linkExpenses([trip, xmas, withLimitOnly], [], rows, cats), NOW)
    expect(cmp.totals.map((t) => t.event.id)).toEqual(['xmas', 'trip', 'lim'])
    expect(cmp.byCategory.map((r) => r.categoryId)).toEqual(['food', 'rent', 'fun', null])
    // food: 1500 in Christmas, 12000 in Trip (subcategory rolled up), limit only on Trip
    expect(cmp.byCategory[0]!.cells).toEqual([{ spent: 1500, limit: null }, { spent: 12000, limit: 20000 }, { spent: 0, limit: null }])
    // rent: spending in Christmas, a limit only in "lim"
    expect(cmp.byCategory[1]!.cells).toEqual([{ spent: 9000, limit: null }, { spent: 0, limit: null }, { spent: 0, limit: 4000 }])
    // Uncategorized (no category) from Trip's summary
    expect(cmp.byCategory[3]!.cells.map((c) => c.spent)).toEqual([0, 700, 0])
  })
  it('a limit-only category still gets a row, and no Uncategorized row appears when nothing is uncategorized', () => {
    const only = ev('lim', '2026-11-01', '2026-11-05', { categoryLimits: [{ categoryId: 'rent', limitMinor: 4000 }] })
    const cmp = compareEvents([only], [], cats, linkExpenses([only], [], [], cats), NOW)
    expect(cmp.byCategory).toEqual([{ categoryId: 'rent', cells: [{ spent: 0, limit: 4000 }] }])
  })
  it('ties are ordered by category id', () => {
    const e = ev('e', '2026-12-01', '2026-12-05')
    const r = [tx('a', '2026-12-02', 500, 'rent'), tx('b', '2026-12-02', 500, 'fun')]
    expect(compareEvents([e], r, cats, linkExpenses([e], [], r, cats), NOW).byCategory.map((x) => x.categoryId)).toEqual(['fun', 'rent'])
  })
  it('adjustments count: an added expense from outside the days, an excluded one left out', () => {
    const flight = tx('fl', '2026-10-01', 40000, 'fun')
    const all = [...rows, flight]
    const adjs = [adj('trip', 'fl', 'added'), adj('trip', 't2', 'excluded')]
    const l = linkExpenses([trip, xmas], adjs, all, cats)
    const cmp = compareEvents([trip, xmas], all, cats, l, NOW)
    const t = cmp.totals.find((x) => x.event.id === 'trip')!
    expect(t.spent).toBe(12000 + 700 + 40000) // t2 (3000) excluded, flight added
    expect(cmp.byCategory.find((r) => r.categoryId === 'fun')!.cells.map((c) => c.spent)).toEqual([0, 40000])
  })
  it('pending outbox items are counted like on the event page', () => {
    const snap: EventSnapshot = { events: [trip, xmas], categories: [], accounts: [], spend: rows as never, labels: null, adjustments: [], adjusters: [], comparable: true }
    const pending = { seq: 1, id: 'p1', user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, payload: expense({ category_id: 'food', amount_minor: 250, date: '2026-12-23', account_id: 'cash' }), op: 'CREATE', expected_version: null, mutation_id: null, base: null } as unknown as OutboxItem
    const withPending = eventRows(snap, [pending], 'w1')
    const cmp = compareEvents([trip, xmas], withPending, cats, eventLinks(snap, withPending), NOW)
    expect(cmp.totals.find((x) => x.event.id === 'xmas')!.spent).toBe(10500 + 250)
  })
  it('an Upcoming event has no daily average', () => {
    const up = ev('up', '2027-01-01', '2027-01-03')
    const cmp = compareEvents([up], [], cats, undefined, NOW)
    expect(cmp.totals[0]).toMatchObject({ status: 'upcoming', days: 3, spent: 0, dailyAverage: null })
  })
  it('an empty selection gives nothing', () => expect(compareEvents([], rows, cats, links, NOW)).toEqual({ totals: [], byCategory: [] }))
})
