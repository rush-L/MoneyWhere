import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Participant } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { CategoryPicker } from '../categories/CategoryPicker'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { staleNote } from '../offline/syncLabels'
import { memberLabels, participantLabel } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import { ARCHIVED_MESSAGE, isArchived, type Wallet } from '../wallets/wallet'
import { categoryAfterTypeChange, categoryKindError, formatDay, todayLocal } from '../transactions/transaction'
import { TYPE_LABEL } from '../transactions/transactionFilter'
import { InstallmentsSection } from '../installments/InstallmentsSection'
import { memberName } from '../split/split'
import { SplitSection } from '../split/SplitSection'
import { buildSplit, initialSplitState, parseMinorStrict, type SplitFormState } from '../split/splitForm'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'
import { frequencyText, FREQUENCY_LABEL, NEEDS_CONNECTION, nextOccurrence, parseRule, ruleName, ruleToInput, type RecurringRule, type RuleInput } from './recurring'
import { templateNeedsUpdate } from './recurringSplit'
import { createRecurringService } from './recurringService'
import { useIncomePlans } from '../incomePlans/incomePlansData'
import { useRecurringData } from './useRecurringData'

const blank = (): RuleInput => ({ type: 'expense', accountId: '', destinationAccountId: '', categoryId: '', amount: '', frequency: 'monthly', interval: '1', startDate: todayLocal(), endDate: '', note: '', paidByUserId: '' })
const SIGN = { income: '+', expense: '−', transfer: '↔' } as const

/**
 * The wallet's recurring rules (spec 9.3): list, create, edit, pause, resume, delete, and skipped occurrences with Unskip.
 * Reading works from this device's snapshot. Every change needs a connection (never queued); the server decides who may
 * change a rule (its creator, or the wallet owner), the buttons here only mirror that.
 */
