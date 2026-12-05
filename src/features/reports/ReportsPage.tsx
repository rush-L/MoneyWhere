import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { Swatch } from '../categories/Swatch'
import { BudgetProgress } from '../../ui/BudgetProgress'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { CreditAmount } from '../accounts/AccountCard'
import { ACCOUNT_TYPE_LABELS, isCreditType, type AccountType } from '../accounts/account'
import { currentMonth, monthLabel } from '../budgets/budget'
import { readThrough, walletsKey, type ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { loadReports, projectReportRows } from '../offline/localFinance'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { createWalletService } from '../wallets/walletService'
import { isArchived, splitByArchive, type Wallet } from '../wallets/wallet'
import { PeriodSelector } from './PeriodSelector'
import type { ChartBar } from './ReportCharts'
import {
  breakdown, buildWalletReport, chartSeries, combineReports, compareLastYear, DEFAULT_PERIOD, exceededLabel, lacksRollover, parsePeriod, parseSelection, periodKey,
  periodWindow, resolveSelection, selectionKey, shortMonth, stepPeriod, type AccountMonthFigures, type CombinedReport, type ReportInputs, type ReportPeriod, type Series,
} from './report'
import { createReportsServiceFor } from './reportsService'

const ReportChart = lazy(() => import('./ReportCharts')) // Recharts lives in its own chunk, fetched only when Reports opens

const LOAD_FAILED = "We couldn't load your wallets. Please try again."
const NOT_OFFLINE = "Your wallets aren't saved on this device yet. Connect to the internet to load them."

const readSaved = (userId: string): string[] | null => {
  try {
    return parseSelection(localStorage.getItem(selectionKey(userId)))
  } catch {
    return null
  }
}
const remember = (userId: string, ids: string[]) => {
  try {
    localStorage.setItem(selectionKey(userId), JSON.stringify(ids))
  } catch {
    /* per-device convenience only */
  }
}

const readPeriod = (userId: string): ReportPeriod => {
  try {
    return parsePeriod(localStorage.getItem(periodKey(userId))) ?? DEFAULT_PERIOD
  } catch {
    return DEFAULT_PERIOD
  }
}
const rememberPeriod = (userId: string, p: ReportPeriod) => {
  try {
    localStorage.setItem(periodKey(userId), p)
  } catch {
    /* per-device convenience only */
  }
}

// Fixed pairs of series colours (tokens in index.css): income/spent, budgeted/budgeted spent, then the category ramp.
const COLOR = { income: 'var(--c-chart-1)', spent: 'var(--c-chart-2)', budgeted: 'var(--c-chart-6)', balance: 'var(--c-chart-1)', owed: 'var(--c-chart-2)', netWorth: 'var(--c-chart-3)' }
const RAMP = [1, 2, 3, 4, 5].map((n) => `var(--c-chart-${n})`)
const categoryBars = (cols: { dataKey: string; label: string }[]): ChartBar[] => cols.map((c, i) => ({ ...c, color: c.dataKey === 'other' ? 'var(--c-chart-6)' : (RAMP[i] ?? 'var(--c-chart-6)') }))

/** If the chart chunk cannot be loaded (e.g. offline before it was cached) the tables still carry every figure. */
class ChartBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? <p className="note">The chart couldn&apos;t be loaded. The table below has every amount.</p> : this.props.children
  }
}

function Chart(props: { rows: Record<string, string | number>[]; bars: ChartBar[]; stacked?: boolean; selectedMonth: string; onSelectMonth: (m: string) => void }) {
  return (
    <ChartBoundary>
      <Suspense fallback={<div className="chart chart-loading" aria-hidden="true" />}>
        <ReportChart {...props} />
      </Suspense>
    </ChartBoundary>
  )
}

type Loaded = { data: ReportInputs; stale: boolean; checking: boolean }

