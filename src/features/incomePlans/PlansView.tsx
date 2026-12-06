import { useMemo, useState, type ReactNode } from 'react'
import { formatPeso, spendingByBudgetCategory } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'
import { SummaryCard } from '../../ui/SummaryCard'
import { currentMonth, monthLabel, shiftMonth } from '../budgets/budget'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { localSpend } from '../offline/outbox/projection'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { formatDay } from '../transactions/transaction'
import { participantLabel } from '../wallets/membership'
import { useWalletMembers } from '../wallets/membersSnapshot'
import type { Wallet } from '../wallets/wallet'
import { AllocationDialog } from './AllocationDialog'
import { createIncomePlanService } from './incomePlanService'
import { allocationBadge, buildMonthlyView, destLabel, fixedOf, formatBp, inMonth, lineAmount, lineValueLabel, NEEDS_CONNECTION, noPlanNote, pctOf, PLANS_NEED_CONNECTION, type Allocation, type IncomePlan, type MonthlyRow } from './incomePlans'
import { useIncomePlans, usePlansMonth } from './incomePlansData'
import { categoryChoices } from './LineEditor'
import { PlanFormDialog } from './PlanFormDialog'

/** The Plans view of the Budgets tab (spec 12.4): the month's planned vs actual, its allocations and the wallet's saved plans. */
export function PlansView({ wallet, userId, viewSwitch, onBack }: { wallet: Wallet; userId: string; viewSwitch: ReactNode; onBack?: () => void }) {
  const { items, online, syncedTick } = useOffline()
  const [month, setMonth] = useState(currentMonth())
  const base = useIncomePlans(wallet.id, userId)
  const mon = usePlansMonth(wallet.id, userId, month)
  const members = useWalletMembers(wallet.id, userId, syncedTick)
  const service = useMemo(() => (supabase ? createIncomePlanService(supabase) : null), [])
  const [planForm, setPlanForm] = useState<{ plan: IncomePlan | null } | null>(null)
  const [editAlloc, setEditAlloc] = useState<Allocation | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null) // `plan:id` or `alloc:id`
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const data = base.data
  const monthData = mon.data && mon.data.month === month ? mon.data : null
  const stale = base.stale || (!!monthData && mon.stale)
  const canWrite = online && !base.stale && !!service // plan writes need a connection and confirmed data; allowed in an archived wallet like budgets
  const labels = members.fromSnapshot ? null : members.labels
  const who = (id: string | null) => participantLabel(id, userId, labels)
  const mayManage = (createdBy: string | null) => canWrite && (wallet.role === 'owner' || (createdBy !== null && createdBy === userId)) // UX only; the server decides

  const choices = useMemo(() => categoryChoices(monthData?.cats ?? []), [monthData])
  const funds = useMemo(() => monthData?.funds ?? [], [monthData])
  const names = useMemo(() => ({ categories: new Map(choices.map((c) => [c.id, c.name])), archivedCategoryIds: new Set(choices.filter((c) => c.archived).map((c) => c.id)), funds: new Map(funds.map((f) => [f.id, f.name])) }), [choices, funds])

  const view = useMemo(() => {
    if (!data || !monthData) return null
    const spend = localSpend(monthData.spend, [], items, wallet.id)
    const incomes = localSpend(monthData.income, [], items, wallet.id).filter((t) => t.type === 'income')
    return buildMonthlyView({
      month,
      incomes,
      allocations: data.allocations,
      spentByCategory: spendingByBudgetCategory(spend, monthData.cats, month),
      categoryNames: new Map(monthData.cats.map((c) => [c.id, c.name])),
      budgets: monthData.budgets,
      funds: monthData.funds,
      entries: monthData.entries,
    })
  }, [data, monthData, items, wallet.id, month])
  const unsynced = syncCounts(items, wallet.id).counted
  const monthAllocs = (data?.allocations ?? []).filter((a) => inMonth(a.income.date, month)).sort((a, b) => (a.income.date === b.income.date ? a.id.localeCompare(b.id) : a.income.date < b.income.date ? 1 : -1))
  const plans = data?.plans ?? []
  const isCurrent = month === currentMonth()

  async function act(run: () => Promise<void>, done: string) {
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await run()
      setNotice(done)
      setConfirm(null)
      await base.reload()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title={onBack ? `${wallet.name} · Budgets` : 'Budgets'}
        level={onBack ? 1 : 2}
        onBack={onBack}
        backLabel="Dashboard"
        actions={canWrite ? <Button className="add-desktop" onClick={() => setPlanForm({ plan: null })}>+ New plan</Button> : undefined}
      />
      {canWrite && <button type="button" className="fab" aria-label="New plan" onClick={() => setPlanForm({ plan: null })}>+</button>}
      {viewSwitch}
      <nav aria-label="Plans month" className="month-nav">
        <Button variant="secondary" aria-label={`Previous month, ${monthLabel(shiftMonth(month, -1))}`} onClick={() => setMonth(shiftMonth(month, -1))}>‹</Button>
        <div className="month-current">
          <strong aria-current="date">{monthLabel(month)}</strong>
          {isCurrent && <Badge tone="info">Current month</Badge>}
        </div>
        <Button variant="secondary" aria-label={`Next month, ${monthLabel(shiftMonth(month, 1))}`} onClick={() => setMonth(shiftMonth(month, 1))}>›</Button>
      </nav>
      {base.error && online && !data && <State kind="error" action={<Button onClick={() => void base.reload()}>Retry</Button>}>{base.error}</State>}
      {!data && !online && <State kind="empty">{PLANS_NEED_CONNECTION}. Connect to the internet to see your income plans.</State>}
      {!data && !base.error && online && <State kind="loading">Loading income plans…</State>}
      {stale && data && <p role="status" className="note">{staleNote(base.checking || mon.checking)}</p>}
      {!online && data && <p className="note info">{NEEDS_CONNECTION}</p>}
      {notice && <p role="status" className="note good">{notice}</p>}
      {actionError && <p role="alert" className="error">{actionError}</p>}
      {data && (
        <>
          <section className="section" aria-label="Planned vs actual">
            <h3>Planned vs actual</h3>
            {!view && <State kind={mon.error && online ? 'error' : online ? 'loading' : 'empty'}>{mon.error && online ? mon.error : online ? 'Loading this month…' : "This month's figures need a connection."}</State>}
            {view && unsynced > 0 && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
            {view && (
              <>
                <div className="summary-grid three">
                  <SummaryCard label="Income" note="Monthly Income"><Money minor={view.income} /></SummaryCard>
                  <SummaryCard label="Planned" note={`${view.allocationCount} ${view.allocationCount === 1 ? 'income' : 'incomes'} with a plan`}><Money minor={view.planned} /></SummaryCard>
                  <SummaryCard label="Unallocated" tone={view.unallocated < 0 ? 'over' : undefined} note={view.unallocated < 0 ? <Badge tone="over">Over-allocated</Badge> : 'Income with a plan, not given a job yet'}><Money minor={view.unallocated} /></SummaryCard>
                </div>
                {view.noPlanCount > 0 && <p className="note info">{noPlanNote(view.noPlanCount, view.noPlanTotal)}</p>}
                {view.rows.length === 0 ? (
                  <State kind="empty">No incomes with a plan in {monthLabel(month)}. Use Plan this income on an income in Transactions, or apply a plan below.</State>
                ) : (
                  <ul className="ip-rows">{view.rows.map((r) => <li key={r.key} className="card ip-row"><RowFigures row={r} /></li>)}</ul>
                )}
              </>
            )}
          </section>

          <section className="section" aria-label="Incomes with a plan">
            <h3>Incomes with a plan</h3>
            {monthAllocs.length === 0 ? (
              <p className="group-note">No income of {monthLabel(month)} has a plan yet.</p>
            ) : (
              <ul className="ip-list">
                {monthAllocs.map((a) => (
                  <li key={a.id} className="card ip-card">
                    <div className="ip-card-head">
                      <strong><time dateTime={a.income.date}>{formatDay(a.income.date)}</time></strong>
                      <b><Money minor={a.income.amount_minor} /></b>
                    </div>
                    <div className="ip-badges"><Badge tone="info">{allocationBadge(a)}</Badge></div>
                    <AllocationLines a={a} names={names} />
                    <small className="group-note">Received by {who(a.income.paid_by_user_id)} · Planned by {who(a.created_by)}</small>
                    {mayManage(a.created_by) && (
                      confirm === `alloc:${a.id}` ? (
                        <div className="actions">
                          <Button variant="danger" disabled={busy} onClick={() => void act(() => service!.removeAllocation(a.id), 'Plan removed from this income.')}>Confirm remove</Button>
                          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
                        </div>
                      ) : (
                        <div className="actions">
                          <Button variant="secondary" disabled={busy} onClick={() => { setEditAlloc(a); setNotice(null) }}>Edit</Button>
                          <Button variant="ghost" className="text-danger" disabled={busy} onClick={() => setConfirm(`alloc:${a.id}`)}>Remove</Button>
                        </div>
                      )
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="section" aria-label="Saved plans">
            <div className="section-head">
              <h3>Saved plans</h3>
              {canWrite && <Button variant="secondary" onClick={() => setPlanForm({ plan: null })}>New plan</Button>}
            </div>
            {plans.length === 0 ? (
              <State kind="empty" action={canWrite ? <Button onClick={() => setPlanForm({ plan: null })}>Create your first plan</Button> : undefined}>
                No plans yet. A plan says how an income should be split, for example Needs 50%, Wants 30%, Savings 20%. It is advice only and moves no money.
              </State>
            ) : (
              <ul className="ip-list">
                {plans.map((p) => (
                  <li key={p.id} className="card ip-card">
                    <div className="ip-card-head"><strong>{p.name}</strong></div>
                    <ul className="ip-plan-lines">
                      {p.lines.map((l, i) => <li key={i}><span>{destLabel(l, names)}</span><b>{lineValueLabel(l)}</b></li>)}
                    </ul>
                    <small className="group-note">{formatBp(pctOf(p.lines))} in percentages{fixedOf(p.lines) > 0 && <> · {formatPeso(fixedOf(p.lines))} fixed</>} · Created by {who(p.created_by)}</small>
                    {canWrite && (
                      confirm === `plan:${p.id}` ? (
                        <div className="actions">
                          <small>Delete this plan? Incomes that use it keep their lines.</small>
                          <Button variant="danger" disabled={busy} onClick={() => void act(() => service!.removePlan(p.id), 'Plan deleted.')}>Confirm delete</Button>
                          <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
                        </div>
                      ) : (
                        <div className="actions">
                          <Button variant="secondary" disabled={busy} onClick={() => { setPlanForm({ plan: p }); setNotice(null) }}>Edit</Button>
                          {mayManage(p.created_by) && <Button variant="ghost" className="text-danger" disabled={busy} onClick={() => setConfirm(`plan:${p.id}`)}>Delete</Button>}
                        </div>
                      )
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {service && (
        <>
          <PlanFormDialog
            open={planForm !== null}
            onClose={() => setPlanForm(null)}
            editing={planForm?.plan ?? null}
            categories={choices}
            funds={funds}
            save={async (name, lines) => { await service.savePlan(wallet.id, planForm?.plan?.id ?? null, name, lines); setNotice(planForm?.plan ? 'Plan saved.' : 'Plan created.'); await base.reload() }}
          />
          <AllocationDialog
            open={editAlloc !== null}
            onClose={() => setEditAlloc(null)}
            income={editAlloc ? { id: editAlloc.income.id, amount_minor: editAlloc.income.amount_minor, date: editAlloc.income.date } : null}
            allocation={editAlloc}
            plans={plans}
            categories={choices}
            funds={funds}
            save={async (_p, lines) => { await service.updateAllocation(editAlloc!.id, lines); setNotice('Plan saved for this income.'); await base.reload() }}
          />
        </>
      )}
    </>
  )
}

function AllocationLines({ a, names }: { a: Allocation; names: Parameters<typeof destLabel>[1] }) {
  return (
    <ul className="ip-plan-lines">
      {a.lines.map((l, i) => <li key={i}><span>{destLabel(l, names)} <small>{lineValueLabel(l)}</small></span><b>{formatPeso(lineAmount(a.income.amount_minor, l))}</b></li>)}
      <OverNote a={a} />
    </ul>
  )
}

/** Lines that add up to more than the income after the income was lowered: shown, never refused or changed. */
function OverNote({ a }: { a: Allocation }) {
  const total = a.lines.reduce((n, l) => n + BigInt(lineAmount(a.income.amount_minor, l)), 0n)
  const over = total - BigInt(a.income.amount_minor)
  return over > 0n ? <li><Badge tone="over">Over-allocated by {formatPeso(Number(over > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : over))}</Badge></li> : null
}

function RowFigures({ row: r }: { row: MonthlyRow }) {
  return (
    <>
      <div className="ip-row-head">
        <strong>{r.label}</strong>
        {r.deleted && <Badge tone="neutral">Deleted</Badge>}
        <small>{r.kind === 'category' ? 'Category' : r.kind === 'fund' ? 'Fund' : 'Other'}</small>
      </div>
      <dl className="ip-figures">
        <div><dt>Planned</dt><dd><Money minor={r.planned} /></dd></div>
        {r.spent !== null && <div><dt>Spent</dt><dd><Money minor={r.spent} /></dd></div>}
        {r.reserved !== null && <div><dt>Reserved this month</dt><dd><Money minor={r.reserved} /></dd></div>}
      </dl>
      {r.left !== null && (r.left >= 0 ? <p className="ip-status">Left <Money minor={r.left} /></p> : <p className="ip-status over">Over by <Money minor={-r.left} /></p>)}
      {r.budget !== null && <small className="group-note">Budget <Money minor={r.budget} /></small>}
      {r.leftToReserve !== null && (r.leftToReserve > 0 ? <p className="ip-status">Left to reserve <Money minor={r.leftToReserve} /></p> : <p className="ip-status good">Reserved as planned</p>)}
    </>
  )
}
