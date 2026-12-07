import { useMemo, useState, type FormEvent } from 'react'
import { formatPeso, type Participant, type SplitData } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import { formatDay, type TransactionRow } from '../transactions/transaction'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { SplitSection } from '../split/SplitSection'
import { buildSplit, parseMinorStrict, type SplitFormState } from '../split/splitForm'
import { convertFeePreview, convertFeeSplitState } from './installmentSplit'
import { InstallmentFields } from './InstallmentFields'
import { createInstallmentService } from './installmentService'
import { defaultFirstPayment, emptyPlanForm, NEEDS_CONNECTION, parsePlanForm, previewText, type PlanFormInput } from './installments'
import { supabase } from '../../lib/supabase'

/**
 * "Pay in installments" on an existing card expense (spec 9.5, path 2): the principal is that expense's amount and the purchase
 * date is its date. Saving records the fee expense (if any) and the plan in one server call. Online only; never queued.
 * Mounted only while open (the parent passes `expense`), so it always starts from fresh defaults.
 * In a Split wallet with a fee it has a Split section for the FEE, starting from the expense's own split (spec 9.5, 9.6).
 */
export interface ConvertSplitContext {
  /** The wallet's mode: the section shows only in a Split wallet. */
  mode: 'shared_log' | 'split'
  /** The converted expense's stored split; null = not split; undefined = not known on this device (the fee then starts Not split with a note). */
  existing: SplitData | null | undefined
  /** The wallet's current members (null = unknown). */
  people: readonly Participant[] | null
  labels: ReadonlyMap<string, string> | null
  userId: string
}

export function ConvertToPlanDialog({ expense, accounts, categories, online, split, onClose, onDone }: {
  expense: TransactionRow | null
  accounts: readonly Account[]
  categories: readonly Category[]
  online: boolean
  split?: ConvertSplitContext
  onClose: () => void
  onDone: (message: string) => void
}) {
  return expense ? <ConvertBody key={expense.id} expense={expense} accounts={accounts} categories={categories} online={online} split={split} onClose={onClose} onDone={onDone} /> : null
}

function ConvertBody({ expense, accounts, categories, online, split, onClose, onDone }: { expense: TransactionRow; accounts: readonly Account[]; categories: readonly Category[]; online: boolean; split?: ConvertSplitContext; onClose: () => void; onDone: (message: string) => void }) {
  const service = useMemo(() => (supabase ? createInstallmentService(supabase) : null), [])
  const card = accounts.find((a) => a.id === expense.account_id)
  // Ids are generated once per open dialog, so a retry after a lost response finds the plan and never creates a second one.
  const [ids] = useState(() => ({ plan: crypto.randomUUID(), fee: crypto.randomUUID() }))
  const [raw, setRaw] = useState<PlanFormInput>(emptyPlanForm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const effective: PlanFormInput = { ...raw, feeCategoryId: raw.feeCategoryId || expense.category_id || '', firstDate: raw.firstDate || defaultFirstPayment(expense.date, card?.dueDay) }
  const parsed = parsePlanForm(effective, { planId: ids.plan, feeId: ids.fee, accountId: expense.account_id, principal: expense.amount_minor, purchaseDate: expense.date, existingPurchaseId: expense.id, newPurchase: null })
  const fee = parsed.ok ? parsed.value.fee : 0
  const preview = parsed.ok ? previewText(expense.amount_minor, fee, parsed.value.count, formatPeso) : null

  // The fee's split (spec 9.5): Split wallet and a fee only. It starts from the expense's split; a participant who left is dropped with a note.
  const feeMinor = Math.max(0, parseMinorStrict(effective.fee) ?? 0)
  const splitVisible = split?.mode === 'split' && feeMinor > 0
  const start = useMemo(() => convertFeeSplitState(split?.existing, split?.people ?? null), [split?.existing, split?.people])
  const [splitState, setSplitState] = useState<SplitFormState | null>(null) // null = untouched: the section shows the carried-over start
  const splitEffective = splitState ?? start.state
  // The fee's payer is the expense's payer while still a member, otherwise the person converting (as the server does); the leftover rule uses them.
  const feePayer = split && expense.paid_by_user_id && split.people?.some((p) => p.id === expense.paid_by_user_id) ? expense.paid_by_user_id : (split?.userId ?? null)
  const built = splitVisible ? buildSplit(splitEffective, feeMinor, feePayer, split?.people ?? [], null) : null
  const feeNote = splitVisible ? convertFeePreview(splitEffective, feeMinor) : null

  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (!parsed.ok) return setError(parsed.error)
    if (!service) return
    if (built && !built.ok) return setError(built.error)
    setBusy(true)
    setError(null)
    try {
      await service.create(built?.ok && built.split ? { ...parsed.value, feeSplit: built.split } : parsed.value)
      onDone('Installment plan created.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the installment plan.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} dismissible={!busy} sheet title="Pay in installments">
      <form onSubmit={(e) => void save(e)} noValidate>
        <p className="note">
          {card?.name ?? 'The card'} · {formatPeso(expense.amount_minor)} on <time dateTime={expense.date}>{formatDay(expense.date)}</time>{expense.note ? ` · ${expense.note}` : ''}. The expense stays as it is; the payments are scheduled to repay it.
        </p>
        <InstallmentFields value={effective} onChange={(p) => setRaw({ ...raw, ...p })} accounts={accounts} categories={categories} preview={preview} firstDateValid={parsed.ok ? parsed.value.firstDate : null} feeSplitNote={feeNote} disabled={busy} />
        {splitVisible && start.notes.map((n, i) => <p key={`${i}-${n}`} role="status" className="note">{n}</p>)}
        {splitVisible && split && <SplitSection state={splitEffective} onChange={setSplitState} amount={feeMinor} payerId={feePayer} people={split.people} labels={split.labels} existing={null} disabled={busy} />}
        {error && <p role="alert" className="error">{error}</p>}
        {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
        <div className="sheet-actions">
          <Button type="submit" disabled={busy || !online || (!!built && !built.ok)}>{busy ? 'Saving…' : 'Create plan'}</Button>
        </div>
      </form>
    </Dialog>
  )
}
