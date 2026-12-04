import type { BudgetThreshold } from '../domain/finance'
import { meterTone } from './meterTone'

/** Draws a bar from the domain's percentUsed (null = full "over" bar) and status. Never derives usage, remaining or status itself; only the drawn width is capped at 100%. */
export function Meter({ percent, status, label }: { percent: number | null; status: BudgetThreshold; label: string }) {
  const tone = meterTone(status)
  const shown = percent ?? 100 // no percentage (limit of zero or below): a full bar, in the exceeded tone
  const width = Math.min(100, Math.max(0, shown))
  return (
    <div className={`meter${tone === 'ok' ? '' : ` ${tone}`}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown)}>
      <span style={{ width: `${width}%` }} />
    </div>
  )
}
