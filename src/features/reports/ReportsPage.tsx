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
import { Segmented } from '../../ui/Segmented'
import { State } from '../../ui/State'
import { CreditAmount } from '../accounts/AccountCard'
import { ACCOUNT_TYPE_LABELS, isCreditType, type AccountType } from '../accounts/account'
import { currentMonth, monthLabel } from '../budgets/budget'
import { downloadCsv } from '../export/downloadCsv'
import { readThrough, walletsKey, type ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { loadReports, projectReportRows, projectReportSplits } from '../offline/localFinance'
import { subscribeWalletChanges } from '../offline/realtime/walletChanges'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { createWalletService } from '../wallets/walletService'
import { isArchived, splitByArchive, type Wallet } from '../wallets/wallet'
import { add } from '../../domain/finance'
import { csvFilename } from './csv'
import { ForecastSection } from './ForecastSection'
import { AffordabilitySection, type AffordContext, type AffordWalletOption } from './AffordabilitySection'
import { ALL_WALLETS, accountOfScope, accountAffordability, affordStart, dashboardAffordSelection, affordability, affordabilityMine, type AccountAffordInput, type AffordInput, type AffordPrefill, type AffordResult } from './affordability'
import { cardMinimumsLeft, cardViews } from '../cards/cards'
import { IncomePlansReport } from './IncomePlansSection'
import { PeriodSelector } from './PeriodSelector'
import type { ChartBar } from './ReportCharts'
import {
  breakdown, buildWalletReport, chartSeries, combineReports, forecastInputs, compareLastYear, exceededLabel, lacksRollover, parseReportView, parseSelection, periodKey,
  periodWindow, rangeMonths, resolveSelection, selectionKey, serializeReportView, shortMonth, stepPeriod, type AccountMonthFigures, type CombinedReport, type CustomRange, type ReportInputs, type ReportPeriod, type ReportView, type Series, type WalletReport, type AffordBuffer,
} from './report'
import { fileText, reportFiles, transactionsFile, type CsvFile } from './reportCsv'
import { createReportsServiceFor } from './reportsService'
import { leftoverNote, SHARE_TODAYS_MEMBERS, shareReport, SPLIT_BALANCE_NOTE, type ShareReport } from './share'
import { ReservedFundsSection } from './ReservedFundsSection'
import { useReportFunds } from './useReportFunds'
import { useReportSchedules } from './useReportSchedules'
import { combineForecast, forecastMonths, type ForecastHorizon, type ForecastStatus } from './forecast'
import { fundsForecast } from './forecastFunds'
import { accountSchedule, myWalletSchedule, walletSchedule, type MyWalletSchedule, type WalletScheduleResult } from './forecastSchedule'
import { combineMyForecast } from './forecastShare'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { buildFunds } from '../reserved/reserved'
import { todayLocal } from '../transactions/transaction'
import { destLabel, type LineNames, type PlanLine } from '../incomePlans/incomePlans'
import { EventsReportSection } from './EventsReportSection'
import { useReportEvents } from './useReportEvents'

const ReportChart = lazy(() => import('./ReportCharts')) // Recharts lives in its own chunk, fetched only when Reports opens

const LOAD_FAILED = "We couldn't load your wallets. Please try again."
const NOT_OFFLINE = "Your wallets aren't saved on this device yet. Connect to the internet to load them."
const MY_SHARE_RULE = 'a split expense or income counts by your stored share (nothing if you are not in it); an unsplit one counts fully when you paid or received it. Settlements are not included.'
const MY_PART_RULE = "My part is your share of the spending against each budget: a split expense by your stored share, an unsplit one fully when you paid it. Budgets, limits and Remaining stay the whole wallet's. Settlements are not included."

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

const readView = (userId: string, now: Date): ReportView => {
  try {
    return parseReportView(localStorage.getItem(periodKey(userId)), now)
  } catch {
    return parseReportView(null, now)
  }
}
const rememberView = (userId: string, v: ReportView) => {
  try {
    localStorage.setItem(periodKey(userId), serializeReportView(v))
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

/** A Wishlist item's Can I afford this? request: what Reports opens with. `n` tells a new request from the last one. */
export type AffordTarget = AffordPrefill & { n: number }

export function ReportsPage({ userId, afford }: { userId: string; afford?: AffordTarget }) {
  const walletService = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const service = useMemo(() => (supabase ? createReportsServiceFor(supabase) : null), [])
  const { items, eventChoiceItems, fundEntryItems = NO_ENTRY_ITEMS, syncedTick, cache, online } = useOffline()
  const [wallets, setWallets] = useState<Wallet[] | null>(null)
  const [walletsError, setWalletsError] = useState(false)
  const [saved, setSaved] = useState<string[] | null>(() => readSaved(userId))
  const now = useMemo(() => new Date(), [])
  const [view, setView] = useState<ReportView>(() => readView(userId, now))
  const [endMonth, setEndMonth] = useState(() => (view.period === 'custom' && view.range ? view.range.to : currentMonth(now)))
  const period = view.period
  const customLength = view.range ? rangeMonths(view.range) : undefined
  const [refreshTick, setRefreshTick] = useState(0) // raised by Refresh so the Income plans report reloads
  const [changed, setChanged] = useState(false) // another device or member changed a selected wallet: offer Refresh, never reload by itself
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
  // The Dashboard's Can I afford this? with no wallet selected here: select the Dashboard's wallet (remembered like a tick) so the card shows. Once per request;
  // a non-empty selection is never replaced (spec 13.1 report 20).
  // Adjusted while rendering (not in an effect), so the card's first render already has the wallet selected.
  const [filledFor, setFilledFor] = useState<number | null>(null)
  if (afford && wallets && filledFor !== afford.n) {
    setFilledFor(afford.n)
    const next = dashboardAffordSelection(afford, selectedIds, wallets.map((w) => w.id))
    if (next) {
      setSaved(next)
      remember(userId, next)
    }
  }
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

  // Live updates (spec 13.1 item 11): one subscription per selected wallet while online. An event only raises the banner; the
  // figures change when the user taps Refresh. Unsubscribed on unmount, when the selection changes and when offline.
  const selectionKeyNow = selectedIds.join(',')
  useEffect(() => {
    const client = supabase
    if (!client || !online || selectionKeyNow === '') return
    const offs = selectionKeyNow.split(',').map((id) => subscribeWalletChanges(client, id, () => setChanged(true)))
    return () => offs.forEach((off) => off())
  }, [selectionKeyNow, online])
  const [fundsReload, setFundsReload] = useState(0) // Refresh and Retry also reload the Reserved funds report's fund data
  const reportFunds = useReportFunds(selectedIds, userId, fundsReload)
  const reportEvents = useReportEvents(selectedIds, userId, fundsReload) // the Events report (17) reloads with the funds data
  const reportSchedules = useReportSchedules(selectedIds, userId, fundsReload) // the Forecast (18): recurring rules, installment plans and income plans
  const refresh = () => {
    setChanged(false)
    setRefreshTick((n) => n + 1) // the Income plans report reloads its plans and funds too
    setFundsReload((n) => n + 1)
    for (const id of idsRef.current) void load(id, false) // state (period, detail month, toggle) is untouched; the page keeps its scroll
  }

  const retry = () => {
    const ids = Object.keys(failed)
    setFailed({})
    setFundsReload((n) => n + 1)
    for (const id of ids) void load(id, false)
  }

  // ---- derived ----
  const months = useMemo(() => periodWindow(period, endMonth, now, customLength), [period, endMonth, now, customLength])
  const lastMonth = months[months.length - 1] ?? endMonth
  const detail = pickedDetail && months.includes(pickedDetail) ? pickedDetail : lastMonth
  const detailIndex = Math.max(0, months.indexOf(detail))
  const selected = useMemo(() => (wallets ?? []).filter((w) => selectedIds.includes(w.id)), [wallets, selectedIds])
  const horizon = view.forecastHorizon
  const forecastBudgets = view.forecastBudgets
  const schedules = useMemo(() => {
    const out: Record<string, WalletScheduleResult | null> = {}
    const mine: Record<string, MyWalletSchedule | null> = {}
    const status: Record<string, ForecastStatus> = {}
    const months = forecastMonths(now, horizon)
    const today = todayLocal(now)
    for (const w of selected) {
      const data = reportSchedules.recurring[w.id]
      const plans = reportSchedules.plans[w.id]
      const baseline = reportFunds.baselines[w.id]
      const walletItems = items.filter((i) => i.wallet_id === w.id)
      out[w.id] = data ? walletSchedule({ ...data, items: walletItems, incomePlans: plans?.plans ?? null }, months) : null
      // My share of the Forecast (spec 13.1 report 18): the user's own scheduled items; needs the wallet's current members from its report snapshot.
      const members = loaded[w.id]?.data.members
      mine[w.id] = data && members && members.length > 0
        ? myWalletSchedule({ ...data, items: walletItems, incomePlans: plans?.plans ?? null }, months, { mode: w.mode, n: members.length, userId, people: members.map((m) => ({ id: m.userId, name: m.displayName?.trim() || 'Member' })) })
        : null
      status[w.id] = {
        scheduleLoading: !data && !reportSchedules.failedRecurring[w.id],
        plansLoading: !plans && !reportSchedules.failedPlans[w.id],
        funds: baseline ? fundsForecast(buildFunds(baseline, items, w.id, fundEntryItems).funds, baseline.skips, months, today) : null,
        fundsLoading: !baseline && !reportFunds.failed[w.id],
        // Card minimums (spec 13.1 report 20): what is left of each card's latest statement's minimum. No card data on this device: unknown (the card counts in full).
        cardMinimums: data?.cards
          ? cardMinimumsLeft(cardViews(data.cards, data.accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, openingBalanceMinor: a.openingBalanceMinor, dueDay: a.dueDay })), items, w.id, today))
          : undefined,
      }
    }
    return { out, mine, status }
  }, [selected, loaded, userId, reportSchedules, reportFunds, items, fundEntryItems, now, horizon])
  const walletReports = useMemo(
    () =>
      selected.flatMap((w): WalletReport[] => {
        const l = loaded[w.id]
        return l ? [buildWalletReport({ id: w.id, name: w.name, currency: w.currency, mode: w.mode }, projectReportRows(l.data, items, w.id), l.data.categories, l.data.budgets, months, l.data.accounts, l.data.members, projectReportSplits(l.data, items, w.id), userId, l.data.settlements)] : []
      }),
    [selected, loaded, items, months, userId],
  )
  const combined = useMemo(
    () => combineReports(walletReports, userId, now, schedules.out, schedules.status, { horizon, useBudgets: forecastBudgets }, schedules.mine),
    [walletReports, userId, now, schedules, horizon, forecastBudgets],
  )
  // Can I afford this? (report 20): the wallets it can check (the Forecast includes them) with their asset accounts, and where it starts when it comes from a Wishlist item or the Dashboard.
  const affordReports = useMemo(() => walletReports.filter((r) => r.forecast !== null), [walletReports])
  const affordWallets = useMemo(
    (): AffordWalletOption[] => affordReports.map((r) => ({ id: r.wallet.id, name: r.wallet.name, accounts: (r.forecast?.assets ?? []).map((a) => ({ id: a.id, name: a.name })) })),
    [affordReports],
  )
  const [affordPick, setAffordPick] = useState<{ n: number; scope: string } | null>(null) // not remembered: the choice lives only while the page is open
  const affordN = afford?.n ?? 0
  const affordStarted = useMemo(() => (afford ? affordStart(afford, affordWallets.map((w) => w.id)) : null), [afford, affordWallets])
  const affordScope = (() => {
    let wanted = affordPick && affordPick.n === affordN ? affordPick.scope : (affordStarted?.scope ?? ALL_WALLETS)
    const only = affordWallets.length === 1 ? affordWallets[0] : undefined
    if (wanted === ALL_WALLETS && only) wanted = only.id // with one wallet, "all the selected wallets" is that wallet
    const account = accountOfScope(wanted)
    const valid = account !== null ? affordWallets.some((w) => w.accounts.some((a) => a.id === account)) : wanted === ALL_WALLETS ? affordWallets.length > 1 : affordWallets.some((w) => w.id === wanted)
    return valid ? wanted : (only?.id ?? ALL_WALLETS)
  })()
  const affordAccountId = accountOfScope(affordScope)
  const affordWalletScope = affordAccountId === null ? affordScope : (affordReports.find((r) => r.forecast?.assets.some((a) => a.id === affordAccountId))?.wallet.id ?? ALL_WALLETS)
  const affordForecast = useMemo(
    () => (affordWalletScope === ALL_WALLETS ? combined.kind === 'ok' ? combined.forecast : null : combineForecast(forecastInputs(walletReports.filter((r) => r.wallet.id === affordWalletScope), schedules.out, schedules.status), now, { horizon, useBudgets: forecastBudgets })),
    [affordWalletScope, combined, walletReports, schedules, now, horizon, forecastBudgets],
  )
  // My share of the Forecast for the checked scope: all the selected wallets, or the one wallet picked in Check against.
  const affordMine = useMemo(
    () => (affordWalletScope === ALL_WALLETS ? combined.kind === 'ok' ? combined.forecastMine : null : combineMyForecast(walletReports.filter((r) => r.wallet.id === affordWalletScope), schedules.mine, schedules.status, now, { horizon })),
    [affordWalletScope, combined, walletReports, schedules, now, horizon],
  )
  // One account: its balance, the Reserved earmarked on it, and the scheduled money to and from it (the same unhandled items as the Forecast).
  const affordAccount = useMemo((): AccountAffordInput | null => {
    if (affordAccountId === null) return null
    const r = affordReports.find((x) => x.forecast?.assets.some((a) => a.id === affordAccountId))
    const asset = r?.forecast?.assets.find((a) => a.id === affordAccountId)
    if (!r || !r.forecast || !asset) return null
    const id = r.wallet.id
    const months = forecastMonths(now, horizon)
    const baseline = reportFunds.baselines[id]
    const data = reportSchedules.recurring[id]
    const funds = baseline ? buildFunds(baseline, items, id, fundEntryItems).funds.filter((v) => v.fund.account_id === affordAccountId) : []
    const fundLines = baseline ? fundsForecast(funds, baseline.skips, months, todayLocal(now)) : null
    const schedule = data && r.forecast.links ? accountSchedule({ ...data, items: items.filter((i) => i.wallet_id === id), incomePlans: null }, affordAccountId, months) : null
    const loadingSchedule = !data && !reportSchedules.failedRecurring[id]
    return {
      accountName: asset.name,
      walletName: r.wallet.name,
      months,
      balance: asset.balance,
      earmarked: funds.reduce((t, v) => add(t, v.reserved), 0),
      flows: months.map((_, i) => ({
        income: schedule?.[i]?.income ?? 0,
        transfersIn: schedule?.[i]?.transfersIn ?? 0,
        spending: schedule?.[i]?.spending ?? 0,
        transfersOut: schedule?.[i]?.transfersOut ?? 0,
        payments: schedule?.[i]?.payments ?? 0,
        reserving: fundLines?.months[i]?.reserving ?? 0,
      })),
      historyOnly: schedule === null && !loadingSchedule,
      fundsMissing: !baseline && !!reportFunds.failed[id],
      loadingFunds: !baseline && !reportFunds.failed[id],
    }
  }, [affordAccountId, affordReports, reportFunds, reportSchedules, items, fundEntryItems, now, horizon])
  const affordCompute = useCallback(
    (input: AffordInput): AffordResult => {
      if (affordAccountId !== null) return affordAccount ? accountAffordability(affordAccount, input) : { kind: 'error' }
      if (view.share) return affordMine ? affordabilityMine(affordMine, input) : { kind: 'error' }
      return affordForecast ? affordability(affordForecast, input) : { kind: 'error' }
    },
    [affordAccountId, affordAccount, view.share, affordMine, affordForecast],
  )
  const affordContext = useMemo((): AffordContext | undefined => {
    if (!afford || !affordStarted) return undefined
    return { n: afford.n, source: afford.source, name: afford.name, amountMinor: afford.amountMinor, reservedMinor: afford.reservedMinor, scopeNote: affordStarted.scopeNote }
  }, [afford, affordStarted])
  // Names of a plan line's destination for the Forecast's planned list: the wallet's saved categories and its funds baseline.
  const forecastLabel = useCallback(
    (walletId: string, line: PlanLine): string => {
      const cats = loaded[walletId]?.data.categories ?? []
      const names: LineNames = {
        categories: new Map(cats.map((c) => [c.id, c.name])),
        archivedCategoryIds: new Set(cats.filter((c) => !!c.archivedAt).map((c) => c.id)),
        funds: new Map((reportFunds.baselines[walletId]?.funds ?? []).map((f) => [f.id, f.name])),
      }
      return destLabel(line, names)
    },
    [loaded, reportFunds],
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
    setEndMonth((m) => stepPeriod(period, m, by, now, customLength))
    setPickedDetail(null)
  }
  const changeView = (next: ReportView) => {
    setView(next)
    rememberView(userId, next)
  }
  const choosePeriod = (p: ReportPeriod) => {
    // Custom starts as the window on screen (at most 12 months, so always valid); the last custom range is kept for next time
    const range = p === 'custom' ? (view.range ?? { from: months[0] ?? endMonth, to: months[months.length - 1] ?? endMonth }) : view.range
    changeView({ ...view, period: p, range })
    if (p === 'custom' && range) setEndMonth(range.to)
    setPickedDetail(null)
  }
  const chooseRange = (range: CustomRange) => {
    changeView({ ...view, period: 'custom', range })
    setEndMonth(range.to)
    setPickedDetail(null)
  }
  const setShare = (share: boolean) => changeView({ ...view, share })
  const setWhoseShare = (whoseShare: boolean) => changeView({ ...view, whoseShare })
  const setHorizon = (forecastHorizon: ForecastHorizon) => changeView({ ...view, forecastHorizon })
  const setForecastBudgets = (forecastBudgets: boolean) => changeView({ ...view, forecastBudgets })

  const { active, archived } = splitByArchive(wallets)
  const missing = selected.filter((w) => !loaded[w.id])
  const failedNames = missing.filter((w) => failed[w.id]).map((w) => w.name)
  const loadingNames = missing.filter((w) => !failed[w.id]).map((w) => w.name)
  const stale = selected.some((w) => loaded[w.id]?.stale)
  const checking = selected.some((w) => loaded[w.id]?.checking)
  const noCarryNames = selected.filter((w) => loaded[w.id] && lacksRollover(loaded[w.id]!.data.budgets)).map((w) => w.name) // saved before rollover: carry unknown, never shown as zero
  const noMemberNames = combined.kind === 'ok' ? combined.members.omitted : [] // saved before the member reports: named and left out of them, never counted as Former member
  const noSplitNames = view.whoseShare && combined.kind === 'ok' ? combined.members.shareOmitted : [] // saved before Whose share (or before split incomes): named and left out of that view in both member reports, never counted as unsplit
  const noMineNames = view.share && combined.kind === 'ok' ? combined.mine.omitted : [] // no payers or no usable splits: named and left out of My share in Income vs spending and the category reports, never counted as unsplit or as yours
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

      <PeriodSelector period={period} endMonth={endMonth} now={now} length={customLength} onPeriod={choosePeriod} onStep={step} onRange={chooseRange} />
      <Field label="Detail month">
        <select value={detail} onChange={(e) => setPickedDetail(e.target.value)}>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
      </Field>

      {changed && online && (
        <div role="status" className="note info report-banner">
          <span>New changes from your wallets — Refresh</span>
          <Button variant="secondary" onClick={refresh}>Refresh</Button>
        </div>
      )}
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

      {noSplitNames.length > 0 && <p role="status" className="note">Whose share leaves out {noSplitNames.join(', ')}: its saved data has no usable splits, so its income and expenses aren&apos;t counted as unsplit. Connect to the internet to refresh it. Who paid isn&apos;t affected.</p>}

      {noMineNames.length > 0 && <p role="status" className="note">My share in Income vs spending and the category reports leaves out {noMineNames.join(', ')}: its saved data has no payers or no usable splits, so its income and expenses aren&apos;t counted as yours or as unsplit. Connect to the internet to refresh it. Whole wallets isn&apos;t affected.</p>}

      {selected.length === 0 ? (
        <State kind="empty">Choose at least one wallet above to see reports.</State>
      ) : combined.kind === 'mixed-currency' ? (
        <State kind="empty">The selected wallets use different currencies ({combined.currencies.join(', ')}), so their figures can&apos;t be added together. Choose wallets that share one currency.</State>
      ) : combined.kind === 'none' ? (
        failedNames.length === 0 && <State kind="loading">Loading your reports…</State>
      ) : (
        <>
          <TransactionsDownload months={months} wallets={selected} loaded={loaded} items={items} userId={userId} />
          <ReportBody r={combined} afford={affordForecast ? <AffordabilitySection key={affordN} months={affordForecast.months.map((m) => m.month)} compute={affordCompute} wallets={affordWallets} scope={affordScope} onScope={(scope) => setAffordPick({ n: affordN, scope })} buffer={view.affordBuffer} onBuffer={(affordBuffer: AffordBuffer) => changeView({ ...view, affordBuffer })} showCards={affordAccountId === null && affordForecast.cardsToPay > 0} shareOn={view.share} context={affordContext} /> : null} forecastLabels={forecastLabel} horizon={view.forecastHorizon} onHorizon={setHorizon} forecastBudgets={view.forecastBudgets} onForecastBudgets={setForecastBudgets} detail={detail} detailIndex={detailIndex} onDetail={setPickedDetail} share={view.share} onShare={setShare} whoseShare={view.whoseShare} onWhoseShare={setWhoseShare} reserved={<ReservedFundsSection r={combined} wallets={selected} loaded={loaded} funds={reportFunds} items={items} now={now} detail={detail} detailIndex={detailIndex} onDetail={setPickedDetail} ui={{ Chart, Table, CsvButton }} />} />
          <IncomePlansReport userId={userId} wallets={selected} loaded={loaded} months={months} detail={detail} detailIndex={detailIndex} onDetail={setPickedDetail} refreshTick={refreshTick} />
          <EventsReportSection wallets={selected} months={months} events={reportEvents} items={items} choices={eventChoiceItems} now={now} ui={{ Table, CsvButton }} />
        </>
      )}
    </>
  )
}

