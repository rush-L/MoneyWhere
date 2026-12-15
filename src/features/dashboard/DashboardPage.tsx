import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { BudgetsPage } from '../budgets/BudgetsPage'
import { currentMonth, monthLabel } from '../budgets/budget'
import { ActiveEventCard } from '../events/ActiveEventCard'
import { EventPage } from '../events/EventPage'
import { readThrough, walletsKey, type ReadResult } from '../offline/db/cache'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { loadDashboard, projectDashboard } from '../offline/localFinance'
import { staleNote } from '../offline/syncLabels'
import { WishlistCard } from '../wishlist/WishlistCard'
import { UpcomingDueCard } from '../recurring/UpcomingDueCard'
import type { DuePrefill } from '../recurring/UpcomingDueCard'
import type { SplitBaseline } from '../split/split'
import type { QuickPrefill } from '../wishlist/wishlist'
import { createWalletService } from '../wallets/walletService'
import { activeWallets, type Wallet } from '../wallets/wallet'
import { ALL_ARCHIVED_MESSAGE, attentionAlerts, pickWallet, type DashboardInputs } from './dashboard'
import { createDashboardServiceFor } from './dashboardService'
import { owedDisplay } from '../../domain/finance'
import { BalancesCard } from '../split/BalancesCard'
import { BalancesView } from '../split/BalancesView'
import { balancesCard } from '../split/split'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { BudgetProgress } from '../../ui/BudgetProgress'
import { Swatch } from '../categories/Swatch'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { SummaryCard } from '../../ui/SummaryCard'
import { State } from '../../ui/State'

const KEY = 'moneywhere.dashboardWallet'
const saved = () => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}
const remember = (id: string) => {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    /* per-viewer convenience only */
  }
}

const NOT_OFFLINE = "Your summary isn't saved on this device yet. Connect to the internet to load it."
const LOAD_FAILED = "We couldn't load your financial summary. Please try again."

