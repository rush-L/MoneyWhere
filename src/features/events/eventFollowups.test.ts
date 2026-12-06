import { describe, expect, it } from 'vitest'
import type { Category } from '../categories/category'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import { baselineDays, compareWithNormal, differenceOf, previousFigures, usualFor } from './eventCompare'
import { eventLinks, eventRows, mayAdjust, normalizeEventSnapshot, pendingTransactionIds, type EventSnapshot } from './eventSnapshot'
import { canCreateNext, hasNextEvent, nextEventDates, nextEventPrefill } from './eventRepeat'
import {
  coverText, eventExpenses, eventProgress, eventSummary, eventTags, isCovered, linkExpenses, parseEvent, repeatLabel,
  type EventAdjustment, type EventTx, type WalletEvent,
} from './events'

const cats = [
  { id: 'food', parentId: null }, { id: 'groc', parentId: 'food' }, { id: 'fun', parentId: null }, { id: 'rent', parentId: null },
]
const ev = (o: Partial<WalletEvent> = {}): WalletEvent => ({
  id: 'e1', walletId: 'w', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 100000, categoryLimits: [],
  coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
let n = 0
const tx = (o: Partial<EventTx> & { date: string; amount_minor: number }): EventTx => ({ id: `t${++n}`, type: 'expense', category_id: 'food', paid_by_user_id: 'u1', account_id: 'cash', ...o })
const adj = (eventId: string, transactionId: string, kind: 'added' | 'excluded'): EventAdjustment => ({ eventId, transactionId, kind })
const local = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0)

describe('linking: which event an expense counts toward', () => {
  const e = ev()
  it('counts an expense dated in the days, both ends included, and nothing outside', () => {
    const rows = [tx({ id: 'a', date: '2026-12-10', amount_minor: 1 }), tx({ id: 'b', date: '2026-12-14', amount_minor: 1 }), tx({ id: 'c', date: '2026-12-09', amount_minor: 1 }), tx({ id: 'd', date: '2026-12-15', amount_minor: 1 })]
    expect([...linkExpenses([e], [], rows, cats).keys()].sort()).toEqual(['a', 'b'])
  })
  it('only expenses count: income and transfers never do, even when added', () => {
    const rows = [tx({ id: 'i', type: 'income', date: '2026-12-11', amount_minor: 1 }), tx({ id: 'x', type: 'transfer', date: '2026-12-11', amount_minor: 1 })]
    expect(linkExpenses([e], [adj('e1', 'i', 'added'), adj('e1', 'x', 'added')], rows, cats).size).toBe(0)
  })
  it('an account cover keeps out other accounts; empty means every account; an expense without an account is not covered', () => {
    const only = ev({ coverAccountIds: ['bank'] })
    const rows = [tx({ id: 'a', date: '2026-12-11', amount_minor: 1, account_id: 'bank' }), tx({ id: 'b', date: '2026-12-11', amount_minor: 1, account_id: 'cash' }), tx({ id: 'c', date: '2026-12-11', amount_minor: 1, account_id: null })]
    expect([...linkExpenses([only], [], rows, cats).keys()]).toEqual(['a'])
    expect(linkExpenses([e], [], rows, cats).size).toBe(3)
  })
  it('a category cover includes subcategories through their parent and keeps out the rest', () => {
    const only = ev({ coverCategoryIds: ['food'] })
    const rows = [tx({ id: 'a', date: '2026-12-11', amount_minor: 1, category_id: 'food' }), tx({ id: 'b', date: '2026-12-11', amount_minor: 1, category_id: 'groc' }), tx({ id: 'c', date: '2026-12-11', amount_minor: 1, category_id: 'fun' }), tx({ id: 'd', date: '2026-12-11', amount_minor: 1, category_id: 'ghost' })]
    expect([...linkExpenses([only], [], rows, cats).keys()].sort()).toEqual(['a', 'b'])
    expect(isCovered(only, { account_id: 'x', category_id: 'groc' }, cats)).toBe(true)
  })
  it('both covers must match', () => {
    const only = ev({ coverAccountIds: ['bank'], coverCategoryIds: ['food'] })
    const rows = [tx({ id: 'a', date: '2026-12-11', amount_minor: 1, account_id: 'bank' }), tx({ id: 'b', date: '2026-12-11', amount_minor: 1, account_id: 'bank', category_id: 'fun' }), tx({ id: 'c', date: '2026-12-11', amount_minor: 1, account_id: 'cash' })]
    expect([...linkExpenses([only], [], rows, cats).keys()]).toEqual(['a'])
  })
  it('an added expense counts whatever its date, account or category', () => {
    const only = ev({ coverAccountIds: ['bank'], coverCategoryIds: ['food'] })
    const t = tx({ id: 'flight', date: '2026-06-01', amount_minor: 5, account_id: 'cash', category_id: 'fun' })
    expect(linkExpenses([only], [adj('e1', 'flight', 'added')], [t], cats).get('flight')).toBe('e1')
  })
  it('an expense added to B stops counting toward A by date, and counts once', () => {
    const a = ev({ id: 'A', startDate: '2026-12-01', endDate: '2026-12-05' })
    const b = ev({ id: 'B', startDate: '2026-12-10', endDate: '2026-12-14' })
    const t = tx({ id: 't', date: '2026-12-03', amount_minor: 100 })
    expect(linkExpenses([a, b], [], [t], cats).get('t')).toBe('A')
    const links = linkExpenses([a, b], [adj('B', 't', 'added')], [t], cats)
    expect(links.get('t')).toBe('B')
    expect(eventExpenses([t], a, links, cats)).toEqual([])
  })
  it('an exclusion takes the expense out of its event and it counts toward no event', () => {
    const a = ev({ id: 'A', startDate: '2026-12-01', endDate: '2026-12-05' })
    const b = ev({ id: 'B', startDate: '2026-12-10', endDate: '2026-12-14' })
    const t = tx({ id: 't', date: '2026-12-03', amount_minor: 100 })
    expect(linkExpenses([a, b], [adj('A', 't', 'excluded')], [t], cats).has('t')).toBe(false)
  })
  it('an exclusion from another event changes nothing', () => {
    const a = ev({ id: 'A', startDate: '2026-12-01', endDate: '2026-12-05' })
    const b = ev({ id: 'B', startDate: '2026-12-10', endDate: '2026-12-14' })
    const t = tx({ id: 't', date: '2026-12-03', amount_minor: 100 })
    expect(linkExpenses([a, b], [adj('B', 't', 'excluded')], [t], cats).get('t')).toBe('A')
  })
  it('removing the adjustment restores the date rule (the add is gone, the exclusion is gone)', () => {
    const t = tx({ id: 't', date: '2026-12-11', amount_minor: 100 })
    expect(linkExpenses([e], [adj('e1', 't', 'excluded')], [t], cats).has('t')).toBe(false)
    expect(linkExpenses([e], [], [t], cats).get('t')).toBe('e1')
    const out = tx({ id: 'o', date: '2026-01-01', amount_minor: 100 })
    expect(linkExpenses([e], [adj('e1', 'o', 'added')], [out], cats).get('o')).toBe('e1')
    expect(linkExpenses([e], [], [out], cats).has('o')).toBe(false)
  })
  it('an added expense that becomes income stops counting, and counts again as an expense', () => {
    const adjs = [adj('e1', 't', 'added')]
    expect(linkExpenses([e], adjs, [tx({ id: 't', type: 'income', date: '2026-01-01', amount_minor: 5 })], cats).size).toBe(0)
    expect(linkExpenses([e], adjs, [tx({ id: 't', type: 'transfer', date: '2026-01-01', amount_minor: 5 })], cats).size).toBe(0)
    expect(linkExpenses([e], adjs, [tx({ id: 't', type: 'expense', date: '2026-01-01', amount_minor: 5 })], cats).get('t')).toBe('e1')
  })
  it('an adjustment of an unknown event is ignored', () => {
    const t = tx({ id: 't', date: '2026-12-11', amount_minor: 100 })
    expect(linkExpenses([e], [adj('ghost', 't', 'added')], [t], cats).get('t')).toBe('e1')
  })
  it('even overlapping events (the server never allows it) count an expense once, in the earlier event', () => {
    const a = ev({ id: 'A', startDate: '2026-12-01', endDate: '2026-12-10' })
    const b = ev({ id: 'B', startDate: '2026-12-05', endDate: '2026-12-14' })
    expect(linkExpenses([b, a], [], [tx({ id: 't', date: '2026-12-07', amount_minor: 1 })], cats).get('t')).toBe('A')
  })
  it('progress, summary and tags follow the links: added counts in the total, per category and in Biggest; By day shows only the event days', () => {
    const a = ev({ categoryLimits: [{ categoryId: 'food', limitMinor: 500 }] })
    const inside = tx({ id: 'in', date: '2026-12-11', amount_minor: 300, category_id: 'groc' })
    const flight = tx({ id: 'fl', date: '2026-10-01', amount_minor: 900, category_id: 'fun' })
    const skipped = tx({ id: 'sk', date: '2026-12-12', amount_minor: 50 })
    const rows = [inside, flight, skipped]
    const adjs = [adj('e1', 'fl', 'added'), adj('e1', 'sk', 'excluded')]
    const links = linkExpenses([a], adjs, rows, cats)
    const p = eventProgress(a, rows, cats, links)
    expect(p.total.spent).toBe(1200)
    expect(p.spentByCategory.get('food')).toBe(300)
    expect(p.spentByCategory.get('fun')).toBe(900)
    const s = eventSummary(a, rows, cats, local(2026, 12, 20), links)
    expect(s.top.map((t) => t.id)).toEqual(['fl', 'in'])
    expect(s.byDay.reduce((x, d) => x + d.spent, 0)).toBe(300)
    expect(s.uncategorized).toBe(0)
    expect(eventTags([a], adjs, rows, cats).get('fl')).toEqual({ name: 'Trip', added: true })
    expect(eventTags([a], adjs, rows, cats).get('in')).toEqual({ name: 'Trip', added: false })
    expect(eventTags([a], adjs, rows, cats).has('sk')).toBe(false)
  })
})

describe('pending outbox items and the snapshot', () => {
  const snap = (o: Partial<EventSnapshot> = {}): EventSnapshot => ({ events: [ev()], categories: [], accounts: [], spend: [], labels: null, adjustments: [], adjusters: [], comparable: true, ...o })
  const item = (id: string, payload = expense(), op: 'CREATE' | 'UPDATE' | 'DELETE' = 'CREATE', base: unknown = null): OutboxItem =>
    ({ seq: 1, id, user_id: 'A', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, payload, op, expected_version: op === 'CREATE' ? null : 1, mutation_id: null, base: base as never })
  const server = { id: 'fl', type: 'expense' as const, amount_minor: 900, category_id: 'fun', date: '2026-10-01', paid_by_user_id: 'B', account_id: 'cash' }

  it('a pending item inside the days counts toward the event with its account, like Budgets', () => {
    const rows = eventRows(snap(), [item('p1', expense({ category_id: 'food', amount_minor: 250, date: '2026-12-12', account_id: 'cash' }))], 'w1')
    expect(eventLinks(snap(), rows).get('p1')).toBe('e1')
  })
  it('a pending item respects the account cover', () => {
    const s = snap({ events: [ev({ coverAccountIds: ['bank'] })] })
    const rows = eventRows(s, [item('p1', expense({ category_id: 'food', amount_minor: 250, date: '2026-12-12', account_id: 'cash' }))], 'w1')
    expect(eventLinks(s, rows).has('p1')).toBe(false)
  })
  it('a pending edit that moves an added expense keeps it in its event; a pending edit moves a date-rule expense out', () => {
    const s = snap({ spend: [server, { ...server, id: 'in', date: '2026-12-11', category_id: 'food' }], adjustments: [adj('e1', 'fl', 'added')] })
    const base = { id: 'fl', type: 'expense', amount_minor: 900, category_id: 'fun', date: '2026-10-01', account_id: 'cash', destination_account_id: null, version: 1 }
    const moveAdded = item('fl', expense({ category_id: 'fun', amount_minor: 900, date: '2026-12-30', account_id: 'bank' }), 'UPDATE', base)
    const moveIn = item('in', expense({ category_id: 'food', amount_minor: 900, date: '2026-12-30', account_id: 'cash' }), 'UPDATE', { ...base, id: 'in', date: '2026-12-11', category_id: 'food' })
    const links = eventLinks(s, eventRows(s, [moveAdded, moveIn], 'w1'))
    expect(links.get('fl')).toBe('e1')
    expect(links.has('in')).toBe(false)
  })
  it('a pending delete of an added expense removes it', () => {
    const s = snap({ spend: [server], adjustments: [adj('e1', 'fl', 'added')] })
    const del = { ...item('fl', undefined, 'DELETE', { ...server, destination_account_id: null, version: 1 }), payload: null } as unknown as OutboxItem
    expect(eventLinks(s, eventRows(s, [del], 'w1')).has('fl')).toBe(false)
  })
  it('pending transaction ids cover every outbox item of the wallet, none of another wallet', () => {
    const other = { ...item('x'), wallet_id: 'w2' }
    expect([...pendingTransactionIds([item('a'), item('b', expense(), 'UPDATE'), other], 'w1')].sort()).toEqual(['a', 'b'])
  })
  it('an old snapshot (before the follow-ups) reads as covering everything with no adjustments, and cannot compare', () => {
    const old = { events: [{ id: 'e1', walletId: 'w', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 1, categoryLimits: [] }], categories: [], spend: [] } as never
    const s = normalizeEventSnapshot(old)
    expect(s.events[0]).toMatchObject({ coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null })
    expect(s.adjustments).toEqual([])
    expect(s.adjusters).toEqual([])
    expect(s.accounts).toEqual([])
    expect(s.comparable).toBe(false)
    expect(normalizeEventSnapshot(s)).toEqual(s) // idempotent
    expect(normalizeEventSnapshot({ ...s, adjustments: [], comparable: true }).comparable).toBe(true)
  })
  it('who may adjust: the owner always, a member only when allowed', () => {
    expect(mayAdjust('owner', 'u', { adjusters: [] })).toBe(true)
    expect(mayAdjust('member', 'u', { adjusters: [] })).toBe(false)
    expect(mayAdjust('member', 'u', { adjusters: ['u'] })).toBe(true)
  })
})

describe('repeat dates', () => {
  const e = (start: string, end: string, repeat: WalletEvent['repeat']) => ev({ startDate: start, endDate: end, repeat })
  it('every year keeps the day and the length', () => {
    expect(nextEventDates(e('2026-12-20', '2026-12-26', { kind: 'yearly' }))).toEqual({ startDate: '2027-12-20', endDate: '2027-12-26' })
  })
  it('every year from Feb 29 lands on Feb 28 in a normal year and the length is kept', () => {
    expect(nextEventDates(e('2028-02-29', '2028-03-02', { kind: 'yearly' }))).toEqual({ startDate: '2029-02-28', endDate: '2029-03-02' })
    expect(nextEventDates(e('2027-02-28', '2027-03-02', { kind: 'yearly' }))).toEqual({ startDate: '2028-02-28', endDate: '2028-03-01' })
  })
  it('every month from day 31 becomes the last day of the next month', () => {
    expect(nextEventDates(e('2026-01-31', '2026-02-03', { kind: 'months', months: 1 }))).toEqual({ startDate: '2026-02-28', endDate: '2026-03-03' })
    expect(nextEventDates(e('2028-01-31', '2028-01-31', { kind: 'months', months: 1 }))).toEqual({ startDate: '2028-02-29', endDate: '2028-02-29' })
    expect(nextEventDates(e('2026-03-31', '2026-04-02', { kind: 'months', months: 1 }))).toEqual({ startDate: '2026-04-30', endDate: '2026-05-02' })
  })
  it('every N months across a year end, N = 1 to 12', () => {
    expect(nextEventDates(e('2026-11-15', '2026-11-20', { kind: 'months', months: 3 }))).toEqual({ startDate: '2027-02-15', endDate: '2027-02-20' })
    expect(nextEventDates(e('2026-11-15', '2026-11-20', { kind: 'months', months: 12 }))).toEqual({ startDate: '2027-11-15', endDate: '2027-11-20' })
    expect(nextEventDates(e('2026-06-30', '2026-06-30', { kind: 'months', months: 6 }))).toEqual({ startDate: '2026-12-30', endDate: '2026-12-30' })
  })
  it('no repeat, no next dates', () => expect(nextEventDates(e('2026-12-20', '2026-12-26', null))).toBeNull())
  it('labels', () => {
    expect(repeatLabel({ kind: 'yearly' })).toBe('Repeats every year')
    expect(repeatLabel({ kind: 'months', months: 3 })).toBe('Repeats every 3 months')
    expect(repeatLabel({ kind: 'months', months: 1 })).toBe('Repeats every month')
    expect(repeatLabel(null)).toBeNull()
  })
})

describe('Create next is offered', () => {
  const ended = ev({ id: 'a', startDate: '2026-10-01', endDate: '2026-10-05', repeat: { kind: 'yearly' } })
  const now = local(2026, 12, 6)
  it('once Ended, with a repeat and no next event', () => expect(canCreateNext(ended, [ended], now)).toBe(true))
  it('not on the end date (still Active), not while Active or Upcoming', () => {
    expect(canCreateNext(ended, [ended], local(2026, 10, 5))).toBe(false)
    expect(canCreateNext(ended, [ended], local(2026, 10, 6))).toBe(true)
    expect(canCreateNext(ev({ startDate: '2026-12-01', endDate: '2026-12-20', repeat: { kind: 'yearly' } }), [], now)).toBe(false)
    expect(canCreateNext(ev({ startDate: '2027-01-01', endDate: '2027-01-05', repeat: { kind: 'yearly' } }), [], now)).toBe(false)
  })
  it('not without a repeat, and not once a next event exists (until it is deleted)', () => {
    expect(canCreateNext({ ...ended, repeat: null }, [ended], now)).toBe(false)
    const next = ev({ id: 'b', previousEventId: 'a', startDate: '2027-10-01', endDate: '2027-10-05' })
    expect(hasNextEvent(ended, [ended, next])).toBe(true)
    expect(canCreateNext(ended, [ended, next], now)).toBe(false)
    expect(canCreateNext(ended, [ended], now)).toBe(true)
  })
  it('the prefill keeps name, budget, cover, limits and repeat, shifts the dates, and drops archived categories with their names', () => {
    const c = (id: string, name: string, archivedAt: string | null = null): Category => ({ id, walletId: 'w', parentId: null, name, kind: 'expense', archivedAt }) as Category
    const src = ev({ name: 'Beach', limitMinor: 500000, startDate: '2026-10-01', endDate: '2026-10-05', repeat: { kind: 'months', months: 6 }, coverAccountIds: ['bank'], coverCategoryIds: ['food', 'old'], categoryLimits: [{ categoryId: 'food', limitMinor: 100 }, { categoryId: 'old', limitMinor: 50 }] })
    const p = nextEventPrefill(src, [c('food', 'Food'), c('old', 'Old hobby', '2026-01-01')])!
    expect(p).toMatchObject({ name: 'Beach', budget: 500000, startDate: '2027-04-01', endDate: '2027-04-05', repeat: { kind: 'months', months: 6 }, coverAccountIds: ['bank'], coverCategoryIds: ['food'], categoryLimits: [{ categoryId: 'food', limitMinor: 100 }], dropped: ['Old hobby'] })
    expect(nextEventPrefill(ev(), [])).toBeNull()
  })
})

describe('cover text', () => {
  const accounts = [{ id: 'a1', name: 'Cash' }, { id: 'a2', name: 'Bank' }]
  const categories = [{ id: 'food', name: 'Food' }, { id: 'fun', name: 'Fun' }]
  it('says all, or lists the chosen names', () => {
    expect(coverText(ev(), accounts, categories)).toBe('All accounts and categories')
    expect(coverText(ev({ coverAccountIds: ['a1', 'a2'] }), accounts, categories)).toBe('Accounts: Bank, Cash · all categories')
    expect(coverText(ev({ coverCategoryIds: ['food'] }), accounts, categories)).toBe('All accounts · Categories: Food')
    expect(coverText(ev({ coverAccountIds: ['a1'], coverCategoryIds: ['fun'] }), accounts, categories)).toBe('Accounts: Cash · Categories: Fun')
  })
})

describe('parseEvent with a cover and a repeat', () => {
  const top = ['food', 'fun']
  const ok = { name: 'Trip', startDate: '2026-12-20', endDate: '2026-12-26', limit: '1000', categoryLimits: [] }
  it('passes the cover (deduplicated) and the repeat through', () => {
    const r = parseEvent({ ...ok, coverAccountIds: ['a', 'a', 'b'], coverCategoryIds: ['food'], repeat: { kind: 'months', months: 4 } }, top)
    expect(r).toMatchObject({ ok: true, value: { cover_accounts: ['a', 'b'], cover_categories: ['food'], repeat: { kind: 'months', months: 4 } } })
  })
  it('refuses a limit outside the chosen categories, a non-category cover and a bad repeat', () => {
    expect(parseEvent({ ...ok, coverCategoryIds: ['food'], categoryLimits: [{ categoryId: 'fun', amount: '5' }] }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, coverCategoryIds: ['food'], categoryLimits: [{ categoryId: 'food', amount: '5' }] }, top)).toMatchObject({ ok: true })
    expect(parseEvent({ ...ok, coverCategoryIds: ['ghost'] }, top)).toMatchObject({ ok: false })
    for (const months of [0, 13, 1.5, NaN]) expect(parseEvent({ ...ok, repeat: { kind: 'months', months } }, top)).toMatchObject({ ok: false })
  })
})

