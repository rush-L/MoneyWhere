import { useState, type FormEvent } from 'react'
import { formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { formatDay } from '../transactions/transaction'
import { allocationBadge, draftAmount, draftFromLine, parseDrafts, reserveCheck, reserveRows, shortNote, type Allocation, type IncomePlan, type LineDraft, type PlanLine, type ReserveFundInfo } from './incomePlans'
import { LineEditor, type CategoryChoice } from './LineEditor'

/** The income a plan is applied to: its CURRENT amount and date. */
export interface IncomeRef {
  id: string
  amount_minor: number
  date: string
}

/** Reserve now (spec 12.4): each fund's name and account, and each asset account's Free money (pending outbox items counted). */
export interface ReserveContext {
  funds: ReadonlyMap<string, ReserveFundInfo>
  free: ReadonlyMap<string, number>
}

/**
 * Apply a plan to an income, or edit an allocation (spec 12.4). Shows what each line comes to, the Unallocated rest, and "Over by ₱X" (which
 * disables Apply: the server refuses it too). `allocation` set = edit, else apply. `save` gets the plan id (null = started blank, or edit)
 * and the lines, and throws an IncomePlanError with a user-safe message. Mounted fresh on every open.
 * `reserve` (apply only): fund lines get an unticked Reserve now box; ticking one turns Apply into "Apply and reserve ₱X", which first
 * shows a confirmation listing each reserve. `save` then also gets the ticked fund ids (empty = nothing reserved).
 */
export function AllocationDialog({ open, onClose, income, allocation, plans, categories, funds, save, reserve }: {
  open: boolean
  onClose: () => void
  income: IncomeRef | null
  allocation?: Allocation | null
  plans: readonly IncomePlan[]
  categories: readonly CategoryChoice[]
  funds: readonly { id: string; name: string }[]
  save: (planId: string | null, lines: PlanLine[], reserveFundIds: string[]) => Promise<void>
  reserve?: ReserveContext | null
}) {
  return (
    <Dialog open={open && !!income} onClose={onClose} sheet title={allocation ? 'Edit plan for this income' : 'Plan this income'}>
      {open && income && <AllocationForm key={allocation?.id ?? income.id} income={income} allocation={allocation ?? null} plans={plans} categories={categories} funds={funds} save={save} onDone={onClose} reserve={allocation ? null : reserve ?? null} />}
    </Dialog>
  )
}

function AllocationForm({ income, allocation, plans, categories, funds, save, onDone, reserve }: { income: IncomeRef; allocation: Allocation | null; plans: readonly IncomePlan[]; categories: readonly CategoryChoice[]; funds: readonly { id: string; name: string }[]; save: (planId: string | null, lines: PlanLine[], reserveFundIds: string[]) => Promise<void>; onDone: () => void; reserve: ReserveContext | null }) {
  const [planId, setPlanId] = useState<string>('')
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set())
  const [confirming, setConfirming] = useState<PlanLine[] | null>(null)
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
  const rows = reserve ? reserveRows(income.amount_minor, drafts, reserve.funds, reserve.free) : []
  const check = reserveCheck(rows, ticked, reserve?.free ?? new Map())
  const toggle = (id: string, on: boolean) => setTicked((t) => { const n = new Set(t); if (on) n.add(id); else n.delete(id); return n })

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
    if (check.short.size > 0) return
    // Nothing is reserved without this confirmation (roadmap: don't silently move money).
    if (check.ticked.length > 0 && !confirming) return setConfirming(parsed.value)
    setBusy(true)
    setError(null)
    try {
      await save(allocation ? allocation.plan_id : planId || null, confirming ?? parsed.value, check.ticked.map((r) => r.fundId))
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  if (confirming) {
    return (
      <form onSubmit={(e) => void submit(e)} noValidate>
        <p className="ip-income"><span>{formatDay(income.date)}</span> <b>{formatPeso(income.amount_minor)}</b></p>
        <p><b>Reserve {formatPeso(check.total)} now?</b></p>
        <ul className="ip-plan-lines ip-confirm">
          {check.ticked.map((r) => <li key={r.fundId}><span>{r.name} <small className="muted">· {r.accountName}</small></span><b>{formatPeso(r.amount)}</b></li>)}
        </ul>
        <p className="note info">These are reserve entries dated {formatDay(income.date)}, written with the plan. The money stays in its account and is not spending; release it from the fund if you need to.</p>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="sheet-actions">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { setConfirming(null); setError(null) }}>Back</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Reserve and apply'}</Button>
        </div>
      </form>
    )
  }

  const label = over > 0 ? `Over by ${formatPeso(over)}` : busy ? 'Saving…' : allocation ? 'Save' : check.ticked.length > 0 ? `Apply and reserve ${formatPeso(check.total)}` : 'Apply'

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
      {rows.length > 0 && (
        <fieldset className="ip-reserve">
          <legend>Reserve now (optional)</legend>
          <p className="note info">Tick a fund to set its amount aside now. Nothing is reserved unless you tick it and confirm.</p>
          {rows.map((r) => (
            <div key={r.fundId}>
              <label className="check">
                <input type="checkbox" checked={ticked.has(r.fundId)} disabled={busy} onChange={(e) => toggle(r.fundId, e.target.checked)} />
                <span className="check-name">Reserve {formatPeso(r.amount)} in {r.name} <small className="muted">· {r.accountName}</small></span>
              </label>
              {ticked.has(r.fundId) && check.short.has(r.accountId) && <p className="error ip-short">{shortNote(r.accountName, check.short.get(r.accountId)!)}</p>}
            </div>
          ))}
        </fieldset>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy || over > 0 || drafts.length === 0 || check.short.size > 0}>{label}</Button>
      </div>
    </form>
  )
}
