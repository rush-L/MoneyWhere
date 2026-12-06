import { useState, type FormEvent } from 'react'
import { formatMinor, type Minor } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { todayLocal } from '../transactions/transaction'
import { parseSettlement } from './split'

export interface SettlePrefill {
  payer: string
  receiver: string
  amount: Minor
}

export interface SettleParty {
  id: string
  label: string
}

/**
 * Settle up (spec 9.6): records that `payer` paid `receiver` outside the wallet's accounts. Prefilled from a suggested payment; the amount and
 * date can change (a larger amount turns the balance around). `parties`: who can be picked. A member who is neither side must be the owner:
 * that is checked here for the message, and by the database for real. `save` throws a SplitError with a user-safe message, shown in the dialog.
 */
export function SettleDialog({ open, onClose, prefill, parties, userId, isOwner, save }: {
  open: boolean
  onClose: () => void
  prefill: SettlePrefill | null
  parties: readonly SettleParty[]
  userId: string
  isOwner: boolean
  save: (v: { payer: string; receiver: string; amount_minor: number; date: string; note: string | null }) => Promise<void>
}) {
  return (
    <Dialog open={open} onClose={onClose} sheet title="Settle up">
      {open && <SettleForm key={prefill ? `${prefill.payer}:${prefill.receiver}:${prefill.amount}` : 'new'} prefill={prefill} parties={parties} userId={userId} isOwner={isOwner} save={save} onDone={onClose} />}
    </Dialog>
  )
}

function SettleForm({ prefill, parties, userId, isOwner, save, onDone }: { prefill: SettlePrefill | null; parties: readonly SettleParty[]; userId: string; isOwner: boolean; save: (v: { payer: string; receiver: string; amount_minor: number; date: string; note: string | null }) => Promise<void>; onDone: () => void }) {
  const [payer, setPayer] = useState(prefill?.payer ?? userId)
  const [receiver, setReceiver] = useState(prefill?.receiver ?? '')
  const [amount, setAmount] = useState(prefill ? formatMinor(prefill.amount) : '')
  const [date, setDate] = useState(todayLocal())
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const options = parties.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseSettlement({ payer, receiver, amount, date, note })
    if (!parsed.ok) return setError(parsed.error)
    if (!isOwner && parsed.value.payer !== userId && parsed.value.receiver !== userId) return setError('You can only record a settlement you pay or receive. The wallet owner can record one between two other people.')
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
      <p className="note">Records that money changed hands outside this wallet&apos;s accounts. It changes only the two people&apos;s balances: no account, budget or report moves.</p>
      <Field label="Who pays">
        <select value={payer} onChange={(e) => setPayer(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>
          {options}
        </select>
      </Field>
      <Field label="Who receives">
        <select value={receiver} onChange={(e) => setReceiver(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>
          {options}
        </select>
      </Field>
      <Field label="Amount (₱)"><input className="amount-input" inputMode="decimal" enterKeyHint="done" value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} disabled={busy} /></Field>
      <Field label="Date"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy} /></Field>
      <Field label="Note (optional)"><input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} disabled={busy} /></Field>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record settlement'}</Button>
      </div>
    </form>
  )
}