describe('comparison with normal spending', () => {
  // The event starts 2026-12-10. Its 90 baseline days are 2026-09-11 .. 2026-12-09.
  const e = ev({ id: 'E', startDate: '2026-12-10', endDate: '2026-12-14' })
  const rowsOn = (dates: string[], o: Partial<EventTx> = {}): EventTx[] => dates.map((date) => tx({ date, amount_minor: 1000, ...o }))
  const run = (over: Partial<Parameters<typeof compareWithNormal>[0]> = {}) => {
    const rows = over.rows ?? []
    const events = over.events ?? [e]
    return compareWithNormal({ event: e, events, rows, categories: cats, links: linkExpenses(events, [], rows, cats), walletCreated: '2020-01-01', daysShown: 5, spent: 0, spentByCategory: new Map(), ...over })
  }
  it('uses the 90 days before the start, start day excluded', () => {
    const days = baselineDays(e, [e], '2020-01-01')
    expect(days).toHaveLength(90)
    expect(days[0]).toBe('2026-09-11')
    expect(days[89]).toBe('2026-12-09')
  })
  it('leaves out days before the wallet existed', () => {
    expect(baselineDays(e, [e], '2026-12-01')).toHaveLength(9) // 1..9 Dec
    expect(baselineDays(e, [e], '2026-12-10')).toHaveLength(0)
  })
  it('leaves out days inside another event of the wallet', () => {
    const other = ev({ id: 'O', startDate: '2026-11-01', endDate: '2026-11-10' })
    expect(baselineDays(e, [e, other], '2020-01-01')).toHaveLength(80)
    expect(baselineDays(e, [e, other], '2020-01-01')).not.toContain('2026-11-05')
  })
  it('fewer than 7 baseline days says not enough history, 7 compares', () => {
    expect(run({ walletCreated: '2026-12-04' }).kind).toBe('unavailable') // 6 days
    expect(run({ walletCreated: '2026-12-03' }).kind).toBe('ready') // 7 days
  })
  it('normal = the covered spending of the good days; usual for N days is rounded DOWN', () => {
    // 10 baseline days (created Nov 30) with 1000 spent on 3 of them: 3000 / 10 per day, 5 days shown -> 1500.
    const rows = rowsOn(['2026-12-01', '2026-12-02', '2026-12-03'])
    const c = run({ rows, walletCreated: '2026-11-30', spent: 4000 })
    expect(c).toMatchObject({ kind: 'ready', baselineDays: 10, daysShown: 5, total: { spent: 4000, usual: 1500, difference: 2500 } })
    // 3 expenses of 100 over 7 baseline days, 4 days shown: floor(300 * 4 / 7) = 171
    const odd = run({ rows: rowsOn(['2026-12-03', '2026-12-04', '2026-12-05'], { amount_minor: 100 }), walletCreated: '2026-12-03', daysShown: 4, spent: 0 })
    expect(odd).toMatchObject({ kind: 'ready', baselineDays: 7, total: { usual: 171, difference: -171 } })
  })
  it('leaves out expenses outside the cover, income, and expenses that count toward any event', () => {
    const cover = ev({ id: 'E', startDate: '2026-12-10', endDate: '2026-12-14', coverCategoryIds: ['food'], coverAccountIds: ['bank'] })
    const good = rowsOn(['2026-12-01'], { account_id: 'bank', category_id: 'groc' })
    const wrongAccount = rowsOn(['2026-12-02'], { account_id: 'cash' })
    const wrongCategory = rowsOn(['2026-12-03'], { account_id: 'bank', category_id: 'fun' })
    const income = rowsOn(['2026-12-04'], { account_id: 'bank', type: 'income' })
    const added = rowsOn(['2026-12-05'], { account_id: 'bank' }) // added to an event: it counts there, not as normal
    const rows = [...good, ...wrongAccount, ...wrongCategory, ...income, ...added]
    const links = linkExpenses([cover], [adj('E', added[0]!.id, 'added')], rows, cats)
    const c = compareWithNormal({ event: cover, events: [cover], rows, categories: cats, links, walletCreated: '2026-11-30', daysShown: 10, spent: 0, spentByCategory: new Map() })
    expect(c).toMatchObject({ kind: 'ready', baselineDays: 10, total: { usual: 1000 } }) // only the one good expense: 1000 / 10 * 10
  })
  it('an expense counted in ANY event is left out, and the days of another event are left out too', () => {
    const other = ev({ id: 'O', startDate: '2026-11-25', endDate: '2026-11-27' })
    const rows = rowsOn(['2026-11-26', '2026-12-02'])
    const c = run({ events: [e, other], rows, walletCreated: '2026-11-20' })
    // days Nov 20..Dec 9 = 20 minus 3 days of O = 17; only Dec 2 counts
    expect(c).toMatchObject({ kind: 'ready', baselineDays: 17, total: { usual: Math.floor((1000 * 5) / 17) } })
  })
  it('per top-level category: subcategories roll up, event spent sits next to usual, difference both ways', () => {
    const rows = [...rowsOn(['2026-12-01'], { category_id: 'groc', amount_minor: 700 }), ...rowsOn(['2026-12-02'], { category_id: 'fun', amount_minor: 300 })]
    const c = run({ rows, walletCreated: '2026-11-30', daysShown: 10, spent: 2000, spentByCategory: new Map([['food', 1000], ['fun', 100]]) })
    if (c.kind !== 'ready') throw new Error('not ready')
    expect(c.byCategory.get('food')).toEqual({ spent: 1000, usual: 700, difference: 300 })
    expect(c.byCategory.get('fun')).toEqual({ spent: 100, usual: 300, difference: -200 })
    expect(differenceOf({ difference: 300 })).toEqual({ sign: 'more', amount: 300 })
    expect(differenceOf({ difference: -200 })).toEqual({ sign: 'less', amount: 200 })
    expect(differenceOf({ difference: 0 })).toEqual({ sign: 'same', amount: 0 })
  })
  it('multiplies with BigInt: no digit is lost near the safe-integer limit, and an overflow is never shown as a figure', () => {
    const big = Number.MAX_SAFE_INTEGER
    expect(usualFor(big, 1, 1)).toBe(big)
    expect(usualFor(big, 2, 1)).toBeNull()
    expect(usualFor(big, 90, 90)).toBe(big)
    expect(usualFor(9007199254740991, 3, 7)).toBe(Number((9007199254740991n * 3n) / 7n))
    expect(usualFor(10, 3, 0)).toBeNull()
    const huge = rowsOn(['2026-12-01'], { amount_minor: big })
    expect(run({ rows: huge, walletCreated: '2026-11-30', daysShown: 100 }).kind).toBe('unavailable')
  })
  it('previous event of the series: name, dates, budget come with spent total and per category from the same links', () => {
    const prev = ev({ id: 'P', name: 'Trip 2025', startDate: '2025-12-10', endDate: '2025-12-14', limitMinor: 77777 })
    const now = ev({ id: 'E', previousEventId: 'P' })
    const rows = [tx({ date: '2025-12-11', amount_minor: 400, category_id: 'groc' }), tx({ date: '2025-12-12', amount_minor: 100, category_id: 'fun' })]
    const f = previousFigures(now, [prev, now], rows, cats, linkExpenses([prev, now], [], rows, cats))!
    expect(f.event.name).toBe('Trip 2025')
    expect(f.event.limitMinor).toBe(77777)
    expect(f.spent).toBe(500)
    expect(f.byCategory.get('food')).toBe(400)
    expect(previousFigures(ev(), [prev], rows, cats, new Map())).toBeNull()
    expect(previousFigures(ev({ previousEventId: 'gone' }), [prev], rows, cats, new Map())).toBeNull() // the link was cleared by a delete
  })
})
