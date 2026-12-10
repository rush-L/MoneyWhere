import { useMemo, useState, type FormEvent } from 'react'
import { formatPeso, formatRate, MAX_LOAN_PAYMENTS, type InterestMethod } from '../../domain/finance'
import { CategoryPicker } from '../categories/CategoryPicker'
import type { Category } from '../categories/category'
import { supabase } from '../../lib/supabase'
import type { OutboxItem } from '../offline/outbox/outbox'
import { planSnapshot, type RecurringSnapshot } from '../recurring/recurring'
import type { Account } from '../accounts/account'
import { formatDay, todayLocal } from '../transactions/transaction'
import { participantLabel } from '../wallets/membership'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { Segmented } from '../../ui/Segmented'
import { ExtraPaymentDialog } from './ExtraPaymentDialog'
import { PlanView } from './PlanView'
import { createInstallmentService } from './installmentService'
import {
  canManagePlan, canRecordExtra, defaultFirstPayment, handledPayments, isAssetAccountType as isAsset, loanPreviewText, NEEDS_CONNECTION, parseLoanForm, planAmounts, planMethod, planProgress, planRate, planTitle, progressText, type InstallmentPlan,
} from './installments'

const blankLoan = () => ({ accountId: '', principal: '', count: '12', firstDate: '', payFromId: '', note: '', rate: '', interestCategoryId: '', method: 'annuity' as InterestMethod })

/** The interest category a new schedule starts with: an active expense category named like "interest", else none. */
const defaultInterestCategory = (cats: readonly Category[]) => cats.find((c) => c.kind !== 'income' && !c.archivedAt && /interest/i.test(c.name))?.id ?? ''

/**
 * The Recurring page's "Installments" section (spec 9.5): the wallet's plans with progress, a plan view (purchase, fee, payments),
 * New loan schedule, change note / Pay from, End plan / Resume plan, Delete. Everything here needs a connection and is never queued;
 * the server decides who may change a plan, the buttons only mirror it. Reads work from the saved snapshot.
 */
