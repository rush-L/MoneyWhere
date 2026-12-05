import type { CSSProperties } from 'react'
import { CATEGORY_COLORS, COLOR_LABEL, swatchColor, type CategoryColor } from './category'

/**
 * Eight swatch radio buttons plus "None". Each option is at least 44px square; the native radio sits invisibly on top, so
 * keyboard and screen-reader behaviour is the native one, and each is named by its colour ("Blue"), never by the shade alone.
 */
export function ColorPicker({ legend, name, value, onChange, disabled }: { legend: string; name: string; value: CategoryColor | null; onChange: (c: CategoryColor | null) => void; disabled?: boolean }) {
  return (
    <fieldset className="color-picker" disabled={disabled}>
      <legend>{legend}</legend>
      <div className="color-options">
        {CATEGORY_COLORS.map((c) => (
          <label key={c} className="color-opt">
            <input type="radio" name={name} value={c} checked={value === c} onChange={() => onChange(c)} aria-label={COLOR_LABEL[c]} />
            <span className="dot" aria-hidden="true" style={{ '--swatch': swatchColor(c) } as CSSProperties} />
          </label>
        ))}
        <label className="color-opt">
          <input type="radio" name={name} value="" checked={value === null} onChange={() => onChange(null)} aria-label="No colour" />
          <span className="dot none" aria-hidden="true" />
          <span className="none-text">None</span>
        </label>
      </div>
    </fieldset>
  )
}
