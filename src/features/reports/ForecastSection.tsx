import { useMemo } from 'react'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { monthLabel } from '../budgets/budget'
import type { CombinedReport } from './report'
import { windowLabel } from './report'
import { forecastFile } from './reportCsv'
import type { ReportUi } from './ReservedFundsSection'

export const FORECAST_EMPTY = 'Not enough history to forecast yet: a forecast needs at least one full month of transactions.'
export const FORECAST_NOT_INCLUDED = 'Scheduled recurring transactions, installment and loan payments, budgets, reserved funds and income plans are not added separately: they count only through your history. A forecast is an estimate, not a limit.'

/**
 * Report 18 (spec 13.1): the current month and the next two, estimated from the last three full months. Wallet-wide (the My share toggle does not
 * change it) and independent of the period selector. A table, no chart: three rows read better as figures.
 */
export function ForecastSection({ r, ui }: { r: CombinedReport; ui: Pick<ReportUi, 'Table' | 'CsvButton'> }) {
  const { Table, CsvButton } = ui
  const f = r.forecast
  const file = useMemo(() => forecastFile(r), [r])
  const months = f.months.map((m) => m.month)
  const current = f.months[0]
  const hasBasis = f.basis.length > 0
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
            <p className="muted report-hint">{FORECAST_NOT_INCLUDED} Shared wallets count in full.</p>
          </>
        )}
        {f.omitted.length > 0 && <p role="status" className="note">The forecast leaves out {f.omitted.join(', ')}: it is left out of Net Worth, so it isn&apos;t counted as zero. Connect to the internet to refresh it.</p>}
      </Section>
    </div>
  )
}
