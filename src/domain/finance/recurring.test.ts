import { describe, expect, it } from 'vitest'
import {
  addDays, classifyOccurrences, isCalendarDate, nextOccurrenceOnOrAfter, occurrenceAt, occurrenceKey, occurrencesUpTo,
  type RecurringRuleRef, type RecurringSchedule,
} from './recurring'

const sched = (o: Partial<RecurringSchedule> & Pick<RecurringSchedule, 'frequency' | 'startDate'>): RecurringSchedule => ({ interval: 1, endDate: null, ...o })
const rule = (id: string, o: Partial<RecurringSchedule> & Pick<RecurringSchedule, 'frequency' | 'startDate'>, paused = false): RecurringRuleRef => ({ id, paused, ...sched(o) })

describe('dates', () => {
  it('validates calendar days', () => {
    expect(isCalendarDate('2026-02-28')).toBe(true)
    expect(isCalendarDate('2028-02-29')).toBe(true)
    expect(isCalendarDate('2026-02-29')).toBe(false)
    expect(isCalendarDate('2026-13-01')).toBe(false)
    expect(isCalendarDate('2026-1-01')).toBe(false)
    expect(isCalendarDate('')).toBe(false)
  })
  it('adds days across month, year and leap boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01')
    expect(addDays('2026-12-05', 7)).toBe('2026-12-12')
    expect(addDays('2026-12-05', 400)).toBe('2028-01-09')
  })
  it('throws on a bad date', () => {
    expect(() => addDays('nope', 1)).toThrow()
  })
})

describe('weekly', () => {
  it('repeats on the start weekday', () => {
    expect(occurrencesUpTo(sched({ frequency: 'weekly', startDate: '2026-12-01' }), '2026-12-31')).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'])
  })
  it('honours the interval and crosses the year change', () => {
    expect(occurrencesUpTo(sched({ frequency: 'weekly', interval: 2, startDate: '2026-12-14' }), '2027-01-31')).toEqual(['2026-12-14', '2026-12-28', '2027-01-11', '2027-01-25'])
  })
})

