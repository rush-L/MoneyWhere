import { useMemo, useState, type FormEvent } from 'react'
import { interestKey, statementOnOrAfter } from '../../domain/finance/cardStatement'
import { formatPeso, shortDay } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { createCardService } from './cardService'
import {
  defaultTrackFrom, emptyTermsForm, interestText, parseTermsForm, recentStatements, statementLine, statusText, TERMS_NEED_CONNECTION, termsFormValues,
  type CardTermsRow, type CardView, type TermsFormInput,
} from './cards'

/**
 * Card statements on a Credit Card (spec 7.2): the latest statement, its status and the interest line, a Statements list, and
 * the owner's Card terms dialog. Everything is computed on the device; terms and Undo need a connection.
 *   view     undefined: the card has no terms (or they are not known yet: `known` false).
 */
export function CardStatementPanel({ account, dueDay, view, known, isOwner, online, today, onChanged }: {
  account: { id: string; name: string }
  dueDay: number | null
  view: CardView | undefined
  known: boolean
  isOwner: boolean
  online: boolean
  today: string
  onChanged: () => void
}) {
  const [termsOpen, setTermsOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const terms = view?.terms
  return (
    <div className="card-statement">
      {view && !view.ok && <small className="error">Statement: {view.error}</small>}
      {view?.ok && !view.latest && <small>No statement yet. The first one closes on {shortDay(statementOnOrAfter(view.terms.statement_day, view.terms.track_from))}.</small>}
      {view?.ok && view.latest && (
        <>
          <small className="card-statement-line">{statementLine(view.latest)}</small>
          <small><b>{statusText(view.latest)}</b></small>
          {interestText(view.latest, view.handled, view.skipped, view.account.id, today) && <small>{interestText(view.latest, view.handled, view.skipped, view.account.id, today)}</small>}
        </>
      )}
      <div className="actions">
        {view?.ok && view.statements.length > 0 && <Button variant="secondary" onClick={() => setListOpen(true)}>Statements</Button>}
        {isOwner && known && (
          <Button variant="ghost" onClick={() => setTermsOpen(true)} disabled={!online} aria-label={`Card terms for ${account.name}`}>
            {terms ? 'Card terms' : 'Set up statements'}
          </Button>
        )}
      </div>
      {isOwner && known && !online && <small className="note">{TERMS_NEED_CONNECTION}</small>}
      {termsOpen && <TermsDialog account={account} dueDay={dueDay} terms={terms} today={today} onClose={() => setTermsOpen(false)} onSaved={() => { setTermsOpen(false); onChanged() }} />}
      {listOpen && view?.ok && <StatementsDialog view={view} online={online} today={today} onClose={() => setListOpen(false)} onChanged={onChanged} />}
    </div>
  )
}

function TermsDialog({ account, dueDay, terms, today, onClose, onSaved }: { account: { id: string; name: string }; dueDay: number | null; terms: CardTermsRow | undefined; today: string; onClose: () => void; onSaved: () => void }) {
  const service = useMemo(() => (supabase ? createCardService(supabase) : null), [])
  const [form, setForm] = useState<TermsFormInput>(() => (terms ? termsFormValues(terms) : emptyTermsForm()))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmOff, setConfirmOff] = useState(false)
  const set = (k: keyof TermsFormInput) => (e: { target: { value: string } }) => {
    const v = e.target.value
    // A new statement day resets Track from to the latest statement date on or before today for that day (spec 7.2).
    setForm((f) => (k === 'statementDay' ? { ...f, statementDay: v, trackFrom: defaultTrackFrom(v, today) } : { ...f, [k]: v }))
  }

  async function save(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseTermsForm(form, today)
    if (!parsed.ok) return setError(parsed.error)
    if (!service) return
    setBusy(true)
    setError(null)
    try {
      await service.save(account.id, parsed.value, !!terms)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the card terms.')
    } finally {
      setBusy(false)
    }
  }
  async function turnOff() {
    if (!service) return
    setBusy(true)
    setError(null)
    try {
      await service.remove(account.id)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not turn off the card terms.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} dismissible={!busy} title={`Card terms · ${account.name}`}>
      {dueDay === null ? (
        <p className="note">Statements use the card&apos;s due day. Edit the card and set its due day first.</p>
      ) : (
        <form onSubmit={(e) => void save(e)} noValidate>
          <p className="note">Statements are due on day {dueDay}, the card&apos;s due day. Interest is a simple estimate: what is left of a statement after its due date × the monthly rate. You confirm each charge from your bank&apos;s statement.</p>
          <Field label="Statement day (1 to 31)">
            <input className="amount-input" inputMode="numeric" maxLength={2} value={form.statementDay} placeholder="e.g. 15" onChange={set('statementDay')} disabled={busy} />
          </Field>
          <Field label="Track from">
            <input type="date" value={form.trackFrom} onChange={set('trackFrom')} disabled={busy} />
          </Field>
          <Field label="Interest rate per month (%, optional)">
            <input className="amount-input" inputMode="decimal" value={form.rate} placeholder="e.g. 3" onChange={set('rate')} disabled={busy} />
          </Field>
          <Field label="Minimum payment (% of the statement, optional)">
            <input className="amount-input" inputMode="decimal" value={form.minPct} placeholder="e.g. 3" onChange={set('minPct')} disabled={busy} />
          </Field>
          <Field label="Minimum payment amount (₱, optional)">
            <input className="amount-input" inputMode="decimal" value={form.minAmount} placeholder="e.g. 500" onChange={set('minAmount')} disabled={busy} />
          </Field>
          <small>Statements before Track from are not counted, so setting this up never creates old interest charges. A change applies to charges not yet recorded.</small>
          {error && <p role="alert" className="error">{error}</p>}
          <div className="actions">
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
            {terms && (confirmOff
              ? <><Button variant="danger" onClick={() => void turnOff()} disabled={busy}>Confirm turn off</Button><Button variant="ghost" onClick={() => setConfirmOff(false)} disabled={busy}>Cancel</Button></>
              : <Button variant="ghost" className="text-danger" onClick={() => setConfirmOff(true)} disabled={busy}>Turn off</Button>)}
          </div>
          {terms && confirmOff && <small>Recorded interest expenses stay as they are.</small>}
        </form>
      )}
    </Dialog>
  )
}

