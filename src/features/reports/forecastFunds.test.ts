import { describe, expect, it } from 'vitest'
import type { FundSkip, FundView, ReservedFund } from '../reserved/reserved'
import { forecastMonths } from './forecast'
import { fundsForecast } from './forecastFunds'

// Reserved funds lines of the Forecast (spec 13.1 report 18). All amounts are made up.

const NOW = new Date(2026, 11, 5) // 5 Dec 2026
const TODAY = '2026-12-05'
const M3 = forecastMonths(NOW)
const M6 = forecastMonths(NOW, 6)
const M12 = forecastMonths(NOW, 12)

const fund = (id: string, o: Partial<ReservedFund> = {}): ReservedFund => ({
  id, wallet_id: 'w1', account_id: 'cash', name: id, target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null,
  created_by: 'A', created_at: '2026-01-01T00:00:00Z', schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null, ...o,
})
/** A monthly schedule of `amount` from `start`. */
const monthly = (amount: number, start: string, end: string | null = null): Partial<ReservedFund> => ({ schedule_amount_minor: amount, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: start, schedule_end_date: end })
const view = (f: ReservedFund, reserved = 0, entryDates: string[] = []): FundView => ({
  fund: f,
  reserved,
  overspent: 0,
  spent: 0,
  progress: null,
  entries: entryDates.map((d, i) => ({ id: `e${i}`, fund_id: f.id, wallet_id: f.wallet_id, kind: 'reserve', amount_minor: 1, entry_date: d, note: null, created_by: 'A', created_at: '', occurrence_date: d, pending: true }) as unknown as FundView['entries'][number]),
  expenses: [],
})
const reserving = (r: ReturnType<typeof fundsForecast>) => r.months.map((m) => m.reserving)
const planned = (r: ReturnType<typeof fundsForecast>) => r.months.map((m) => m.planned)

