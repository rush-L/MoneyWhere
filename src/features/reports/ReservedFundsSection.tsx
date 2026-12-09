import { useMemo, type ComponentType, type ReactNode } from 'react'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { monthLabel } from '../budgets/budget'
import type { OutboxItem } from '../offline/outbox/outbox'
import { linkedExpenses } from '../reserved/reserved'
import type { ChartBar } from './ReportCharts'
import type { CombinedReport } from './report'
import { shortMonth } from './report'
import type { CsvFile } from './reportCsv'
import { buildReservedReport, reservedFundsFile, reservedOmittedNote } from './reservedReport'
import type { ReportFunds } from './useReportFunds'

/** The page's own chart, table and CSV button, passed in so this file does not import the page. */
export interface ReportUi {
  Chart: ComponentType<{ rows: Record<string, string | number>[]; bars: ChartBar[]; stacked?: boolean; selectedMonth: string; onSelectMonth: (m: string) => void }>
  Table: ComponentType<{ label: string; head: string[]; children: ReactNode }>
  CsvButton: ComponentType<{ file: CsvFile; months: readonly string[]; label?: string }>
}

interface Props {
  r: CombinedReport
  wallets: readonly { id: string; name: string }[]
  /** Each wallet's reports data; only its account names are read. */
  loaded: Readonly<Record<string, { data: { accounts?: readonly { id: string; name: string }[] } }>>
  funds: ReportFunds
  items: readonly OutboxItem[]
  now: Date
  detail: string
  detailIndex: number
  onDetail: (m: string) => void
  ui: ReportUi
}

const BARS: ChartBar[] = [
  { dataKey: 'reservedAtEnd', label: 'Reserved at month end', color: 'var(--c-chart-4)' },
  { dataKey: 'available', label: 'Available to spend', color: 'var(--c-chart-1)' },
]

/** Report 16 (spec 13.1): reserved funds per month from the existing entries and linked expenses, and the detail month's funds. */
export function ReservedFundsSection({ r, wallets, loaded, funds, items, now, detail, detailIndex, onDetail, ui }: Props) {
  const { Chart, Table, CsvButton } = ui
  const months = useMemo(() => r.months.map((m) => m.month), [r.months])
  const report = useMemo(
    () =>
      buildReservedReport({
        months,
        now,
        wallets: wallets.map((w) => {
          const baseline = funds.baselines[w.id] ?? null
          const totals = r.netWorth.wallets.find((n) => n.walletId === w.id)?.totals.map((t) => t.totalBalance) ?? null
          const accounts = loaded[w.id]?.data.accounts ?? []
          return {
            walletId: w.id,
            walletName: w.name,
            baseline,
            linked: baseline ? linkedExpenses(baseline.linked, items, w.id) : [],
            totals,
            accountNames: Object.fromEntries(accounts.map((a) => [a.id, a.name])),
            loading: !funds.failed[w.id],
          }
        }),
      }),
    [months, now, wallets, funds, r.netWorth.wallets, loaded, items],
  )
  const file = useMemo(() => reservedFundsFile(report), [report])
  const rows = useMemo(() => report.months.map((m) => ({ month: m.month, name: shortMonth(m.month), reservedAtEnd: m.reservedAtEnd, available: m.available })), [report.months])
  const list = report.funds[detailIndex] ?? []
  const pending = wallets.some((w) => !funds.baselines[w.id] && !funds.failed[w.id]) // still loading: never claim there are no funds yet

  return (
    <div className="card">
      <Section title="Reserved funds" actions={report.hasFunds ? <CsvButton file={file} months={months} /> : undefined}>
        {report.omitted.length > 0 && <p role="status" className="note">{reservedOmittedNote(report.omitted)}</p>}
        {!report.hasFunds && pending ? (
          <State kind="loading">Loading reserved funds…</State>
        ) : !report.hasFunds ? (
          <State kind="empty">No reserved funds in the selected wallets.</State>
        ) : (
          <>
            <Chart rows={rows} bars={BARS} selectedMonth={detail} onSelectMonth={onDetail} />
            <Table label="Reserved funds by month" head={['Month', 'Reserved', 'Released', 'Spent from funds', 'Reserved at month end', 'Available to spend']}>
              {report.months.map((m) => (
                <tr key={m.month} className={m.month === detail ? 'is-detail' : undefined}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td><Money minor={m.reserved} /></td>
                  <td><Money minor={m.released} /></td>
                  <td><Money minor={m.spent} /></td>
                  <td><Money minor={m.reservedAtEnd} /></td>
                  <td className={m.available < 0 ? 'neg' : undefined}><Money minor={m.available} /></td>
                </tr>
              ))}
            </Table>
            <h3>Funds in {monthLabel(detail)}</h3>
            {list.length === 0 ? (
              <p className="muted">No fund had activity or held money in {monthLabel(detail)}.</p>
            ) : (
              <Table label={`Funds in ${monthLabel(detail)}`} head={['Fund', 'Reserved', 'Released', 'Spent from funds', 'Reserved at month end']}>
                {list.map((f) => (
                  <tr key={`${f.walletId}:${f.fundId}`}>
                    <th scope="row">
                      {f.name}{report.multiWallet && ` · ${f.walletName}`}
                      {f.accountName && <span className="muted"> · {f.accountName}</span>}
                    </th>
                    <td><Money minor={f.reserved} /></td>
                    <td><Money minor={f.released} /></td>
                    <td><Money minor={f.spent} /></td>
                    <td>
                      <Money minor={f.atEnd} />
                      {f.overspent > 0 && <span className="neg"> Overspent by <Money minor={f.overspent} /></span>}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <p className="muted report-hint">Deleted funds are not shown: their entries are deleted with them, and their expenses don&apos;t count as spent from funds here (they still count as spending in the other reports).</p>
            <p className="muted report-hint">Whole wallets only: My share doesn&apos;t apply to this report. Fund changes show after Refresh.</p>
          </>
        )}
      </Section>
    </div>
  )
}