function StatementsDialog({ view, online, today, onClose, onChanged }: { view: Extract<CardView, { ok: true }>; online: boolean; today: string; onClose: () => void; onChanged: () => void }) {
  const service = useMemo(() => (supabase ? createCardService(supabase) : null), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function undo(date: string) {
    if (!service) return
    setBusy(date)
    setError(null)
    try {
      await service.unskip(view.account.id, date)
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not undo.')
    } finally {
      setBusy(null)
    }
  }
  const list = recentStatements(view.statements)
  return (
    <Dialog open onClose={onClose} title={`Statements · ${view.account.name}`}>
      {error && <p role="alert" className="error">{error}</p>}
      {view.statements.length > list.length && <p className="note">The {list.length} most recent statements.</p>}
      <ul className="statement-list">
        {list.map((s) => {
          const key = interestKey(view.account.id, s.statementDate)
          const line = interestText(s, view.handled, view.skipped, view.account.id, today)
          return (
            <li key={s.statementDate} className="statement-item">
              <div className="statement-head">
                <strong>{shortDay(s.statementDate)}</strong>
                <strong><Money minor={s.balance} /></strong>
              </div>
              <small className="tx-meta">{shortDay(s.periodStart)} – {shortDay(s.statementDate)} · Due {shortDay(s.dueDate)}{s.minimum !== null && <> · Minimum {formatPeso(s.minimum)}</>}</small>
              <small>Paid toward it {formatPeso(s.paid)} · <b>{statusText(s)}</b></small>
              {line && <small>{line}</small>}
              {view.skipped.has(key) && (
                <div className="actions">
                  <Button variant="ghost" disabled={!online || busy !== null} onClick={() => void undo(s.statementDate)} aria-label={`Undo not charged for the ${shortDay(s.statementDate)} statement`}>{busy === s.statementDate ? 'Undoing…' : 'Undo'}</Button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {!online && <p className="note">{TERMS_NEED_CONNECTION}</p>}
    </Dialog>
  )
}
