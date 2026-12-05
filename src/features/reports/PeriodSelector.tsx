import { useState } from 'react'
import { Button } from '../../ui/Button'
import { Segmented } from '../../ui/Segmented'
import { currentMonth, monthLabel, shiftMonth } from '../budgets/budget'
import { canStepPeriod, customRangeError, PERIOD_OPTIONS, periodWindow, stepPeriod, windowLabel, type CustomRange, type ReportPeriod } from './report'

const HINT: Record<Exclude<ReportPeriod, 'custom'>, string> = { '6m': 'Six months', '12m': 'Twelve months', year: 'Year' }
const CHOICES = 120 // months offered in the From / To lists (ten years back)

/** Newest first; `keep` months outside that span (a window stepped far back) stay selectable. */
function monthChoices(now: Date, keep: readonly string[]): string[] {
  const cur = currentMonth(now)
  const list = Array.from({ length: CHOICES }, (_, i) => shiftMonth(cur, -i))
  return [...new Set([...list, ...keep])].sort().reverse()
}

/**
 * Custom From / To months, both included (two selects: they work on every browser, unlike a native month input). A valid choice
 * is applied at once; a refused one (more than 24 months, To before From, To in the future) keeps what the user chose on screen
 * with the reason, and the report is not changed.
 */
function CustomRangeFields({ from, to, now, onRange }: { from: string; to: string; now: Date; onRange: (r: CustomRange) => void }) {
  const [refused, setRefused] = useState<{ base: string; from: string; to: string; error: string } | null>(null)
  const base = `${from}|${to}`
  if (refused && refused.base !== base) setRefused(null) // the window moved (a step or an applied range): the refused draft is stale
  const shown = refused ?? { from, to }
  const choices = monthChoices(now, [from, to])
  const choose = (next: CustomRange) => {
    const error = customRangeError(next, now)
    if (error) return setRefused({ base, ...next, error })
    setRefused(null)
    onRange(next)
  }
  return (
    <div className="range-fields">
      <label>
        From
        <select value={shown.from} onChange={(e) => choose({ from: e.target.value, to: shown.to })}>
          {choices.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </label>
      <label>
        To
        <select value={shown.to} onChange={(e) => choose({ from: shown.from, to: e.target.value })}>
          {choices.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </label>
      {refused && <p role="alert" className="field-error range-error">{refused.error}</p>}
    </div>
  )
}

/**
 * Period choice (6 months / 12 months / Year / Custom) and the ‹ › stepper (spec 13.1). ‹ › move one month (6 / 12), one year
 * (Year) or the range's own length (Custom); › is disabled when the window would reach past the current month or year. `length`
 * is the custom range's month count. The page owns the state.
 */
export function PeriodSelector({ period, endMonth, now, length, onPeriod, onStep, onRange }: {
  period: ReportPeriod
  endMonth: string
  now: Date
  /** Months in the custom range (only read for Custom). */
  length?: number
  onPeriod: (p: ReportPeriod) => void
  onStep: (by: 1 | -1) => void
  onRange?: (r: CustomRange) => void
}) {
  const window = (end: string) => periodWindow(period, end, now, length)
  const label = (by: 1 | -1) => windowLabel(window(stepPeriod(period, endMonth, by, now, length)))
  const months = window(endMonth)
  return (
    <>
      <Segmented label="Report period" value={period} options={PERIOD_OPTIONS} onChange={onPeriod} />
      {period === 'custom' && onRange && <CustomRangeFields from={months[0] ?? endMonth} to={months[months.length - 1] ?? endMonth} now={now} onRange={onRange} />}
      <nav aria-label="Report period" className="month-nav">
        <Button variant="secondary" aria-label={`Earlier, ${label(-1)}`} onClick={() => onStep(-1)}>‹</Button>
        <div className="month-current">
          <strong aria-current="date">{windowLabel(months)}</strong>
          <span className="report-hint">{period === 'custom' ? `${months.length} month${months.length === 1 ? '' : 's'}` : HINT[period]}</span>
        </div>
        <Button variant="secondary" aria-label={`Later, ${label(1)}`} disabled={!canStepPeriod(period, endMonth, now, length)} onClick={() => onStep(1)}>›</Button>
      </nav>
    </>
  )
}
