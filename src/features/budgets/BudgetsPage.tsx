import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { carryInByCategory, computeRollover, formatMinor, spendingByBudgetCategory, spentLookup, summarizeBudgets, type BudgetLine } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { budgetableCategories, colorOf, type Category } from '../categories/category'
import { Swatch } from '../categories/Swatch'
import { readThrough, type ReadResult } from '../offline/db/cache'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { budgetsKey } from '../offline/localFinance'
import { localSpend } from '../offline/outbox/projection'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { createCategoryService } from '../categories/categoryService'
import type { Wallet } from '../wallets/wallet'
import { budgetRows, currentMonth, defaultRollover, monthLabel, notCarriedNote, parseBudget, parseBudgetAmount, shiftMonth, toRolloverBudget, type Budget } from './budget'
import { createBudgetService, type SpendRow } from './budgetService'
import { budgetsOfMonth, loadCarry, type CarryData } from './carry'
import { RolloverCheck } from './RolloverCheck'
import { CompareEventsPage, type CompareStart } from '../events/CompareEventsPage'
import { EventPage } from '../events/EventPage'
import { EventsView } from '../events/EventsView'
import { FundPage } from '../reserved/FundPage'
import { PlansView } from '../incomePlans/PlansView'
import { ReservedView } from '../reserved/ReservedView'
import type { QuickPrefill } from '../wishlist/wishlist'
import { Badge } from '../../ui/Badge'
import { BudgetProgress } from '../../ui/BudgetProgress'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Segmented } from '../../ui/Segmented'
import { State } from '../../ui/State'
import { SummaryCard } from '../../ui/SummaryCard'

/** `carry` (rollover data, spec 12.1) is optional only so snapshots saved before the feature still load; without it the carry is unavailable. */
type BudgetSnapshot = { cats: Category[]; budgets: Budget[]; spend: SpendRow[]; carry?: CarryData }

/**
 * The Budgets tab has four views: Monthly (spec 12), Events (spec 12.2), Reserved (spec 12.3) and Plans (spec 12.4). `onBack` is only passed when the Dashboard opens this
 * page outside the wallet shell; inside the shell the tabs are the navigation. `onSpend`: "Spend from fund" opens the add-expense form.
 */
export function BudgetsPage({ wallet, userId, onBack, initialView = 'monthly', onSpend }: { wallet: Wallet; userId: string; onBack?: () => void; initialView?: 'monthly' | 'events' | 'reserved' | 'plans'; onSpend?: (p: QuickPrefill) => void }) {
  const [view, setView] = useState<'monthly' | 'events' | 'reserved' | 'plans'>(initialView)
  const [openEvent, setOpenEvent] = useState<string | null>(null)
  const [compare, setCompare] = useState<{ start: CompareStart; from: string | null } | null>(null) // Compare events (spec 12.2); `from` = the event page it was opened from, where Back returns
  const [openFund, setOpenFund] = useState<string | null>(null)
  if (compare) return <CompareEventsPage wallet={wallet} userId={userId} start={compare.start} onBack={() => setCompare(null)} backLabel={compare.from ? 'Event' : 'Events'} level={onBack ? 1 : 2} />
  if (openEvent) return <EventPage wallet={wallet} userId={userId} eventId={openEvent} onBack={() => setOpenEvent(null)} level={onBack ? 1 : 2} onCompareSeries={(id) => setCompare({ start: { kind: 'series', eventId: id }, from: id })} />
  if (openFund) return <FundPage wallet={wallet} userId={userId} fundId={openFund} onBack={() => setOpenFund(null)} onSpend={(p) => onSpend?.(p)} level={onBack ? 1 : 2} />
  const viewSwitch = <Segmented label="Budget view" value={view} options={[['monthly', 'Monthly'], ['events', 'Events'], ['reserved', 'Reserved'], ['plans', 'Plans']] as const} onChange={setView} />
  if (view === 'plans') return <PlansView wallet={wallet} userId={userId} viewSwitch={viewSwitch} onBack={onBack} />
  if (view === 'reserved') return <ReservedView wallet={wallet} userId={userId} onOpen={setOpenFund} viewSwitch={viewSwitch} onBack={onBack} />
  return view === 'events'
    ? <EventsView wallet={wallet} userId={userId} onOpen={setOpenEvent} viewSwitch={viewSwitch} onBack={onBack} onCompare={() => setCompare({ start: { kind: 'default' }, from: null })} />
    : <MonthlyBudgets wallet={wallet} userId={userId} onBack={onBack} viewSwitch={viewSwitch} />
}

