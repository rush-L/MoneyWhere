import { Button } from '../../ui/Button'
import { Segmented } from '../../ui/Segmented'
import { canStepPeriod, PERIOD_OPTIONS, periodWindow, stepPeriod, windowLabel, type ReportPeriod } from './report'

const HINT: Record<ReportPeriod, string> = { '6m': 'Six months', '12m': 'Twelve months', year: 'Year' }

/**
 * Period choice (6 months / 12 months / Year) and the ‹ › stepper (spec 13.1). ‹ › move one month (6 / 12) or one year
 * (Year); › is disabled when the window would reach past the current month or year. The page owns the state.
 */
export function PeriodSelector({ period, endMonth, now, onPeriod, onStep }: { period: ReportPeriod; endMonth: string; now: Date; onPeriod: (p: ReportPeriod) => void; onStep: (by: 1 | -1) => void }) {
  const label = (by: 1 | -1) => windowLabel(periodWindow(period, stepPeriod(period, endMonth, by, now), now))
  return (
    <>
      <Segmented label="Report period" value={period} options={PERIOD_OPTIONS} onChange={onPeriod} />
      <nav aria-label="Report period" className="month-nav">
        <Button variant="secondary" aria-label={`Earlier, ${label(-1)}`} onClick={() => onStep(-1)}>‹</Button>
        <div className="month-current">
          <strong aria-current="date">{windowLabel(periodWindow(period, endMonth, now))}</strong>
          <span className="report-hint">{HINT[period]}</span>
        </div>
        <Button variant="secondary" aria-label={`Later, ${label(1)}`} disabled={!canStepPeriod(period, endMonth, now)} onClick={() => onStep(1)}>›</Button>
      </nav>
    </>
  )
}
