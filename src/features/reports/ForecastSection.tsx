import { useMemo } from 'react'
import { add } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { Segmented } from '../../ui/Segmented'
import { monthLabel } from '../budgets/budget'
import type { PlanLine } from '../incomePlans/incomePlans'
import type { CombinedReport } from './report'
import { windowLabel } from './report'
import { FORECAST_HORIZONS, type ForecastHorizon } from './forecast'
import { forecastCategoryFile, forecastFile } from './reportCsv'
import type { ReportUi } from './ReservedFundsSection'

export const FORECAST_EMPTY = 'Not enough history to forecast yet: a forecast needs at least one full month of transactions.'
export const FORECAST_SOURCES = "Recurring rules, loan interest and installment and loan payments come from their schedules; transactions recorded from them are left out of the usual average so nothing is counted twice. Reserved funds are shown only, and budgets are used only with Use my budgets. A forecast is an estimate, not a limit."
export const BUDGETS_NOTE = 'Categories with a budget are forecast from the budget (incl. carry-over), which also covers their recurring items and loan interest. A forecast is an estimate, not a limit.'
export const FUNDS_NOTE = "Reserving keeps money in its account and spending from a fund is recorded as an expense when it happens, so neither changes the forecast's figures."
export const SHARE_BUDGETS_NOTE = "Budgets are the whole wallet's limits, so My share uses your usual spending."
export const SHARE_NONE = "My share of the forecast can't be worked out on this device yet. Connect to the internet to refresh it, or switch to Whole wallets."
export const SHARE_SOURCES = 'My share: in Split wallets your stored split shares and recurring split templates count, and unsplit items count fully for whoever paid or received them; Shared Log wallets are shared equally among their current members. Loan interest, payments, cards and reserved funds are equal shares.'
export const SCHEDULED_NOTE = "Installment and loan payments are transfers: they don't change Net Worth. Loan interest counts as spending."

/**
 * Report 18 (spec 13.1): the current month and the following ones up to the chosen length (3, 6 or 12 months), estimated from the last three full months. Whole wallets, or the user's own
 * forecast with `share` (the one Whole wallets / My share toggle; budgets never apply there). Independent of the period selector. A table, no chart: three rows read better as figures.
 */
