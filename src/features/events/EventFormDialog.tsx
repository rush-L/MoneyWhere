import { useState, type FormEvent } from 'react'
import { formatMinor } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { formatDate } from '../../ui/formatDate'
import { budgetableCategories, colorOf, type Category } from '../categories/category'
import { Swatch } from '../categories/Swatch'
import { EVENT_NAME_MAX, findOverlap, OVER_TOTAL_NOTE, parseEvent, parseEventAmount, type ParsedEvent, type WalletEvent } from './events'

interface Row { key: number; categoryId: string; amount: string }

/**
 * Create / edit form (owner only; the caller hides it for members and in an archived wallet). The overlap check here is
 * feedback only: the server refuses an overlapping create or edit, also when two requests race. `save` throws an EventError
 * with a user-safe message, which is shown in the dialog.
 */
export function EventFormDialog({ open, onClose, editing, events, categories, save }: {
  open: boolean
  onClose: () => void
  editing: WalletEvent | null
  events: readonly WalletEvent[]
  categories: readonly Category[]
  save: (v: ParsedEvent) => Promise<void>
}) {
  return (
    <Dialog open={open} onClose={onClose} title={editing ? 'Edit event' : 'New event'}>
      {open && <EventForm key={editing?.id ?? 'new'} editing={editing} events={events} categories={categories} save={save} onDone={onClose} />}
    </Dialog>
  )
}

function EventForm({ editing, events, categories, save, onDone }: { editing: WalletEvent | null; events: readonly WalletEvent[]; categories: readonly Category[]; save: (v: ParsedEvent) => Promise<void>; onDone: () => void }) {
  const [name, setName] = useState(editing?.name ?? '')
  const [start, setStart] = useState(editing?.startDate ?? '')
  const [end, setEnd] = useState(editing?.endDate ?? '')
  const [limit, setLimit] = useState(editing ? formatMinor(editing.limitMinor) : '')
  const [rows, setRows] = useState<Row[]>(() => (editing?.categoryLimits ?? []).map((l, i) => ({ key: i, categoryId: l.categoryId, amount: formatMinor(l.limitMinor) })))
  const [nextKey, setNextKey] = useState(editing?.categoryLimits.length ?? 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const existing = new Set(editing?.categoryLimits.map((l) => l.categoryId))
  // A new limit cannot use an archived category; an existing one keeps it (spec 11.2).
  const options = budgetableCategories(categories)
  const optionsFor = (current: string) => {
    const base = budgetableCategories(categories, current)
    return base.filter((c) => c.id === current || !rows.some((r) => r.categoryId === c.id))
  }
  const colorOfId = (id: string) => { const c = categories.find((x) => x.id === id); return c ? colorOf(c, categories) : null }
  const overlap = start && end && end >= start ? findOverlap(events, start, end, editing?.id) : undefined

  // Same sum the note in the event uses, from what is typed (a row that does not parse yet counts as nothing).
  const limitMinor = parseEventAmount(limit)
  const sum = rows.reduce((a, r) => { const m = parseEventAmount(r.amount); return typeof m === 'number' ? a + m : a }, 0)
  const exceeds = typeof limitMinor === 'number' && sum > limitMinor

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseEvent(
      { name, startDate: start, endDate: end, limit, categoryLimits: rows.map((r) => ({ categoryId: r.categoryId, amount: r.amount })) },
      options.map((c) => c.id).concat([...existing]),
    )
    if (!parsed.ok) return setError(parsed.error)
    if (overlap) return setError(`These dates overlap "${overlap.name}" (${formatDate(overlap.startDate)} to ${formatDate(overlap.endDate)}). Events of a wallet cannot share a day.`)
    setBusy(true)
    setError(null)
    try {
      await save(parsed.value)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <Field label="Name">
        <input value={name} maxLength={EVENT_NAME_MAX} onChange={(e) => setName(e.target.value)} disabled={busy} autoComplete="off" />
      </Field>
      <div className="ev-dates">
        <Field label="Start date"><input type="date" value={start} onChange={(e) => setStart(e.target.value)} disabled={busy} /></Field>
        <Field label="End date (included)"><input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} disabled={busy} /></Field>
      </div>
      {overlap && <p role="alert" className="error">Overlaps &quot;{overlap.name}&quot; ({formatDate(overlap.startDate)} to {formatDate(overlap.endDate)}). Events of a wallet cannot share a day.</p>}
      <Field label="Event budget (₱)" hint="Every expense of this wallet dated in these days counts.">
        <input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={busy} />
      </Field>
      <fieldset className="ev-limits">
        <legend>Category limits (optional)</legend>
        {rows.map((r) => (
          <div key={r.key} className="ev-limit-row">
            <span className="select-swatch">
              {r.categoryId && <Swatch color={colorOfId(r.categoryId)} />}
              <select aria-label="Category" value={r.categoryId} onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, categoryId: e.target.value } : x)))} disabled={busy}>
                <option value="">Choose a category</option>
                {optionsFor(r.categoryId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </span>
            <input aria-label="Limit (₱)" placeholder="Limit (₱)" inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x) => (x.key === r.key ? { ...x, amount: e.target.value } : x)))} disabled={busy} />
            <Button variant="ghost" className="text-danger" aria-label="Remove this category limit" onClick={() => setRows(rows.filter((x) => x.key !== r.key))} disabled={busy}>Remove</Button>
          </div>
        ))}
        <Button variant="secondary" onClick={() => { setRows([...rows, { key: nextKey, categoryId: '', amount: '' }]); setNextKey(nextKey + 1) }} disabled={busy}>+ Add category limit</Button>
        {exceeds && <p role="status" className="note">{OVER_TOTAL_NOTE}. You can still save.</p>}
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save event' : 'Create event'}</Button>
    </form>
  )
}
