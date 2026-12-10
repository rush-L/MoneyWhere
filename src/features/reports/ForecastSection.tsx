import { useMemo } from 'react'
import { add } from '../../domain/finance'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { monthLabel } from '../budgets/budget'
import type { PlanLine } from '../incomePlans/incomePlans'
import type { CombinedReport } from './report'
import { windowLabel } from './report'
import { forecastFile } from './reportCsv'
import type { ReportUi } from './ReservedFundsSection'

export const FORECAST_EMPTY = 'Not enough history to forecast yet: a forecast needs at least one full month of transactions.'
export const FORECAST_SOURCES = "Recurring rules, loan interest and installment and loan payments come from their schedules; transactions recorded from them are left out of the usual average so nothing is counted twice. Budgets and reserved funds are not added. A forecast is an estimate, not a limit."
export const SCHEDULED_NOTE = "Installment and loan payments are transfers: they don't change Net Worth. Loan interest counts as spending."

/**
 * Report 18 (spec 13.1): the current month and the next two, estimated from the last three full months. Wallet-wide (the My share toggle does not
 * change it) and independent of the period selector. A table, no chart: three rows read better as figures.
 */
export function ForecastSection({ r, labelOf, ui }: { r: CombinedReport; labelOf: (walletId: string, line: PlanLine) => string; ui: Pick<ReportUi, 'Table' | 'CsvButton'> }) {
  const { Table, CsvButton } = ui
  const f = r.forecast
  const file = useMemo(() => forecastFile(r), [r])
  const months = f.months.map((m) => m.month)
  const current = f.months[0]
  const hasBasis = f.basis.length > 0
  // Planned from scheduled income: each destination with its total (labelled with its wallet when several are selected), Not planned last.
  const planned = useMemo(() => {
    const lines = f.planned.flatMap((w) => w.lines.filter((l) => l.amount > 0).map((l) => ({ label: `${r.multiWallet ? `${w.walletName} · ` : ''}${labelOf(w.walletId, l.line)}`, amount: l.amount })))
    return { lines, notPlanned: f.planned.reduce((t, w) => add(t, w.notPlanned), 0), any: f.planned.some((w) => w.occurrences > 0) }
  }, [f.planned, r.multiWallet, labelOf])
  return (
    <div className="card">
      <Section title="Forecast" actions={hasBasis ? <CsvButton file={file} months={months} /> : undefined}>
        {!hasBasis ? (
          <p className="muted">{FORECAST_EMPTY}</p>
        ) : (
          <>
            <p className="muted report-hint">Based on {windowLabel(f.basis)}: the average of up to three full months; a wallet with less history uses the months since its first transaction. Always starts this month, whatever period is chosen above.</p>
            <Table label="Forecast by month" head={['Month', 'Expected income', 'Expected spending', 'Expected net', 'Projected Net Worth']}>
              {f.months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td><Money minor={m.income} /></td>
                  <td><Money minor={m.spent} /></td>
                  <td className={m.net < 0 ? 'neg' : undefined}><Money minor={m.net} /></td>
                  <td className={m.netWorth < 0 ? 'neg' : undefined}><Money minor={m.netWorth} /></td>
                </tr>
              ))}
            </Table>
            {current && (
              <>
                <h3>{monthLabel(current.month)} so far</h3>
                <Table label={`${monthLabel(current.month)} so far and still expected`} head={['', 'So far', 'Expected', 'Still expected']}>
                  <tr>
                    <th scope="row">Income</th>
                    <td><Money minor={f.soFar.income} /></td>
                    <td><Money minor={current.income} /></td>
                    <td><Money minor={f.remaining.income} /></td>
                  </tr>
                  <tr>
                    <th scope="row">Spending</th>
                    <td><Money minor={f.soFar.spent} /></td>
                    <td><Money minor={current.spent} /></td>
                    <td><Money minor={f.remaining.spent} /></td>
                  </tr>
                </Table>
              </>
            )}
            <p className="muted report-hint">Projected Net Worth = today&apos;s Net Worth (<Money minor={f.todayNetWorth} />) + what is still expected this month + the expected net of each later month. Transfers don&apos;t change Net Worth. Averages are rounded down to the centavo.</p>
            {f.hasScheduled && (
              <>
                <h3>Scheduled</h3>
                <Table label="Scheduled by month" head={['Month', 'Recurring income', 'Recurring spending', 'Loan interest', 'Installment and loan payments']}>
                  {f.scheduled.map((m, i) => (
                    <tr key={m.month}>
                      <th scope="row">{monthLabel(m.month)}{i === 0 && <><br /><span className="muted">still to come</span></>}</th>
                      <td><Money minor={m.income} /></td>
                      <td><Money minor={m.spent} /></td>
                      <td><Money minor={m.interest} /></td>
                      <td><Money minor={m.payments} /></td>
                    </tr>
                  ))}
                </Table>
                <p className="muted report-hint">{SCHEDULED_NOTE}</p>
              </>
            )}
            {(planned.any || f.plansMissing.length > 0) && (
              <>
                <h3>Planned from scheduled income</h3>
                {planned.any && (
                  <ul className="forecast-planned">
                    {planned.lines.map((l, i) => (
                      <li key={i}>{l.label}: <Money minor={l.amount} /></li>
                    ))}
                    <li>Not planned: <Money minor={planned.notPlanned} /></li>
                  </ul>
                )}
                {f.plansMissing.length > 0 && <p role="status" className="note">Planned from scheduled income leaves out {f.plansMissing.join(', ')}: its income plans couldn&apos;t be loaded. Connect to the internet to refresh it.</p>}
              </>
            )}
            <p className="muted report-hint">{FORECAST_SOURCES} Shared wallets count in full.</p>
            {f.loadingSchedules && <p role="status" aria-busy="true" className="muted report-hint">Loading recurring rules…</p>}
            {f.historyOnly.length > 0 && <p role="status" className="note">The forecast uses history only for {f.historyOnly.join(', ')}: its recurring rules and payment schedules aren&apos;t saved on this device yet.</p>}
          </>
        )}
        {f.omitted.length > 0 && <p role="status" className="note">The forecast leaves out {f.omitted.join(', ')}: it is left out of Net Worth, so it isn&apos;t counted as zero. Connect to the internet to refresh it.</p>}
      </Section>
    </div>
  )
}
