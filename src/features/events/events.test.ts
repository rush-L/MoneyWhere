import { describe, expect, it } from 'vitest'
import {
  addDays, canEndNow, daysBetween, daysLeft, daysLeftLabel, eventFromRow, eventProgress, eventStatus, eventSummary, findOverlap, groupEvents, inWindow,
  isIsoDate, localDate, parseEvent, parseEventAmount, OVER_TOTAL_NOTE, type EventTx, type WalletEvent,
} from './events'

const cats = [
  { id: 'food', parentId: null }, { id: 'groc', parentId: 'food' }, { id: 'fun', parentId: null }, { id: 'salary', parentId: null },
]
const ev = (o: Partial<WalletEvent> = {}): WalletEvent => ({ id: 'e1', walletId: 'w', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o })
let n = 0
const tx = (o: Partial<EventTx> & { date: string; amount_minor: number }): EventTx => ({ id: `t${++n}`, type: 'expense', category_id: 'food', paid_by_user_id: 'u1', ...o })
const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min, 0)

describe('dates', () => {
  it('localDate uses the device calendar day', () => {
    expect(localDate(local(2026, 12, 5, 23, 59))).toBe('2026-12-05')
    expect(localDate(local(2026, 12, 6, 0, 0))).toBe('2026-12-06')
  })
  it('isIsoDate accepts real calendar dates only', () => {
    expect(isIsoDate('2028-02-29')).toBe(true)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('2026-1-01')).toBe(false)
    expect(isIsoDate('')).toBe(false)
  })
  it('counts and adds days across month and year ends', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3)
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28')
  })
})

describe('status from the local date', () => {
  const e = ev()
  it('start day: 23:59 the day before is Upcoming, 00:00 on the day is Active', () => {
    expect(eventStatus(e, local(2026, 12, 9, 23, 59))).toBe('upcoming')
    expect(eventStatus(e, local(2026, 12, 10, 0, 0))).toBe('active')
  })
  it('end day: 23:59 on the end date is Active, 00:00 the next day is Ended', () => {
    expect(eventStatus(e, local(2026, 12, 14, 23, 59))).toBe('active')
    expect(eventStatus(e, local(2026, 12, 15, 0, 0))).toBe('ended')
  })
  it('a one-day event is Active all that day', () => {
    const one = ev({ startDate: '2026-12-10', endDate: '2026-12-10' })
    expect(eventStatus(one, local(2026, 12, 10, 0, 0))).toBe('active')
    expect(eventStatus(one, local(2026, 12, 10, 23, 59))).toBe('active')
  })
  it('days left: N days left, 1 day left and Last day on the end date', () => {
    expect(daysLeft(e, local(2026, 12, 11))).toBe(3)
    expect(daysLeftLabel(e, local(2026, 12, 11))).toBe('3 days left')
    expect(daysLeftLabel(e, local(2026, 12, 13))).toBe('1 day left')
    expect(daysLeftLabel(e, local(2026, 12, 14, 23, 59))).toBe('Last day')
  })
  it('End now is for Active events only', () => {
    expect(canEndNow(e, local(2026, 12, 9))).toBe(false)
    expect(canEndNow(e, local(2026, 12, 12))).toBe(true)
    expect(canEndNow(e, local(2026, 12, 15))).toBe(false)
  })
})

describe('window and linking', () => {
  const e = ev()
  it('both ends count; the day before and after do not', () => {
    expect(inWindow('2026-12-09', e)).toBe(false)
    expect(inWindow('2026-12-10', e)).toBe(true)
    expect(inWindow('2026-12-14', e)).toBe(true)
    expect(inWindow('2026-12-15', e)).toBe(false)
    const p = eventProgress(e, [tx({ date: '2026-12-09', amount_minor: 1 }), tx({ date: '2026-12-10', amount_minor: 10 }), tx({ date: '2026-12-14', amount_minor: 100 }), tx({ date: '2026-12-15', amount_minor: 1000 })], cats)
    expect(p.total.spent).toBe(110)
  })
  it('only expenses count; income and transfers never do', () => {
    const p = eventProgress(e, [
      tx({ date: '2026-12-11', amount_minor: 500 }),
      tx({ date: '2026-12-11', amount_minor: 9999, type: 'income', category_id: 'salary' }),
      tx({ date: '2026-12-11', amount_minor: 7777, type: 'transfer', category_id: null }),
    ], cats)
    expect(p.total.spent).toBe(500)
  })
  it('moving a transaction date out of the window removes it', () => {
    const t = tx({ date: '2026-12-12', amount_minor: 300 })
    expect(eventProgress(e, [t], cats).total.spent).toBe(300)
    expect(eventProgress(e, [{ ...t, date: '2026-12-20' }], cats).total.spent).toBe(0)
    expect(eventProgress(e, [{ ...t, type: 'income' }], cats).total.spent).toBe(0)
  })
})