export function ForecastSection({ r, labelOf, horizon, onHorizon, useBudgets: useBudgetsChoice, onUseBudgets, share, ui }: { r: CombinedReport; labelOf: (walletId: string, line: PlanLine) => string; horizon: ForecastHorizon; onHorizon: (h: ForecastHorizon) => void; useBudgets: boolean; onUseBudgets: (v: boolean) => void; share: boolean; ui: Pick<ReportUi, 'Table' | 'CsvButton'> }) {
  const { Table, CsvButton } = ui
  const mine = r.forecastMine
  const f = share ? mine.forecast : r.forecast
  const useBudgets = share ? false : useBudgetsChoice // budgets are the whole wallet's limits: the choice stays remembered but never applies in My share
  const file = useMemo(() => forecastFile(r, share), [r, share])
  const categoryFile = useMemo(() => forecastCategoryFile(r, share), [r, share])
  const months = f.months.map((m) => m.month)
  const current = f.months[0]
  const hasBasis = f.basis.length > 0
  // Planned from scheduled income: each destination with its total (labelled with its wallet when several are selected), Not planned last.
  const whole = r.forecast // an allocation divides the full income, so Planned stays the whole wallets' in My share
  const planned = useMemo(() => {
    const lines = whole.planned.flatMap((w) => w.lines.filter((l) => l.amount > 0).map((l) => ({ label: `${r.multiWallet ? `${w.walletName} · ` : ''}${labelOf(w.walletId, l.line)}`, amount: l.amount })))
    return { lines, notPlanned: whole.planned.reduce((t, w) => add(t, w.notPlanned), 0), any: whole.planned.some((w) => w.occurrences > 0) }
  }, [whole.planned, r.multiWallet, labelOf])
  const later = (values: readonly number[]) => values.slice(1).reduce((t, v) => add(t, v), 0)
  const totalOf = (values: readonly number[]) => values.reduce((t, v) => add(t, v), 0)
  const shareNotes = share && (
    <>
      {mine.omitted.length > 0 && <p role="status" className="note">My share of the forecast leaves out {mine.omitted.join(', ')}: its saved data has no member list, payers or split balances. Connect to the internet to refresh it. Whole wallets isn&apos;t affected.</p>}
      {mine.equal.length > 0 && <p role="status" className="note">Shared equally: {mine.equal.map((e) => `${e.name} (${e.members} members)`).join(', ')}. Equal shares are rounded toward zero to the centavo.</p>}
      {mine.needsUpdate.map((n) => <p key={`u-${n}`} role="status" className="note">A recurring split in {n} needs updating; your share as saved is used.</p>)}
      {mine.templateUnknown.length > 0 && <p role="status" className="note">{mine.templateUnknown.join(', ')} has recurring rules whose split isn&apos;t saved on this device yet; they count as an equal share.</p>}
    </>
  )
  if (share && mine.none) {
    return (
      <div className="card">
        <Section title="Forecast">
          <p className="muted">{SHARE_NONE}</p>
          {shareNotes}
        </Section>
      </div>
    )
  }
  return (
    <div className="card">
      <Section title="Forecast" actions={hasBasis ? <CsvButton file={file} months={months} /> : undefined}>
        {!hasBasis ? (
          <p className="muted">{FORECAST_EMPTY}</p>
        ) : (
          <>
            <div className="forecast-controls">
              <Segmented label="Forecast length" value={String(horizon)} options={FORECAST_HORIZONS.map((h) => [String(h), `${h} months`] as const)} onChange={(v) => onHorizon(Number(v) as ForecastHorizon)} />
              {!share && <Segmented label="Spending from" value={useBudgets ? 'budgets' : 'usual'} options={[['usual', 'Usual spending'], ['budgets', 'Use my budgets']] as const} onChange={(v) => onUseBudgets(v === 'budgets')} />}
            </div>
            {share && <p className="muted report-hint">{SHARE_BUDGETS_NOTE}</p>}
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
            <p className="muted report-hint">Projected Net Worth = {share ? <>your share of Net Worth today (<Money minor={f.todayNetWorth} />, as in My share of Net Worth)</> : <>today&apos;s Net Worth (<Money minor={f.todayNetWorth} />)</>} + what is still expected this month + the expected net of each later month. Transfers don&apos;t change Net Worth. Averages are rounded down to the centavo.</p>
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
            <h3>Spending by category</h3>
            <div className="forecast-actions"><CsvButton file={categoryFile} months={months} label="Download category CSV" /></div>
            {f.categories.length === 0 ? (
              <p className="muted">No spending is expected in any category.</p>
            ) : (
              <Table label="Forecast spending by category" head={['Category', 'This month', 'Later months', 'Total']}>
                {f.categories.map((c) => (
                  <tr key={c.key}>
                    <th scope="row">{r.multiWallet ? `${c.walletName} · ` : ''}{c.name}{c.budget && <> <Badge tone="info">Budget</Badge></>}</th>
                    <td><Money minor={c.months[0] ?? 0} /></td>
                    <td><Money minor={later(c.months)} /></td>
                    <td><Money minor={c.total} /></td>
                  </tr>
                ))}
                <tr>
                  <th scope="row">Total</th>
                  <td><Money minor={f.categoryTotals[0] ?? 0} /></td>
                  <td><Money minor={later(f.categoryTotals)} /></td>
                  <td><Money minor={totalOf(f.categoryTotals)} /></td>
                </tr>
              </Table>
            )}
            {useBudgets && <p className="muted report-hint">{BUDGETS_NOTE}</p>}
            {(planned.any || whole.plansMissing.length > 0) && (
              <>
                <h3>Planned from scheduled income{share ? ' (whole wallets)' : ''}</h3>
                {planned.any && (
                  <ul className="forecast-planned">
                    {planned.lines.map((l, i) => (
                      <li key={i}>{l.label}: <Money minor={l.amount} /></li>
                    ))}
                    <li>Not planned: <Money minor={planned.notPlanned} /></li>
                  </ul>
                )}
                {whole.plansMissing.length > 0 && <p role="status" className="note">Planned from scheduled income leaves out {whole.plansMissing.join(', ')}: its income plans couldn&apos;t be loaded. Connect to the internet to refresh it.</p>}
              </>
            )}
            {f.hasFunds && (
              <>
                <h3>Reserved funds</h3>
                <Table label="Forecast reserved funds by month" head={['Month', 'Scheduled reserving', 'Planned fund spending']}>
                  {f.funds.map((m) => (
                    <tr key={m.month}>
                      <th scope="row">{monthLabel(m.month)}</th>
                      <td><Money minor={m.reserving} /></td>
                      <td><Money minor={m.planned} /></td>
                    </tr>
                  ))}
                </Table>
                <p className="muted report-hint">{FUNDS_NOTE}</p>
              </>
            )}
            {f.fundsMissing.length > 0 && <p role="status" className="note">Reserved funds leaves out {f.fundsMissing.join(', ')}: its funds aren&apos;t saved on this device yet.</p>}
            <p className="muted report-hint">{FORECAST_SOURCES} {share ? SHARE_SOURCES : 'Shared wallets count in full.'}</p>
            {f.loadingSchedules && <p role="status" aria-busy="true" className="muted report-hint">Loading recurring rules…</p>}
            {f.historyOnly.length > 0 && <p role="status" className="note">The forecast uses history only for {f.historyOnly.join(', ')}: its recurring rules and payment schedules aren&apos;t saved on this device yet.</p>}
          </>
        )}
        {shareNotes}
        {f.omitted.length > 0 && <p role="status" className="note">The forecast leaves out {f.omitted.join(', ')}: it is left out of Net Worth, so it isn&apos;t counted as zero. Connect to the internet to refresh it.</p>}
      </Section>
    </div>
  )
}
