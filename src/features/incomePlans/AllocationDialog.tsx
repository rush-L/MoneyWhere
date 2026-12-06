import { useState, type FormEvent } from 'react'
import { formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { formatDay } from '../transactions/transaction'
import { allocationBadge, draftAmount, draftFromLine, parseDrafts, type Allocation, type IncomePlan, type LineDraft, type PlanLine } from './incomePlans'
import { LineEditor, type CategoryChoice } from './LineEditor'

/** The income a plan is applied to: its CURRENT amount and date. */
export interface IncomeRef {
  id: string
  amount_minor: number
  date: string
}

/**
 * Apply a plan to an income, or edit an allocation (spec 12.4). Shows what each line comes to, the Unallocated rest, and "Over by ₱X" (which
 * disables Apply: the server refuses it too). `allocation` set = edit, else apply. `save` gets the plan id (null = started blank, or edit)
 * and the lines, and throws an IncomePlanError with a user-safe message. Mounted fresh on every open.
 */
export function AllocationDialog({ open, onClose, income, allocation, plans, categories, funds, save }: {
  open: boolean
  onClose: () => void
  income: IncomeRef | null
  allocation?: Allocation | null
  plans: readonly IncomePlan[]
  categories: readonly CategoryChoice[]
  funds: readonly { id: string; name: string }[]
  save: (planId: string | null, lines: PlanLine[]) => Promise<void>
}) {
  return (
    <Dialog open={open && !!income} onClose={onClose} sheet title={allocation ? 'Edit plan for this income' : 'Plan this income'}>
      {open && income && <AllocationForm key={allocation?.id ?? income.id} income={income} allocation={allocation ?? null} plans={plans} categories={categories} funds={funds} save={save} onDone={onClose} />}
    </Dialog>
  )
}

function AllocationForm({ income, allocation, plans, categories, funds, save, onDone }: { income: IncomeRef; allocation: Allocation | null; plans: readonly IncomePlan[]; categories: readonly CategoryChoice[]; funds: readonly { id: string; name: string }[]; save: (planId: string | null, lines: PlanLine[]) => Promise<void>; onDone: () => void }) {
  const [planId, setPlanId] = useState<string>('')
  const [drafts, setDrafts] = useState<LineDraft[]>(() => allocation?.lines.map(draftFromLine) ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const archivedIds = new Set(categories.filter((c) => c.archived).map((c) => c.id))
  // Archived categories already on the lines being edited (or on the chosen plan) may stay; a new line cannot start with one.
  const source = allocation?.lines ?? plans.find((p) => p.id === planId)?.lines ?? []
  const kept = new Set(source.map((l) => l.category_id).filter((id): id is string => !!id && archivedIds.has(id)))
  const ctx = { categoryIds: new Set(categories.filter((c) => !c.archived).map((c) => c.id)), keptCategoryIds: kept, fundIds: new Set(funds.map((f) => f.id)) }

  const planned = drafts.reduce((n, d) => n + (draftAmount(income.amount_minor, d) ?? 0), 0)
  const unallocated = income.amount_minor - planned
  const over = unallocated < 0 ? -unallocated : 0

  function choose(id: string) {
    setPlanId(id)
    setError(null)
    const p = plans.find((x) => x.id === id)
    setDrafts(p ? p.lines.map(draftFromLine) : [])
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseDrafts(drafts, ctx)
    if (!parsed.ok) return setError(parsed.error)
    setBusy(true)
    setError(null)
    try {
      await save(allocation ? allocation.plan_id : planId || null, parsed.value)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <p className="ip-income"><span>{formatDay(income.date)}</span> <b>{formatPeso(income.amount_minor)}</b></p>
      {allocation && <p className="note info">{allocationBadge(allocation)}. Changes here affect this income only.</p>}
      {!allocation && (
        <Field label="Plan">
          <select value={planId} onChange={(e) => choose(e.target.value)} disabled={busy}>
            <option value="">Start blank</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
      <LineEditor drafts={drafts} onChange={setDrafts} categories={categories} funds={funds} disabled={busy} income={income.amount_minor} />
      <dl className="ip-figures" role="status">
        <div><dt>Planned</dt><dd>{formatPeso(planned)}</dd></div>
        <div><dt>Unallocated</dt><dd>{formatPeso(Math.max(0, unallocated))}</dd></div>
      </dl>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy || over > 0 || drafts.length === 0}>{over > 0 ? `Over by ${formatPeso(over)}` : busy ? 'Saving…' : allocation ? 'Save' : 'Apply'}</Button>
      </div>
    </form>
  )
}