export function ReportsPage({ userId }: { userId: string }) {
  const walletService = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const service = useMemo(() => (supabase ? createReportsServiceFor(supabase) : null), [])
  const { items, syncedTick, cache, online } = useOffline()
  const [wallets, setWallets] = useState<Wallet[] | null>(null)
  const [walletsError, setWalletsError] = useState(false)
  const [saved, setSaved] = useState<string[] | null>(() => readSaved(userId))
  const now = useMemo(() => new Date(), [])
  const [endMonth, setEndMonth] = useState(() => currentMonth(now))
  const [period, setPeriod] = useState<ReportPeriod>(() => readPeriod(userId))
  const [pickedDetail, setPickedDetail] = useState<string | null>(null)
  const [open, setOpen] = useState(() => typeof matchMedia === 'function' && matchMedia('(min-width: 640px)').matches)

  const loadWallets = useCallback(() => {
    if (!walletService) return
    const apply = (r: ReadResult<Wallet[]>) => { setWallets(r.data); setWalletsError(false) }
    return readThrough(cache, walletsKey(userId), () => walletService.list(userId), apply).then(apply, () => setWalletsError(true))
  }, [walletService, userId, cache])
  useEffect(() => {
    void loadWallets()
  }, [loadWallets])

  // ---- per-wallet baselines: each selected wallet loads on its own, so one failure never hides the others ----
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const seqs = useRef(new Map<string, number>()) // newest load of a wallet wins
  const started = useRef(new Set<string>())
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  const load = useCallback(
    (id: string, initial: boolean) => {
      if (!service) return
      const n = (seqs.current.get(id) ?? 0) + 1
      seqs.current.set(id, n)
      const current = () => seqs.current.get(id) === n
      const apply = (r: ReadResult<ReportInputs>) => {
        if (!current()) return
        setLoaded((p) => ({ ...p, [id]: { data: r.data, stale: r.stale, checking: !!r.revalidating } }))
        setFailed((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)))
      }
      return loadReports(cache, service, userId, id, itemsRef.current, initial ? apply : undefined).then(apply, (e: Error) => { if (current()) setFailed((p) => ({ ...p, [id]: e.message })) })
    },
    [service, cache, userId],
  )

  const selectedIds = useMemo(() => (wallets ? resolveSelection(saved, wallets) : []), [wallets, saved])
  const idsRef = useRef(selectedIds)
  useEffect(() => {
    idsRef.current = selectedIds
  }, [selectedIds])
  useEffect(() => {
    for (const id of selectedIds) {
      if (started.current.has(id)) continue
      started.current.add(id)
      void load(id, true) // first look may show the snapshot while the server answers
    }
  }, [selectedIds, load])
  const tick0 = useRef(syncedTick)
  useEffect(() => {
    if (syncedTick === tick0.current) return
    for (const id of idsRef.current) void load(id, false) // a queued change just synced: the server is the baseline now
    // useWatchWallet follows a single wallet, so Reports relies on syncedTick only; other members' changes appear on the next open or Retry.
  }, [syncedTick, load])

  const retry = () => {
    const ids = Object.keys(failed)
    setFailed({})
    for (const id of ids) void load(id, false)
  }

  // ---- derived ----
  const months = useMemo(() => periodWindow(period, endMonth, now), [period, endMonth, now])
  const lastMonth = months[months.length - 1] ?? endMonth
  const detail = pickedDetail && months.includes(pickedDetail) ? pickedDetail : lastMonth
  const detailIndex = Math.max(0, months.indexOf(detail))
  const selected = useMemo(() => (wallets ?? []).filter((w) => selectedIds.includes(w.id)), [wallets, selectedIds])
  const combined = useMemo(
    () =>
      combineReports(
        selected.flatMap((w) => {
          const l = loaded[w.id]
          return l ? [buildWalletReport({ id: w.id, name: w.name, currency: w.currency }, projectReportRows(l.data, items, w.id), l.data.categories, l.data.budgets, months, l.data.accounts, l.data.members)] : []
        }),
        userId,
      ),
    [selected, loaded, items, months, userId],
  )

  if (walletsError) return <State kind="error" action={<Button onClick={loadWallets}>Retry</Button>}>{online ? LOAD_FAILED : NOT_OFFLINE}</State>
  if (!wallets) return <State kind="loading">Loading…</State>
  if (wallets.length === 0) return <><PageHeader title="Reports" /><State kind="empty">No wallets yet.<br />Create a wallet to see reports.</State></>

  const toggle = (id: string, on: boolean) => {
    const next = wallets.filter((w) => (w.id === id ? on : selectedIds.includes(w.id))).map((w) => w.id)
    setSaved(next)
    remember(userId, next)
  }
  const step = (by: 1 | -1) => {
    setEndMonth((m) => stepPeriod(period, m, by, now))
    setPickedDetail(null)
  }
  const choosePeriod = (p: ReportPeriod) => {
    setPeriod(p)
    rememberPeriod(userId, p)
    setPickedDetail(null)
  }

  const { active, archived } = splitByArchive(wallets)
  const missing = selected.filter((w) => !loaded[w.id])
  const failedNames = missing.filter((w) => failed[w.id]).map((w) => w.name)
  const loadingNames = missing.filter((w) => !failed[w.id]).map((w) => w.name)
  const stale = selected.some((w) => loaded[w.id]?.stale)
  const checking = selected.some((w) => loaded[w.id]?.checking)
  const noCarryNames = selected.filter((w) => loaded[w.id] && lacksRollover(loaded[w.id]!.data.budgets)).map((w) => w.name) // saved before rollover: carry unknown, never shown as zero
  const noMemberNames = combined.kind === 'ok' ? combined.members.omitted : [] // saved before the member reports: named and left out of them, never counted as Former member
  const noNetWorthNames = combined.kind === 'ok' ? combined.netWorth.omitted : [] // saved before Net Worth existed: named and left out of that report, never counted as zero
  const waiting = selected.reduce((t, w) => t + syncCounts(items, w.id).counted, 0)
  const check = (w: Wallet) => (
    <li key={w.id}>
      <label className="check">
        <input type="checkbox" checked={selectedIds.includes(w.id)} onChange={(e) => toggle(w.id, e.target.checked)} />
        <span className="check-name">{w.name}</span>
        {isArchived(w) && <Badge>Archived</Badge>}
      </label>
    </li>
  )

  return (
    <>
      <PageHeader title="Reports" />
      <details className="filter-panel report-wallets" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Wallets ({selected.length} of {wallets.length} selected)</summary>
        <ul className="check-list">
          {active.map(check)}
          {archived.map(check)}
        </ul>
      </details>

      <PeriodSelector period={period} endMonth={endMonth} now={now} onPeriod={choosePeriod} onStep={step} />
      <Field label="Detail month">
        <select value={detail} onChange={(e) => setPickedDetail(e.target.value)}>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </Field>

      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {waiting > 0 && <p role="status" className="note info">↻ {waiting} change{waiting === 1 ? '' : 's'} waiting to sync {waiting === 1 ? 'is' : 'are'} included.</p>}
      {failedNames.length > 0 && (
        <div role="alert" className="note report-missing">
          <span>Not included in these totals: {failedNames.join(', ')}. {online ? "We couldn't load it." : "It isn't saved on this device yet. Connect to the internet to load it."}</span>
          <Button variant="secondary" onClick={retry}>Retry</Button>
        </div>
      )}
      {loadingNames.length > 0 && <p role="status" aria-busy="true" className="note info">Loading {loadingNames.join(', ')}…</p>}
      {noCarryNames.length > 0 && <p role="status" className="note">Carry-over isn&apos;t available for {noCarryNames.join(', ')}: its saved data predates the setting, so budget limits show amounts only. Connect to the internet to refresh it.</p>}

      {noNetWorthNames.length > 0 && <p role="status" className="note">Net Worth and Account analysis leave out {noNetWorthNames.join(', ')}: its saved data predates this report, so it isn&apos;t counted as zero. Connect to the internet to refresh it. Your other reports aren&apos;t affected.</p>}
      {noMemberNames.length > 0 && <p role="status" className="note">Spending and Income by member leave out {noMemberNames.join(', ')}: its saved data predates these reports, so it isn&apos;t counted as a former member. Connect to the internet to refresh it. Your other reports aren&apos;t affected.</p>}

      {selected.length === 0 ? (
        <State kind="empty">Choose at least one wallet above to see reports.</State>
      ) : combined.kind === 'mixed-currency' ? (
        <State kind="empty">The selected wallets use different currencies ({combined.currencies.join(', ')}), so their figures can&apos;t be added together. Choose wallets that share one currency.</State>
      ) : combined.kind === 'none' ? (
        failedNames.length === 0 && <State kind="loading">Loading your reports…</State>
      ) : (
        <ReportBody r={combined} detail={detail} detailIndex={detailIndex} onDetail={setPickedDetail} />
      )}
    </>
  )
}