function MonthlyBudgets({ wallet, userId, onBack, viewSwitch }: { wallet: Wallet; userId: string; onBack?: () => void; viewSwitch: ReactNode }) {
  const { items, syncedTick, online, cache } = useOffline()
  const tick0 = useRef(syncedTick) // the first load may show the saved snapshot while revalidating; reloads after a sync or write may not
  const [stale, setStale] = useState(false) // showing the saved snapshot (not confirmed by the server)
  const [checking, setChecking] = useState(false)
  useWatchWallet(wallet.id)
  const seq = useRef(0) // newest load wins
  const service = useMemo(() => (supabase ? createBudgetService(supabase) : null), [])
  const categoryService = useMemo(() => (supabase ? createCategoryService(supabase) : null), [])
  const [month, setMonth] = useState(currentMonth())
  const [categories, setCategories] = useState<Category[] | null>(null)
  const [data, setData] = useState<{ month: string; budgets: Budget[]; spend: SpendRow[]; carry?: CarryData } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState<{ categoryId: string; amount: string; rollover: boolean | null }>({ categoryId: '', amount: '', rollover: null }) // rollover null = untouched: follows the previous month's setting
  const [editing, setEditing] = useState<{ id: string; amount: string; rollover: boolean } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false) // dialog visibility only; the add form state above stays on this page
  const isOwner = wallet.role === 'owner' && !stale // UX only; RLS enforces it. Never edit from an unconfirmed snapshot

  const load = useCallback(
    (swr = false) => {
      const n = ++seq.current
      const apply = (r: ReadResult<BudgetSnapshot>) => {
        if (n !== seq.current) return
        setCategories(r.data.cats)
        setData({ month, budgets: r.data.budgets, spend: r.data.spend, carry: r.data.carry })
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setLoadError(null)
      }
      return readThrough<BudgetSnapshot>(cache, budgetsKey(userId, wallet.id, month), async () => {
        // every budget + the chain months' expenses come with the month, so the carry is saved in the snapshot too
        const [cats, carry, spend] = await Promise.all([categoryService!.list(wallet.id), loadCarry(service!, wallet.id, month), service!.spending(wallet.id, month)])
        return { cats, budgets: budgetsOfMonth(carry.budgets, month), spend, carry }
      }, swr ? apply : undefined).then(apply, (e: Error) => n === seq.current && setLoadError(e.message))
    },
    [service, categoryService, wallet.id, month, userId, cache],
  )

  useEffect(() => {
    // offline: readThrough answers from the snapshot without a request (or fails at once when there is none)
    void load(syncedTick === tick0.current)
  }, [load, syncedTick, online]) // syncedTick: a sync finished or Realtime reported a change; online: back on the network

  async function run(action: () => Promise<void>, after: () => void) {
    setBusy(true)
    setFormError(null)
    try {
      await action()
      after()
      await load()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const topLevel = budgetableCategories(categories ?? []) // top-level EXPENSE categories only; income categories cannot have budgets
  const nameOf = new Map((categories ?? []).map((c) => [c.id, c.name]))
  const colorOfId = (id: string) => { const c = (categories ?? []).find((x) => x.id === id); return c ? colorOf(c, categories ?? []) : null }
  const loaded = data?.month === month ? data : null // hides the previous month's rows while the next one loads
  // spending = server rows + pending local expenses; the chain months' rows go through the same projection, so a queued expense moves the carry
  const allRows = loaded && categories ? localSpend([...loaded.spend, ...(loaded.carry?.spend ?? [])], [], items, wallet.id) : []
  const spent = loaded && categories ? spendingByBudgetCategory(allRows, categories, month) : new Map<string, number>()
  const rolloverLines = loaded?.carry && categories ? computeRollover(loaded.carry.budgets.map(toRolloverBudget), spentLookup(allRows, categories), month) : null
  const rolloverOf = new Map((rolloverLines ?? []).map((l) => [l.categoryId, l]))
  const summary = loaded ? summarizeBudgets(loaded.budgets, spent, rolloverLines ? carryInByCategory(rolloverLines) : undefined) : null
  const carryUnavailable = !!loaded && !loaded.carry && loaded.budgets.length > 0 // never shown as zero silently
  const rows = loaded && summary ? budgetRows(loaded.budgets, summary.lines) : [] // most used first, like the Dashboard
  const unsynced = syncCounts(items, wallet.id).counted // pending local expenses are already inside `spent`
  const isCurrent = month === currentMonth()
  // the add form starts with the same category's setting in the previous month (off when none) until the owner touches the box
  const addRollover = form.rollover ?? defaultRollover(loaded?.carry?.budgets ?? [], form.categoryId, month)

  function openAdd() {
    setFormError(null)
    setAddOpen(true)
  }

  function add(ev: FormEvent) {
    ev.preventDefault()
    const parsed = parseBudget({ categoryId: form.categoryId, amount: form.amount, month, rollover: addRollover }, topLevel.map((c) => c.id))
    if (!parsed.ok) return setFormError(parsed.error)
    void run(() => service!.create(wallet.id, parsed.value), () => { setForm({ categoryId: '', amount: '', rollover: null }); setAddOpen(false) })
  }

  function saveEdit(ev: FormEvent) {
    ev.preventDefault()
    const amount = parseBudgetAmount(editing!.amount)
    if (typeof amount === 'string') return setFormError(amount)
    void run(() => service!.update(editing!.id, { amount_minor: amount, rollover: editing!.rollover }), () => setEditing(null))
  }

  function card({ budget: b, line }: { budget: Budget; line: BudgetLine }) {
    const name = nameOf.get(b.categoryId) ?? 'Category'
    const info = rolloverOf.get(b.categoryId)
    const rolloverOn = info ? info.rollover : b.rollover === true
    return (
      <li key={b.id} className="card budget">
        <BudgetProgress name={name} line={line} swatch={<Swatch color={colorOfId(b.categoryId)} />}>
          {rolloverOn && (
            <>
              <span className="bp-carry-on"><Badge tone="info">Carries over</Badge></span>
              {info?.notCarried && <small className="bp-note">{notCarriedNote(month)}</small>}
            </>
          )}
          {isOwner && editing?.id === b.id && (
            <form onSubmit={saveEdit} noValidate>
              <Field label="Budget amount (₱)">
                <input inputMode="decimal" value={editing.amount} onChange={(e) => setEditing({ ...editing, amount: e.target.value })} disabled={busy} />
              </Field>
              <RolloverCheck checked={editing.rollover} onChange={(rollover) => setEditing({ ...editing, rollover })} disabled={busy} />
              <div className="actions">
                <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
                <Button variant="ghost" onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
              </div>
            </form>
          )}
          {isOwner && editing?.id !== b.id && (
            confirmDelete === b.id ? (
              <>
                <small>Delete this budget? Your transactions and balances are not affected.</small>
                <div className="actions">
                  <Button variant="danger" disabled={busy} onClick={() => void run(() => service!.remove(b.id), () => setConfirmDelete(null))}>Confirm delete</Button>
                  <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                </div>
              </>
            ) : (
              <div className="actions">
                <Button variant="secondary" onClick={() => { setEditing({ id: b.id, amount: formatMinor(b.amountMinor), rollover: rolloverOn }); setConfirmDelete(null); setFormError(null) }}>Edit</Button>
                <Button variant="ghost" className="text-danger" onClick={() => { setConfirmDelete(b.id); setFormError(null) }}>Delete</Button>
              </div>
            )
          )}
        </BudgetProgress>
      </li>
    )
  }

  return (
    <>
      <PageHeader
        title={onBack ? `${wallet.name} · Budgets` : 'Budgets'}
        level={onBack ? 1 : 2}
        onBack={onBack}
        backLabel="Dashboard"
        actions={isOwner ? <Button className="add-desktop" onClick={openAdd}>+ Add budget</Button> : undefined}
      />
      {isOwner && <button type="button" className="fab" aria-label="Add budget" onClick={openAdd}>+</button>}
      {viewSwitch}
      <nav aria-label="Budget month" className="month-nav">
        <Button variant="secondary" aria-label={`Previous month, ${monthLabel(shiftMonth(month, -1))}`} onClick={() => setMonth(shiftMonth(month, -1))}>‹</Button>
        <div className="month-current">
          <strong aria-current="date">{monthLabel(month)}</strong>
          {isCurrent && <Badge tone="info">Current month</Badge>}
        </div>
        <Button variant="secondary" aria-label={`Next month, ${monthLabel(shiftMonth(month, 1))}`} onClick={() => setMonth(shiftMonth(month, 1))}>›</Button>
      </nav>
      {loadError && online && <State kind="error">{loadError}</State>}
      {!online && !loaded && <State kind="empty">Budget data isn't available offline yet. Connect to the internet to see your budgets.</State>}
      {stale && loaded && <p role="status" className="note">{staleNote(checking)}</p>}
      {carryUnavailable && <p role="status" className="note">Carry-over isn't available: the earlier months haven't been loaded on this device yet. Limits show budget amounts only. Connect to the internet to load them.</p>}
      {!loaded && !loadError && online && <State kind="loading">Loading budgets…</State>}
      {loaded && rows.length === 0 && (
        <State kind="empty" action={isOwner ? <Button onClick={openAdd}>Add your first budget</Button> : undefined}>No budgets for {monthLabel(month)}.</State>
      )}
      {summary && rows.length > 0 && (
        <>
          {unsynced > 0 && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
          <div className="summary-grid three">
            <SummaryCard label="Budgeted" note="Total of this month's limits"><Money minor={summary.totalBudgeted} /></SummaryCard>
            <SummaryCard label="Spent in budgets" note="Expenses in budgeted categories"><Money minor={summary.budgetedSpent} /></SummaryCard>
            <SummaryCard
              label="Remaining budget"
              tone={summary.totalRemaining < 0 ? 'over' : undefined}
              note={summary.totalRemaining < 0 ? <Badge tone="over">Over budget</Badge> : 'Budgeted minus spent. Not cash on hand.'}
            >
              <Money minor={summary.totalRemaining} />
            </SummaryCard>
          </div>
          <ul className="budget-list">{rows.map(card)}</ul>
        </>
      )}
      {formError && !addOpen && <p role="alert" className="error">{formError}</p>}
      {isOwner ? (
        <Dialog open={addOpen} onClose={() => setAddOpen(false)} dismissible={!busy} title={`New budget for ${monthLabel(month)}`}>
          <form onSubmit={add} noValidate>
            <Field label="Category">
              <span className="select-swatch">
                {form.categoryId && <Swatch color={colorOfId(form.categoryId)} />}
                <select value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })} disabled={busy}>
                  <option value="">Choose a category</option>
                  {topLevel.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </span>
            </Field>
            <Field label="Month">
              <input type="month" value={month.slice(0, 7)} onChange={(e) => e.target.value && setMonth(`${e.target.value}-01`)} disabled={busy} />
            </Field>
            <Field label="Budget amount (₱)">
              <input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} disabled={busy} />
            </Field>
            <RolloverCheck checked={addRollover} onChange={(rollover) => setForm({ ...form, rollover })} disabled={busy} />
            {formError && <p role="alert" className="error">{formError}</p>}
            <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Add Budget'}</Button>
          </form>
        </Dialog>
      ) : stale ? null : (
        <p className="note info">Only the wallet owner can manage budgets.</p>
      )}
    </>
  )
}