export function InstallmentsSection({ wallet, userId, data, items, online, canEditNow, archived, isOwner, labels, reload }: {
  wallet: { id: string }
  userId: string
  data: RecurringSnapshot & { accounts: Account[]; categories?: Category[] }
  items: readonly OutboxItem[]
  online: boolean
  /** Online and showing server data (never change anything from an unconfirmed snapshot). */
  canEditNow: boolean
  archived: boolean
  isOwner: boolean
  labels: Map<string, string> | null
  reload: () => Promise<void>
}) {
  const service = useMemo(() => (supabase ? createInstallmentService(supabase) : null), [])
  const today = useMemo(() => todayLocal(), [])
  const snap = planSnapshot(data)
  const mine = useMemo(() => items.filter((i) => i.wallet_id === wallet.id), [items, wallet.id])
  const handled = useMemo(() => (snap ? handledPayments(snap.planLinks, mine) : new Set<string>()), [snap, mine])

  const [viewId, setViewId] = useState<string | null>(null)
  const [editing, setEditing] = useState<InstallmentPlan | null>(null)
  const [editForm, setEditForm] = useState({ note: '', payFromId: '', interestCategoryId: '' })
  const [loanOpen, setLoanOpen] = useState(false)
  const [loan, setLoan] = useState(blankLoan)
  const [loanId, setLoanId] = useState(() => crypto.randomUUID()) // one id per opening: a retry after a lost response finds the plan
  const [extraPlanId, setExtraPlanId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)

  const accounts = data.accounts
  const categories = data.categories ?? []
  const categoryName = (id: string | null | undefined) => categories.find((c) => c.id === id)?.name ?? 'Unknown category'
  const loans = accounts.filter((a) => a.type === 'loan')
  const sources = accounts.filter((a) => isAsset(a.type))
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const plans = snap?.plans ?? []
  const viewing = plans.find((p) => p.id === viewId) ?? null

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

  function openLoan() {
    const first = loans.length === 1 ? loans[0] : undefined
    setLoan({ ...blankLoan(), accountId: first?.id ?? '', firstDate: defaultFirstPayment(today, first?.dueDay), interestCategoryId: defaultInterestCategory(categories) })
    setLoanId(crypto.randomUUID())
    setFormError(null)
    setLoanOpen(true)
  }
  const loanFirst = loan.firstDate || defaultFirstPayment(today, loans.find((a) => a.id === loan.accountId)?.dueDay)
  const loanParsed = parseLoanForm({ ...loan, firstDate: loanFirst }, loanId)
  const loanPreview = loanParsed.ok ? loanPreviewText(loanParsed.value.principal ?? 0, loanParsed.value.rateBp ?? 0, loanParsed.value.count, formatPeso, loanParsed.value.interestMethod) : null
  const loanHasRate = loan.rate.trim() !== '' && Number(loan.rate) !== 0

  async function saveLoan(ev: FormEvent) {
    ev.preventDefault()
    if (!loanParsed.ok) return setFormError(loanParsed.error)
    setBusy(true)
    setFormError(null)
    try {
      await service!.create(loanParsed.value)
      setLoanOpen(false)
      setNotice('Loan schedule created.')
      await reload()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not create the loan schedule.')
    } finally {
      setBusy(false)
    }
  }

  function openEdit(p: InstallmentPlan) {
    setEditing(p)
    setEditForm({ note: p.note ?? '', payFromId: p.pay_from_account_id && sources.some((a) => a.id === p.pay_from_account_id) ? p.pay_from_account_id : '', interestCategoryId: p.interest_category_id ?? '' })
    setFormError(null)
  }
  async function saveEdit(ev: FormEvent) {
    ev.preventDefault()
    if (!editing) return
    const note = editForm.note.trim() || null
    if (note && note.length > 500) return setFormError('Note must be 500 characters or fewer.')
    setBusy(true)
    setFormError(null)
    try {
      const rated = planRate(editing) > 0
      if (rated && !editForm.interestCategoryId) return setFormError('Choose a category for the interest.')
      await service!.update(editing.id, { note, pay_from_account_id: editForm.payFromId || null, ...(rated ? { interest_category_id: editForm.interestCategoryId } : {}) })
      setEditing(null)
      setNotice('Plan saved. The schedule is unchanged.')
      await reload()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not save the plan.')
    } finally {
      setBusy(false)
    }
  }

  const stateBadge = (g: ReturnType<typeof planProgress>) => (g.state === 'completed' ? <Badge tone="good">{g.paidOff ? 'Paid off' : 'Completed'}</Badge> : g.state === 'ended' ? <Badge>Ended</Badge> : null)
  const extraPlan = plans.find((p) => p.id === extraPlanId) ?? null

  return (
    <section className="section" aria-labelledby="inst-heading" data-testid="installments-section">
      <div className="inst-head">
        <h3 id="inst-heading">Installments</h3>
        {loans.length > 0 && !archived && snap && <Button variant="secondary" onClick={openLoan} disabled={!canEditNow}>New loan schedule</Button>}
      </div>
      <p className="note">A plan never moves money by itself. Each payment shows on the Dashboard when it is due and you confirm it. Plans for a card are created with <em>Pay in installments</em> on an expense.</p>
      {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
      {archived && <p role="status" className="note">This wallet is archived, so no plan or payment can be recorded until the owner unarchives it.</p>}
      {notice && <p role="status" className="note info">{notice}</p>}
      {pageError && <p role="alert" className="error">{pageError}</p>}
      {!snap && <p role="status" className="note">Installment plans are not saved on this device yet. Connect to the internet to load them.</p>}
      {snap && plans.length === 0 && <p className="note">No installment plans yet.{loans.length > 0 ? ' Add a loan schedule for a loan account.' : ''}</p>}
      {plans.length > 0 && (
        <ul className="rec-list">
          {plans.map((p) => {
            const g = planProgress(p, handled)
            const amounts = planAmounts(p)
            const manage = canManagePlan(isOwner, p, userId)
            const title = planTitle(p, accounts)
            return (
              <li key={p.id} className="card rec">
                <div className="rec-top">
                  <div className="rec-body">
                    <strong className="rec-title">{title}</strong>
                    <small className="tx-meta">{progressText(g, formatPeso)}{planRate(p) > 0 ? ` · ${formatRate(planRate(p))} a year${planMethod(p) === 'add_on' ? ' · add-on' : ''}` : ''}</small>
                    <small className="tx-meta">
                      {g.next && g.state === 'active' ? <>Next: payment {g.next.number} on <time dateTime={g.next.date}>{formatDay(g.next.date)}</time></> : g.state === 'completed' ? (g.paidOff ? 'No payments left' : 'All payments recorded') : 'No payment due'}
                      {' · '}Created by {participantLabel(p.created_by, userId, labels)}
                    </small>
                    <span className="rec-badges">
                      {stateBadge(g)}
                      {p.purchase_transaction_id === null && accounts.find((a) => a.id === p.account_id)?.type === 'credit_card' && <Badge tone="caution">Purchase deleted</Badge>}
                    </span>
                  </div>
                  {!g.paidOff && <strong className="rec-amount"><Money minor={g.next?.amount ?? amounts[0] ?? 0} /> <small className="tx-meta">each</small></strong>}
                </div>
                <div className="actions">
                  <Button variant="secondary" onClick={() => setViewId(p.id)} aria-label={`View ${title}`}>View</Button>
                  {manage && (
                    <>
                      <Button variant="secondary" disabled={!canEditNow} onClick={() => openEdit(p)} aria-label={`Edit ${title}`}>Edit</Button>
                      {g.state !== 'completed' && (
                        <Button variant="secondary" disabled={!canEditNow} onClick={() => void run(() => service!.setEnded(p.id, p.ended_at === null), p.ended_at === null ? 'Plan ended. Payments already recorded are kept.' : 'Plan resumed.')} aria-label={`${p.ended_at === null ? 'End' : 'Resume'} plan ${title}`}>{p.ended_at === null ? 'End plan' : 'Resume plan'}</Button>
                      )}
                      {confirmDelete === p.id ? (
                        <>
                          <Button variant="danger" disabled={!canEditNow} onClick={() => { setConfirmDelete(null); void run(() => service!.remove(p.id), 'Plan deleted. Its transactions were kept.') }}>Confirm delete</Button>
                          <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                        </>
                      ) : (
                        <Button variant="ghost" className="text-danger" disabled={!canEditNow} onClick={() => setConfirmDelete(p.id)} aria-label={`Delete plan ${title}`}>Delete</Button>
                      )}
                    </>
                  )}
                </div>
                {confirmDelete === p.id && <small className="tx-meta">The purchase, the fee and the payments already recorded are kept; they will read "From a deleted installment plan".</small>}
              </li>
            )
          })}
        </ul>
      )}

      <Dialog open={viewing !== null} onClose={() => setViewId(null)} sheet title={viewing ? planTitle(viewing, accounts) : 'Installment plan'}>
        {viewing && (
          <PlanView
            plan={viewing}
            isCard={accounts.find((a) => a.id === viewing.account_id)?.type === 'credit_card'}
            accountName={accountName}
            categoryName={categoryName}
            handled={handled}
            today={today}
            extra={accounts.find((a) => a.id === viewing.account_id)?.type === 'loan' && snap && !archived ? { onOpen: () => setExtraPlanId(viewing.id), enabled: canEditNow, reason: canRecordExtra(viewing, accounts, snap.planLinks, mine) } : undefined}
          />
        )}
      </Dialog>

      {extraPlan && snap && (
        <ExtraPaymentDialog
          key={extraPlan.id}
          plan={extraPlan}
          planLinks={snap.planLinks}
          accounts={accounts}
          today={today}
          online={online}
          canEditNow={canEditNow}
          service={service!}
          onClose={() => setExtraPlanId(null)}
          onDone={async (done) => { setPageError(null); setNotice(done); await reload() }}
        />
      )}

      <Dialog open={editing !== null} onClose={() => setEditing(null)} dismissible={!busy} sheet title="Edit installment plan">
        <form onSubmit={(e) => void saveEdit(e)} noValidate>
          <p className="note">The account, amounts, {editing && planRate(editing) > 0 ? 'interest rate, ' : ''}number of payments and first payment date are fixed. To change the schedule, delete the plan and create it again.</p>
          {editing && planRate(editing) > 0 && (
            <CategoryPicker categories={categories} kind="expense" value={editForm.interestCategoryId} onChange={(interestCategoryId) => setEditForm({ ...editForm, interestCategoryId })} disabled={busy} label="Interest category" />
          )}
          <Field label="Note (optional)"><input value={editForm.note} maxLength={500} onChange={(e) => setEditForm({ ...editForm, note: e.target.value })} disabled={busy} /></Field>
          <Field label="Pay from (optional)">
            <select value={editForm.payFromId} onChange={(e) => setEditForm({ ...editForm, payFromId: e.target.value })} disabled={busy}>
              <option value="">None</option>
              {sources.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          {formError && editing && <p role="alert" className="error">{formError}</p>}
          <div className="sheet-actions"><Button type="submit" disabled={busy || !online}>{busy ? 'Saving…' : 'Save Changes'}</Button></div>
          {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
        </form>
      </Dialog>

      <Dialog open={loanOpen} onClose={() => setLoanOpen(false)} dismissible={!busy} sheet title="New loan schedule">
        <form onSubmit={(e) => void saveLoan(e)} noValidate>
          <p className="note">A schedule only. The borrowing is already recorded, so nothing is added to your accounts now. With an interest rate, each payment's interest is recorded as an expense on the loan when you confirm that payment.</p>
          <Field label="Loan account">
            <select value={loan.accountId} onChange={(e) => setLoan({ ...loan, accountId: e.target.value })} disabled={busy}>
              <option value="">Choose…</option>
              {loans.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          <Field label={loanHasRate ? 'Amount still owed (₱)' : 'Amount to repay (₱)'}><input inputMode="decimal" enterKeyHint="next" value={loan.principal} placeholder="0.00" onChange={(e) => setLoan({ ...loan, principal: e.target.value })} disabled={busy} /></Field>
          <Field label="Interest rate (% per year, optional)" hint="Leave empty for no interest. Interest is charged monthly at the yearly rate ÷ 12.">
            <input inputMode="decimal" value={loan.rate} placeholder="e.g. 12.5" onChange={(e) => setLoan({ ...loan, rate: e.target.value })} disabled={busy} />
          </Field>
          {loanHasRate && (
            <div className="inst-method">
              <span>Interest method</span>
              <Segmented label="Interest method" value={loan.method} options={[['annuity', 'Declining balance'], ['add_on', 'Add-on (flat)']]} onChange={(method) => !busy && setLoan({ ...loan, method })} />
              <small className="field-hint">{loan.method === 'add_on' ? 'Interest is charged on the full amount for the whole term, whatever you have already repaid.' : 'Interest is charged on what you still owe, so each payment has less interest than the one before.'}</small>
            </div>
          )}
          {loanHasRate && <CategoryPicker categories={categories} kind="expense" value={loan.interestCategoryId} onChange={(interestCategoryId) => setLoan({ ...loan, interestCategoryId })} disabled={busy} label="Interest category" />}
          <div className="inst-row">
            <Field label="Number of payments (2 to 360)"><input inputMode="numeric" maxLength={String(MAX_LOAN_PAYMENTS).length} value={loan.count} onChange={(e) => setLoan({ ...loan, count: e.target.value })} disabled={busy} /></Field>
            <Field label="First payment date"><input type="date" value={loanFirst} onChange={(e) => setLoan({ ...loan, firstDate: e.target.value })} disabled={busy} /></Field>
          </div>
          <Field label="Pay from (optional)">
            <select value={loan.payFromId} onChange={(e) => setLoan({ ...loan, payFromId: e.target.value })} disabled={busy}>
              <option value="">None</option>
              {sources.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Field>
          <Field label="Note (optional)"><input value={loan.note} maxLength={500} onChange={(e) => setLoan({ ...loan, note: e.target.value })} disabled={busy} /></Field>
          {loanPreview && <p role="status" className="note info">{loanPreview}</p>}
          {formError && loanOpen && <p role="alert" className="error">{formError}</p>}
          <div className="sheet-actions"><Button type="submit" disabled={busy || !online}>{busy ? 'Saving…' : 'Create schedule'}</Button></div>
          {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
        </form>
      </Dialog>
    </section>
  )
}
