import { REPORT_HEADER, totalsCells } from '../events/eventCompareCsv'
import { compareEvents, newestFirst, type CompareTotals } from '../events/eventCompareMany'
import { eventLinks, eventRows, type EventSnapshot } from '../events/eventSnapshot'
import { withPendingChoices, type EventChoiceOutboxItem } from '../offline/outbox/eventChoiceOutbox'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { CsvFile } from './reportCsv'

/** Report 19 (spec 13.1): the events of the selected wallets that share a day with the period, side by side. Pure. */

export interface EventsReportWallet {
  walletId: string
  walletName: string
  /** The wallet's events snapshot (server or this device), or null when it is not loaded (yet) or failed. */
  snapshot: EventSnapshot | null
  /** Still loading: the wallet is not named as left out yet. */
  loading: boolean
}

export interface EventsReportRow {
  walletId: string
  walletName: string
  totals: CompareTotals
  /** The event has days before the period's first day or after its last day (its figures are the whole event). */
  crossesEdge: boolean
}

export interface EventsReport {
  rows: EventsReportRow[]
  /** Wallet names left out: no events data, or a snapshot saved before adjustments were kept. */
  omitted: string[]
  multiWallet: boolean
}

/** `from` / `to`: the period's first and last day (YYYY-MM-DD, both included). */
export function buildEventsReport(a: { from: string; to: string; now: Date; wallets: readonly EventsReportWallet[]; items: readonly OutboxItem[]; choices: readonly EventChoiceOutboxItem[] }): EventsReport {
  const rows: EventsReportRow[] = []
  const omitted: string[] = []
  for (const w of a.wallets) {
    if (!w.snapshot || !w.snapshot.comparable) {
      if (!w.loading) omitted.push(w.walletName)
      continue
    }
    const s = { ...w.snapshot, adjustments: withPendingChoices(w.snapshot.adjustments, a.choices, w.walletId) }
    const inPeriod = s.events.filter((e) => e.startDate <= a.to && e.endDate >= a.from)
    if (inPeriod.length === 0) continue
    const txs = eventRows(s, a.items, w.walletId)
    const cmp = compareEvents(inPeriod, txs, s.categories, eventLinks(s, txs), a.now) // the same functions as Compare events
    for (const t of cmp.totals) rows.push({ walletId: w.walletId, walletName: w.walletName, totals: t, crossesEdge: t.event.startDate < a.from || t.event.endDate > a.to })
  }
  rows.sort((x, y) => newestFirst(x.totals.event, y.totals.event) || x.walletName.localeCompare(y.walletName))
  return { rows, omitted, multiWallet: a.wallets.length > 1 }
}

/** The Events report CSV (moneywhere-events-<from>-to-<to>.csv): the table with the wallet first. */
export const eventsReportFile = (r: EventsReport): CsvFile => ({ slug: 'events', header: [...REPORT_HEADER], rows: r.rows.map((x) => [x.walletName, ...totalsCells(x.totals)]) })

export const eventsOmittedNote = (names: readonly string[]) =>
  `Events leave out ${names.join(', ')}: ${names.length === 1 ? 'its' : 'their'} events aren't saved on this device yet. Connect to the internet to refresh. Your other reports aren't affected.`
