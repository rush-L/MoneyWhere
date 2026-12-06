import { useState, type FormEvent } from 'react'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { formatBp, draftFromLine, parseDrafts, parsePlanName, pctOf, STARTERS, PLAN_NAME_MAX, type IncomePlan, type LineDraft, type PlanLine, type Starter } from './incomePlans'
import { LineEditor, type CategoryChoice } from './LineEditor'

/**
 * New / edit plan (spec 12.4). A new plan first offers the starters, which only prefill the form. `save` throws an IncomePlanError with a
 * user-safe message, which is shown in the dialog. Mounted fresh on every open.
 */
export function PlanFormDialog({ open, onClose, editing, categories, funds, save }: {
  open: boolean
  onClose: () => void
  editing: IncomePlan | null
  categories: readonly CategoryChoice[]
  funds: readonly { id: string; name: string }[]
  save: (name: string, lines: PlanLine[]) => Promise<void>
}) {
  return (
    <Dialog open={open} onClose={onClose} sheet title={editing ? 'Edit plan' : 'New plan'}>
      {open && <PlanForm key={editing?.id ?? 'new'} editing={editing} categories={categories} funds={funds} save={save} onDone={onClose} />}
    </Dialog>
  )
}

function PlanForm({ editing, categories, funds, save, onDone }: { editing: IncomePlan | null; categories: readonly CategoryChoice[]; funds: readonly { id: string; name: string }[]; save: (name: string, lines: PlanLine[]) => Promise<void>; onDone: () => void }) {
  const [starter, setStarter] = useState<Starter | null>(null)
  const [name, setName] = useState(editing?.name ?? '')
  const [drafts, setDrafts] = useState<LineDraft[]>(() => editing?.lines.map(draftFromLine) ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choosing = !editing && !starter

  const keptArchived = new Set(editing?.lines.map((l) => l.category_id).filter((id): id is string => !!id && !!categories.find((c) => c.id === id && c.archived)))
  const ctx = { categoryIds: new Set(categories.filter((c) => !c.archived).map((c) => c.id)), keptCategoryIds: keptArchived, fundIds: new Set(funds.map((f) => f.id)) }

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    const n = parsePlanName(name)
    if (typeof n !== 'string') return setError(n.error)
    const parsed = parseDrafts(drafts, ctx)
    if (!parsed.ok) return setError(parsed.error)
    setBusy(true)
    setError(null)
    try {
      await save(n, parsed.value)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
      setBusy(false)
    }
  }

  if (choosing) {
    return (
      <div className="ip-starters">
        <p className="note info">Pick a starting point. It only fills in the form; you can change everything before saving.</p>
        {STARTERS.map((s) => (
          <button key={s.id} type="button" className="ip-starter" onClick={() => { setStarter(s); setDrafts(s.lines()) }}>
            <strong>{s.label}</strong>
            <small>{s.description}</small>
          </button>
        ))}
      </div>
    )
  }

  const bp = pctOf(parseLinesLoose(drafts))
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <p className="note info">A plan is advice only. It never moves money, reserves it or changes a budget.</p>
      <Field label="Plan name">
        <input value={name} maxLength={PLAN_NAME_MAX} placeholder="e.g. Normal Salary" onChange={(e) => setName(e.target.value)} disabled={busy} autoFocus />
      </Field>
      {starter?.hint && <p className="note">{starter.hint}</p>}
      <LineEditor drafts={drafts} onChange={setDrafts} categories={categories} funds={funds} disabled={busy} />
      <p className="ip-total" role="status">Percentages add up to <b>{formatBp(bp)}</b> of 100%.{bp > 10000 && <> That is too much.</>}</p>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="sheet-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save plan' : 'Create plan'}</Button>
      </div>
    </form>
  )
}

/** The percentage of every draft that has a valid one, for the running total. */
function parseLinesLoose(drafts: readonly LineDraft[]): { pct_bp: number | null }[] {
  return drafts.map((d) => {
    if (d.mode !== 'percent') return { pct_bp: null }
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(d.value.trim())
    return { pct_bp: m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null }
  })
}
