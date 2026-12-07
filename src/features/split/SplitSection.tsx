import { formatBp, formatPeso, type Minor, type Participant, type SplitData } from '../../domain/finance'
import { partyLabeler } from './split'
import { buildSplit, exactNeedsReentry, shareMap, stillToAssign, type BuiltSplit, type SplitChoice, type SplitFormState } from './splitForm'

export const SPLIT_NEEDS_MEMBERS = "The member list isn't saved on this device yet, so a new expense or income can only be Not split. Connect to the internet to split it."
export const LEFTOVER_RULE = 'Leftover centavos go to the payer when they take part, otherwise to the first person by name.'
export const LEFTOVER_RULE_INCOME = 'Leftover centavos go to the person who received it when they take part, otherwise to the first person by name.'
export const INCOME_SPLIT_NOTE = 'The person who received this owes the others their shares.'

/**
 * The expense form's Split section (spec 9.6): Split equally, Exact amounts, Percentages or Not split, with each person's share exactly as it
 * will be stored. Presentation only: the parent owns the state and builds the split with buildSplit, so what is shown is what is saved.
 * `people`: the wallet's current members (null = unknown, e.g. offline with nothing saved); `labels`: userId -> what to call them ("You" for self).
 */
export function SplitSection({ state, onChange, amount, payerId, people, labels, existing, disabled, income }: {
  state: SplitFormState
  onChange: (s: SplitFormState) => void
  amount: Minor | null
  payerId: string | null
  people: readonly Participant[] | null
  labels: ReadonlyMap<string, string> | null
  existing: SplitData | null
  disabled?: boolean
  /** An income: the person who received it (`payerId`) owes the others their shares, and takes the leftover (spec 9.6). */
  income?: boolean
}) {
  const built: BuiltSplit = buildSplit(state, amount, payerId, people ?? [], existing)
  const shares = shareMap(built.ok ? built.split : null)
  const label = partyLabeler([...(existing?.shares.map((s) => s.user_id) ?? []), payerId], labels)
  const nameOf = (id: string) => labels?.get(id) ?? people?.find((p) => p.id === id)?.name ?? 'Member'
  const choices: [SplitChoice, string][] = [
    ['equal', 'Split equally'],
    ['exact', 'Exact amounts'],
    ['percentage', 'Percentages'],
    ['none', 'Not split'],
    ...(state.choice === 'keep' ? ([['keep', 'Keep the current split']] as [SplitChoice, string][]) : []),
  ]
  const usable = people !== null && people.length > 0
  const pick = (choice: SplitChoice) => {
    // Switching method keeps who takes part; a new expense that was "Not split" starts with everyone in.
    const included = state.included.length > 0 || !usable ? state.included : people!.map((p) => p.id)
    onChange({ ...state, choice, included })
  }
  const toggle = (id: string, on: boolean) => onChange({ ...state, included: on ? [...state.included, id] : state.included.filter((x) => x !== id) })
  const showPeople = (state.choice === 'equal' || state.choice === 'exact' || state.choice === 'percentage') && usable
  const reentry = exactNeedsReentry(state, amount)
  const missing = stillToAssign(state, amount, people ?? [])

  return (
    <fieldset className="split-box" disabled={disabled}>
      <legend>Split</legend>
      {income && <small className="field-hint">{INCOME_SPLIT_NOTE}</small>}
      {!usable && !existing && <small className="field-hint">{SPLIT_NEEDS_MEMBERS}</small>}
      <div className="split-choices" role="radiogroup" aria-label="How to split">
        {choices.map(([v, text]) => (
          <label key={v} className="check">
            <input type="radio" name="split-choice" value={v} checked={state.choice === v} disabled={(v === 'equal' || v === 'exact' || v === 'percentage') && !usable} onChange={() => pick(v)} />
            {text}
          </label>
        ))}
      </div>
      {state.choice === 'keep' && existing && (
        <ul className="split-shares" aria-label="Current split">
          {existing.shares.map((s, i) => (
            <li key={`${s.user_id ?? 'deleted'}-${i}`}><span>{label(s.user_id)}</span><b>{formatPeso(s.amount_minor)}</b></li>
          ))}
        </ul>
      )}
      {state.choice === 'keep' && <small className="field-hint">The split stays as it is. It includes someone who is no longer a member, so it can only be kept while the amount stays the same.</small>}
      {showPeople && (
        <ul className="split-people">
          {people!.map((p) => {
            const on = state.included.includes(p.id)
            const share = shares.get(p.id)
            return (
              <li key={p.id} className="split-row">
                <label className="check split-name">
                  <input type="checkbox" checked={on} onChange={(e) => toggle(p.id, e.target.checked)} />
                  <span>{nameOf(p.id)}</span>
                </label>
                {on && state.choice === 'exact' && (
                  <input className="split-input" inputMode="decimal" aria-label={`Share for ${nameOf(p.id)} (₱)`} placeholder="0.00" value={state.exact[p.id] ?? ''} onChange={(e) => onChange({ ...state, exact: { ...state.exact, [p.id]: e.target.value } })} />
                )}
                {on && state.choice === 'percentage' && (
                  <span className="split-pct">
                    <input className="split-input" inputMode="decimal" aria-label={`Percentage for ${nameOf(p.id)}`} placeholder="0" value={state.percent[p.id] ?? ''} onChange={(e) => onChange({ ...state, percent: { ...state.percent, [p.id]: e.target.value } })} />
                    <span aria-hidden="true">%</span>
                  </span>
                )}
                {on && state.choice !== 'exact' && share && <b className="split-share" aria-label={`${nameOf(p.id)} share`}>{formatPeso(share.amount_minor)}{state.choice === 'percentage' && share.percentage_bp != null ? ` (${formatBp(share.percentage_bp)}%)` : ''}</b>}
              </li>
            )
          })}
        </ul>
      )}
      {showPeople && built.ok && built.leftover && (
        <small className="field-hint" role="status">{formatPeso(built.leftover.minor)} left over goes to {nameOf(built.leftover.userId)}{built.leftover.userId === payerId ? (income ? ' (who received it)' : ' (the payer)') : ' (first by name)'}.</small>
      )}
      {showPeople && <small className="field-hint">{income ? LEFTOVER_RULE_INCOME : LEFTOVER_RULE}</small>}
      {reentry && <small role="status" className="field-hint">The amount changed. Enter each person&apos;s share again.</small>}
      {showPeople && !built.ok && amount !== null && amount > 0 && !reentry && <small role="status" className="field-hint">{built.error}</small>}
      {showPeople && !built.ok && missing && <small role="status" className="field-hint"><b>{missing}</b></small>}
    </fieldset>
  )
}