describe('progress and thresholds', () => {
  const status = (spent: number, limit = 1000) => eventProgress(ev({ limitMinor: limit }), spent ? [tx({ date: '2026-12-11', amount_minor: spent })] : [], cats).total
  it('0, below 80%, exactly 80%, just below 100%, exactly 100% and over', () => {
    expect(status(0)).toMatchObject({ status: 'normal', remaining: 1000, percentUsed: 0 })
    expect(status(799).status).toBe('normal')
    expect(status(800).status).toBe('warning')
    expect(status(999).status).toBe('warning')
    expect(status(1000)).toMatchObject({ status: 'exceeded', remaining: 0 })
    expect(status(1250)).toMatchObject({ status: 'exceeded', remaining: -250, over: true })
  })
  it('category limits roll subcategories up to the top-level category and carry their own status', () => {
    const e = ev({ categoryLimits: [{ categoryId: 'food', limitMinor: 1000 }, { categoryId: 'fun', limitMinor: 500 }] })
    const p = eventProgress(e, [
      tx({ date: '2026-12-11', amount_minor: 400, category_id: 'groc' }),
      tx({ date: '2026-12-12', amount_minor: 400, category_id: 'food' }),
      tx({ date: '2026-12-12', amount_minor: 50, category_id: 'fun' }),
    ], cats)
    const food = p.limits.find((l) => l.categoryId === 'food')!
    expect(food).toMatchObject({ spent: 800, budget: 1000, status: 'warning' })
    expect(p.limits.find((l) => l.categoryId === 'fun')).toMatchObject({ spent: 50, status: 'normal' })
    expect(p.limits[0]!.categoryId).toBe('food') // most used first
    expect(p.total.spent).toBe(850)
  })
  it('flags category limits that add up to more than the event budget, and not otherwise', () => {
    const over = ev({ limitMinor: 1000, categoryLimits: [{ categoryId: 'food', limitMinor: 600 }, { categoryId: 'fun', limitMinor: 401 }] })
    const same = ev({ limitMinor: 1000, categoryLimits: [{ categoryId: 'food', limitMinor: 600 }, { categoryId: 'fun', limitMinor: 400 }] })
    expect(eventProgress(over, [], cats).limitsExceedTotal).toBe(true)
    expect(eventProgress(same, [], cats).limitsExceedTotal).toBe(false)
    expect(eventProgress(ev(), [], cats).limitsExceedTotal).toBe(false)
    expect(OVER_TOTAL_NOTE).toBe('Category limits add up to more than the event budget')
  })
})

