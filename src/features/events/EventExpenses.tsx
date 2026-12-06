import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { formatDate } from '../../ui/formatDate'
import { Swatch } from '../categories/Swatch'
import { colorOf, type Category } from '../categories/category'
import type { EventAdjustment, EventTx } from './events'

export const SYNCING_NOTE = 'Syncing… adjust it once it is saved'

const newestFirst = <T extends { date: string; id: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date < b.date ? 1 : -1))

/**
 * The Expenses and Excluded lists of an event page (spec 12.2). `counted` are the expenses that count toward the event (newest first,
 * *Added* marked), `excluded` the ones taken out of it. Exclude, Remove and Include again are offered only to those who may adjust and
 * only for an expense saved on the server: one with a pending outbox item says *Syncing… adjust it once it is saved* and has no action.
 */
export function EventExpenses({ event, counted, excluded, adjustments, categories, pending, canAdjust, busy, onExclude, onRemove, onInclude, onAdd }: {
  event: { id: string }
  counted: readonly EventTx[]
  excluded: readonly EventTx[]
  adjustments: readonly EventAdjustment[]
  categories: readonly Category[]
  pending: ReadonlySet<string>
  canAdjust: boolean
  busy: boolean
  onExclude: (t: EventTx) => void
  onRemove: (t: EventTx) => void
  onInclude: (t: EventTx) => void
  onAdd: () => void
}) {
  const nameOf = (id: string | null) => (id ? categories.find((c) => c.id === id)?.name ?? 'Category' : 'No category')
  const colorOfId = (id: string | null) => { const c = id ? categories.find((x) => x.id === id) : undefined; return c ? colorOf(c, categories) : null }
  const added = new Set(adjustments.filter((a) => a.eventId === event.id && a.kind === 'added').map((a) => a.transactionId))

  const row = (t: EventTx, action: (t: EventTx) => void, label: string, isAdded: boolean) => (
    <li key={t.id} className="ev-exp">
      <span className="ev-tx">
        <strong className="with-swatch"><Swatch color={colorOfId(t.category_id)} />{nameOf(t.category_id)}{isAdded && <Badge tone="info">Added</Badge>}</strong>
        <small>{formatDate(t.date)}</small>
      </span>
      <Money minor={t.amount_minor} />
      {pending.has(t.id) ? <small className="ev-sync" role="status">{SYNCING_NOTE}</small>
        : canAdjust && <Button variant="ghost" disabled={busy} onClick={() => action(t)} aria-label={`${label} ${nameOf(t.category_id)} on ${formatDate(t.date)}`}>{label}</Button>}
    </li>
  )

  return (
    <>
      <div className="card">
        <Section title="Expenses" actions={canAdjust ? <Button variant="secondary" disabled={busy} onClick={onAdd}>Add expense</Button> : undefined}>
          {counted.length === 0 ? <p className="ev-empty">No expenses count toward this event yet.</p> : (
            <ul className="ev-exp-list">{newestFirst(counted).map((t) => (added.has(t.id) ? row(t, onRemove, 'Remove', true) : row(t, onExclude, 'Exclude', false)))}</ul>
          )}
        </Section>
      </div>
      {excluded.length > 0 && (
        <div className="card">
          <Section title="Excluded">
            <p className="group-note">These expenses are dated in the event but left out of it. They count toward no event.</p>
            <ul className="ev-exp-list">{newestFirst(excluded).map((t) => row(t, onInclude, 'Include again', false))}</ul>
          </Section>
        </div>
      )}
    </>
  )
}
