import { useMemo } from 'react'
import { Badge } from '../../ui/Badge'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { percentLabel } from '../../ui/budgetStatus'
import { formatDate } from '../../ui/formatDate'
import { statusTone } from '../events/EventsView'
import { STATUS_LABEL } from '../events/events'
import type { EventChoiceOutboxItem } from '../offline/outbox/eventChoiceOutbox'
import type { OutboxItem } from '../offline/outbox/outbox'
import { buildEventsReport, eventsOmittedNote, eventsReportFile } from './eventsReport'
import type { ReportUi } from './ReservedFundsSection'
import type { ReportEvents } from './useReportEvents'

interface Props {
  wallets: readonly { id: string; name: string }[]
  months: readonly string[]
  events: ReportEvents
  items: readonly OutboxItem[]
  choices: readonly EventChoiceOutboxItem[]
  now: Date
  ui: Pick<ReportUi, 'Table' | 'CsvButton'>
}

/** Last day of a YYYY-MM-01 month. */
const monthEnd = (m: string): string => {
  const [y, mo] = m.split('-').map(Number) as [number, number]
  return `${m.slice(0, 8)}${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`
}

/** Report 19 (spec 13.1): the selected wallets' events that share a day with the period, with the Compare events totals. A table, no chart. */
export function EventsReportSection({ wallets, months, events, items, choices, now, ui }: Props) {
  const { Table, CsvButton } = ui
  const from = months[0] ?? ''
  const to = months.length ? monthEnd(months[months.length - 1]!) : ''
  const report = useMemo(
    () => buildEventsReport({ from, to, now, items, choices, wallets: wallets.map((w) => ({ walletId: w.id, walletName: w.name, snapshot: events.snapshots[w.id] ?? null, loading: !events.snapshots[w.id] && !events.failed[w.id] })) }),
    [from, to, now, items, choices, wallets, events],
  )
  const file = useMemo(() => eventsReportFile(report), [report])
  const loading = wallets.some((w) => !events.snapshots[w.id] && !events.failed[w.id])
  const crossing = report.rows.some((r) => r.crossesEdge)

  return (
    <div className="card">
      <Section title="Events" actions={report.rows.length > 0 ? <CsvButton file={file} months={months} /> : undefined}>
        {report.omitted.length > 0 && <p role="status" className="note">{eventsOmittedNote(report.omitted)}</p>}
        {report.rows.length === 0 ? (
          loading ? <State kind="loading">Loading events…</State> : <State kind="empty">No events in this period.</State>
        ) : (
          <>
            <Table label="Events in this period" head={['Event', 'Dates', 'Status', 'Budget', 'Spent', 'Left or over', 'Used', 'Daily average']}>
              {report.rows.map(({ walletId, walletName, totals: t }) => (
                <tr key={`${walletId}:${t.event.id}`}>
                  <th scope="row">
                    {t.event.name}
                    {report.multiWallet && <span className="muted"> · {walletName}</span>}
                  </th>
                  <td>{formatDate(t.event.startDate)} to {formatDate(t.event.endDate)} · {t.days} {t.days === 1 ? 'day' : 'days'}</td>
                  <td><Badge tone={statusTone(t.status)}>{STATUS_LABEL[t.status]}</Badge></td>
                  <td><Money minor={t.budget} /></td>
                  <td><Money minor={t.spent} /></td>
                  <td className={t.over ? 'neg' : undefined}>{t.over ? <>Over by <Money minor={-t.remaining} /></> : <>Left <Money minor={t.remaining} /></>}</td>
                  <td>{percentLabel(t.percentUsed, t.threshold) ?? '—'}</td>
                  <td>{t.dailyAverage === null ? '—' : <Money minor={t.dailyAverage} />}</td>
                </tr>
              ))}
            </Table>
            {crossing && <p className="muted report-hint">Some events run past the start or end of this period: each row shows the whole event.</p>}
          </>
        )}
        <p className="muted report-hint">Events are counted for the whole wallet, so My share doesn&apos;t change them. Event changes show after Refresh.</p>
      </Section>
    </div>
  )
}