/** One Download CSV button: the file is built on this device from the figures on screen and saved by the browser. */
function CsvButton({ file, months, label = 'Download CSV' }: { file: CsvFile; months: readonly string[]; label?: string }) {
  return (
    <Button variant="secondary" aria-label={`${label}: ${file.slug.replace(/-/g, ' ')}`} onClick={() => downloadCsv(csvFilename(file.slug, months[0] ?? '', months[months.length - 1] ?? ''), fileText(file))}>{label}</Button>
  )
}

/** The transactions of the selected wallets in the period (spec 13.1 item 10). Wallets whose saved data lacks notes (or accounts, payers, members) are named and left out. */
function TransactionsDownload({ months, wallets, loaded, items, userId }: { months: string[]; wallets: Wallet[]; loaded: Record<string, Loaded>; items: Parameters<typeof projectReportRows>[1]; userId: string }) {
  const file = useMemo(
    () =>
      transactionsFile(
        wallets.flatMap((w) => {
          const l = loaded[w.id]
          return l ? [{ name: w.name, currency: w.currency, rows: projectReportRows(l.data, items, w.id), accounts: l.data.accounts, categories: l.data.categories, members: l.data.members }] : []
        }),
        months,
        userId,
      ),
    [wallets, loaded, items, months, userId],
  )
  return (
    <div className="report-downloads">
      <Button variant="secondary" disabled={file.rows.length === 0} onClick={() => downloadCsv(csvFilename(file.slug, months[0] ?? '', months[months.length - 1] ?? ''), fileText(file))}>Download transactions</Button>
      {file.rows.length === 0 && file.omitted.length === 0 && <p className="report-hint">No transactions in this period to download.</p>}
      {file.omitted.length > 0 && <p role="status" className="note">Download transactions leaves out {file.omitted.join(', ')}: its saved data predates notes in these files, so its rows aren&apos;t written without them. Connect to the internet to refresh it.</p>}
    </div>
  )
}

