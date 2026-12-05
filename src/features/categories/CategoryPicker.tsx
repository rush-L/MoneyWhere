import { colorOf, expensePickerGroups, incomePickerOptions, pickerLabel, type Category } from './category'
import { Swatch } from './Swatch'
import { Field } from '../../ui/Field'

/**
 * The category select for a NEW or EDITED entry (transaction, recurring rule). Archived categories are left out, except the
 * one already chosen, which stays as the current choice marked "(archived)" (spec 11.2). The colour of the chosen category
 * shows as a swatch beside the select (a native option cannot hold one); the name is always in the select itself.
 */
export function CategoryPicker({ categories, kind, value, onChange, disabled, label: fieldLabel }: { categories: readonly Category[]; kind: 'expense' | 'income'; value: string; onChange: (id: string) => void; disabled?: boolean; /** Overrides the field label (e.g. "Fee category"). */ label?: string }) {
  const chosen = categories.find((c) => c.id === value)
  const swatch = chosen ? <Swatch color={colorOf(chosen, categories)} /> : null
  const label = (c: Category) => pickerLabel(c, categories)
  if (kind === 'income') {
    const options = incomePickerOptions(categories, value)
    if (options.length === 0) return null
    return (
      <Field label="Category (optional)">
        <span className="select-swatch">
          {swatch}
          <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
            <option value="">None</option>
            {options.map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
          </select>
        </span>
      </Field>
    )
  }
  const groups = expensePickerGroups(categories, value)
  return (
    <Field label={fieldLabel ?? 'Category'}>
      <span className="select-swatch">
        {swatch}
        <select value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
          <option value="">Choose…</option>
          {groups.map((g) => {
            const kids = g.children
            if (kids.length === 0) return g.selectable ? <option key={g.category.id} value={g.category.id}>{label(g.category)}</option> : null
            return (
              <optgroup key={g.category.id} label={g.category.name}>
                {g.selectable && <option value={g.category.id}>{label(g.category)} (general)</option>}
                {kids.map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
              </optgroup>
            )
          })}
        </select>
      </span>
    </Field>
  )
}
