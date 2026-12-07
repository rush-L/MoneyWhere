import { Field } from '../../ui/Field'
import { choiceOptions, choiceValue, parseChoiceValue, type EventChoice } from './eventChoice'
import type { WalletEvent } from './events'

/** The Event choice of the transaction form (spec 12.2): By date, Add to <event>, or No event (only when the date gives an event). `hint` is computed by the page. */
export function EventChoiceField({ events, dateEvent, value, hint, disabled, onChange }: { events: readonly WalletEvent[]; dateEvent: WalletEvent | null; value: EventChoice; hint: string; disabled?: boolean; onChange: (c: EventChoice) => void }) {
  const options = choiceOptions(events, dateEvent)
  const current = choiceValue(value)
  return (
    <Field label="Event" hint={hint || undefined}>
      <select value={options.some((o) => o.value === current) ? current : 'date'} onChange={(e) => onChange(parseChoiceValue(e.target.value))} disabled={disabled}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  )
}