export function RecurringPage({ wallet, userId }: { wallet: Wallet; userId: string }) {
  const { online, items } = useOffline()
  useWatchWallet(wallet.id)
  const { data, stale, checking, error, reload } = useRecurringData(wallet.id, userId)
  const service = useMemo(() => (supabase ? createRecurringService(supabase) : null), [])
  const archived = isArchived(wallet)
  const isOwner = wallet.role === 'owner' // UX only; RLS enforces it
  const today = useMemo(() => todayLocal(), [])

  const memberService = useMemo(() => (supabase ? createMembershipService(supabase) : null), [])
  const [labels, setLabels] = useState<Map<string, string> | null>(null)
  const [people, setPeople] = useState<Participant[] | null>(null) // the current members for the Split section; null until the list loads (rule writes need a connection anyway)
  useEffect(() => {
    let live = true
    memberService?.listMembers(wallet.id).then((m) => { if (live) { setLabels(memberLabels(m, userId)); setPeople(m.map((x) => ({ id: x.userId, name: memberName(x) }))) } }, () => {}) // offline: unknown people are "Another member"
    return () => { live = false }
  }, [memberService, wallet.id, userId, online])

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<RecurringRule | null>(null)
  const [form, setForm] = useState<RuleInput>(blank)
  const [splitState, setSplitState] = useState<SplitFormState | null>(null) // null = untouched: the section shows its starting state, derived from the member list as it loads
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  // Income plan of an income rule (spec 9.3): applied by the server to each confirmed occurrence. Offered only from server-fresh plans.
  const incomePlans = useIncomePlans(wallet.id, userId)
  const planList = incomePlans.data?.plans ?? []
  const plansReady = !!incomePlans.data && !incomePlans.stale
  const [incomePlanId, setIncomePlanId] = useState('')
  const planLabel = (id: string) => planList.find((p) => p.id === id)?.name

  const accounts = useMemo(() => data?.accounts ?? [], [data])
  const categories = useMemo(() => data?.categories ?? [], [data])
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const categoryName = (id: string | null) => (id ? (categories.find((c) => c.id === id)?.name ?? 'Unknown category') : null)
  const title = (r: RecurringRule) => r.note?.trim() || (r.type === 'transfer' ? `${accountName(r.account_id)} → ${accountName(r.destination_account_id)}` : (categoryName(r.category_id) ?? 'Income'))
  const canManage = (r: RecurringRule) => isOwner || r.created_by === userId
  const set = (k: keyof RuleInput) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })
  const transfer = form.type === 'transfer'
  const memberIds = [...new Set([...(labels?.keys() ?? []), userId, form.paidByUserId].filter(Boolean))]
  const accountOptions = (exclude: string) => accounts.filter((a) => !transfer || a.id !== exclude).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)
  const canEditNow = online && !stale // never change anything from an unconfirmed snapshot

  // Split template (spec 9.3): the Split section of the expense form. Shown for an expense in a Split wallet, or when the rule already has a template
  // (kept but unused in a Shared Log wallet, where it can be removed with Not split). A new rule starts equal among all current members; editing never adds one.
  // An expense or income rule (spec 9.3). A new income rule starts Not split; changing the type drops the stored template and starts from the new type's default.
  const existingTemplate = editing && form.type === editing.type ? (editing.split_template ?? null) : null
  const splitVisible = (form.type === 'expense' || form.type === 'income') && (wallet.mode === 'split' || !!existingTemplate)
  const splitEffective = splitState ?? initialSplitState({ defaultEqual: wallet.mode === 'split' && form.type === 'expense' && !editing, existing: existingTemplate, people })
  const memberIdSet = useMemo(() => (labels ? new Set(labels.keys()) : null), [labels])

  function openNew() {
    setEditing(null)
    setForm({ ...blank(), accountId: accounts.length === 1 ? (accounts[0]?.id ?? '') : '' })
    setIncomePlanId('')
    setFormError(null)
    setSplitState(null)
    setFormOpen(true)
  }
  function openEdit(r: RecurringRule) {
    setEditing(r)
    // A payer who has since left is not offered: the server refuses it, so editing starts from "whoever confirms".
    const f = ruleToInput(r)
    setForm({ ...f, paidByUserId: labels?.has(f.paidByUserId) ? f.paidByUserId : '' })
    setIncomePlanId(r.income_plan_id ?? '')
    setFormError(null)
    setSplitState(null)
    setFormOpen(true)
  }
  const closeForm = () => { setFormOpen(false); setEditing(null) }

  async function run(action: () => Promise<void>, done?: string) {
    setPageError(null)
    setNotice(null)
    try {
      await action()
      if (done) setNotice(done)
      await reload()
    } catch (e) {
      setPageError(e instanceof Error ? e.message : 'Something went wrong. Please try again.')
    }
  }

  async function save(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseRule(form)
    if (!parsed.ok) return setFormError(parsed.error)
    const kindError = categoryKindError(parsed.value.type, parsed.value.category_id ?? '', categories) // the server enforces it too
    if (kindError) return setFormError(kindError)
    let value = parsed.value
    if (value.type === 'transfer' || (editing && value.type !== editing.type && !splitVisible)) value = { ...value, split_template: null } // a type change removes the template (the server needs current members for a kept one)
    else if (splitVisible) {
      const b = buildSplit(splitEffective, value.amount_minor, value.paid_by_user_id, people ?? [], existingTemplate)
      if (!b.ok) return setFormError(b.error)
      value = { ...value, split_template: b.split } // null = Not split
    }
    // An income rule's plan is sent only when the plans are loaded (else left as it is); any other type has none (the server clears it too).
    if (value.type !== 'income') value = { ...value, income_plan_id: null }
    else if (plansReady) value = { ...value, income_plan_id: incomePlanId && planList.some((p) => p.id === incomePlanId) ? incomePlanId : null }
    setBusy(true)
    setFormError(null)
    try {
      if (editing) await service!.update(editing.id, value)
      else await service!.create(value)
      setNotice(editing ? 'Rule saved. Occurrences already recorded or skipped are unchanged.' : 'Rule created.')
      closeForm()
      await reload()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save the rule.')
    } finally {
      setBusy(false)
    }
  }

  const rules = data?.rules ?? []
  const skipped = (data?.skips ?? []).filter((s) => rules.some((r) => r.id === s.rule_id))
  const ended = (r: RecurringRule) => r.end_date !== null && r.end_date < today && nextOccurrence(r, today) === null

  return (
    <>
      <PageHeader title="Recurring" level={2} actions={accounts.length > 0 ? <Button className="add-desktop" onClick={openNew} disabled={!canEditNow}>+ New rule</Button> : undefined} />
      {accounts.length > 0 && <button type="button" className="fab" aria-label="New recurring rule" onClick={openNew} disabled={!canEditNow}>+</button>}
      <p className="note">A rule never moves money by itself. When an occurrence is due, it shows on the Dashboard and you confirm or skip it.</p>
      {archived && <p role="status" className="note">{ARCHIVED_MESSAGE} Nothing can be confirmed or skipped until the owner unarchives it.</p>}
      {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {error && !data && <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{online ? error : "Recurring rules aren't saved on this device yet. Connect to the internet to load them."}</State>}
      {!data && !error && <State kind="loading">Loading recurring rules…</State>}
      {notice && <p role="status" className="note info">{notice}</p>}
      {pageError && <p role="alert" className="error">{pageError}</p>}
      {data && rules.length === 0 && <State kind="empty" action={accounts.length > 0 ? <Button onClick={openNew} disabled={!canEditNow}>Add a recurring rule</Button> : undefined}>{accounts.length > 0 ? 'No recurring rules yet. Add one for rent, a salary or a monthly transfer.' : 'Add an account first (owner), then add recurring rules here.'}</State>}
      {rules.length > 0 && (
        <ul className="rec-list">
          {rules.map((r) => {
            const next = r.paused_at ? null : nextOccurrence(r, today)
            return (
              <li key={r.id} className="card rec">
                <div className="rec-top">
                  <div className="rec-body">
                    <strong className="rec-title">{title(r)}</strong>
                    <small className="tx-meta">{frequencyText(r)} · {r.type === 'transfer' ? 'Transfer' : accountName(r.account_id)}{r.type !== 'transfer' && r.category_id ? ` · ${categoryName(r.category_id)}` : ''}</small>
                    <small className="tx-meta">
                      {r.paused_at ? 'Paused' : ended(r) ? 'Ended' : next ? <>Next: <time dateTime={next}>{formatDay(next)}</time></> : 'Ended'}
                      {' · '}Created by {participantLabel(r.created_by, userId, labels)}
                    </small>
                    <span className="rec-badges">
                      <Badge tone={r.type === 'income' ? 'good' : r.type === 'transfer' ? 'info' : 'neutral'}>{TYPE_LABEL[r.type]}</Badge>
                      {r.paused_at && <Badge tone="caution">Paused</Badge>}
                      {r.type === 'income' && r.income_plan_id && <Badge tone="info">{planLabel(r.income_plan_id) ? `Plan · ${planLabel(r.income_plan_id)}` : 'Plan'}</Badge>}
                      {r.split_template && <Badge>Split · {r.split_template.shares.length} {r.split_template.shares.length === 1 ? 'person' : 'people'}</Badge>}
                      {templateNeedsUpdate(r.split_template, memberIdSet) && <Badge tone="caution">Split needs updating</Badge>}
                      {!r.paused_at && ended(r) && <Badge>Ended</Badge>}
                    </span>
                  </div>
                  <strong className="rec-amount"><Money minor={r.amount_minor} prefix={SIGN[r.type]} /></strong>
                </div>
                {canManage(r) && (
                  <div className="actions">
                    <Button variant="secondary" disabled={!canEditNow} onClick={() => openEdit(r)} aria-label={`Edit ${title(r)}`}>Edit</Button>
                    <Button variant="secondary" disabled={!canEditNow} onClick={() => void run(() => service!.setPaused(r.id, !r.paused_at))} aria-label={`${r.paused_at ? 'Resume' : 'Pause'} ${title(r)}`}>{r.paused_at ? 'Resume' : 'Pause'}</Button>
                    {confirmDelete === r.id ? (
                      <>
                        <Button variant="danger" disabled={!canEditNow} onClick={() => { setConfirmDelete(null); void run(() => service!.remove(r.id), 'Rule deleted. Its transactions were kept.') }}>Confirm delete</Button>
                        <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                      </>
                    ) : (
                      <Button variant="ghost" className="text-danger" disabled={!canEditNow} onClick={() => setConfirmDelete(r.id)} aria-label={`Delete ${title(r)}`}>Delete</Button>
                    )}
                  </div>
                )}
                {confirmDelete === r.id && <small className="tx-meta">Transactions already recorded from this rule are kept. Its skipped occurrences are removed.</small>}
              </li>
            )
          })}
        </ul>
      )}
      {skipped.length > 0 && (
        <section className="section">
          <h3>Skipped occurrences</h3>
          <ul className="rec-list">
            {skipped.map((s) => {
              const r = rules.find((x) => x.id === s.rule_id)!
              return (
                <li key={`${s.rule_id}|${s.occurrence_date}`} className="card rec rec-skip">
                  <div className="rec-body">
                    <strong className="rec-title">{ruleName(r)}</strong>
                    <small className="tx-meta"><time dateTime={s.occurrence_date}>{formatDay(s.occurrence_date)}</time></small>
                  </div>
                  <Button variant="secondary" disabled={!canEditNow} onClick={() => void run(() => service!.unskip(s.rule_id, s.occurrence_date))} aria-label={`Unskip ${ruleName(r)}, ${formatDay(s.occurrence_date)}`}>Unskip</Button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {data && <InstallmentsSection wallet={wallet} userId={userId} data={data} items={items} online={online} canEditNow={canEditNow} archived={archived} isOwner={isOwner} labels={labels} reload={reload} />}
      <div className="fab-clear" aria-hidden="true" />
      <Dialog open={formOpen} onClose={closeForm} dismissible={!busy} sheet initialFocusRef={editing ? undefined : amountRef} title={editing ? 'Edit recurring rule' : 'New recurring rule'}>
        <form onSubmit={(e) => void save(e)} noValidate>
          <fieldset className="segmented" disabled={busy}>
            <legend>Type</legend>
            {(['expense', 'income', 'transfer'] as const).map((v) => (
              <label key={v} className={`seg-${v}`}>
                <input type="radio" name="rule-type" value={v} checked={form.type === v} onChange={(e) => { setSplitState(null); setForm({ ...form, type: e.target.value, categoryId: categoryAfterTypeChange(form.type, e.target.value, form.categoryId) }) }} />
                <span>{TYPE_LABEL[v]}</span>
              </label>
            ))}
          </fieldset>
          <Field label="Amount (₱)">
            <input ref={amountRef} className="amount-input" inputMode="decimal" enterKeyHint="done" value={form.amount} placeholder="0.00" onChange={set('amount')} disabled={busy} />
          </Field>
          <Field label={transfer ? 'From Account' : 'Account'}>
            <select value={form.accountId} onChange={set('accountId')} disabled={busy}>
              <option value="">Choose…</option>
              {accountOptions(form.destinationAccountId)}
            </select>
          </Field>
          {transfer && (
            <Field label="To Account">
              <select value={form.destinationAccountId} onChange={set('destinationAccountId')} disabled={busy}>
                <option value="">Choose…</option>
                {accountOptions(form.accountId)}
              </select>
            </Field>
          )}
          {!transfer && <CategoryPicker categories={categories} kind={form.type === 'income' ? 'income' : 'expense'} value={form.categoryId} onChange={(categoryId) => setForm({ ...form, categoryId })} disabled={busy} />}
          <div className="rec-repeat">
            <Field label="Repeats">
              <select value={form.frequency} onChange={set('frequency')} disabled={busy}>
                {(['weekly', 'monthly', 'yearly'] as const).map((f) => <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>)}
              </select>
            </Field>
            <Field label="Every (1 to 12)">
              <input inputMode="numeric" value={form.interval} onChange={set('interval')} disabled={busy} />
            </Field>
          </div>
          <Field label="Start date" hint="The first occurrence. Months without that day use their last day.">
            <input type="date" value={form.startDate} onChange={set('startDate')} disabled={busy} />
          </Field>
          <Field label="End date (optional)" hint="The last possible occurrence.">
            <input type="date" value={form.endDate} min={form.startDate || undefined} onChange={set('endDate')} disabled={busy} />
          </Field>
          <Field label="Note (optional)"><input value={form.note} maxLength={500} onChange={set('note')} disabled={busy} /></Field>
          {!transfer && (
            <Field label={form.type === 'income' ? 'Received by' : 'Who Paid'}>
              <select value={form.paidByUserId} onChange={set('paidByUserId')} disabled={busy}>
                <option value="">Whoever confirms</option>
                {memberIds.map((id) => <option key={id} value={id}>{participantLabel(id, userId, labels)}</option>)}
              </select>
            </Field>
          )}
          {form.type === 'income' && (
            <Field label="Income plan (optional)" hint={plansReady ? (planList.length > 0 ? 'Applied to each confirmed income when it fits the amount. It never reserves or moves money.' : 'No income plans yet. Create one in Budgets → Plans.') : 'Loading the wallet\'s income plans…'}>
              <select value={incomePlanId} onChange={(e) => setIncomePlanId(e.target.value)} disabled={busy || !plansReady}>
                <option value="">None</option>
                {planList.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          )}
          {splitVisible && <SplitSection state={splitEffective} onChange={setSplitState} amount={parseMinorStrict(form.amount)} payerId={form.paidByUserId || null} people={people} labels={labels} existing={existingTemplate} disabled={busy} income={form.type === 'income'} />}
          {formError && <p role="alert" className="error">{formError}</p>}
          <div className="sheet-actions">
            <Button type="submit" disabled={busy || !online}>{busy ? 'Saving…' : editing ? 'Save Changes' : 'Add Rule'}</Button>
          </div>
          {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
        </form>
      </Dialog>
    </>
  )
}
