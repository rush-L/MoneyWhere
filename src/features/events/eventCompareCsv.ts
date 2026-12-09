import { percentLabel } from '../../ui/budgetStatus'
import { buildCsv, moneyCell, numberCell, type CsvCell } from '../reports/csv'
import type { CompareTotals, EventComparison } from './eventCompareMany'
import { STATUS_LABEL } from './events'

/**
 * CSVs of comparing events (spec 12.2) and of the Events report (spec 13.1 report 17). Pure: the text only, built from the same
 * comparison figures the screen shows (report 10 format: byte-order mark, RFC 4180, amounts from minor units, formula guard).
 */

export const TOTALS_HEADER = ['event', 'start_date', 'end_date', 'days', 'status', 'budget', 'spent', 'left', 'used_percent', 'daily_average', 'currency'] as const
export const CATEGORIES_HEADER = ['category', 'event', 'spent', 'limit', 'currency'] as const
export const REPORT_HEADER = ['wallet', ...TOTALS_HEADER] as const

/** The percentage shown on screen without the sign ("45.3"); empty when none is shown. */
const usedCell = (t: CompareTotals): CsvCell => {
  const label = percentLabel(t.percentUsed, t.threshold)
  return label === null ? '' : { number: label.replace('%', '') }
}

/** One totals row: *left* is the event's remaining, negative when over; *daily_average* empty while Upcoming. */
export const totalsCells = (t: CompareTotals): CsvCell[] => [
  t.event.name,
  t.event.startDate,
  t.event.endDate,
  numberCell(t.days),
  STATUS_LABEL[t.status],
  moneyCell(t.budget),
  moneyCell(t.spent),
  moneyCell(t.remaining),
  usedCell(t),
  t.dailyAverage === null ? '' : moneyCell(t.dailyAverage),
  'PHP',
]

export const comparisonTotalsCsv = (totals: readonly CompareTotals[]): string => buildCsv(TOTALS_HEADER, totals.map(totalsCells))

/** One row per category row and selected event, in the table's order; the Uncategorized row by that name; limit empty when none. */
export function comparisonCategoriesCsv(cmp: EventComparison, categoryName: (id: string) => string): string {
  const rows: CsvCell[][] = []
  for (const r of cmp.byCategory) {
    r.cells.forEach((c, i) => {
      const t = cmp.totals[i]
      if (!t) return
      rows.push([r.categoryId ? categoryName(r.categoryId) : 'Uncategorized', t.event.name, moneyCell(c.spent), c.limit === null ? '' : moneyCell(c.limit), 'PHP'])
    })
  }
  return buildCsv(CATEGORIES_HEADER, rows)
}

/** File names from the oldest selected start and the newest selected end (YYYY-MM-DD). Wallet names are never in them. */
export function comparisonFilenames(totals: readonly CompareTotals[]): { totals: string; categories: string } {
  const from = totals.reduce((a, t) => (a === '' || t.event.startDate < a ? t.event.startDate : a), '')
  const to = totals.reduce((a, t) => (t.event.endDate > a ? t.event.endDate : a), '')
  return { totals: `moneywhere-event-comparison-${from}-to-${to}.csv`, categories: `moneywhere-event-comparison-categories-${from}-to-${to}.csv` }
}

/** The Events report table (report 17): the totals columns with the wallet first. */
export const eventsReportCsv = (rows: readonly { walletName: string; totals: CompareTotals }[]): string =>
  buildCsv(REPORT_HEADER, rows.map((r) => [r.walletName, ...totalsCells(r.totals)]))