export function DashboardPage({ userId, initialWalletId = null, initialReserved = false, initialBalances = false, initialEventId = null, onQuickAdd, onWishlist, onWishlistPrefill, onAfford }: { userId: string; /** Open on this wallet (a tapped notification, spec 16); it also becomes the remembered wallet. */ initialWalletId?: string | null; /** ...straight to its Reserved view (a tapped reserved-fund notification, spec 16). */ initialReserved?: boolean; /** ...or straight to the Balances view (a tapped split notification, spec 16). */ initialBalances?: boolean; /** ...or straight to an event's page (a tapped event notification, spec 16). */ initialEventId?: string | null; onQuickAdd: (wallet: Wallet, confirm?: DuePrefill | QuickPrefill) => void; /** Open the Wishlist tab (the Wishlist card's View wishlist). */ onWishlist: () => void; /** The Wishlist card's Add funds / Mark bought (spec 9.4): the form, then back to the Dashboard. */ onWishlistPrefill: (wallet: Wallet, prefill: QuickPrefill) => void; /** The small Can I afford this? button (spec 13, report 20): opens the check in Reports for this wallet. */ onAfford: (walletId: string) => void }) {
  const walletService = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const { cache, online } = useOffline()
  const [wallets, setWallets] = useState<Wallet[] | null>(null)
  const [walletId, setWalletId] = useState<string | null>(() => initialWalletId ?? saved())
  const [error, setError] = useState(false)
  const [budgetsOpen, setBudgetsOpen] = useState(false)
  const [eventOpen, setEventOpen] = useState<string | null>(initialEventId && initialWalletId ? initialEventId : null)
  const [reservedOpen, setReservedOpen] = useState(initialReserved && !!initialWalletId)
  const [balancesOpen, setBalancesOpen] = useState<{ initial?: SplitBaseline; confirmed: readonly string[] } | null>(null)
  const [autoBalances, setAutoBalances] = useState(initialBalances && !!initialWalletId) // opens the Balances view once, from the saved or loaded snapshot; going back must not reopen it

  const load = useCallback(
    () => {
      if (!walletService) return
      const apply = (r: ReadResult<Wallet[]>) => { setWallets(r.data); setError(false) }
      return readThrough(cache, walletsKey(userId), () => walletService.list(userId), apply).then(apply, () => setError(true)) // snapshot first, server list replaces it
    },
    [walletService, userId, cache],
  )
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (initialWalletId) remember(initialWalletId)
  }, [initialWalletId])

  if (error) return <State kind="error" action={<Button onClick={load}>Retry</Button>}>{online ? LOAD_FAILED : NOT_OFFLINE}</State>
  if (!wallets) return <State kind="loading">Loading…</State>
  const wallet = pickWallet(wallets, walletId)
  if (!wallet && wallets.length > 0) return <><PageHeader title="Dashboard" /><State kind="empty">{ALL_ARCHIVED_MESSAGE}</State></>
  if (!wallet) return <><PageHeader title="Dashboard" /><State kind="empty">No wallets yet.<br />Create a wallet to get started.</State></>
  // Remounting DashboardView on return reloads it, so edits made in Budgets show up.
  if (eventOpen) return <EventPage wallet={wallet} userId={userId} eventId={eventOpen} onBack={() => setEventOpen(null)} backLabel="Dashboard" />
  if (balancesOpen) return <BalancesView wallet={wallet} userId={userId} initial={balancesOpen.initial} confirmed={balancesOpen.confirmed} onBack={() => setBalancesOpen(null)} wallets={wallets} />
  if (budgetsOpen) return <BudgetsPage wallet={wallet} userId={userId} onBack={() => setBudgetsOpen(false)} />
  if (reservedOpen) return <BudgetsPage wallet={wallet} userId={userId} onBack={() => setReservedOpen(false)} initialView="reserved" onSpend={(p) => onQuickAdd(wallet, p)} />

  return (
    <>
      <PageHeader title="Dashboard" actions={<Button className="add-desktop" onClick={() => onQuickAdd(wallet)}>+ Add transaction</Button>} />
      <button type="button" className="fab fab-label" onClick={() => onQuickAdd(wallet)}>+ Add transaction</button>
      {activeWallets(wallets).length > 1 && (
        <Field label="Wallet">
          <select value={wallet.id} onChange={(e) => { setWalletId(e.target.value); remember(e.target.value) }}>
            {activeWallets(wallets).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
      )}
      <DashboardView key={wallet.id} wallet={wallet} userId={userId} onBudgets={() => setBudgetsOpen(true)} onReserved={() => setReservedOpen(true)} onBalances={(initial, confirmed) => setBalancesOpen({ initial, confirmed })} autoBalances={autoBalances} onAutoBalances={() => setAutoBalances(false)} onEvent={setEventOpen} onConfirm={(p) => onQuickAdd(wallet, p)} onWishlist={onWishlist} onWishlistPrefill={(p) => onWishlistPrefill(wallet, p)} onAfford={() => onAfford(wallet.id)} />
      <div className="fab-clear" aria-hidden="true" />
    </>
  )
}

