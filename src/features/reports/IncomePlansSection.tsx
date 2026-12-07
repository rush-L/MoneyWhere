import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatPeso } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { monthLabel } from '../budgets/budget'
import { downloadCsv } from '../export/downloadCsv'
import { loadIncomePlans } from '../incomePlans/incomePlansData'
import type { IncomePlansBaseline } from '../incomePlans/incomePlans'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { projectReportRows } from '../offline/localFinance'
import type { FundsBaseline } from '../reserved/reserved'
import { loadFundsBaseline } from '../reserved/reservedData'
import type { Wallet } from '../wallets/wallet'
import { csvFilename } from './csv'
import { buildPlansReport, plansDestinationsFile, plansFileText, plansMonthsFile, resultLabel, type PlansCsv } from './incomePlansReport'
import type { ReportInputs } from './report'
import { shortMonth } from './report'

const ReportChart = lazy(() => import('./ReportCharts')) // the same lazy chunk the other reports use

class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <p className="note">The chart couldn&apos;t be loaded. The table below has every amount.</p> : this.props.children
  }
}

/** Wide tables scroll inside this wrapper, never the page. */
function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table className="report-table">
        <thead>
          <tr>{head.map((h, i) => <th key={h} scope="col" className={i === 0 ? undefined : 'num'}>{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

interface WalletPlans {
  plans?: IncomePlansBaseline
  funds?: FundsBaseline
}

export interface IncomePlansReportProps {
  userId: string
  /** The selected wallets (one currency: the page shows no report otherwise). */
  wallets: Wallet[]
  loaded: Record<string, { data: ReportInputs } | undefined>
  months: string[]
  detail: string
  detailIndex: number
  onDetail: (month: string) => void
  /** Raised by the page's Refresh: the plans and funds are reloaded too. */
  refreshTick: number
}

/** Report 15 (spec 13.1): the income plans of the selected wallets, planned vs actual, month by month. Read-only and advisory; wallet-wide, so the My share toggle does not change it. */
export function IncomePlansReport({ userId, wallets, loaded, months, detail, detailIndex, onDetail, refreshTick }: IncomePlansReportProps) {
  const { cache, items, online, syncedTick } = useOffline()
  const [data, setData] = useState<Record<string, WalletPlans>>({})
  const [failed, setFailed] = useState<Record<string, boolean>>({})
  const seqs = useRef(new Map<string, number>()) // newest load of a wallet wins
  const started = useRef(new Set<string>())

  const load = useCallback(
    (id: string) => {
      const client = supabase
      if (!client) {
        setFailed((p) => ({ ...p, [id]: true }))
        return
      }
      const n = (seqs.current.get(id) ?? 0) + 1
      seqs.current.set(id, n)
      const current = () => seqs.current.get(id) === n
      const apply = (part: 'plans' | 'funds') => (r: ReadResult<IncomePlansBaseline> | ReadResult<FundsBaseline>) => {
        if (current()) setData((p) => ({ ...p, [id]: { ...p[id], [part]: r.data } }))
      }
      const plans = apply('plans')
      const funds = apply('funds')
      Promise.all([loadIncomePlans(cache, client, userId, id, plans), loadFundsBaseline(cache, client, userId, id, funds)]).then(
        ([p, f]) => {
          plans(p)
          funds(f)
          if (current()) setFailed((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== id)))
        },
        () => {
          if (current()) setFailed((s) => ({ ...s, [id]: true }))
        },
      )
    },
    [cache, userId],
  )

  const idsKey = wallets.map((w) => w.id).join(',')
  const idsRef = useRef<string[]>([])
  useEffect(() => {
    idsRef.current = idsKey === '' ? [] : idsKey.split(',')
    for (const id of idsRef.current) {
      if (started.current.has(id)) continue
      started.current.add(id)
      load(id)
    }
  }, [idsKey, load])
  const ticks = useRef({ refreshTick, syncedTick })
  useEffect(() => {
    if (ticks.current.refreshTick === refreshTick && ticks.current.syncedTick === syncedTick) return
    ticks.current = { refreshTick, syncedTick }
    for (const id of idsRef.current) load(id) // Refresh and a finished sync reload the plans; allocation and fund changes are not broadcast
  }, [refreshTick, syncedTick, load])

  const retry = () => {
    for (const w of wallets) if (!data[w.id]?.plans || !data[w.id]?.funds) load(w.id)
  }

  const ready = wallets.filter((w) => loaded[w.id] && data[w.id]?.plans && data[w.id]?.funds)
  const missing = wallets.filter((w) => loaded[w.id] && !(data[w.id]?.plans && data[w.id]?.funds))
  const leftOut = missing.filter((w) => failed[w.id])
  const loading = missing.filter((w) => !failed[w.id])
  const multi = wallets.length > 1
  const currency = wallets[0]?.currency ?? 'PHP'

  const report = useMemo(
    () =>
      buildPlansReport(
        ready.map((w) => ({
          id: w.id,
          name: w.name,
          rows: projectReportRows(loaded[w.id]!.data, items, w.id),
          categories: loaded[w.id]!.data.categories,
          allocations: data[w.id]!.plans!.allocations,
          funds: data[w.id]!.funds!.funds,
          entries: data[w.id]!.funds!.entries,
        })),
        months,
        multi,
        detailIndex,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ready` is derived from loaded and data
    [loaded, data, items, months, multi, detailIndex, idsKey],
  )
  const monthsFile = useMemo(() => plansMonthsFile(report, currency), [report, currency])
  const destinationsFile = useMemo(() => plansDestinationsFile(report, currency), [report, currency])
  const chartRows = useMemo(() => report.months.map((m) => ({ month: m.month, name: shortMonth(m.month), income: m.income, planned: m.planned })), [report])
  const row = (m: string) => (m === detail ? 'is-detail' : undefined)
  const names = leftOut.map((w) => w.name).join(', ')

  const download = (file: PlansCsv, label: string, aria: string) => (
    <Button variant="secondary" aria-label={aria} onClick={() => downloadCsv(csvFilename(file.slug, months[0] ?? '', months[months.length - 1] ?? ''), plansFileText(file))}>{label}</Button>
  )

  return (
    <div className="card">
      <Section
        title="Income plans"
        actions={report.allocationCount > 0 ? <>{download(monthsFile, 'Download CSV', 'Download CSV: income plans')}{download(destinationsFile, 'Download destinations CSV', 'Download CSV: income plan destinations')}</> : undefined}
      >
        <p className="muted report-hint">Plans are advice only: they move no money and change no other report. This report counts whole wallets, whatever the My share setting.</p>
        {leftOut.length > 0 && (
          <div role="status" className="note report-missing">
            <span>Income plans leave out {names}: {online ? "we couldn't load its plans." : "its plans aren't saved on this device yet. Connect to the internet to load it."}</span>
            {online && <Button variant="secondary" aria-label="Retry income plans" onClick={retry}>Retry</Button>}
          </div>
        )}
        {loading.length > 0 && <p role="status" aria-busy="true" className="note info">Loading income plans for {loading.map((w) => w.name).join(', ')}…</p>}
        {ready.length === 0 ? (
          loading.length === 0 && leftOut.length === 0 && <p className="muted">No income with a plan in this period.</p>
        ) : report.allocationCount === 0 ? (
          <p className="muted">No income with a plan in this period.</p>
        ) : (
          <>
            <ChartBoundary>
              <Suspense fallback={<div className="chart chart-loading" aria-hidden="true" />}>
                <ReportChart rows={chartRows} bars={[{ dataKey: 'income', label: 'Income', color: 'var(--c-chart-1)' }, { dataKey: 'planned', label: 'Planned', color: 'var(--c-chart-3)' }]} selectedMonth={detail} onSelectMonth={onDetail} />
              </Suspense>
            </ChartBoundary>
            <Table label="Income plans by month" head={['Month', 'Income', 'Planned', 'Unallocated', 'Without a plan']}>
              {report.months.map((m) => (
                <tr key={m.month} className={row(m.month)}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td><Money minor={m.income} /></td>
                  <td><Money minor={m.planned} /></td>
                  <td className={m.unallocated < 0 ? 'neg' : undefined}><Money minor={m.unallocated} /></td>
                  <td>{m.withoutPlanCount > 0 ? `${m.withoutPlanCount} · ${formatPeso(m.withoutPlan)}` : '—'}</td>
                </tr>
              ))}
            </Table>
            <h3>Destinations in {monthLabel(detail)}</h3>
            <Table label={`Income plan destinations, ${monthLabel(detail)} and period`} head={['Destination', 'Planned', 'Actual', 'Result', 'Period planned', 'Period actual']}>
              {report.destinations.map((d) => {
                const c = d.months[detailIndex]
                return (
                  <tr key={d.key}>
                    <th scope="row">{d.label}</th>
                    <td>{c ? <Money minor={c.planned} /> : '—'}</td>
                    <td>{c && c.actual !== null ? <Money minor={c.actual} /> : '—'}</td>
                    <td>{c ? resultLabel(d, c) : '—'}</td>
                    <td><Money minor={d.periodPlanned} /></td>
                    <td>{d.periodActual !== null ? <Money minor={d.periodActual} /> : '—'}</td>
                  </tr>
                )
              })}
            </Table>
            <p className="muted report-hint">Actual is what was spent in a category or reserved in a fund. A destination counts only in months where it has a planned amount; Other lines and deleted destinations have no actual. A plan uses the income as last saved on the server.</p>
          </>
        )}
      </Section>
    </div>
  )
}