describe('monthly', () => {
  it('clamps to the last day and returns to the original day', () => {
    const s = sched({ frequency: 'monthly', startDate: '2027-01-31' })
    expect(occurrencesUpTo(s, '2027-05-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  })
  it('uses Feb 29 in a leap year', () => {
    expect(occurrencesUpTo(sched({ frequency: 'monthly', startDate: '2028-01-30' }), '2028-03-31')).toEqual(['2028-01-30', '2028-02-29', '2028-03-30'])
  })
  it('day 29 and 30 clamp in February', () => {
    expect(occurrenceAt(sched({ frequency: 'monthly', startDate: '2027-01-29' }), 1)).toBe('2027-02-28')
    expect(occurrenceAt(sched({ frequency: 'monthly', startDate: '2027-01-30' }), 1)).toBe('2027-02-28')
    expect(occurrenceAt(sched({ frequency: 'monthly', startDate: '2027-01-30' }), 2)).toBe('2027-03-30')
  })
  it('every N months, across the year change', () => {
    expect(occurrencesUpTo(sched({ frequency: 'monthly', interval: 3, startDate: '2026-11-15' }), '2027-12-31')).toEqual(['2026-11-15', '2027-02-15', '2027-05-15', '2027-08-15', '2027-11-15'])
    expect(occurrencesUpTo(sched({ frequency: 'monthly', startDate: '2026-11-01' }), '2027-02-01')).toEqual(['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01'])
  })
  it('interval 12 months equals yearly on a normal day', () => {
    expect(occurrencesUpTo(sched({ frequency: 'monthly', interval: 12, startDate: '2026-03-10' }), '2028-12-31')).toEqual(['2026-03-10', '2027-03-10', '2028-03-10'])
  })
})

describe('yearly', () => {
  it('Feb 29 falls on Feb 28 in non-leap years and returns in leap years', () => {
    const s = sched({ frequency: 'yearly', startDate: '2028-02-29' })
    expect(occurrencesUpTo(s, '2032-12-31')).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
  })
  it('every N years', () => {
    expect(occurrencesUpTo(sched({ frequency: 'yearly', interval: 2, startDate: '2026-06-15' }), '2031-01-01')).toEqual(['2026-06-15', '2028-06-15', '2030-06-15'])
  })
})

describe('end date and next occurrence', () => {
  it('the end date is the last possible occurrence (inclusive)', () => {
    const s = sched({ frequency: 'monthly', startDate: '2026-10-05', endDate: '2027-01-05' })
    expect(occurrencesUpTo(s, '2030-01-01')).toEqual(['2026-10-05', '2026-11-05', '2026-12-05', '2027-01-05'])
    expect(occurrencesUpTo(sched({ frequency: 'monthly', startDate: '2026-10-05', endDate: '2027-01-04' }), '2030-01-01')).toHaveLength(3)
  })
  it('nothing before the start date', () => {
    expect(occurrencesUpTo(sched({ frequency: 'weekly', startDate: '2027-01-01' }), '2026-12-31')).toEqual([])
  })
  it('finds the next occurrence on or after a date, or null past the end', () => {
    const s = sched({ frequency: 'monthly', startDate: '2026-01-15', endDate: '2026-12-15' })
    expect(nextOccurrenceOnOrAfter(s, '2026-03-15')).toBe('2026-03-15')
    expect(nextOccurrenceOnOrAfter(s, '2026-03-16')).toBe('2026-04-15')
    expect(nextOccurrenceOnOrAfter(s, '2026-01-01')).toBe('2026-01-15')
    expect(nextOccurrenceOnOrAfter(s, '2026-12-16')).toBeNull()
  })
})

describe('classifyOccurrences', () => {
  const today = '2026-12-05'
  it('lists due (oldest first) with an overdue marker, then upcoming within 7 days', () => {
    const r = [rule('a', { frequency: 'monthly', startDate: '2026-10-05' }), rule('b', { frequency: 'weekly', startDate: '2026-12-12' })]
    const out = classifyOccurrences(r, new Set(), today)
    expect(out.due).toEqual([
      { ruleId: 'a', date: '2026-10-05', overdue: true },
      { ruleId: 'a', date: '2026-11-05', overdue: true },
      { ruleId: 'a', date: '2026-12-05', overdue: false }, // today is due but not overdue
    ])
    expect(out.upcoming).toEqual([{ ruleId: 'b', date: '2026-12-12', overdue: false }]) // today + 7 is included
    expect(out.earlierTotal).toBe(0)
  })
  it('excludes handled occurrences (transaction, outbox item or skip) and not anything else', () => {
    const r = [rule('a', { frequency: 'monthly', startDate: '2026-10-05' })]
    const out = classifyOccurrences(r, new Set([occurrenceKey('a', '2026-11-05'), occurrenceKey('other', '2026-10-05')]), today)
    expect(out.due.map((d) => d.date)).toEqual(['2026-10-05', '2026-12-05'])
  })
  it('a handled occurrence comes back when it is no longer handled', () => {
    const r = [rule('a', { frequency: 'monthly', startDate: '2026-12-05' })]
    expect(classifyOccurrences(r, new Set([occurrenceKey('a', '2026-12-05')]), today).due).toEqual([])
    expect(classifyOccurrences(r, new Set(), today).due).toHaveLength(1)
  })
  it('a date 8 days ahead is not upcoming', () => {
    const r = [rule('a', { frequency: 'monthly', startDate: '2026-12-13' })]
    expect(classifyOccurrences(r, new Set(), today).upcoming).toEqual([])
  })
  it('a paused rule produces nothing; dates after the end date never appear', () => {
    expect(classifyOccurrences([rule('a', { frequency: 'weekly', startDate: '2026-10-01' }, true)], new Set(), today)).toEqual({ due: [], upcoming: [], earlier: {}, earlierTotal: 0 })
    const ended = classifyOccurrences([rule('a', { frequency: 'monthly', startDate: '2026-10-05', endDate: '2026-11-05' })], new Set(), today)
    expect(ended.due.map((d) => d.date)).toEqual(['2026-10-05', '2026-11-05'])
    expect(ended.upcoming).toEqual([])
  })
  it('lists only the 12 most recent due occurrences per rule and counts the earlier ones', () => {
    const r = [rule('a', { frequency: 'weekly', startDate: '2026-04-03' }), rule('b', { frequency: 'monthly', startDate: '2026-11-05' })]
    const out = classifyOccurrences(r, new Set(), today)
    const a = out.due.filter((d) => d.ruleId === 'a')
    expect(a).toHaveLength(12)
    expect(a[11]!.date).toBe('2026-12-04')
    expect(out.earlier['a']).toBe(out.earlierTotal)
    expect(out.earlier['a']).toBeGreaterThan(0)
    expect(out.earlier['b']).toBeUndefined()
    expect(out.due.filter((d) => d.ruleId === 'b')).toHaveLength(2) // other rules are not capped by this one
    // 2026-04-03 .. 2026-12-04 is 36 weekly dates; 12 listed
    expect(out.earlier['a']).toBe(36 - 12)
  })
  it('the cap counts unhandled occurrences only', () => {
    const r = [rule('a', { frequency: 'weekly', startDate: '2026-09-04' })] // 14 Fridays up to 2026-12-04, plus upcoming 12-11 (beyond +7? no)
    const all = occurrencesUpTo(r[0]!, today)
    const handled = new Set(all.slice(0, 3).map((d) => occurrenceKey('a', d)))
    const out = classifyOccurrences(r, handled, today)
    expect(out.due).toHaveLength(all.length - 3)
    expect(out.earlierTotal).toBe(Math.max(0, all.length - 3 - 12))
  })
  it('crosses a year change', () => {
    const r = [rule('a', { frequency: 'monthly', startDate: '2026-12-31' })]
    const out = classifyOccurrences(r, new Set(), '2026-12-28')
    expect(out.upcoming).toEqual([{ ruleId: 'a', date: '2026-12-31', overdue: false }])
    expect(classifyOccurrences(r, new Set(), '2027-01-31').due.map((d) => d.date)).toEqual(['2026-12-31', '2027-01-31'])
  })
  it('produces no occurrences and creates nothing for a rule that has not started', () => {
    const out = classifyOccurrences([rule('a', { frequency: 'monthly', startDate: '2027-06-01' })], new Set(), today)
    expect(out.due).toEqual([])
    expect(out.upcoming).toEqual([])
  })
})
