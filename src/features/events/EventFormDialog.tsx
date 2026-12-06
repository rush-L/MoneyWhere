import { useState, type FormEvent } from 'react'
import { formatMinor } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { formatDate } from '../../ui/formatDate'
import { budgetableCategories, colorOf, type Category } from '../categories/category'
import { Swatch } from '../categories/Swatch'
import type { NextPrefill } from './eventRepeat'
import type { EventAccount } from './eventSnapshot'
import { EVENT_NAME_MAX, findOverlap, OVER_TOTAL_NOTE, parseEvent, parseEventAmount, type EventRepeat, type ParsedEvent, type WalletEvent } from './events'

interface Row { key: number; categoryId: string; amount: string }

/**
 * Create / edit form (owner only; the caller hides it for members). The overlap check here is
 * feedback only: the server refuses an overlapping create or edit, also when two requests race. `save` throws an EventError
 * with a user-safe message, which is shown in the dialog. `prefill` opens it for "Create next" (spec 12.2): the same values moved by
 * one repeat, still editable.
 */
export function EventFormDialog({ open, onClose, editing, prefill = null, events, categories, accounts = [], save }: {
  open: boolean
  onClose: () => void
  editing: WalletEvent | null
  prefill?: NextPrefill | null
  events: readonly WalletEvent[]
  categories: readonly Category[]
  accounts?: readonly EventAccount[]
  save: (v: ParsedEvent) => Promise<void>
}) {
  return (
    <Dialog open={open} onClose={onClose} title={editing ? 'Edit event' : prefill ? 'Next event' : 'New event'}>
      {open && <EventForm key={editing?.id ?? (prefill ? `next:${prefill.name}:${prefill.startDate}` : 'new')} editing={editing} prefill={prefill} events={events} categories={categories} accounts={accounts} save={save} onDone={onClose} />}
    </Dialog>
  )
}

const repeatOf = (kind: string, months: string): EventRepeat | null => (kind === 'yearly' ? { kind: 'yearly' } : kind === 'months' ? { kind: 'months', months: Number(months) } : null)

function EventForm({ editing, prefill, events, categories, accounts, save, onDone }: { editing: WalletEvent | null; prefill: NextPrefill | null; events: readonly WalletEvent[]; categories: readonly Category[]; accounts: readonly EventAccount[]; save: (v: ParsedEvent) => Promise<void>; onDone: () => void }) {
  const initLimits = prefill ? prefill.categoryLimits : (editing?.categoryLimits ?? [])
  const initRepeat = prefill ? prefill.repeat : (editing?.repeat ?? null)
  const [name, setName] = useState(prefill?.name ?? editing?.name ?? '')
  const [start, setStart] = useState(prefill?.startDate ?? editing?.startDate ?? '')
  const [end, setEnd] = useState(prefill?.endDate ?? editing?.endDate ?? '')
  const [limit, setLimit] = useState(prefill ? formatMinor(prefill.budget) : editing ? formatMinor(editing.limitMinor) : '')
  const [rows, setRows] = useState<Row[]>(() => initLimits.map((l, i) => ({ key: i, categoryId: l.categoryId, amount: formatMinor(l.limitMinor) })))
  const [nextKey, setNextKey] = useState(initLimits.length)
  const [coverAccounts, setCoverAccounts] = useState<string[]>(prefill?.coverAccountIds ?? editing?.coverAccountIds ?? [])
  const [coverCategories, setCoverCategories] = useState<string[]>(prefill?.coverCategoryIds ?? editing?.coverCategoryIds ?? [])
  const [repeatKind, setRepeatKind] = useState<string>(initRepeat?.kind ?? '')
  const [repeatMonths, setRepeatMonths] = useState<string>(initRepeat?.kind === 'months' ? String(initRepeat.months) : '3')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const existing = new Set(initLimits.map((l) => l.categoryId))
  // A new limit cannot use an archived category; an existing one keeps it (spec 11.2). Same for the cover.
  const options = budgetableCategories(categories)
  const keptCover = new Set(editing?.coverCategoryIds)
  const coverOptions = [...options, ...categories.filter((c) => c.parentId === null && keptCover.has(c.id) && !options.some((o) => o.id === c.id))].sort((a, b) => a.name.localeCompare(b.name))
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id))
  // With a category cover, a limit can only be on a chosen category.
  const optionsFor = (current: string) => {
    const base = budgetableCategories(categories, current)
    return base.filter((c) => (c.id === current || !rows.some((r) => r.categoryId === c.id)) && (coverCategories.length === 0 || coverCategories.includes(c.id)))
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
      { name, startDate: start, endDate: end, limit, categoryLimits: rows.map((r) => ({ categoryId: r.categoryId, amount: r.amount })), coverAccountIds: coverAccounts, coverCategoryIds: coverCategories, repeat: repeatOf(repeatKind, repeatMonths) },
      options.map((c) => c.id).concat([...existing], [...keptCover]),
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
      {prefill && prefill.dropped.length > 0 && <p role="status" className="note">Left out because they are archived: {prefill.dropped.join(', ')}.</p>}
      <Field label="Event budget (₱)" hint={coverAccounts.length === 0 && coverCategories.length === 0 ? 'Every expense of this wallet dated in these days counts.' : 'Expenses dated in these days from the chosen accounts and categories count.'}>
        <input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} disabled={busy} />
      </Field>
      <fieldset className="ev-cover">
        <legend>What counts (optional)</legend>
        <p className="group-note">Leave everything unticked to count the whole wallet. Ticked categories include their subcategories.</p>
        {accounts.length > 0 && (
          <div className="ev-cover-group" role="group" aria-label="Accounts">
            <strong>Accounts</strong>
            {accounts.map((a) => (
              <label key={a.id} className="check">
                <input type="checkbox" checked={coverAccounts.includes(a.id)} disabled={busy} onChange={(e) => setCoverAccounts(toggle(coverAccounts, a.id, e.target.checked))} />
                <span className="check-name">{a.name}</span>
              </label>
            ))}
          </div>
        )}
        {coverOptions.length > 0 && (
          <div className="ev-cover-group" role="group" aria-label="Categories">
            <strong>Categories</strong>
            {coverOptions.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={coverCategories.includes(c.id)} disabled={busy} onChange={(e) => setCoverCategories(toggle(coverCategories, c.id, e.target.checked))} />
                <Swatch color={colorOfId(c.id)} />
                <span className="check-name">{c.name}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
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
      <fieldset className="ev-repeat">
        <legend>Repeat (optional)</legend>
        <Field label="Repeat">
          <select value={repeatKind} onChange={(e) => setRepeatKind(e.target.value)} disabled={busy}>
            <option value="">Does not repeat</option>
            <option value="yearly">Every year</option>
            <option value="months">Every few months</option>
          </select>
        </Field>
        {repeatKind === 'months' && (
          <Field label="Every how many months">
            <select value={repeatMonths} onChange={(e) => setRepeatMonths(e.target.value)} disabled={busy}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? 'Every month' : `Every ${n} months`}</option>)}
            </select>
          </Field>
        )}
        {repeatKind !== '' && <p className="group-note">Nothing is created automatically. When the event ends, you can create the next one with these values.</p>}
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save event' : 'Create event'}</Button>
    </form>
  )
}
