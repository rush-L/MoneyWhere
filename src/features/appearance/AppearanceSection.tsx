import { useState } from 'react'
import { Section } from '../../ui/Section'
import { readAppearance, saveAppearance, type Appearance } from './appearance'
import { applyAppearance } from './applyAppearance'

const OPTIONS: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/** Profile > Appearance (spec 4.1). Per device, needs no connection, applies at once. */
export function AppearanceSection() {
  const [choice, setChoice] = useState<Appearance>(() => readAppearance())

  function change(next: Appearance) {
    setChoice(next)
    saveAppearance(next)
    applyAppearance(next)
  }

  return (
    <Section title="Appearance">
      <fieldset className="filter-group appearance-choices">
        <legend>Theme</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className="check">
            <input type="radio" name="appearance" value={o.value} checked={choice === o.value} onChange={() => change(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </fieldset>
      <p className="field-hint">Kept on this device.</p>
    </Section>
  )
}
