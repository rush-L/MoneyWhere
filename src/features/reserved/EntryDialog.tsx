import { useState, type FormEvent } from 'react'
import { formatMinor, formatPeso, type EntryKind } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { todayLocal } from '../transactions/transaction'
import { parseEntry, type NewEntry } from './reserved'

/**
 * Reserve or release money in a fund (spec 12.3). Not a transaction: it moves no money. `cap` is the most the form allows (free money
 * for a reserve, Reserved for a release); that is a UI rule, the server checks amounts but never balances. `save` throws a
 * ReservedFundError with a user-safe message, which is shown in the dialog.
 * `occurrence` (a scheduled reserve, spec 12.3): the form opens with the occurrence date and the suggested amount (both can be changed;
 * the cap stays) and the saved entry carries `occurrence_date`.
 */
export type Occurrence = { date: string; suggested: number }
export function EntryDialog({ open, onClose, kind, fundName, cap, save, occurrence }: { open: boolean; onClose: () => void; kind: EntryKind; fundName: string; cap: number; save: (v: NewEntry) => Promise<void>; occurrence?: Occurrence | null }) {
  return (
    <Dialog open={open} onClose={onClose} sheet title={kind === 'reserve' ? `Reserve into ${fundName}` : `Release from ${fundName}`}>
      {open && <EntryForm key={`${kind}:${occurrence?.date ?? ''}`} kind={kind} cap={cap} save={save} onDone={onClose} occurrence={occurrence ?? null} />}
    </Dialog>
  )
}

function EntryForm({ kind, cap, save, onDone, occurrence }: { kind: EntryKind; cap: number; save: (v: NewEntry) => Promise<void>; onDone: () => void; occurrence: Occurrence | null }) {
  const [amount, setAmount] = useState(() => (occurrence && occurrence.suggested > 0 ? formatMinor(occurrence.suggested) : ''))
  const [date, setDate] = useState(() => occurrence?.date ?? todayLocal())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseEntry(kind, { amount, date, note }, cap, occurrence?.date)
    if (!parsed.ok) return setError(parsed.error)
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
      <p className="note">{kind === 'reserve' ? 'Sets money aside. It stays in the account and is not spending.' : 'Frees money from this fund. It stays in the account.'} {kind === 'reserve' ? 'Free to reserve' : 'Reserved in this fund'}: <b>{formatPeso(Math.max(0, cap))}</b>.</p>
      <Field label="Amount (₱)"><input className="amount-input" inputMode="decimal" enterKeyHint="done" value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} disabled={busy} autoFocus /></Field>
      <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} /></Field>
      <Field label="Note (optional)"><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} disabled={busy} /></Field>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : kind === 'reserve' ? 'Reserve' : 'Release'}</Button>
      </div>
    </form>
  )
}
