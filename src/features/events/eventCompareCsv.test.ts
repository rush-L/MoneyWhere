import { describe, expect, it } from 'vitest'
import type { CompareTotals, EventComparison } from './eventCompareMany'
import { comparisonCategoriesCsv, comparisonFilenames, comparisonTotalsCsv, eventsReportCsv } from './eventCompareCsv'
import type { WalletEvent } from './events'

const ev = (id: string, name: string, start: string, end: string): WalletEvent => ({ id, walletId: 'w1', name, startDate: start, endDate: end, limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null }) as unknown as WalletEvent
const tot = (e: WalletEvent, o: Partial<CompareTotals> = {}): CompareTotals => ({ event: e, days: 10, status: 'ended', budget: 100000, spent: 45350, remaining: 54650, over: false, threshold: 'normal', percentUsed: 45.35, dailyAverage: 4535, ...o })
const lines = (csv: string) => csv.replace('﻿', '').split('\r\n').filter(Boolean)

describe('comparison CSVs', () => {
  const trip = ev('a', 'Trip', '2027-03-01', '2027-03-10')
  const xmas = ev('b', '=Xmas, home', '2026-12-20', '2026-12-26')
  it('totals: header, the shown percentage, negative left when over, empty while Upcoming, formula guard and quoting', () => {
    const csv = comparisonTotalsCsv([tot(trip), tot(xmas, { status: 'upcoming', spent: 0, remaining: 100000, percentUsed: null, dailyAverage: null }), tot(trip, { spent: 120000, remaining: -20000, over: true, threshold: 'exceeded', percentUsed: 120 })])
    expect(csv.startsWith('﻿')).toBe(true)
    expect(lines(csv)).toEqual([
      'event,start_date,end_date,days,status,budget,spent,left,used_percent,daily_average,currency',
      'Trip,2027-03-01,2027-03-10,10,Ended,1000.00,453.50,546.50,45.3,45.35,PHP',
      `"'=Xmas, home",2026-12-20,2026-12-26,10,Upcoming,1000.00,0.00,1000.00,,,PHP`,
      'Trip,2027-03-01,2027-03-10,10,Ended,1000.00,1200.00,-200.00,120.0,45.35,PHP',
    ])
  })
  it('by category: one row per category and event in table order, Uncategorized, empty limit', () => {
    const cmp: EventComparison = {
      totals: [tot(trip), tot(xmas)],
      byCategory: [
        { categoryId: 'food', cells: [{ spent: 30000, limit: 50000 }, { spent: 0, limit: null }] },
        { categoryId: null, cells: [{ spent: 500, limit: null }, { spent: 0, limit: null }] },
      ],
    }
    expect(lines(comparisonCategoriesCsv(cmp, (id) => (id === 'food' ? 'Food' : '?')))).toEqual([
      'category,event,spent,limit,currency',
      'Food,Trip,300.00,500.00,PHP',
      `Food,"'=Xmas, home",0.00,,PHP`,
      'Uncategorized,Trip,5.00,,PHP',
      `Uncategorized,"'=Xmas, home",0.00,,PHP`,
    ])
  })
  it('file names use the oldest start and the newest end', () => {
    expect(comparisonFilenames([tot(trip), tot(xmas)])).toEqual({ totals: 'moneywhere-event-comparison-2026-12-20-to-2027-03-10.csv', categories: 'moneywhere-event-comparison-categories-2026-12-20-to-2027-03-10.csv' })
  })
  it('the Events report CSV adds the wallet first', () => {
    expect(lines(eventsReportCsv([{ walletName: 'Family', totals: tot(trip) }]))).toEqual([
      'wallet,event,start_date,end_date,days,status,budget,spent,left,used_percent,daily_average,currency',
      'Family,Trip,2027-03-01,2027-03-10,10,Ended,1000.00,453.50,546.50,45.3,45.35,PHP',
    ])
  })
})
