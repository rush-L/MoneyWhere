import { formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import type { Category } from '../categories/category'
import { DELETED_CATEGORY, DELETED_FUND, draftAmount, LABEL_MAX, MAX_LINES, newDraft, type DestKind, type LineDraft } from './incomePlans'

export interface CategoryChoice {
  id: string
  name: string
  archived: boolean
}

/** Top-level expense categories a line can point at. Archived ones are listed only so an existing line can keep showing them. */
export const categoryChoices = (cats: readonly Category[]): CategoryChoice[] =>
  cats.filter((c) => c.kind === 'expense' && !c.parentId).map((c) => ({ id: c.id, name: c.name, archived: !!c.archivedAt })).sort((a, b) => a.name.localeCompare(b.name))

const KIND_LABEL: Record<DestKind, string> = { category: 'Category', fund: 'Fund', other: 'Other' }

/**
 * The lines of a plan or an allocation as form rows (spec 12.4). On a phone each line is a small card (destination, then amount);
 * `income` (an allocation) adds what each line comes to. Validation lives in `parseDrafts`; the server decides.
 */
export function LineEditor({ drafts, onChange, categories, funds, disabled, income }: {
  drafts: readonly LineDraft[]
  onChange: (next: LineDraft[]) => void
  categories: readonly CategoryChoice[]
  funds: readonly { id: string; name: string }[]
  disabled?: boolean
  income?: number | null
}) {
  const set = (key: string, patch: Partial<LineDraft>) => onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  const chosen = new Set(drafts.flatMap((d) => [d.categoryId, d.fundId]).filter(Boolean))
  return (
    <div className="ip-lines">
      {drafts.map((d, i) => {
        const n = i + 1
        const amount = income != null ? draftAmount(income, d) : null
        return (
          <fieldset key={d.key} className="ip-line" disabled={disabled}>
            <legend>Line {n}</legend>
            {d.deleted ? (
              <p className="ip-deleted"><strong>{d.kind === 'fund' ? DELETED_FUND : DELETED_CATEGORY}.</strong> It stays as a record. You can remove it.</p>
            ) : (
              <div className="ip-dest">
                <label>
                  Line {n} type
                  <select value={d.kind} onChange={(e) => set(d.key, { kind: e.target.value as DestKind, categoryId: '', fundId: '', label: '' })}>
                    {(Object.keys(KIND_LABEL) as DestKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </label>
                {d.kind === 'category' && (
                  <label>
                    Line {n} category
                    <select value={d.categoryId} onChange={(e) => set(d.key, { categoryId: e.target.value })}>
                      <option value="">Choose a category</option>
                      {categories.filter((c) => !c.archived || c.id === d.categoryId).map((c) => (
                        <option key={c.id} value={c.id} disabled={c.id !== d.categoryId && chosen.has(c.id)}>{c.name}{c.archived ? ' (Archived)' : ''}</option>
                      ))}
                    </select>
                  </label>
                )}
                {d.kind === 'fund' && (
                  <label>
                    Line {n} fund
                    <select value={d.fundId} onChange={(e) => set(d.key, { fundId: e.target.value })}>
                      <option value="">{funds.length === 0 ? 'No funds yet' : 'Choose a fund'}</option>
                      {funds.map((f) => <option key={f.id} value={f.id} disabled={f.id !== d.fundId && chosen.has(f.id)}>{f.name}</option>)}
                    </select>
                  </label>
                )}
                {d.kind === 'other' && (
                  <label>
                    Line {n} label
                    <input value={d.label} maxLength={LABEL_MAX} placeholder="e.g. Investments" onChange={(e) => set(d.key, { label: e.target.value })} />
                  </label>
                )}
              </div>
            )}
            <div className="ip-amount">
              <label>
                Line {n} amount type
                <select value={d.mode} onChange={(e) => set(d.key, { mode: e.target.value as LineDraft['mode'], value: '' })}>
                  <option value="percent">Percent of income</option>
                  <option value="fixed">Fixed amount (₱)</option>
                </select>
              </label>
              <label>
                Line {n} {d.mode === 'percent' ? 'percent (%)' : 'amount (₱)'}
                <input inputMode="decimal" value={d.value} placeholder={d.mode === 'percent' ? '25' : '0.00'} onChange={(e) => set(d.key, { value: e.target.value })} />
              </label>
            </div>
            <div className="ip-line-foot">
              {income != null && <span className="ip-preview">{amount === null ? '—' : formatPeso(amount)}</span>}
              <Button variant="ghost" className="text-danger" onClick={() => onChange(drafts.filter((x) => x.key !== d.key))} aria-label={`Remove line ${n}`}>Remove</Button>
            </div>
          </fieldset>
        )
      })}
      <Button variant="secondary" disabled={disabled || drafts.length >= MAX_LINES} onClick={() => onChange([...drafts, newDraft({ kind: 'other' })])}>+ Add line</Button>
      {drafts.length >= MAX_LINES && <small className="field-hint">A plan has at most {MAX_LINES} lines.</small>}
    </div>
  )
}

