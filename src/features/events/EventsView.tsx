import { useMemo, useState, type ReactNode } from 'react'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'
import { formatDate } from '../../ui/formatDate'
import { supabase } from '../../lib/supabase'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { staleNote, syncCounts } from '../offline/syncLabels'
import type { Wallet } from '../wallets/wallet'
import { eventRows, useEventData } from './eventData'
import { createEventService } from './eventService'
import { EventChoiceIssues } from './EventChoiceIssues'
import { EventFormDialog } from './EventFormDialog'
import { EventProgressLine } from './EventProgressLine'
import { canCreateNext, nextEventPrefill } from './eventRepeat'
import { eventLinks } from './eventSnapshot'
import { coverText, daysLeftLabel, eventProgress, eventStatus, groupEvents, localDate, repeatLabel, STATUS_LABEL, totalLine, type EventStatus, type WalletEvent } from './events'

export const NEEDS_CONNECTION = 'Changing events needs an internet connection.'

/** Owner, active wallet, online and showing confirmed server data: the only time event writes are offered (the server decides anyway). */
export const useCanManageEvents = (wallet: Wallet, stale: boolean) => {
  const { online } = useOffline()
  return wallet.role === 'owner' && online && !stale
}

export const statusTone = (s: EventStatus) => (s === 'active' ? 'info' : s === 'upcoming' ? 'pending' : 'neutral') as 'info' | 'pending' | 'neutral'

/** The Events view of the Budgets tab: the wallet's events grouped Active, Upcoming, Ended with their budget progress (spec 12.2). */
export function EventsView({ wallet, userId, onOpen, viewSwitch, onBack, onCompare }: { wallet: Wallet; userId: string; onOpen: (id: string) => void; viewSwitch: ReactNode; onBack?: () => void; onCompare?: () => void }) {
  const { items, online } = useOffline()
  const { data, stale, checking, error, reload } = useEventData(wallet.id, userId)
  const service = useMemo(() => (supabase ? createEventService(supabase) : null), [])
  const [formOpen, setFormOpen] = useState(false)
  const [nextFrom, setNextFrom] = useState<WalletEvent | null>(null) // "Create next": the event the form was prefilled from
  const canManage = useCanManageEvents(wallet, stale)
  const now = new Date()

  const rows = data ? eventRows(data, items, wallet.id) : []
  const groups = data ? groupEvents(data.events, now) : null
  const unsynced = syncCounts(items, wallet.id).counted

  const links = data ? eventLinks(data, rows) : undefined
  const card = (e: WalletEvent) => {
    const status = eventStatus(e, now)
    const p = eventProgress(e, rows, data!.categories, links)
    const repeat = repeatLabel(e.repeat)
    return (
      <li key={e.id} className="card ev-card">
        <EventProgressLine
          title={e.name}
          label={`${e.name} budget used`}
          line={totalLine(p)}
        >
          <div className="ev-meta">
            <Badge tone={statusTone(status)}>{STATUS_LABEL[status]}</Badge>
            <small>{formatDate(e.startDate)} to {formatDate(e.endDate)}{status === 'active' && <> · {daysLeftLabel(e, now)}</>}</small>
          </div>
          <p className="ev-cover-text">{coverText(e, data!.accounts, data!.categories)}</p>
          {repeat && <p className="ev-cover-text">{repeat}</p>}
          <div className="actions ev-card-actions">
            <Button variant="secondary" onClick={() => onOpen(e.id)} aria-label={`Open ${e.name}`}>Open</Button>
            {canManage && canCreateNext(e, data!.events, now) && <Button onClick={() => setNextFrom(e)} aria-label={`Create next ${e.name}`}>Create next</Button>}
          </div>
        </EventProgressLine>
      </li>
    )
  }
  const group = (status: EventStatus, title: string) =>
    groups && groups[status].length > 0 && (
      <section className="ev-group" aria-label={title}>
        <h3>{title} <small className="wl-count">{groups[status].length}</small></h3>
        <ul className="budget-list">{groups[status].map(card)}</ul>
      </section>
    )

  return (
    <>
      <PageHeader
        title={onBack ? `${wallet.name} · Budgets` : 'Budgets'}
        level={onBack ? 1 : 2}
        onBack={onBack}
        backLabel="Dashboard"
        actions={canManage ? <Button className="add-desktop" onClick={() => setFormOpen(true)}>+ Add event</Button> : undefined}
      />
      {canManage && <button type="button" className="fab" aria-label="Add event" onClick={() => setFormOpen(true)}>+</button>}
      {viewSwitch}
      {error && online && <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{error}</State>}
      {!data && !error && online && <State kind="loading">Loading events…</State>}
      {!data && !online && <State kind="empty">Events aren&apos;t available offline yet. Connect to the internet to see them.</State>}
      {stale && data && <p role="status" className="note">{staleNote(checking)}</p>}
      {wallet.role === 'owner' && !online && data && <p className="note info">{NEEDS_CONNECTION}</p>}
      {unsynced > 0 && data && data.events.length > 0 && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
      {data && data.events.length === 0 && (
        <State kind="empty" action={canManage ? <Button onClick={() => setFormOpen(true)}>Add your first event</Button> : undefined}>
          No events yet.{wallet.role === 'owner' ? ' An event is a budget for a set period, like a trip.' : ' The wallet owner can add one.'}
        </State>
      )}
      {data && <EventChoiceIssues walletId={wallet.id} events={data.events} />}
      {onCompare && data && data.events.length >= 2 && <div className="actions"><Button variant="secondary" onClick={onCompare}>Compare events</Button></div>}
      {group('active', 'Active')}
      {group('upcoming', 'Upcoming')}
      {group('ended', 'Ended')}
      {data && wallet.role === 'member' && data.events.length > 0 && <p className="note info">Only the wallet owner can manage events.</p>}
      {canManage && data && service && (
        <EventFormDialog
          open={formOpen}
          onClose={() => setFormOpen(false)}
          editing={null}
          events={data.events}
          categories={data.categories}
          accounts={data.accounts}
          save={async (v) => { await service.create(wallet.id, v); await reload() }}
        />
      )}
      {canManage && data && service && nextFrom && (
        <EventFormDialog
          open
          onClose={() => setNextFrom(null)}
          editing={null}
          prefill={nextEventPrefill(nextFrom, data.categories)}
          events={data.events}
          categories={data.categories}
          accounts={data.accounts}
          save={async (v) => { await service.create(wallet.id, v, { eventId: nextFrom.id, today: localDate() }); await reload() }}
        />
      )}
    </>
  )
}

