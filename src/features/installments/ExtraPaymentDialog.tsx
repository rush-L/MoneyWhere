import { useState, type FormEvent } from 'react'
import { formatMinor, formatPeso, parseMinor, type TermMode } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { isAssetAccountType, EXTRA_NOTE_MAX, extraPreviewText, parseExtraForm, planOwed, planTitle, serverHandled, type InstallmentPlan, type LoanExtraRow, type PaymentLink } from './installments'
import type { NewExtraCall } from './installmentService'

interface AccountRef {
  id: string
  name: string
  type: string
}

/**
 * Extra payment on a loan schedule (spec 9.5, Loan follow-ups): amount (at most what is still owed on the schedule, "Pay off" fills it all),
 * Pay from, date, note, and a live preview of the recalculated schedule. One server call, online only. The two ids are made once when the
 * dialog opens, so pressing Record again after a lost response is the same call. "After this payment" (Lower the payment / Shorten the term,
 * spec 9.5 Loan safety) is not offered for a payoff, which is always sent as lower. Mount it only while open (a new opening = new ids).
 */
export function ExtraPaymentDialog({ plan, planLinks, accounts, today, online, canEditNow, service, onClose, onDone }: {
  plan: InstallmentPlan
  planLinks: readonly PaymentLink[]
  accounts: readonly AccountRef[]
  today: string
  online: boolean
  canEditNow: boolean
  service: { recordExtra: (call: NewExtraCall) => Promise<LoanExtraRow> }
  onClose: () => void
  onDone: (notice: string) => void | Promise<void>
}) {
  const sources = accounts.filter((a) => isAssetAccountType(a.type))
  const { k } = serverHandled(plan.id, planLinks)
  const owed = planOwed(plan, k)
  const [ids] = useState(() => ({ extraId: crypto.randomUUID(), transactionId: crypto.randomUUID() }))
  const [form, setForm] = useState({ amount: '', fromId: plan.pay_from_account_id && sources.some((a) => a.id === plan.pay_from_account_id) ? plan.pay_from_account_id : '', date: today, note: '' })
  const [termMode, setTermMode] = useState<TermMode>('lower')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const amount = (() => {
    try {
      return form.amount.trim() ? parseMinor(form.amount.trim()) : null
    } catch {
      return null
    }
  })()
  const isPayoff = amount !== null && amount === owed
  const mode: TermMode = isPayoff ? 'lower' : termMode
  const preview = amount !== null ? extraPreviewText(plan, k, amount, mode, formatPeso) : null
  const tooLarge = amount !== null && amount > owed
  const live = canEditNow && online

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseExtraForm(form, { owed, accounts })
    if (!parsed.ok) return setError(parsed.error)
    setBusy(true)
    setError(null)
    try {
      await service.recordExtra({ ...ids, planId: plan.id, fromAccountId: parsed.value.fromAccountId, amount: parsed.value.amount, date: parsed.value.date, note: parsed.value.note, termMode: parsed.value.amount === owed ? 'lower' : termMode })
      onClose()
      await onDone(parsed.value.amount === owed ? 'Loan paid off. The remaining payments are no longer due.' : termMode === 'shorten' ? 'Extra payment recorded. The term was shortened.' : 'Extra payment recorded. The schedule was recalculated.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not record the extra payment. Nothing was saved. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} dismissible={!busy} sheet title={`Extra payment · ${planTitle(plan, accounts)}`}>
      <form onSubmit={(e) => void submit(e)} noValidate className="inst-fields">
        <p className="note">Pays principal on top of the schedule as a transfer into the loan. {isPayoff ? 'Paying everything still owed ends the loan.' : mode === 'shorten' ? 'Each remaining payment stays the same and the loan needs fewer payments.' : 'The number of payments stays the same and each remaining payment gets smaller.'}</p>
        <p className="extra-owed">Still owed on the schedule: <strong>{formatPeso(owed)}</strong></p>
        <div className="extra-amount">
          <Field label="Amount (₱)">
            <input inputMode="decimal" enterKeyHint="next" value={form.amount} placeholder="0.00" onChange={(e) => setForm({ ...form, amount: e.target.value })} disabled={busy} />
          </Field>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setForm({ ...form, amount: formatMinor(owed) })}>Pay off</Button>
        </div>
        {!isPayoff && (
          <fieldset className="extra-mode" disabled={busy}>
            <legend>After this payment</legend>
            <label className="check">
              <input type="radio" name="extra-term-mode" value="lower" checked={termMode === 'lower'} onChange={() => setTermMode('lower')} />
              <span className="check-name">Lower the payment</span>
            </label>
            <label className="check">
              <input type="radio" name="extra-term-mode" value="shorten" checked={termMode === 'shorten'} onChange={() => setTermMode('shorten')} />
              <span className="check-name">Shorten the term</span>
            </label>
          </fieldset>
        )}
        <Field label="Pay from">
          <select value={form.fromId} onChange={(e) => setForm({ ...form, fromId: e.target.value })} disabled={busy}>
            <option value="">Choose…</option>
            {sources.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </Field>
        <Field label="Date"><input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} disabled={busy} /></Field>
        <Field label="Note (optional)"><input value={form.note} maxLength={EXTRA_NOTE_MAX} onChange={(e) => setForm({ ...form, note: e.target.value })} disabled={busy} /></Field>
        {preview && <p role="status" className="note info" data-testid="extra-preview">{preview}</p>}
        {tooLarge && <p role="alert" className="error">The extra payment is more than the amount still owed.</p>}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="sheet-actions"><Button type="submit" disabled={busy || !live}>{busy ? 'Saving…' : 'Record extra payment'}</Button></div>
        {!live && <p role="status" className="note">An extra payment needs an internet connection and is never queued.</p>}
      </form>
    </Dialog>
  )
}
