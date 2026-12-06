import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Section } from '../../ui/Section'
import { formatDate } from '../../ui/formatDate'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { Wallet } from '../wallets/wallet'
import { eventLinks, eventRows, useEventData } from './eventData'
import { EventProgressLine } from './EventProgressLine'
import { daysLeftLabel, eventProgress, eventStatus, totalLine } from './events'

/**
 * Dashboard card for the wallet's Active event: name, N days left (Last day on the end date) and budget progress; it opens the
 * event (spec 12.2). Nothing is shown without an Active event, and a failed load stays silent here (the rest of the Dashboard
 * does not depend on it; the Events view shows the error).
 */
export function ActiveEventCard({ wallet, userId, onOpen }: { wallet: Wallet; userId: string; onOpen: (id: string) => void }) {
  const { items } = useOffline()
  const { data } = useEventData(wallet.id, userId)
  if (!data) return null
  const now = new Date()
  const event = data.events.find((e) => eventStatus(e, now) === 'active')
  if (!event) return null
  const rows = eventRows(data, items, wallet.id)
  const p = eventProgress(event, rows, data.categories, eventLinks(data, rows)) // adjustments and cover count, as on the event page
  return (
    <div className="card ev-active">
      <Section title="Active event">
        <EventProgressLine title={event.name} label={`${event.name} budget used`} line={totalLine(p)}>
          <div className="ev-meta">
            <Badge tone="info">{daysLeftLabel(event, now)}</Badge>
            <small>{formatDate(event.startDate)} to {formatDate(event.endDate)}</small>
          </div>
          <Button variant="secondary" onClick={() => onOpen(event.id)} aria-label={`Open ${event.name}`}>Open event</Button>
        </EventProgressLine>
      </Section>
    </div>
  )
}
