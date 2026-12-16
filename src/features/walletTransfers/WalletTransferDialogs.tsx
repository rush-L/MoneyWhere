import { useState, type FormEvent } from 'react'
import { formatMinor, formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import type { TransactionRow } from '../transactions/transaction'
import { DELETE_NOTE, OFFLINE_ACTION, parseWalletTransfer, type WalletTransferInfo } from './walletTransfer'
import { WalletTransferConflictError, type createWalletTransferService } from './walletTransferService'

type Service = ReturnType<typeof createWalletTransferService>

interface Common {
  /** This side of the transfer (its version, amount, date and note); null = closed. */
  leg: TransactionRow | null
  info: WalletTransferInfo | undefined
  /** Name of this wallet's account on this side. */
  accountName: string
  service: Service | null
  online: boolean
  onClose: () => void
  /** The pair changed (or was found stale): reload. `notice` is what to tell the user. */
  onDone: (notice: string, reload: boolean) => void
}

const route = (leg: TransactionRow, info: WalletTransferInfo | undefined, own: string): string =>
  info?.state === 'both' ? (leg.wallet_transfer_leg === 'out' ? `${own} → ${info.other_account_name} (${info.other_wallet_name})` : `${info.other_account_name} (${info.other_wallet_name}) → ${own}`) : own

/** Edit the amount, date and note of a transfer to another wallet, on both sides in one call (spec 10.1). The accounts and wallets cannot change. Phone first: one column, full-width controls. */
export function EditWalletTransferDialog({ leg, info, accountName, service, online, onClose, onDone }: Common) {
  const [form, setForm] = useState<{ id: string; amount: string; date: string; note: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The form starts from the row each time the dialog opens for another leg; typing is kept while it stays open.
  const f = form && form.id === leg?.id ? form : leg ? { id: leg.id, amount: formatMinor(leg.amount_minor), date: leg.date, note: leg.note ?? '' } : null
  const set = (k: 'amount' | 'date' | 'note') => (e: { target: { value: string } }) => f && setForm({ ...f, [k]: e.target.value })
  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (!leg || !f || !service) return
    if (!online) return setError(OFFLINE_ACTION)
    const parsed = parseWalletTransfer(f)
    if (!parsed.ok) return setError(parsed.error)
    if (!info?.link_id || leg.version === undefined) return setError('Reload the transactions, then try again.')
    setBusy(true)
    setError(null)
    try {
      await service.update(info.link_id, leg.version, parsed.value)
      setForm(null)
      onDone('Transfer saved in both wallets.', true)
    } catch (e) {
      if (e instanceof WalletTransferConflictError) {
        setForm(null)
        onDone(e.message, true)
      } else setError(e instanceof Error ? e.message : 'Could not save the transfer.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={!!leg} onClose={() => { setForm(null); setError(null); onClose() }} dismissible={!busy} sheet title="Edit transfer between wallets">
      {leg && f && (
        <form onSubmit={(e) => void save(e)} noValidate>
          <p className="note">{route(leg, info, accountName)}</p>
          <p className="field-hint">The accounts and wallets can&apos;t change. To change them, delete this transfer and record it again.</p>
          <Field label="Amount (₱)"><input className="amount-input" inputMode="decimal" enterKeyHint="done" value={f.amount} onChange={set('amount')} disabled={busy} /></Field>
          <Field label="Transaction Date"><input type="date" value={f.date} onChange={set('date')} disabled={busy} /></Field>
          <Field label="Note (optional)"><input value={f.note} maxLength={500} onChange={set('note')} disabled={busy} /></Field>
          <p className="field-hint">The amount, date and note change in both wallets.</p>
          {!online && <p role="status" className="note">{OFFLINE_ACTION}</p>}
          {error && <p role="alert" className="error">{error}</p>}
          <div className="sheet-actions"><Button type="submit" disabled={busy || !online}>{busy ? 'Saving…' : 'Save Changes'}</Button></div>
        </form>
      )}
    </Dialog>
  )
}

/** Confirm deleting a transfer to another wallet: both sides and the link go in one call. The text names both accounts and the other wallet (spec 10.1). */
export function DeleteWalletTransferDialog({ leg, info, accountName, service, online, onClose, onDone }: Common) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function confirm() {
    if (!leg || !service) return
    if (!online) return setError(OFFLINE_ACTION)
    if (!info?.link_id || leg.version === undefined) return setError('Reload the transactions, then try again.')
    setBusy(true)
    setError(null)
    try {
      await service.remove(info.link_id, leg.version)
      onDone('Transfer deleted.', true)
    } catch (e) {
      if (e instanceof WalletTransferConflictError) onDone(e.message, true)
      else setError(e instanceof Error ? e.message : 'Could not delete the transfer.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={!!leg} onClose={() => { setError(null); onClose() }} dismissible={!busy} sheet title="Delete transfer between wallets?">
      {leg && (
        <div>
          <p className="note">{route(leg, info, accountName)} · {formatPeso(leg.amount_minor)}</p>
          <p>{DELETE_NOTE(info?.state === 'both' ? info.other_wallet_name : null)}</p>
          {!online && <p role="status" className="note">{OFFLINE_ACTION}</p>}
          {error && <p role="alert" className="error">{error}</p>}
          <div className="sheet-actions">
            <Button variant="danger" onClick={() => void confirm()} disabled={busy || !online}>{busy ? 'Deleting…' : 'Delete transfer'}</Button>
            <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
