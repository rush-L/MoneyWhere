import { useState, type FormEvent } from 'react'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { RECURRING_MAX_INTERVAL } from '../../domain/finance'
import { ACCOUNT_TYPE_LABELS, type Account } from '../accounts/account'
import type { WalletEvent } from '../events/events'
import { todayLocal } from '../transactions/transaction'
import type { WishlistItem } from '../wishlist/wishlist'
import { blankFund, FUND_NAME_MAX, fundToInput, linkPrefill, parseFund, type FundInput, type LinkKind, type NewFund, type ReservedFund, type ScheduleFrequency } from './reserved'

export const ACCOUNT_LOCKED_HINT = 'The account cannot change while expenses have been spent from this fund.'

/**
 * Create / edit form (any member; the caller hides it while offline or showing a saved snapshot). The server validates everything
 * again. `save` throws a ReservedFundError with a user-safe message, which is shown in the dialog.
 * `accounts`: this wallet's asset accounts. `items` / `events`: what the fund can link to (already without those that have a fund).
 */
export function FundFormDialog({ open, onClose, editing, accounts, items, events, accountLocked, save }: {
  open: boolean
  onClose: () => void
  editing: ReservedFund | null
  accounts: readonly Pick<Account, 'id' | 'name' | 'type'>[]
  items: readonly Pick<WishlistItem, 'id' | 'name' | 'target_minor'>[]
  events: readonly Pick<WalletEvent, 'id' | 'name' | 'limitMinor'>[]
  accountLocked: boolean
  save: (v: NewFund) => Promise<void>
}) {
  return (
    <Dialog open={open} onClose={onClose} sheet title={editing ? 'Edit fund' : 'New reserved fund'}>
      {open && <FundForm key={editing?.id ?? 'new'} editing={editing} accounts={accounts} items={items} events={events} accountLocked={accountLocked} save={save} onDone={onClose} />}
    </Dialog>
  )
}

function FundForm({ editing, accounts, items, events, accountLocked, save, onDone }: {
  editing: ReservedFund | null
  accounts: readonly Pick<Account, 'id' | 'name' | 'type'>[]
  items: readonly Pick<WishlistItem, 'id' | 'name' | 'target_minor'>[]
  events: readonly Pick<WalletEvent, 'id' | 'name' | 'limitMinor'>[]
  accountLocked: boolean
  save: (v: NewFund) => Promise<void>
  onDone: () => void
}) {
  const [form, setForm] = useState<FundInput>(() => (editing ? fundToInput(editing) : blankFund(accounts[0]?.id ?? '')))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof FundInput) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  function pickKind(kind: LinkKind) {
    setForm({ ...form, linkKind: kind, linkId: '' })
  }
  function pickLink(id: string) {
    const ref = form.linkKind === 'wishlist' ? items.find((i) => i.id === id) : events.find((e) => e.id === id)
    const target = form.linkKind === 'wishlist' ? (ref as (typeof items)[number] | undefined)?.target_minor : (ref as (typeof events)[number] | undefined)?.limitMinor
    const fill = !editing && ref && target !== undefined ? linkPrefill(form.linkKind, { name: ref.name, target }) : null // a new fund takes the name and target; both stay editable
    setForm({ ...form, linkId: id, ...(fill ?? {}) })
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseFund(form)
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
      <Field label="Name"><input value={form.name} maxLength={FUND_NAME_MAX} onChange={set('name')} disabled={busy} autoComplete="off" /></Field>
      <Field label="Held on account" hint={accountLocked ? ACCOUNT_LOCKED_HINT : 'Cash, e-wallet or bank. The money stays in the account; this only sets it aside.'}>
        <select value={form.accountId} onChange={set('accountId')} disabled={busy || accountLocked}>
          {!form.accountId && <option value="">Choose…</option>}
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({ACCOUNT_TYPE_LABELS[a.type]})</option>)}
        </select>
      </Field>
      <Field label="Target amount (₱, optional)"><input inputMode="decimal" value={form.target} placeholder="0.00" onChange={set('target')} disabled={busy} /></Field>
      <Field label="Target date (optional)"><input type="date" value={form.targetDate} onChange={set('targetDate')} disabled={busy} /></Field>
      <Field label="Linked to (optional)">
        <select value={form.linkKind} onChange={(e) => pickKind(e.target.value as LinkKind)} disabled={busy}>
          <option value="none">Nothing</option>
          <option value="wishlist">A wishlist item</option>
          <option value="event">An event</option>
        </select>
      </Field>
      {form.linkKind === 'wishlist' && (
        <Field label="Wishlist item" hint={items.length === 0 ? 'No wishlist item of this wallet is free to link.' : undefined}>
          <select value={form.linkId} onChange={(e) => pickLink(e.target.value)} disabled={busy}>
            <option value="">Choose…</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        </Field>
      )}
      {form.linkKind === 'event' && (
        <Field label="Event" hint={events.length === 0 ? 'No event of this wallet is free to link.' : undefined}>
          <select value={form.linkId} onChange={(e) => pickLink(e.target.value)} disabled={busy}>
            <option value="">Choose…</option>
            {events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="Note (optional)"><input value={form.note} maxLength={500} onChange={set('note')} disabled={busy} /></Field>
      <div className="rf-sched">
        <label className="check">
          <input type="checkbox" checked={form.scheduleOn} disabled={busy} onChange={(e) => setForm({ ...form, scheduleOn: e.target.checked, scheduleStart: form.scheduleStart || todayLocal() })} />
          <span>Reserve on a schedule</span>
        </label>
        {form.scheduleOn && (
          <>
            <p className="note">Nothing is reserved by itself. When a date comes, you are asked to reserve it or skip it.</p>
            <Field label="Amount each time (₱)"><input inputMode="decimal" value={form.scheduleAmount} placeholder="0.00" onChange={set('scheduleAmount')} disabled={busy} /></Field>
            <div className="rf-sched-row">
              <Field label="Repeat">
                <select value={form.scheduleFrequency} onChange={(e) => setForm({ ...form, scheduleFrequency: e.target.value as ScheduleFrequency })} disabled={busy}>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </Field>
              <Field label={`Every (1 to ${RECURRING_MAX_INTERVAL})`}>
                <select value={form.scheduleInterval} onChange={set('scheduleInterval')} disabled={busy}>
                  {Array.from({ length: RECURRING_MAX_INTERVAL }, (_, n) => <option key={n + 1} value={String(n + 1)}>{n + 1} {form.scheduleFrequency === 'weekly' ? (n === 0 ? 'week' : 'weeks') : (n === 0 ? 'month' : 'months')}</option>)}
                </select>
              </Field>
            </div>
            <Field label="First reserve date"><input type="date" value={form.scheduleStart} onChange={set('scheduleStart')} disabled={busy} /></Field>
            <Field label="Last reserve date (optional)"><input type="date" value={form.scheduleEnd} onChange={set('scheduleEnd')} disabled={busy} /></Field>
          </>
        )}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save fund' : 'Create fund'}</Button>
      </div>
    </form>
  )
}