describe('fundsForecast', () => {
  it('a schedule without a target reserves its amount every month, this month\'s earlier occurrence included', () => {
    const r = fundsForecast([view(fund('f1', monthly(5000, '2026-12-01')))], [], M3, TODAY)
    expect(reserving(r)).toEqual([5000, 5000, 5000])
    expect(planned(r)).toEqual([0, 0, 0])
    expect(r.any).toBe(true)
    expect(r.months.map((m) => m.month)).toEqual(M3)
  })
  it('occurrences before the current month are not counted; the end date stops the schedule', () => {
    const r = fundsForecast([view(fund('f1', monthly(1000, '2026-09-10', '2027-01-31')))], [], M6, TODAY)
    expect(reserving(r)).toEqual([1000, 1000, 0, 0, 0, 0]) // 10 Dec and 10 Jan only
  })
  it('a fund stops at its target across months: each counted occurrence lowers what is left', () => {
    const r = fundsForecast([view(fund('f1', { ...monthly(5000, '2026-12-10'), target_amount_minor: 12000 }), 1000)], [], M6, TODAY)
    expect(reserving(r)).toEqual([5000, 5000, 1000, 0, 0, 0]) // left 11000: 5000, 5000, then 1000
    const full = fundsForecast([view(fund('f1', { ...monthly(5000, '2026-12-10'), target_amount_minor: 12000 }), 12000)], [], M6, TODAY)
    expect(reserving(full)).toEqual([0, 0, 0, 0, 0, 0]) // fully reserved: none
    const over = fundsForecast([view(fund('f1', { ...monthly(5000, '2026-12-10'), target_amount_minor: 12000 }), 15000)], [], M3, TODAY)
    expect(reserving(over)).toEqual([0, 0, 0])
  })
  it('weekly schedules count every unhandled occurrence of the month', () => {
    const weekly: Partial<ReservedFund> = { schedule_amount_minor: 100, schedule_frequency: 'weekly', schedule_interval: 1, schedule_start_date: '2026-12-02', schedule_end_date: null }
    const r = fundsForecast([view(fund('f1', weekly))], [], M3, TODAY)
    expect(reserving(r)).toEqual([500, 400, 400]) // Dec 2, 9, 16, 23, 30; Jan 6, 13, 20, 27; Feb 3, 10, 17, 24
  })
  it('an occurrence with an entry (also one waiting on this device) or a skip is handled; others still count', () => {
    const f = fund('f1', monthly(5000, '2026-12-01'))
    const skips: FundSkip[] = [{ fund_id: 'f1', occurrence_date: '2027-01-01' }]
    const r = fundsForecast([view(f, 0, ['2026-12-01'])], skips, M3, TODAY)
    expect(reserving(r)).toEqual([0, 0, 5000])
    // a skip of another fund does not hide this one
    expect(reserving(fundsForecast([view(f)], [{ fund_id: 'other', occurrence_date: '2026-12-01' }], M3, TODAY))).toEqual([5000, 5000, 5000])
    // a handled occurrence leaves more of the target for the later ones, which are lowered by what is left
    const t = fund('f2', { ...monthly(5000, '2026-12-01'), target_amount_minor: 9000 })
    expect(reserving(fundsForecast([view(t, 4000, ['2026-12-01'])], [], M3, TODAY))).toEqual([0, 5000, 0])
  })
  it('a fund whose target date falls in the horizon is planned in that month at its Reserved then; no date or an earlier one is not listed', () => {
    const f = fund('f1', { ...monthly(5000, '2026-12-01'), target_amount_minor: 100000, target_date: '2027-02-15' })
    const r = fundsForecast([view(f, 2000)], [], M6, TODAY)
    expect(reserving(r)).toEqual([5000, 5000, 5000, 5000, 5000, 5000])
    expect(planned(r)).toEqual([0, 0, 2000 + 15000, 0, 0, 0]) // today's Reserved + 1 Dec, 1 Jan and 1 Feb; the later ones are after the date
    const noDate = fundsForecast([view(fund('f2', monthly(5000, '2026-12-01')), 3000)], [], M6, TODAY)
    expect(planned(noDate)).toEqual([0, 0, 0, 0, 0, 0])
    const before = fundsForecast([view(fund('f3', { target_date: '2026-11-30' }), 3000)], [], M6, TODAY)
    expect(planned(before)).toEqual([0, 0, 0, 0, 0, 0])
    expect(before.any).toBe(false)
    const beyond = fundsForecast([view(fund('f4', { target_date: '2027-08-01' }), 3000)], [], M6, TODAY)
    expect(planned(beyond)).toEqual([0, 0, 0, 0, 0, 0])
    expect(beyond.any).toBe(false)
  })
  it('a target date this month is planned this month; a fund without a schedule plans its Reserved only', () => {
    const r = fundsForecast([view(fund('f1', { target_date: '2026-12-28' }), 7000)], [], M3, TODAY)
    expect(planned(r)).toEqual([7000, 0, 0])
    expect(reserving(r)).toEqual([0, 0, 0])
    expect(r.any).toBe(true)
  })
  it('a fully reserved fund still plans its Reserved at the target date but reserves nothing more', () => {
    const f = fund('f1', { ...monthly(5000, '2026-12-01'), target_amount_minor: 20000, target_date: '2027-01-20' })
    const r = fundsForecast([view(f, 20000)], [], M3, TODAY)
    expect(reserving(r)).toEqual([0, 0, 0])
    expect(planned(r)).toEqual([0, 20000, 0])
  })
  it('the funds of several views add up per month and `any` is true when one has a schedule or a date', () => {
    const r = fundsForecast([view(fund('a', monthly(1000, '2026-12-01'))), view(fund('b', monthly(250, '2026-12-20'))), view(fund('c'))], [], M3, TODAY)
    expect(reserving(r)).toEqual([1250, 1250, 1250])
    expect(fundsForecast([view(fund('c'))], [], M3, TODAY).any).toBe(false)
    expect(fundsForecast([], undefined, M3, TODAY)).toEqual({ months: M3.map((month) => ({ month, reserving: 0, planned: 0 })), any: false, reservedNow: 0 })
  })
  it('a 12-month horizon crosses the year end', () => {
    const f = fund('f1', { ...monthly(100, '2026-12-31'), target_amount_minor: 100000, target_date: '2027-11-30' })
    const r = fundsForecast([view(f, 50)], undefined, M12, TODAY)
    expect(r.months).toHaveLength(12)
    expect(reserving(r)).toEqual(Array(12).fill(100))
    expect(planned(r)[11]).toBe(50 + 12 * 100) // 31 Dec to 30 Nov: twelve occurrences up to the target date
  })
  it('never changes with the order of the funds and tolerates an empty horizon', () => {
    const a = view(fund('a', monthly(1000, '2026-12-01')))
    const b = view(fund('b', { ...monthly(500, '2026-12-02'), target_amount_minor: 700 }))
    expect(fundsForecast([a, b], [], M3, TODAY)).toEqual(fundsForecast([b, a], [], M3, TODAY))
    expect(fundsForecast([a], [], [], TODAY)).toEqual({ months: [], any: false, reservedNow: 0 })
  })
})
