import { Button } from '../../ui/Button'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { EventChoiceOutboxItem } from '../offline/outbox/eventChoiceOutbox'
import type { WalletEvent } from './events'

/** What a queued choice asked for, in words: "Add to Trip", "No event", "By date". */
export function choiceLabel(i: Pick<EventChoiceOutboxItem, 'payload'>, events: readonly Pick<WalletEvent, 'id' | 'name'>[]): string {
  if (i.payload.choice === 'add') return `Add to ${events.find((e) => e.id === i.payload.event_id)?.name ?? 'a deleted event'}`
  return i.payload.choice === 'none' ? 'No event' : 'By date'
}

/**
 * The wallet's queued event choices on the Events view (spec 14): how many wait to sync, and each CONFLICT or BLOCKED one with its
 * message and Dismiss (the server's state is shown meanwhile).
 */
export function EventChoiceIssues({ walletId, events }: { walletId: string; events: readonly Pick<WalletEvent, 'id' | 'name'>[] }) {
  const { eventChoiceItems, discardItem } = useOffline()
  const mine = eventChoiceItems.filter((i) => i.wallet_id === walletId)
  const issues = mine.filter((i) => i.status === 'BLOCKED' || i.status === 'CONFLICT')
  const waiting = mine.length - issues.length
  if (mine.length === 0) return null
  return (
    <>
      {waiting > 0 && <p role="status" className="note info">{waiting} event choice{waiting === 1 ? '' : 's'} saved on this device · waiting to sync. The figures include {waiting === 1 ? 'it' : 'them'}.</p>}
      {issues.length > 0 && (
        <ul className="ev-choice-issues" aria-label="Event choices that did not sync">
          {issues.map((i) => (
            <li key={i.id} className="card note error">
              <p>
                <strong>{choiceLabel(i, events)}</strong>: {i.last_error ?? 'The event choice was not applied.'}
              </p>
              <Button variant="secondary" onClick={() => void discardItem(i.id)} aria-label={`Dismiss event choice ${choiceLabel(i, events)}`}>Dismiss</Button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
