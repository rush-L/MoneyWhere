import { useMemo, useState } from 'react'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { SummaryCard } from '../../ui/SummaryCard'
import { formatDate } from '../../ui/formatDate'
import { supabase } from '../../lib/supabase'
import { colorOf } from '../categories/category'
import { Swatch } from '../categories/Swatch'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { buildFunds } from '../reserved/reserved'
import { useFundsBaseline } from '../reserved/reservedData'
import { FORMER_MEMBER, participantLabel } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { eventRows, useEventData } from './eventData'
import { createEventService } from './eventService'
import { EventFormDialog } from './EventFormDialog'
import { EventProgressLine } from './EventProgressLine'
import { NEEDS_CONNECTION, statusTone, useCanManageEvents } from './EventsView'
import { canEndNow, daysLeftLabel, eventStatus, eventSummary, localDate, OVER_TOTAL_NOTE, STATUS_LABEL, totalLine } from './events'

const FORMER_LABEL = 'A former member'

/** One event: spent vs budget and, once it has started, the summary (spec 12.2). Owners also edit, end it early and delete it here. */
export function EventPage({ wallet, userId, eventId, onBack, backLabel = 'Events', level = 1 }: { wallet: Wallet; userId: string; eventId: string; onBack: () => void; backLabel?: string; level?: 1 | 2 }) {
  const { items, online } = useOffline()
  const { data, stale, checking, error, reload } = useEventData(wallet.id, userId)
  const service = useMemo(() => (supabase ? createEventService(supabase) : null), [])
  const { data: fundsData } = useFundsBaseline(wallet.id, userId) // "Reserved for this event" (spec 12.3); nothing shown while unknown
  const canManage = useCanManageEvents(wallet, stale)
  const [editOpen, setEditOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const event = data?.events.find((e) => e.id === eventId)
  const now = new Date()

  async function run(action: () => Promise<void>, after?: () => void) {
    setBusy(true)
    setActionError(null)
    try {
      await action()
      after?.()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const header = <PageHeader title={event?.name ?? 'Event'} level={level} onBack={onBack} backLabel={backLabel} />
  if (error && !data) return <>{header}{online ? <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{error}</State> : <State kind="empty">This event isn&apos;t saved on this device yet. Connect to the internet to see it.</State>}</>
  if (!data) return <>{header}<State kind="loading">Loading event…</State></>
  if (!event) return <>{header}<State kind="empty">This event no longer exists.</State></>

  const status = eventStatus(event, now)
  const rows = eventRows(data, items, wallet.id)
  const s = eventSummary(event, rows, data.categories, now)
  const total = totalLine(s.progress)
  const eventFund = fundsData ? buildFunds(fundsData, items, wallet.id).funds.find((f) => f.fund.event_id === event.id) : undefined
  const nameOf = new Map(data.categories.map((c) => [c.id, c.name]))
  const colorOfId = (id: string) => { const c = data.categories.find((x) => x.id === id); return c ? colorOf(c, data.categories) : null }
  const labels = data.labels ? new Map(data.labels) : null
  const unsynced = syncCounts(items, wallet.id).counted

  // Payers: the label of a current member, "You", or A former member. Every former payer (anonymized or no longer a member) is one line.
  const payerLines = (() => {
    const out: { key: string; label: string; spent: number }[] = []
    let former = 0
    for (const p of s.byPayer) {
      const label = participantLabel(p.payerId, userId, labels)
      if (label === FORMER_MEMBER) former += p.spent
      else out.push({ key: p.payerId ?? label, label, spent: p.spent })
    }
    if (former > 0) out.push({ key: 'former', label: FORMER_LABEL, spent: former })
    return out.sort((a, b) => b.spent - a.spent)
  })()
  const payerOf = (id: string | null | undefined) => { const l = participantLabel(id ?? null, userId, labels); return l === FORMER_MEMBER ? FORMER_LABEL : l }
  const maxDay = Math.max(1, ...s.byDay.map((d) => d.spent))
  const summaryTitle = status === 'active' ? 'So far' : 'Summary'

  return (
    <>
      <PageHeader
        title={event.name}
        level={level}
        onBack={onBack}
        backLabel={backLabel}
        actions={canManage ? <Button variant="secondary" onClick={() => { setActionError(null); setEditOpen(true) }}>Edit</Button> : undefined}
      />
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {unsynced > 0 && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
      <div className="ev-meta">
        <Badge tone={statusTone(status)}>{STATUS_LABEL[status]}</Badge>
        <span>{formatDate(event.startDate)} to {formatDate(event.endDate)}{status === 'active' && <> · {daysLeftLabel(event, now)}</>}</span>
      </div>

      <div className="card">
        <EventProgressLine title="Event budget" label={`${event.name} budget used`} line={total} />
        {s.progress.limitsExceedTotal && <p role="status" className="note">{OVER_TOTAL_NOTE}</p>}
        {eventFund && <p className="ev-reserved">Reserved for this event <Money minor={eventFund.reserved} /></p>}
      </div>

      {wallet.role === 'owner' && (
        <div className="actions ev-actions">
          {canManage && canEndNow(event, now) && (
            <Button variant="secondary" disabled={busy} onClick={() => void run(() => service!.endNow(event.id, localDate()).then(reload))}>End now</Button>
          )}
          {canManage && !confirmDelete && <Button variant="ghost" className="text-danger" disabled={busy} onClick={() => { setActionError(null); setConfirmDelete(true) }}>Delete</Button>}
        </div>
      )}
      {canManage && confirmDelete && (
        <div className="card ev-confirm" role="alertdialog" aria-label="Delete this event?">
          <p>Delete this event? Its budget and category limits are removed. Your transactions and balances are not affected.</p>
          <div className="actions">
            <Button variant="danger" disabled={busy} onClick={() => void run(() => service!.remove(event.id), onBack)}>Confirm delete</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {actionError && <p role="alert" className="error">{actionError}</p>}
      {wallet.role === 'owner' && !online && <p className="note info">{NEEDS_CONNECTION}</p>}

      {status === 'upcoming' ? (
        <p className="note info">This event has not started. Its summary appears once it does.</p>
      ) : (
        <>
          <h2 className="ev-summary-title">{summaryTitle}</h2>
          <div className="summary-grid">
            <SummaryCard label="Daily average" note={s.byDay.length ? `Over ${s.byDay.length} ${s.byDay.length === 1 ? 'day' : 'days'}` : undefined}>{s.dailyAverage === null ? '—' : <Money minor={s.dailyAverage} />}</SummaryCard>
            <SummaryCard label="Income in the period" note="Shown apart. It does not offset spending."><Money minor={s.income} /></SummaryCard>
          </div>

          <div className="card">
            <Section title="By category">
              {s.byCategory.length === 0 && s.uncategorized === 0 ? <p className="ev-empty">No spending yet.</p> : (
                <ul className="attention">
                  {s.byCategory.map((c) => (
                    <li key={c.categoryId}>
                      {c.line ? (
                        <EventProgressLine title={<><Swatch color={colorOfId(c.categoryId)} />{nameOf.get(c.categoryId) ?? 'Category'}</>} label={`${nameOf.get(c.categoryId) ?? 'Category'} limit used`} line={c.line} />
                      ) : (
                        <div className="ev-row"><span className="with-swatch"><Swatch color={colorOfId(c.categoryId)} />{nameOf.get(c.categoryId) ?? 'Category'}</span><Money minor={c.spent} /></div>
                      )}
                    </li>
                  ))}
                  {s.uncategorized > 0 && <li><div className="ev-row"><span>Other (no category)</span><Money minor={s.uncategorized} /></div></li>}
                </ul>
              )}
            </Section>
          </div>

          <div className="card">
            <Section title="By payer">
              {payerLines.length === 0 ? <p className="ev-empty">No spending yet.</p> : (
                <ul className="attention">{payerLines.map((p) => <li key={p.key}><div className="ev-row"><span>{p.label}</span><Money minor={p.spent} /></div></li>)}</ul>
              )}
            </Section>
          </div>

          <div className="card">
            <Section title="By day">
              <ul className="ev-days">
                {s.byDay.map((d) => (
                  <li key={d.date}>
                    <span className="ev-day-date">{formatDate(d.date)}</span>
                    <span className="ev-bar" aria-hidden="true"><i style={{ width: `${(d.spent * 100) / maxDay}%` }} /></span>
                    <Money minor={d.spent} />
                  </li>
                ))}
              </ul>
            </Section>
          </div>

          <div className="card">
            <Section title="Biggest transactions">
              {s.top.length === 0 ? <p className="ev-empty">No expenses yet.</p> : (
                <ul className="attention">
                  {s.top.map((t) => (
                    <li key={t.id}>
                      <div className="ev-row">
                        <span className="ev-tx"><strong>{t.category_id ? nameOf.get(t.category_id) ?? 'Category' : 'No category'}</strong><small>{formatDate(t.date)} · {payerOf(t.paid_by_user_id)}</small></span>
                        <Money minor={t.amount_minor} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </>
      )}

      {canManage && service && (
        <EventFormDialog
          open={editOpen}
          onClose={() => setEditOpen(false)}
          editing={event}
          events={data.events}
          categories={data.categories}
          save={async (v) => { await service.update(event.id, v); await reload() }}
        />
      )}
    </>
  )
}