describe('summary', () => {
  const e = ev({ startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 10000, categoryLimits: [{ categoryId: 'fun', limitMinor: 2000 }] })
  const rows: EventTx[] = [
    tx({ id: 'a', date: '2026-12-10', amount_minor: 3000, category_id: 'food', paid_by_user_id: 'u1' }),
    tx({ id: 'b', date: '2026-12-10', amount_minor: 1000, category_id: 'groc', paid_by_user_id: 'u2' }),
    tx({ id: 'c', date: '2026-12-12', amount_minor: 3000, category_id: 'food', paid_by_user_id: null }),
    tx({ id: 'd', date: '2026-12-12', amount_minor: 500, category_id: 'fun', paid_by_user_id: 'u1' }),
    tx({ id: 'e', date: '2026-12-13', amount_minor: 300, category_id: 'gone', paid_by_user_id: 'u1' }),
    tx({ id: 'f', date: '2026-12-13', amount_minor: 200, category_id: 'food', paid_by_user_id: 'u2' }),
    tx({ id: 'g', date: '2026-12-14', amount_minor: 100, category_id: 'food', paid_by_user_id: 'u1' }),
    tx({ id: 'inc', date: '2026-12-11', amount_minor: 70000, type: 'income', category_id: 'salary', paid_by_user_id: 'u1' }),
    tx({ id: 'out', date: '2026-12-20', amount_minor: 5, category_id: 'food' }),
  ]
  it('ended: whole period by day, average over every day, totals match the progress', () => {
    const s = eventSummary(e, rows, cats, local(2026, 12, 20))
    expect(s.progress.total.spent).toBe(8100)
    expect(s.byDay.map((d) => d.date)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'])
    expect(s.byDay.map((d) => d.spent)).toEqual([4000, 0, 3500, 500, 100])
    expect(s.byDay.reduce((a, d) => a + d.spent, 0)).toBe(s.progress.total.spent)
    expect(s.dailyAverage).toBe(1620) // 8100 / 5
  })
  it('active: days up to today only, average over those days', () => {
    const s = eventSummary(e, rows, cats, local(2026, 12, 11, 9))
    expect(s.byDay.map((d) => d.date)).toEqual(['2026-12-10', '2026-12-11'])
    expect(s.dailyAverage).toBe(2000) // 4000 / 2
  })
  it('upcoming: no days and no average', () => {
    const s = eventSummary(e, rows, cats, local(2026, 12, 1))
    expect(s.byDay).toEqual([])
    expect(s.dailyAverage).toBeNull()
  })
  it('by category: highest first, rolled up, zero-spend categories left out unless limited', () => {
    const noFun = eventSummary(ev({ categoryLimits: [] }), rows.filter((r) => r.category_id !== 'fun'), cats, local(2026, 12, 20))
    expect(noFun.byCategory.map((c) => c.categoryId)).toEqual(['food'])
    const s = eventSummary(e, rows, cats, local(2026, 12, 20))
    expect(s.byCategory.map((c) => [c.categoryId, c.spent])).toEqual([['food', 7300], ['fun', 500]])
    expect(s.byCategory[1]!.line).toMatchObject({ budget: 2000, status: 'normal' })
    expect(s.byCategory[0]!.line).toBeNull()
    expect(s.uncategorized).toBe(300) // the unknown category is still in the total
    const limitOnly = eventSummary(e, rows.filter((r) => r.category_id !== 'fun'), cats, local(2026, 12, 20))
    expect(limitOnly.byCategory.map((c) => [c.categoryId, c.spent])).toEqual([['food', 7300], ['fun', 0]])
  })
  it('by payer: highest first, an anonymized payer is its own null bucket', () => {
    const s = eventSummary(e, rows, cats, local(2026, 12, 20))
    expect(s.byPayer).toEqual([{ payerId: 'u1', spent: 3900 }, { payerId: 'u2', spent: 1200 }, { payerId: null, spent: 3000 }].sort((a, b) => b.spent - a.spent))
    expect(s.byPayer.reduce((a, p) => a + p.spent, 0)).toBe(8100)
  })
  it('top five: largest first, ties by earlier date; income and out-of-window rows excluded', () => {
    const many = [10, 20, 20, 20, 30, 5, 1].map((amount, i) => tx({ id: `m${i}`, date: `2026-12-1${i % 5}`, amount_minor: amount }))
    const s = eventSummary(ev(), [...many, tx({ id: 'bigincome', date: '2026-12-11', amount_minor: 9_999_999, type: 'income' })], cats, local(2026, 12, 20))
    expect(s.top.map((t) => t.amount_minor)).toEqual([30, 20, 20, 20, 10])
    const twenties = s.top.filter((t) => t.amount_minor === 20).map((t) => t.date)
    expect([...twenties].sort()).toEqual(twenties)
    expect(s.top).toHaveLength(5)
  })
  it('income is its own total and never offsets spending', () => {
    const s = eventSummary(e, rows, cats, local(2026, 12, 20))
    expect(s.income).toBe(70000)
    expect(s.progress.total.spent).toBe(8100)
  })
  it('stays exact in integer minor units (no float drift)', () => {
    const s = eventSummary(ev(), [tx({ date: '2026-12-10', amount_minor: 10 }), tx({ date: '2026-12-10', amount_minor: 20 })], cats, local(2026, 12, 20))
    expect(s.progress.total.spent).toBe(30)
    expect(s.dailyAverage).toBe(6)
  })
})

describe('grouping and overlap', () => {
  const a = ev({ id: 'a', startDate: '2026-12-01', endDate: '2026-12-03' })
  const b = ev({ id: 'b', startDate: '2026-12-10', endDate: '2026-12-14' })
  const c = ev({ id: 'c', startDate: '2027-01-05', endDate: '2027-01-06' })
  const d = ev({ id: 'd', startDate: '2027-02-05', endDate: '2027-02-06' })
  const old = ev({ id: 'old', startDate: '2026-06-01', endDate: '2026-06-05' })
  it('groups Active, Upcoming, Ended, each newest first', () => {
    const g = groupEvents([old, a, d, b, c], local(2026, 12, 11))
    expect(g.active.map((e) => e.id)).toEqual(['b'])
    expect(g.upcoming.map((e) => e.id)).toEqual(['d', 'c'])
    expect(g.ended.map((e) => e.id)).toEqual(['a', 'old'])
  })
  it('detects any shared day, including end = other start, and ignores the edited event', () => {
    expect(findOverlap([b], '2026-12-14', '2026-12-20')?.id).toBe('b')
    expect(findOverlap([b], '2026-12-05', '2026-12-10')?.id).toBe('b')
    expect(findOverlap([b], '2026-12-11', '2026-12-12')?.id).toBe('b')
    expect(findOverlap([b], '2026-12-01', '2026-12-31')?.id).toBe('b')
    expect(findOverlap([b], '2026-12-15', '2026-12-20')).toBeUndefined()
    expect(findOverlap([b], '2026-12-05', '2026-12-09')).toBeUndefined()
    expect(findOverlap([b], '2026-12-10', '2026-12-14', 'b')).toBeUndefined()
  })
})

describe('rows', () => {
  it('builds an event from its rows, attaching only its own limits', () => {
    const e = eventFromRow(
      { id: 'e1', wallet_id: 'w', name: 'Trip', start_date: '2026-12-10', end_date: '2026-12-14', limit_minor: 5 },
      [{ event_id: 'e1', wallet_id: 'w', category_id: 'b', limit_minor: 2 }, { event_id: 'e2', wallet_id: 'w', category_id: 'x', limit_minor: 9 }, { event_id: 'e1', wallet_id: 'w', category_id: 'a', limit_minor: 3 }],
    )
    expect(e.categoryLimits).toEqual([{ categoryId: 'a', limitMinor: 3 }, { categoryId: 'b', limitMinor: 2 }])
    expect(e.limitMinor).toBe(5)
  })
})

describe('parseEvent', () => {
  const ok = { name: '  Christmas  ', startDate: '2026-12-20', endDate: '2026-12-26', limit: '10,000'.replace(',', ''), categoryLimits: [] }
  const top = ['food', 'fun']
  it('parses a valid event into integer minor units and trims the name', () => {
    const r = parseEvent({ ...ok, limit: '10000.50', categoryLimits: [{ categoryId: 'food', amount: '250' }, { categoryId: '', amount: '' }] }, top)
    expect(r).toEqual({ ok: true, value: { name: 'Christmas', start_date: '2026-12-20', end_date: '2026-12-26', limit_minor: 1000050, category_limits: [{ category_id: 'food', limit_minor: 25000 }], cover_accounts: [], cover_categories: [], repeat: null } })
  })
  it('refuses a bad name, dates and budget', () => {
    expect(parseEvent({ ...ok, name: '   ' }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, name: 'x'.repeat(61) }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, name: 'x'.repeat(60) }, top)).toMatchObject({ ok: true })
    expect(parseEvent({ ...ok, startDate: '' }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, endDate: '2026-02-30' }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, endDate: '2026-12-19' }, top)).toMatchObject({ ok: false, error: 'The end date cannot be before the start date.' })
    expect(parseEvent({ ...ok, endDate: '2026-12-20' }, top)).toMatchObject({ ok: true }) // one day
    expect(parseEvent({ ...ok, limit: '0' }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, limit: '-5' }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, limit: 'abc' }, top)).toMatchObject({ ok: false })
  })
  it('refuses an amount that overflows safe integers', () => {
    expect(typeof parseEventAmount('99999999999999999999')).toBe('string')
  })
  it('category limits: top-level only, each above zero, one per category', () => {
    expect(parseEvent({ ...ok, categoryLimits: [{ categoryId: 'groc', amount: '5' }] }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, categoryLimits: [{ categoryId: 'food', amount: '0' }] }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, categoryLimits: [{ categoryId: 'food', amount: '' }] }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, categoryLimits: [{ categoryId: '', amount: '5' }] }, top)).toMatchObject({ ok: false })
    expect(parseEvent({ ...ok, categoryLimits: [{ categoryId: 'food', amount: '5' }, { categoryId: 'food', amount: '6' }] }, top)).toMatchObject({ ok: false })
  })
  it('does not refuse limits that add up to more than the budget', () => {
    expect(parseEvent({ ...ok, limit: '100', categoryLimits: [{ categoryId: 'food', amount: '80' }, { categoryId: 'fun', amount: '80' }] }, top)).toMatchObject({ ok: true })
  })
})