function ReportBody({ r, detail, detailIndex, onDetail }: { r: CombinedReport; detail: string; detailIndex: number; onDetail: (m: string) => void }) {
  const months = useMemo(() => r.months.map((m) => m.month), [r.months])
  const flowRows = useMemo(() => r.months.map((m) => ({ month: m.month, name: shortMonth(m.month), income: m.income, spent: m.spent })), [r.months])
  const budgetRows = useMemo(() => r.months.map((m) => ({ month: m.month, name: shortMonth(m.month), budgeted: m.totalBudgeted, budgetedSpent: m.budgetedSpent })), [r.months])
  const detailBudgets = r.budgets[detailIndex] ?? []
  const row = (m: string) => (m === detail ? 'is-detail' : undefined)

  return (
    <>
      {r.hasTransactions ? (
        <>
          <div className="card">
            <Section title="Income vs spending">
              <Chart rows={flowRows} bars={[{ dataKey: 'income', label: 'Income', color: COLOR.income }, { dataKey: 'spent', label: 'Spent', color: COLOR.spent }]} selectedMonth={detail} onSelectMonth={onDetail} />
              <Table label="Income vs spending by month" head={['Month', 'Income', 'Spent', 'Net']}>
                {r.months.map((m) => (
                  <tr key={m.month} className={row(m.month)}>
                    <th scope="row">{monthLabel(m.month)}</th>
                    <td><Money minor={m.income} /></td>
                    <td><Money minor={m.spent} /></td>
                    <td className={m.net < 0 ? 'neg' : undefined}><Money minor={m.net} /></td>
                  </tr>
                ))}
              </Table>
              <LastYear r={r} detail={detail} detailIndex={detailIndex} />
            </Section>
          </div>
          <CategorySection title="Spending by category" empty="No spending in this period." series={r.expense} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} />
          <CategorySection title="Income by category" empty="No income in this period." series={r.income} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} />
          <CategorySection title="Spending by member" first="Member" empty="No spending in this period." series={r.members.expense} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} hint="Who Paid. Chart shows the five largest; the table lists everyone." />
          <CategorySection title="Income by member" first="Member" empty="No income in this period." series={r.members.income} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} hint="Received by. Chart shows the five largest; the table lists everyone." />
        </>
      ) : (
        <State kind="empty">No income or spending in this period. Try an earlier period.</State>
      )}

      <NetWorthSection r={r} detail={detail} detailIndex={detailIndex} onDetail={onDetail} />
      <AccountAnalysisSection r={r} detail={detail} detailIndex={detailIndex} onDetail={onDetail} />

      <div className="card">
        <Section title="Budget performance">
          {r.hasBudgets ? (
            <>
              <Chart rows={budgetRows} bars={[{ dataKey: 'budgeted', label: 'Total budgeted', color: COLOR.budgeted }, { dataKey: 'budgetedSpent', label: 'Budgeted spent', color: COLOR.spent }]} selectedMonth={detail} onSelectMonth={onDetail} />
              <Table label="Budget performance by month" head={['Month', 'Budgeted', 'Budgeted spent', 'Remaining', 'Exceeded']}>
                {r.months.map((m) => (
                  <tr key={m.month} className={row(m.month)}>
                    <th scope="row">{monthLabel(m.month)}</th>
                    {m.budgetCount === 0 ? (
                      <td colSpan={4} className="muted">No budgets</td>
                    ) : (
                      <>
                        <td><Money minor={m.totalBudgeted} /></td>
                        <td><Money minor={m.budgetedSpent} /></td>
                        <td className={m.totalRemaining < 0 ? 'neg' : undefined}><Money minor={m.totalRemaining} /></td>
                        <td>{exceededLabel(m)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </Table>
              <h3>Budgets in {monthLabel(detail)}</h3>
              {detailBudgets.length === 0 ? (
                <p className="muted">No budgets</p>
              ) : (
                <ul className="attention">
                  {detailBudgets.map((b) => (
                    <li key={`${b.walletId}:${b.categoryId}`}>
                      <BudgetProgress name={r.multiWallet ? `${b.name} · ${b.walletName}` : b.name} line={b.line} />
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <State kind="empty">No budgets were set in this period.</State>
          )}
        </Section>
      </div>
    </>
  )
}

/** Report 5 (spec 13.1): month-end Total Balance, Owed and Net Worth, and each account's month-end balance for the detail month. */
function NetWorthSection({ r, detail, detailIndex, onDetail }: { r: CombinedReport; detail: string; detailIndex: number; onDetail: (m: string) => void }) {
  const nw = r.netWorth
  const rows = useMemo(() => nw.months.map((m) => ({ month: m.month, name: shortMonth(m.month), balance: m.totalBalance, owed: m.owed, netWorth: m.netWorth })), [nw.months])
  const bars = useMemo(() => (nw.hasCredit
    ? [{ dataKey: 'balance', label: 'Total Balance', color: COLOR.balance }, { dataKey: 'owed', label: 'Owed', color: COLOR.owed }, { dataKey: 'netWorth', label: 'Net Worth', color: COLOR.netWorth }]
    : [{ dataKey: 'netWorth', label: 'Net Worth', color: COLOR.netWorth }]), [nw.hasCredit])
  return (
    <div className="card">
      <Section title="Net Worth">
        {!nw.hasAccounts ? (
          <p className="muted">{nw.omitted.length > 0 && nw.wallets.length === 0 ? 'No Net Worth to show until the saved data can be refreshed.' : 'No accounts in the selected wallets.'}</p>
        ) : (
          <>
            <Chart rows={rows} bars={bars} selectedMonth={detail} onSelectMonth={onDetail} />
            <Table label="Net Worth by month-end" head={nw.hasCredit ? ['Month end', 'Total Balance', 'Owed', 'Net Worth'] : ['Month end', 'Total Balance', 'Net Worth']}>
              {nw.months.map((m) => (
                <tr key={m.month} className={m.month === detail ? 'is-detail' : undefined}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td className={m.totalBalance < 0 ? 'neg' : undefined}><Money minor={m.totalBalance} /></td>
                  {nw.hasCredit && <td>{m.owed < 0 ? <CreditAmount balance={-m.owed} /> : <Money minor={m.owed} />}</td>}
                  <td className={m.netWorth < 0 ? 'neg' : undefined}><Money minor={m.netWorth} /></td>
                </tr>
              ))}
            </Table>
            <h3>Accounts at the end of {monthLabel(detail)}</h3>
            {nw.wallets.map((w) => {
              const list = w.byMonth[detailIndex] ?? []
              return (
                <div key={w.walletId} className="nw-wallet">
                  {r.multiWallet && <h4>{w.walletName}</h4>}
                  {list.length === 0 ? (
                    <p className="muted">No accounts</p>
                  ) : (
                    <Table label={`Account balances at the end of ${monthLabel(detail)}${r.multiWallet ? `, ${w.walletName}` : ''}`} head={['Account', 'Balance']}>
                      {list.map((a) => (
                        <tr key={a.id}>
                          <th scope="row">{a.name} <span className="muted">· {ACCOUNT_TYPE_LABELS[a.type as AccountType] ?? a.type}</span></th>
                          <td className={!isCreditType(a.type as AccountType) && a.balanceMinor < 0 ? 'neg' : undefined}>
                            {isCreditType(a.type as AccountType) ? <CreditAmount balance={a.balanceMinor} /> : <Money minor={a.balanceMinor} />}
                          </td>
                        </tr>
                      ))}
                    </Table>
                  )}
                </div>
              )
            })}
            <p className="muted report-hint">An account counts with its opening balance in every month, including months before it was created, because the opening balance has no date. Shared wallets count in full, not as your share.</p>
          </>
        )}
      </Section>
    </div>
  )
}

function CategorySection({ title, empty, series, months, detail, detailIndex, onDetail, first = 'Category', hint = 'Chart shows the five largest categories; the table lists all of them.' }: { title: string; empty: string; series: Series[]; months: string[]; detail: string; detailIndex: number; onDetail: (m: string) => void; first?: string; hint?: string }) {
  const chart = useMemo(() => chartSeries(series, months), [series, months])
  const list = useMemo(() => breakdown(series, detailIndex), [series, detailIndex])
  return (
    <div className="card">
      <Section title={title}>
        {series.length === 0 ? (
          <p className="muted">{empty}</p>
        ) : (
          <>
            <Chart rows={chart.rows} bars={categoryBars(chart.columns)} stacked selectedMonth={detail} onSelectMonth={onDetail} />
            <Table label={`${title}, ${monthLabel(detail)} and period total`} head={[first, monthLabel(detail), 'Period total']}>
              {list.map((x) => (
                <tr key={x.key}>
                  <th scope="row">{x.color !== undefined && <Swatch color={x.color} />}{x.label}{x.archived && <span className="archived-tag"> · Archived</span>}</th>
                  <td><Money minor={x.amount} /></td>
                  <td><Money minor={x.total} /></td>
                </tr>
              ))}
            </Table>
            <p className="muted report-hint">{hint}</p>
          </>
        )}
      </Section>
    </div>
  )
}

/** Wide tables scroll inside this wrapper, never the page. The region is focusable so keyboard users can scroll it. */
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

/** Report 6 (spec 13.1): the detail month against the same month a year earlier. *No data* (not zero) before the wallets' first transaction. */
function LastYear({ r, detail, detailIndex }: { r: CombinedReport; detail: string; detailIndex: number }) {
  const now = r.months[detailIndex]
  const last = r.lastYear[detailIndex]
  const diff = now ? compareLastYear(now, last) : null
  return (
    <>
      <h3>{monthLabel(detail)} vs {last ? monthLabel(last.month) : 'a year earlier'}</h3>
      {!now || !last || diff === null ? (
        <p className="muted">No data for {last ? monthLabel(last.month) : 'the same month last year'}.</p>
      ) : (
        <Table label={`${monthLabel(detail)} compared with ${monthLabel(last.month)}`} head={['', monthLabel(detail), monthLabel(last.month), 'Difference']}>
          {([['Monthly Income', now.income, last.income, diff.income], ['Total Spent', now.spent, last.spent, diff.spent], ['Net', now.net, last.net, diff.net]] as const).map(([name, a, b, d]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td className={name === 'Net' && a < 0 ? 'neg' : undefined}><Money minor={a} /></td>
              <td className={name === 'Net' && b < 0 ? 'neg' : undefined}><Money minor={b} /></td>
              <td className={d < 0 ? 'neg' : undefined}><Money minor={d} /></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}

const ACCOUNT_HEAD = ['Income', 'Expenses', 'Transfers in', 'Transfers out', 'Net change', 'Balance']
type AccountCells = Pick<AccountMonthFigures, 'income' | 'expenses' | 'transfersIn' | 'transfersOut' | 'net' | 'balance'>
function AccountCells({ f, type }: { f: AccountCells; type: string }) {
  const credit = isCreditType(type as AccountType)
  return (
    <>
      <td><Money minor={f.income} /></td>
      <td><Money minor={f.expenses} /></td>
      <td><Money minor={f.transfersIn} /></td>
      <td><Money minor={f.transfersOut} /></td>
      <td className={f.net < 0 ? 'neg' : undefined}><Money minor={f.net} /></td>
      <td className={!credit && f.balance < 0 ? 'neg' : undefined}>{credit ? <CreditAmount balance={f.balance} /> : <Money minor={f.balance} />}</td>
    </>
  )
}

/** Report 8 (spec 13.1): one account's months for the chart and table, and every account of the detail month grouped by wallet. */
function AccountAnalysisSection({ r, detail, detailIndex, onDetail }: { r: CombinedReport; detail: string; detailIndex: number; onDetail: (m: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null)
  const account = r.accounts.find((a) => a.id === picked) ?? r.accounts[0]
  const rows = useMemo(() => (account?.months ?? []).map((m) => ({ month: m.month, name: shortMonth(m.month), income: m.income, expenses: m.expenses, net: m.net })), [account])
  const wallets = useMemo(() => {
    const out = new Map<string, { name: string; accounts: typeof r.accounts }>()
    for (const a of r.accounts) out.set(a.walletId, { name: a.walletName, accounts: [...(out.get(a.walletId)?.accounts ?? []), a] })
    return [...out]
  }, [r])
  const label = (a: { name: string; walletName: string }) => (r.multiWallet ? `${a.name} · ${a.walletName}` : a.name)
  return (
    <div className="card">
      <Section title="Account analysis">
        {!account ? (
          <p className="muted">{r.netWorth.omitted.length > 0 && r.netWorth.wallets.length === 0 ? 'No account analysis to show until the saved data can be refreshed.' : 'No accounts in the selected wallets.'}</p>
        ) : (
          <>
            <Field label="Account">
              <select value={account.id} onChange={(e) => setPicked(e.target.value)}>
                {r.accounts.map((a) => <option key={a.id} value={a.id}>{label(a)}</option>)}
              </select>
            </Field>
            <Chart rows={rows} bars={[{ dataKey: 'income', label: 'Income', color: COLOR.income }, { dataKey: 'expenses', label: 'Expenses', color: COLOR.spent }, { dataKey: 'net', label: 'Net change', color: COLOR.netWorth }]} selectedMonth={detail} onSelectMonth={onDetail} />
            <Table label={`${label(account)} by month`} head={['Month', ...ACCOUNT_HEAD]}>
              {account.months.map((m) => (
                <tr key={m.month} className={m.month === detail ? 'is-detail' : undefined}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <AccountCells f={m} type={account.type} />
                </tr>
              ))}
            </Table>
            <h3>All accounts in {monthLabel(detail)}</h3>
            {wallets.map(([walletId, w]) => (
              <div key={walletId} className="nw-wallet">
                {r.multiWallet && <h4>{w.name}</h4>}
                <Table label={`Accounts in ${monthLabel(detail)}${r.multiWallet ? `, ${w.name}` : ''}`} head={['Account', ...ACCOUNT_HEAD]}>
                  {w.accounts.map((a) => {
                    const f = a.months[detailIndex]
                    return (
                      <tr key={a.id}>
                        <th scope="row">{a.name} <span className="muted">· {ACCOUNT_TYPE_LABELS[a.type as AccountType] ?? a.type}</span></th>
                        {f && <AccountCells f={f} type={a.type} />}
                      </tr>
                    )
                  })}
                </Table>
              </div>
            ))}
            <p className="muted report-hint">Transfers, including installment payments, are not income or spending. Balance is the Net Worth month-end balance; credit accounts show what is owed.</p>
          </>
        )}
      </Section>
    </div>
  )
}