function DashboardView({ wallet, userId, onBudgets, onReserved, onBalances, autoBalances, onAutoBalances, onEvent, onConfirm, onWishlist, onWishlistPrefill, onAfford }: { wallet: Wallet; userId: string; onBudgets: () => void; onReserved: () => void; onBalances: (initial: SplitBaseline | undefined, confirmed: readonly string[]) => void; autoBalances: boolean; onAutoBalances: () => void; onEvent: (id: string) => void; onConfirm: (p: DuePrefill) => void; onWishlist: () => void; onWishlistPrefill: (p: QuickPrefill) => void; onAfford: () => void }) {
  const service = useMemo(() => (supabase ? createDashboardServiceFor(supabase) : null), [])
  const month = useMemo(() => currentMonth(), [])
  const { items, budgetItems, fundEntryItems = NO_ENTRY_ITEMS, syncedTick, cache, online } = useOffline()
  useWatchWallet(wallet.id)
  const seq = useRef(0) // newest load wins: an older fetch resolving late must not overwrite fresher data
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const [snap, setSnap] = useState<DashboardInputs | null>(null)
  const [stale, setStale] = useState(false) // showing the last saved snapshot because the server is unreachable
  const [checking, setChecking] = useState(false) // ...and a background refresh is under way
  const tick0 = useRef(syncedTick) // the first load may show the snapshot while revalidating; reloads after a sync may not
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    (initial = false) => {
      const n = ++seq.current
      const apply = (r: ReadResult<DashboardInputs>) => { if (n === seq.current) { setSnap(r.data); setStale(r.stale); setChecking(!!r.revalidating); setError(null) } }
      return service && loadDashboard(cache, service, userId, wallet.id, month, itemsRef.current, initial ? apply : undefined).then(apply, (e: Error) => { if (n === seq.current) setError(e.message) })
    },
    [service, cache, userId, wallet.id, month],
  )
  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick]) // syncedTick: a queued transaction just synced, so the server is the baseline now
  // Server baseline + pending outbox items; recomputed live, no refetch when the queue changes.
  const data = useMemo(() => (snap ? projectDashboard(snap, items, wallet.id, undefined, budgetItems, fundEntryItems) : null), [snap, items, budgetItems, fundEntryItems, wallet.id])
  useEffect(() => {
    if (!autoBalances || !snap) return
    onAutoBalances()
    onBalances(snap.splits, snap.confirmed) // a tapped split notification (spec 16): the same view the Balances card opens
  }, [autoBalances, snap, onAutoBalances, onBalances])
  const retry = () => { setSnap(null); setError(null); void load() }

  if (error) return <State kind="error" action={<Button onClick={retry}>Retry</Button>}>{online ? error : NOT_OFFLINE}</State>
  if (!data) return <State kind="loading">Loading your summary…</State>

  const over = data.totalRemaining < 0
  const owed = owedDisplay(data.owed)
  const alerts = attentionAlerts(data, items, wallet.id)
  const affordButton = data.accountCount === 0 ? null : <Button variant="ghost" onClick={onAfford}>Can I afford this?</Button>
  const balances = balancesCard(wallet.mode, snap?.splits, (snap?.confirmed ?? []).map((id) => ({ id })), items, wallet.id, userId)
  return (
    <>
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {data.budgetCount > 0 && !data.carryAvailable && <p role="status" className="note">Carry-over isn&apos;t available: the earlier months haven&apos;t been loaded on this device yet. Budget limits show amounts only. Connect to the internet to load them.</p>}
      <p className="period">{monthLabel(month)}</p>
      <div className="summary-grid">
        <SummaryCard label="Budget Remaining" tone={over ? 'over' : undefined} note={<>of <Money minor={data.totalBudgeted} /> budgeted{over && <> · <Badge tone="over">Over budget</Badge></>}</>}>
          <Money minor={data.totalRemaining} />
        </SummaryCard>
        <SummaryCard label="Monthly Income" note="This month, transfers excluded"><Money minor={data.monthlyIncome} /></SummaryCard>
        <SummaryCard label="Total Spent" note={<>Budgeted Spent: <Money minor={data.budgetedSpent} /></>}><Money minor={data.totalSpent} /></SummaryCard>
        <SummaryCard label="Total Balance" note={data.accountCount === 0 ? 'No accounts yet. Add an account to start tracking your money.' : <>{data.hasCredit ? 'Cash, e-wallet and bank accounts' : `${data.accountCount} account${data.accountCount === 1 ? '' : 's'}`}{!data.reserved && affordButton && <> {affordButton}</>}</>}>
          {data.accountCount === 0 ? '—' : <Money minor={data.totalBalance} />}
        </SummaryCard>
        {data.reserved && (
          <>
            <SummaryCard label="Reserved" note={<>Set aside in funds, still in your accounts <Button variant="ghost" onClick={onReserved}>View reserved</Button></>}><Money minor={data.reserved.reserved} /></SummaryCard>
            <SummaryCard label="Available to spend" tone={data.reserved.available < 0 ? 'over' : undefined} note={<>Total Balance minus Reserved{affordButton && <> {affordButton}</>}</>}><Money minor={data.reserved.available} /></SummaryCard>
          </>
        )}
        <BalancesCard card={balances} onOpen={() => onBalances(snap?.splits, snap?.confirmed ?? [])} />
        {data.hasCredit && (
          <>
            <SummaryCard label="Owed" note="Credit cards and loans">
              {owed.state === 'in_credit' ? <>In credit <Money minor={owed.amount} /></> : <Money minor={owed.amount} />}
            </SummaryCard>
            <SummaryCard label="Net Worth" tone={data.netWorth < 0 ? 'over' : undefined} note="Total Balance minus Owed"><Money minor={data.netWorth} /></SummaryCard>
          </>
        )}
      </div>
      <ActiveEventCard wallet={wallet} userId={userId} onOpen={onEvent} />
      <UpcomingDueCard wallet={wallet} userId={userId} onConfirm={onConfirm} dashboard={snap} onReload={() => void load()} />
      <div className={`dash-cols${alerts.length ? '' : ' solo'}`}>
        {data.budgetCount > 0 && (
          <div className="card">
            <Section title="Budget progress" actions={<Button variant="secondary" onClick={onBudgets}>View budgets</Button>}>
              <ul className="attention">
                {data.attention.map((l) => (
                  <li key={l.categoryId}>
                    <BudgetProgress name={l.name} line={l} swatch={<Swatch color={l.color} />} />
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        )}
        {alerts.length > 0 && (
          <div className="card">
            <Section title="Needs attention">
              <ul className="attention">
                {alerts.map((a) => (
                  <li key={a.kind}>
                    {a.kind === 'sync-issue' && <span role="alert" className="error">⚠ {a.count} change{a.count === 1 ? '' : 's'} did not sync. Open Wallets → Transactions for details.</span>}
                    {a.kind === 'pending' && <span>↻ {a.count} transaction change{a.count === 1 ? '' : 's'} waiting to sync. Not saved to the server yet.</span>}
                    {a.kind === 'overspent' && a.lines.map((l) => (
                      <span key={l.categoryId} role="alert" className="error">⚠ {l.name}: {l.remaining === 0 && l.percentUsed !== null ? 'budget fully used' : <>over budget by <Money minor={-l.remaining} /></>}</span>
                    ))}
                    {a.kind === 'credit' && a.items.map((c) => (
                      <span key={`${c.kind}:${c.accountId}`} role={c.kind === 'over-limit' ? 'alert' : undefined} className={c.kind === 'over-limit' ? 'error' : undefined}>
                        {c.kind === 'over-limit'
                          ? <>⚠ {c.name}: {c.overBy === 0 ? 'credit limit fully used' : <>over its credit limit by <Money minor={c.overBy} /></>}</>
                          : <>↻ {c.name}: <Money minor={c.owed} /> owed. {c.label}.</>}
                      </span>
                    ))}
                    {a.kind === 'over-reserved' && a.items.map((o) => (
                      <span key={o.accountId} role="alert" className="error">⚠ {o.name} is over-reserved by <Money minor={o.overBy} /></span>
                    ))}
                    {a.kind === 'no-budgets' && <><span>No budgets set for this month.</span><Button variant="secondary" onClick={onBudgets}>Go to Budgets</Button></>}
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        )}
      </div>
      <WishlistCard wallet={wallet} userId={userId} onOpen={onWishlist} onPrefill={onWishlistPrefill} />
    </>
  )
}
