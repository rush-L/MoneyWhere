import { useMemo, useState } from 'react'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { percentLabel } from '../../ui/budgetStatus'
import { formatDate } from '../../ui/formatDate'
import { colorOf } from '../categories/category'
import { Swatch } from '../categories/Swatch'
import { downloadCsv } from '../export/downloadCsv'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { staleNote, syncCounts } from '../offline/syncLabels'
import type { Wallet } from '../wallets/wallet'
import { eventLinks, eventRows, useEventData } from './eventData'
import { comparisonCategoriesCsv, comparisonFilenames, comparisonTotalsCsv } from './eventCompareCsv'
import { compareEvents, defaultCompareSelection, newestFirst, seriesOf } from './eventCompareMany'
import { statusTone } from './EventsView'
import { eventStatus, STATUS_LABEL } from './events'

/** Where the selection starts: the newest six Active or Ended events, or every event of one event's series (spec 12.2). */
export type CompareStart = { kind: 'default' } | { kind: 'series'; eventId: string }

/** Compare events (spec 12.2): a checklist, one totals card per selected event and a by-category table. Read-only; works offline from the events snapshot. */
export function CompareEventsPage({ wallet, userId, start, onBack, backLabel = 'Events', level = 1 }: { wallet: Wallet; userId: string; start: CompareStart; onBack: () => void; backLabel?: string; level?: 1 | 2 }) {
  const { items, online } = useOffline()
  const { data, stale, checking, error, reload } = useEventData(wallet.id, userId)
  const [picked, setPicked] = useState<string[] | null>(null) // null = untouched: the starting selection; never remembered
  const now = new Date()

  const header = <PageHeader title="Compare events" level={level} onBack={onBack} backLabel={backLabel} />
  const rows = useMemo(() => (data ? eventRows(data, items, wallet.id) : []), [data, items, wallet.id])
  if (error && !data) return <>{header}{online ? <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{error}</State> : <State kind="empty">Events aren&apos;t saved on this device yet. Connect to the internet to see them.</State>}</>
  if (!data) return <>{header}{online ? <State kind="loading">Loading events…</State> : <State kind="empty">Events aren&apos;t available offline yet. Connect to the internet to see them.</State>}</>

  const all = [...data.events].sort(newestFirst)
  const initial = start.kind === 'series' ? seriesOf(start.eventId, data.events).map((e) => e.id) : defaultCompareSelection(data.events, now)
  const chosen = new Set(picked ?? initial)
  const selected = all.filter((e) => chosen.has(e.id))
  const toggle = (id: string) => setPicked(all.filter((e) => (e.id === id ? !chosen.has(id) : chosen.has(e.id))).map((e) => e.id))

  const links = eventLinks(data, rows)
  const cmp = compareEvents(selected, rows, data.categories, links, now)
  const nameOf = new Map(data.categories.map((c) => [c.id, c.name]))
  const colorOfId = (id: string) => { const c = data.categories.find((x) => x.id === id); return c ? colorOf(c, data.categories) : null }
  const unsynced = syncCounts(items, wallet.id).counted
  const files = comparisonFilenames(cmp.totals)
  const csvButton = (label: string, name: string, text: () => string) => <Button variant="secondary" aria-label={label} onClick={() => downloadCsv(name, text())}>Download CSV</Button>

  return (
    <>
      {header}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {unsynced > 0 && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
      <fieldset className="card ev-cmp-pick">
        <legend>Events to compare</legend>
        <ul className="ev-cmp-list">
          {all.map((e) => {
            const status = eventStatus(e, now)
            return (
              <li key={e.id}>
                <label className="check">
                  <input type="checkbox" checked={chosen.has(e.id)} onChange={() => toggle(e.id)} />
                  <span className="ev-cmp-name">
                    <strong>{e.name}</strong>
                    <small>{formatDate(e.startDate)} to {formatDate(e.endDate)}</small>
                  </span>
                  <Badge tone={statusTone(status)}>{STATUS_LABEL[status]}</Badge>
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>

      {selected.length === 0 ? (
        <State kind="empty">Choose an event to compare.</State>
      ) : (
        <>
          <Section title="Totals" actions={csvButton('Download CSV: event totals', files.totals, () => comparisonTotalsCsv(cmp.totals))}>
            <ul className="ev-cmp-cards">
              {cmp.totals.map((t) => (
                <li key={t.event.id} className="card ev-cmp-card" aria-label={`${t.event.name} totals`}>
                  <div className="ev-cmp-head">
                    <strong>{t.event.name}</strong>
                    <Badge tone={statusTone(t.status)}>{STATUS_LABEL[t.status]}</Badge>
                  </div>
                  <small className="ev-cmp-dates">{formatDate(t.event.startDate)} to {formatDate(t.event.endDate)} · {t.days} {t.days === 1 ? 'day' : 'days'}</small>
                  <dl className="ev-cmp-figs">
                    <div><dt>Budget</dt><dd><Money minor={t.budget} /></dd></div>
                    <div><dt>Spent</dt><dd><Money minor={t.spent} /></dd></div>
                    <div><dt>{t.over ? 'Over by' : 'Left'}</dt><dd className={t.over ? 'error' : undefined}><Money minor={t.over ? -t.remaining : t.remaining} /></dd></div>
                    <div><dt>Used</dt><dd>{percentLabel(t.percentUsed, t.threshold) ?? '—'}</dd></div>
                    <div><dt>Daily average</dt><dd>{t.dailyAverage === null ? '—' : <Money minor={t.dailyAverage} />}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="By category" actions={cmp.byCategory.length > 0 ? csvButton('Download CSV: spending by category', files.categories, () => comparisonCategoriesCsv(cmp, (id) => nameOf.get(id) ?? 'Category')) : undefined}>
            {cmp.byCategory.length === 0 ? (
              <p className="ev-empty">No spending yet.</p>
            ) : (
              <div className="table-wrap ev-cmp-scroll" tabIndex={0} role="region" aria-label="Spending by category for each event">
                <table className="report-table ev-cmp-table">
                  <thead>
                    <tr>
                      <th scope="col">Category</th>
                      {cmp.totals.map((t) => <th key={t.event.id} scope="col" className="num">{t.event.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {cmp.byCategory.map((r) => (
                      <tr key={r.categoryId ?? 'uncategorized'}>
                        <th scope="row">{r.categoryId ? <><Swatch color={colorOfId(r.categoryId)} />{nameOf.get(r.categoryId) ?? 'Category'}</> : 'Uncategorized'}</th>
                        {r.cells.map((c, i) => (
                          <td key={cmp.totals[i]!.event.id}>
                            <Money minor={c.spent} />
                            {c.limit !== null && <small className="ev-cmp-limit">of <Money minor={c.limit} /></small>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  )
}
