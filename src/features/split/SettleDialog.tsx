import { useRef, useState, type FormEvent } from 'react'
import { formatMinor, type Minor } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { todayLocal } from '../transactions/transaction'
import { parseSettlement } from './split'
import { ARCHIVED_TOGGLE_NOTE, parseTransferAccounts, TRANSFER_NOTE, TRANSFER_TOGGLE_LABEL } from './settlementTransfer'

export interface SettlePrefill {
  payer: string
  receiver: string
  amount: Minor
}

export interface SettleValues {
  payer: string
  receiver: string
  amount_minor: number
  date: string
  note: string | null
  /** Present only when "Also move money between accounts" is on (spec 9.6). `id` is kept across retries of the same submit. */
  transfer?: { id: string; from_account_id: string; to_account_id: string }
}

export interface SettleAccount {
  id: string
  label: string
}

export interface SettleParty {
  id: string
  label: string
}

/**
 * Settle up (spec 9.6): records that `payer` paid `receiver` outside the wallet's accounts. Prefilled from a suggested payment; the amount and
 * date can change (a larger amount turns the balance around). `parties`: who can be picked. A member who is neither side must be the owner:
 * that is checked here for the message, and by the database for real. `accounts`: this wallet's accounts (never another wallet's) for the optional transfer;
 * omitted = no transfer option. `archived`: the option is not offered (it is a transaction write, spec 9.6). `save` throws a SplitError with a user-safe message, shown in the dialog.
 */
export function SettleDialog({ open, onClose, prefill, parties, userId, isOwner, save, accounts, archived = false }: {
  open: boolean
  onClose: () => void
  prefill: SettlePrefill | null
  parties: readonly SettleParty[]
  userId: string
  isOwner: boolean
  save: (v: SettleValues) => Promise<void>
  accounts?: readonly SettleAccount[]
  archived?: boolean
}) {
  return (
    <Dialog open={open} onClose={onClose} sheet title="Settle up">
      {open && <SettleForm key={prefill ? `${prefill.payer}:${prefill.receiver}:${prefill.amount}` : 'new'} prefill={prefill} parties={parties} userId={userId} isOwner={isOwner} save={save} accounts={accounts} archived={archived} onDone={onClose} />}
    </Dialog>
  )
}

function SettleForm({ prefill, parties, userId, isOwner, save, accounts, archived, onDone }: { prefill: SettlePrefill | null; parties: readonly SettleParty[]; userId: string; isOwner: boolean; save: (v: SettleValues) => Promise<void>; accounts?: readonly SettleAccount[]; archived: boolean; onDone: () => void }) {
  const settlementId = useRef(crypto.randomUUID()) // one id per opening of the form: a retry after a lost response records nothing twice
  const [withTransfer, setWithTransfer] = useState(false)
  const [fromAccount, setFromAccount] = useState('')
  const [toAccount, setToAccount] = useState('')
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
    if (withTransfer) {
      const t = parseTransferAccounts(fromAccount, toAccount)
      if (!t.ok) return setError(t.error)
    }
    setBusy(true)
    setError(null)
    try {
      await save(withTransfer ? { ...parsed.value, transfer: { id: settlementId.current, from_account_id: fromAccount, to_account_id: toAccount } } : parsed.value)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <p className="note">{withTransfer ? TRANSFER_NOTE : "Records that money changed hands outside this wallet's accounts. It changes only the two people's balances: no account, budget or report moves."}</p>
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
      {accounts && !archived && (
        <>
          <label className="check">
            <input type="checkbox" checked={withTransfer} disabled={busy} onChange={(e) => setWithTransfer(e.target.checked)} />
            <span>{TRANSFER_TOGGLE_LABEL}</span>
          </label>
          {withTransfer && (
            <>
              <Field label="From account">
                <select value={fromAccount} onChange={(e) => setFromAccount(e.target.value)} disabled={busy}>
                  <option value="">Choose…</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </Field>
              <Field label="To account">
                <select value={toAccount} onChange={(e) => setToAccount(e.target.value)} disabled={busy}>
                  <option value="">Choose…</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </Field>
            </>
          )}
        </>
      )}
      {accounts && archived && <p className="note">{ARCHIVED_TOGGLE_NOTE}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Record settlement'}</Button>
      </div>
    </form>
  )
}
