import { useEffect, useMemo, useRef, useState } from 'react'
import { addDays, monthEndDate } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { State } from '../../ui/State'
import { formatDate } from '../../ui/formatDate'
import type { Category } from '../categories/category'
import type { createEventService, PickRow } from './eventService'
import { linkExpenses, type EventAdjustment, type EventTx, type WalletEvent } from './events'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "2026-11" -> "November 2026". */
export const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`
/** The month (YYYY-MM) before the month of a date: where the Add expense picker opens (spec 12.2). */
export const monthBefore = (date: string) => addDays(`${date.slice(0, 7)}-01`, -1).slice(0, 7)
export const shiftMonth = (m: string, n: number) => {
  const idx = Number(m.slice(0, 4)) * 12 + (Number(m.slice(5, 7)) - 1) + n
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`
}

/** Rows whose note or category name contains the search text (case-insensitive). */
export function filterPick(rows: readonly PickRow[], search: string, categories: readonly Pick<Category, 'id' | 'name'>[]): PickRow[] {
  const q = search.trim().toLowerCase()
  if (!q) return [...rows]
  const name = (id: string | null) => categories.find((c) => c.id === id)?.name ?? ''
  return rows.filter((r) => (r.note ?? '').toLowerCase().includes(q) || name(r.category_id).toLowerCase().includes(q))
}

/**
 * Add expense (spec 12.2): the wallet's expenses month by month (it opens on the month before the event starts), searchable by note and
 * category. One that counts toward another event names it and asks first. Needs a connection and a transaction saved on the server.
 */
export function AddExpenseDialog({ open, onClose, event, events, adjustments, categories, service, walletId, pending, onAdded }: {
  open: boolean
  onClose: () => void
  event: WalletEvent
  events: readonly WalletEvent[]
  adjustments: readonly EventAdjustment[]
  categories: readonly Category[]
  service: ReturnType<typeof createEventService>
  walletId: string
  pending: ReadonlySet<string>
  onAdded: () => Promise<void>
}) {
  const [month, setMonth] = useState(() => monthBefore(event.startDate))
  const [search, setSearch] = useState('')
  const [loaded, setLoaded] = useState<{ month: string; rows: PickRow[] | null; error: string | null } | null>(null) // the newest answer; one for another month counts as still loading
  const [addError, setAddError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<{ row: PickRow; from: string } | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (!open) return
    const n = ++seq.current
    service.pickable(walletId, `${month}-01`, monthEndDate(`${month}-01`)).then(
      (r) => { if (n === seq.current) setLoaded({ month, rows: r, error: null }) },
      (e: Error) => { if (n === seq.current) setLoaded({ month, rows: null, error: e.message }) },
    )
  }, [open, month, service, walletId])
  const rows = loaded?.month === month ? loaded.rows : null
  const error = addError ?? (loaded?.month === month ? loaded.error : null)

  const nameOf = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories])
  // Which event each listed expense counts toward now (date rule, cover and adjustments), so the list can mark and name it.
  const links = useMemo(() => linkExpenses(events, adjustments, (rows ?? []).map((r): EventTx => ({ id: r.id, type: 'expense', amount_minor: r.amount_minor, category_id: r.category_id, date: r.date, account_id: r.account_id })), categories), [rows, events, adjustments, categories])
  const eventName = (id: string) => events.find((e) => e.id === id)?.name ?? 'another event'
  const shown = filterPick(rows ?? [], search, categories)

  async function add(r: PickRow) {
    setBusy(true)
    setAddError(null)
    try {
      await service.addExpense(event.id, r.id)
      await onAdded()
      setConfirm(null)
      onClose()
    } catch (e) {
      setAddError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={() => { setConfirm(null); onClose() }} title={`Add expense to ${event.name}`} sheet dismissible={!busy}>
      <div className="ev-pick-month">
        <Button variant="secondary" disabled={busy} onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">‹</Button>
        <strong aria-live="polite">{monthLabel(month)}</strong>
        <Button variant="secondary" disabled={busy} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">›</Button>
      </div>
      <Field label="Search note or category"><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" /></Field>
      {error && <p role="alert" className="error">{error}</p>}
      {!rows && !error && <State kind="loading">Loading expenses…</State>}
      {rows && shown.length === 0 && <State kind="empty">{rows.length === 0 ? 'No expenses this month.' : 'Nothing matches your search.'}</State>}
      {confirm && (
        <div className="card ev-confirm" role="alertdialog" aria-label="Count it toward this event instead?">
          <p>This expense counts toward {eventName(confirm.from)}. Count it toward {event.name} instead?</p>
          <div className="actions">
            <Button disabled={busy} onClick={() => void add(confirm.row)}>Count it toward {event.name}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button>
          </div>
        </div>
      )}
      <ul className="ev-pick-list">
        {shown.map((r) => {
          const to = links.get(r.id)
          const here = to === event.id
          const syncing = pending.has(r.id)
          const label = nameOf.get(r.category_id ?? '') ?? 'No category'
          return (
            <li key={r.id}>
              <button type="button" className="ev-pick" disabled={busy || here || syncing} onClick={() => (to ? setConfirm({ row: r, from: to }) : void add(r))}>
                <span className="ev-tx">
                  <strong>{label}</strong>
                  <small>{formatDate(r.date)}{r.note ? ` · ${r.note}` : ''}</small>
                  {here && <small>Already counts toward this event</small>}
                  {to && !here && <small>Counts toward {eventName(to)}</small>}
                  {syncing && <small>Syncing… adjust it once it is saved</small>}
                </span>
                <Money minor={r.amount_minor} />
              </button>
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}