function ReportBody({ r, afford, forecastLabels, horizon, onHorizon, forecastBudgets, onForecastBudgets, detail, detailIndex, onDetail, share, onShare, whoseShare, onWhoseShare, reserved }: { r: CombinedReport; afford: ReactNode; forecastLabels: (walletId: string, line: PlanLine) => string; horizon: ForecastHorizon; onHorizon: (h: ForecastHorizon) => void; forecastBudgets: boolean; onForecastBudgets: (v: boolean) => void; detail: string; detailIndex: number; onDetail: (m: string) => void; share: boolean; onShare: (v: boolean) => void; whoseShare: boolean; onWhoseShare: (v: boolean) => void; reserved: ReactNode }) {
  const months = useMemo(() => r.months.map((m) => m.month), [r.months])
  const shareView = useMemo(() => (share ? shareReport(r.netWorth, detailIndex) : null), [share, r.netWorth, detailIndex])
  const files = useMemo(() => reportFiles(r, shareView, whoseShare), [r, shareView, whoseShare])
  const flowMonths = share ? r.mine.months : r.months // My share swaps the figures of Income vs spending and the two category reports; the toggle is one setting with Net Worth's
  const flowRows = useMemo(() => flowMonths.map((m) => ({ month: m.month, name: shortMonth(m.month), income: m.income, spent: m.spent })), [flowMonths])
  const shareToggle = (label: string) => <Segmented label={label} value={share ? 'share' : 'whole'} options={[['whole', 'Whole wallets'], ['share', 'My share']] as const} onChange={(v) => onShare(v === 'share')} />
  const budgetRows = useMemo(() => r.months.map((m, i) => ({ month: m.month, name: shortMonth(m.month), budgeted: m.totalBudgeted, budgetedSpent: m.budgetedSpent, ...(share ? { myPart: r.mine.budgeted[i] ?? 0 } : {}) })), [r.months, r.mine.budgeted, share])
  const budgetBars = [{ dataKey: 'budgeted', label: 'Total budgeted', color: COLOR.budgeted }, { dataKey: 'budgetedSpent', label: 'Budgeted spent', color: COLOR.spent }, ...(share ? [{ dataKey: 'myPart', label: 'My part', color: COLOR.netWorth }] : [])]
  const detailBudgets = r.budgets[detailIndex] ?? []
  const row = (m: string) => (m === detail ? 'is-detail' : undefined)

  return (
    <>
      {r.hasTransactions ? (
        <>
          <div className="card">
            <Section title="Income vs spending" actions={<CsvButton file={files.incomeVsSpending} months={months} />}>
              {shareToggle('Income vs spending view')}
              <Chart rows={flowRows} bars={[{ dataKey: 'income', label: share ? 'My income' : 'Income', color: COLOR.income }, { dataKey: 'spent', label: share ? 'My spending' : 'Spent', color: COLOR.spent }]} selectedMonth={detail} onSelectMonth={onDetail} />
              <Table label="Income vs spending by month" head={share ? ['Month', 'My income', 'My spending', 'Net'] : ['Month', 'Income', 'Spent', 'Net']}>
                {flowMonths.map((m) => (
                  <tr key={m.month} className={row(m.month)}>
                    <th scope="row">{monthLabel(m.month)}</th>
                    <td><Money minor={m.income} /></td>
                    <td><Money minor={m.spent} /></td>
                    <td className={m.net < 0 ? 'neg' : undefined}><Money minor={m.net} /></td>
                  </tr>
                ))}
              </Table>
              {share && <p className="muted report-hint">My share: {MY_SHARE_RULE} Net is My income minus My spending.</p>}
              <LastYear r={r} detail={detail} detailIndex={detailIndex} mine={share} />
            </Section>
          </div>
          <CategorySection title="Spending by category" file={files.spendingByCategory} empty="No spending in this period." series={share ? r.mine.expense : r.expense} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} toolbar={shareToggle('Spending by category view')} hint={share ? `My share: ${MY_SHARE_RULE} A subcategory counts toward its parent. Chart shows the five largest categories; the table lists all of them.` : undefined} />
          <CategorySection title="Income by category" file={files.incomeByCategory} empty="No income in this period." series={share ? r.mine.income : r.income} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} toolbar={shareToggle('Income by category view')} hint={share ? `My share: ${MY_SHARE_RULE} Chart shows the five largest categories; the table lists all of them.` : undefined} />
          <CategorySection title="Spending by member" file={files.spendingByMember} first="Member" empty="No spending in this period." series={whoseShare ? r.members.expenseByShare : r.members.expense} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} hint={whoseShare ? 'Whose share: each split expense counts by the stored share of each person; an unsplit one counts for its payer. Settlements are not included. Chart shows the five largest; the table lists everyone.' : 'Who Paid. Chart shows the five largest; the table lists everyone.'} toolbar={<Segmented label="Spending by member view" value={whoseShare ? 'share' : 'paid'} options={[['paid', 'Who paid'], ['share', 'Whose share']] as const} onChange={(v) => onWhoseShare(v === 'share')} />} />
          <CategorySection title="Income by member" file={files.incomeByMember} first="Member" empty="No income in this period." series={whoseShare ? r.members.incomeByShare : r.members.income} months={months} detail={detail} detailIndex={detailIndex} onDetail={onDetail} hint={whoseShare ? 'Whose share: each split income counts by the stored share of each person; an unsplit one counts for who received it. Settlements are not included. Chart shows the five largest; the table lists everyone.' : 'Received by. Chart shows the five largest; the table lists everyone.'} toolbar={<Segmented label="Income by member view" value={whoseShare ? 'share' : 'received'} options={[['received', 'Who received'], ['share', 'Whose share']] as const} onChange={(v) => onWhoseShare(v === 'share')} />} />
        </>
      ) : (
        <State kind="empty">No income or spending in this period. Try an earlier period.</State>
      )}

      <NetWorthSection r={r} detail={detail} detailIndex={detailIndex} onDetail={onDetail} share={shareView} onShare={onShare} file={files.netWorth} months={months} />
      {afford}
      <ForecastSection r={r} labelOf={forecastLabels} horizon={horizon} onHorizon={onHorizon} useBudgets={forecastBudgets} onUseBudgets={onForecastBudgets} share={share} ui={{ Table, CsvButton }} />
      <AccountAnalysisSection r={r} detail={detail} detailIndex={detailIndex} onDetail={onDetail} file={files.accountAnalysis} months={months} />
      {reserved}

      <div className="card">
        <Section title="Budget performance" actions={<CsvButton file={files.budgetPerformance} months={months} />}>
          {r.hasBudgets && shareToggle('Budget performance view')}
          {r.hasBudgets ? (
            <>
              <Chart rows={budgetRows} bars={budgetBars} selectedMonth={detail} onSelectMonth={onDetail} />
              <Table label="Budget performance by month" head={share ? ['Month', 'Budgeted', 'Budgeted spent', 'My part', 'Remaining', 'Exceeded'] : ['Month', 'Budgeted', 'Budgeted spent', 'Remaining', 'Exceeded']}>
                {r.months.map((m, i) => (
                  <tr key={m.month} className={row(m.month)}>
                    <th scope="row">{monthLabel(m.month)}</th>
                    {m.budgetCount === 0 ? (
                      <td colSpan={share ? 5 : 4} className="muted">No budgets</td>
                    ) : (
                      <>
                        <td><Money minor={m.totalBudgeted} /></td>
                        <td><Money minor={m.budgetedSpent} /></td>
                        {share && <td><Money minor={r.mine.budgeted[i] ?? 0} /></td>}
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
                      <BudgetProgress name={r.multiWallet ? `${b.name} · ${b.walletName}` : b.name} line={b.line}>
                        {share && <span className="bp-remaining">My part {b.mine === null ? '—' : <Money minor={b.mine} />}</span>}
                      </BudgetProgress>
                    </li>
                  ))}
                </ul>
              )}
              {share && <p className="muted report-hint">My share: {MY_PART_RULE}</p>}
              {share && r.mine.omitted.length > 0 && <p role="status" className="note">My part leaves out {r.mine.omitted.join(', ')}: its saved data has no payers or no usable splits, so its spending isn&apos;t counted as yours. Connect to the internet to refresh it.</p>}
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
function NetWorthSection({ r, detail, detailIndex, onDetail, share, onShare, file, months }: { r: CombinedReport; detail: string; detailIndex: number; onDetail: (m: string) => void; share: ShareReport | null; onShare: (v: boolean) => void; file: CsvFile; months: readonly string[] }) {
  const nw = r.netWorth
  const figures = share ? share.months : nw.months // My share swaps the monthly figures; everything else on the report is unchanged
  const rows = useMemo(() => figures.map((m) => ({ month: m.month, name: shortMonth(m.month), balance: m.totalBalance, owed: m.owed, netWorth: m.netWorth })), [figures])
  const bars = useMemo(() => (nw.hasCredit
    ? [{ dataKey: 'balance', label: 'Total Balance', color: COLOR.balance }, { dataKey: 'owed', label: 'Owed', color: COLOR.owed }, { dataKey: 'netWorth', label: 'Net Worth', color: COLOR.netWorth }]
    : [{ dataKey: 'netWorth', label: 'Net Worth', color: COLOR.netWorth }]), [nw.hasCredit])
  return (
    <div className="card">
      <Section title="Net Worth" actions={nw.hasAccounts ? <CsvButton file={file} months={months} /> : undefined}>
        {nw.hasAccounts && (
          <Segmented label="Net Worth view" value={share ? 'share' : 'whole'} options={[['whole', 'Whole wallets'], ['share', 'My share']] as const} onChange={(v) => onShare(v === 'share')} />
        )}
        {!nw.hasAccounts ? (
          <p className="muted">{nw.omitted.length > 0 && nw.wallets.length === 0 ? 'No Net Worth to show until the saved data can be refreshed.' : 'No accounts in the selected wallets.'}</p>
        ) : (
          <>
            <Chart rows={rows} bars={bars} selectedMonth={detail} onSelectMonth={onDetail} />
            <Table label="Net Worth by month-end" head={nw.hasCredit ? ['Month end', 'Total Balance', 'Owed', 'Net Worth'] : ['Month end', 'Total Balance', 'Net Worth']}>
              {figures.map((m) => (
                <tr key={m.month} className={m.month === detail ? 'is-detail' : undefined}>
                  <th scope="row">{monthLabel(m.month)}</th>
                  <td className={m.totalBalance < 0 ? 'neg' : undefined}><Money minor={m.totalBalance} /></td>
                  {nw.hasCredit && <td>{m.owed < 0 ? <CreditAmount balance={-m.owed} /> : <Money minor={m.owed} />}</td>}
                  <td className={m.netWorth < 0 ? 'neg' : undefined}><Money minor={m.netWorth} /></td>
                </tr>
              ))}
            </Table>
            {share && <ShareDetail share={share} detail={detail} />}
            {!share && <h3>Accounts at the end of {monthLabel(detail)}</h3>}
            {!share && nw.wallets.map((w) => {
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
            <p className="muted report-hint">An account counts with its opening balance in every month, including months before it was created, because the opening balance has no date. {share ? 'My share divides each wallet equally among its current members.' : 'Shared wallets count in full, not as your share.'}</p>
          </>
        )}
      </Section>
    </div>
  )
}

/** My share, detail month: each wallet's whole figure, its member count and the user's share, then the notes the spec requires. */
function ShareDetail({ share, detail }: { share: ShareReport; detail: string }) {
  return (
    <>
      <h3>My share at the end of {monthLabel(detail)}</h3>
      {share.wallets.length > 0 && (
        <Table label={`My share by wallet at the end of ${monthLabel(detail)}`} head={['Wallet', 'Members', 'Whole Net Worth', 'Split balance', 'My share']}>
          {share.wallets.map((w) => (
            <tr key={w.walletId}>
              <th scope="row">{w.walletName}</th>
              <td>{w.memberCount}</td>
              <td className={w.whole.netWorth < 0 ? 'neg' : undefined}><Money minor={w.whole.netWorth} /></td>
              <td className={w.splitBalance < 0 ? 'neg' : undefined}><Money minor={w.splitBalance} /></td>
              <td className={w.share.netWorth < 0 ? 'neg' : undefined}><Money minor={w.share.netWorth} /></td>
            </tr>
          ))}
        </Table>
      )}
      <p role="status" className="muted report-hint">{SHARE_TODAYS_MEMBERS}</p>
      <p role="status" className="muted report-hint">{SPLIT_BALANCE_NOTE}</p>
      {share.leftovers.map((l) => <p key={`${l.walletName}:${l.figure}`} role="status" className="note">{leftoverNote(l, detail)}</p>)}
      {share.omitted.length > 0 && <p role="status" className="note">My share leaves out {share.omitted.join(', ')}: its saved data has no member list. Connect to the internet to refresh it.</p>}
      {share.splitOmitted.length > 0 && <p role="status" className="note">My share of Net Worth leaves out {share.splitOmitted.join(', ')}: its saved data has no split balances, so its equal share isn&apos;t shown without them. Connect to the internet to refresh it. Whole wallets isn&apos;t affected.</p>}
    </>
  )
}

function CategorySection({ title, file, empty, series, months, detail, detailIndex, onDetail, first = 'Category', hint = 'Chart shows the five largest categories; the table lists all of them.', toolbar }: { title: string; file: CsvFile; empty: string; series: Series[]; months: string[]; detail: string; detailIndex: number; onDetail: (m: string) => void; first?: string; hint?: string; toolbar?: ReactNode }) {
  const chart = useMemo(() => chartSeries(series, months), [series, months])
  const list = useMemo(() => breakdown(series, detailIndex), [series, detailIndex])
  return (
    <div className="card">
      <Section title={title} actions={<CsvButton file={file} months={months} />}>
        {toolbar}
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
function LastYear({ r, detail, detailIndex, mine }: { r: CombinedReport; detail: string; detailIndex: number; mine: boolean }) {
  const now = (mine ? r.mine.months : r.months)[detailIndex]
  const last = (mine ? r.mine.lastYear : r.lastYear)[detailIndex]
  const diff = now ? compareLastYear(now, last) : null
  return (
    <>
      <h3>{monthLabel(detail)} vs {last ? monthLabel(last.month) : 'a year earlier'}</h3>
      {!now || !last || diff === null ? (
        <p className="muted">No data for {last ? monthLabel(last.month) : 'the same month last year'}.</p>
      ) : (
        <Table label={`${monthLabel(detail)} compared with ${monthLabel(last.month)}`} head={['', monthLabel(detail), monthLabel(last.month), 'Difference']}>
          {([[mine ? 'My income' : 'Monthly Income', now.income, last.income, diff.income], [mine ? 'My spending' : 'Total Spent', now.spent, last.spent, diff.spent], ['Net', now.net, last.net, diff.net]] as const).map(([name, a, b, d]) => (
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
function AccountAnalysisSection({ r, detail, detailIndex, onDetail, file, months }: { r: CombinedReport; detail: string; detailIndex: number; onDetail: (m: string) => void; file: CsvFile; months: readonly string[] }) {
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
      <Section title="Account analysis" actions={r.accounts.length > 0 ? <CsvButton file={file} months={months} /> : undefined}>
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
