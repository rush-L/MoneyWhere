import { useMemo, useState } from 'react'
import { classifyOccurrences, type OccurrenceRef } from '../../domain/finance'
import type { DashboardInputs } from '../dashboard/dashboard'
import { cardViews, interestPrefill, interestTitle, TERMS_NEED_CONNECTION, type InterestPrefill } from '../cards/cards'
import { createCardService } from '../cards/cardService'
import type { InterestCharge } from '../../domain/finance/cardStatement'
import { classifyPayments, handledPayments, installmentPrefill, paymentTitle, type InstallmentPrefill, type PaymentRef } from '../installments/installments'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { projectAccounts } from '../offline/localFinance'
import { EntryDialog } from '../reserved/EntryDialog'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { buildFunds, freeOf, SKIP_NEEDS_CONNECTION, reserveTitle, scheduledReserves, type ScheduledReserve } from '../reserved/reserved'
import { createReservedFundService } from '../reserved/reservedFundService'
import { staleNote } from '../offline/syncLabels'
import { formatDay, todayLocal } from '../transactions/transaction'
import { isArchived, type Wallet } from '../wallets/wallet'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { supabase } from '../../lib/supabase'
import { confirmPrefill, handledKeys, NEEDS_CONNECTION, planSnapshot, ruleTitle, toRuleRef, type ConfirmPrefill, type RecurringRule } from './recurring'
import { createRecurringService } from './recurringService'
import { useRecurringData } from './useRecurringData'

const SIGN: Record<string, string> = { income: '+', expense: '−', transfer: '↔' }

/** What Confirm opens the add form with: a recurring occurrence (spec 9.3) or an installment payment (spec 9.5). */
export type DuePrefill = ConfirmPrefill | InstallmentPrefill | InterestPrefill

/** One line of the card: a recurring occurrence or an installment payment, sorted together by date. */
type DueRow = { key: string; date: string; overdue: boolean; kind: 'rule'; o: OccurrenceRef } | { key: string; date: string; overdue: boolean; kind: 'payment'; p: PaymentRef } | { key: string; date: string; overdue: boolean; kind: 'interest'; c: InterestCharge }
const byDate = (a: DueRow, b: DueRow) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Dashboard "Upcoming & due" (spec 9.3): due occurrences first (overdue marked), then those in the next 7 days. Computed
 * on the device from the rule snapshot plus server links, skips and EVERY outbox item. Confirm works offline (it opens the
 * add form); Skip needs a connection. Hidden when there is nothing to show, for a wallet with no rules, and for an
 * archived wallet. A failed load shows nothing rather than blocking the Dashboard.
 *
 * Scheduled reserves of the wallet's funds (spec 12.3) are listed after the recurring occurrences and installment payments, from the
 * Dashboard's own snapshot (`dashboard`: accounts, funds, entries, skips) so they match the Reserved view. Reserve works offline (queued like any entry, spec 14); Skip needs a connection.
 */
export function UpcomingDueCard({ wallet, userId, onConfirm, dashboard = null, onReload }: { wallet: Wallet; userId: string; onConfirm: (p: DuePrefill) => void; dashboard?: DashboardInputs | null; onReload?: () => void }) {
  const { items, online, fundEntryItems = NO_ENTRY_ITEMS, saveFundEntry } = useOffline()
  const { data, stale, checking, reload } = useRecurringData(wallet.id, userId)
  const today = useMemo(() => todayLocal(), [])
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const service = useMemo(() => (supabase ? createRecurringService(supabase) : null), [])
  const fundService = useMemo(() => (supabase ? createReservedFundService(supabase) : null), [])
  const cardService = useMemo(() => (supabase ? createCardService(supabase) : null), [])
  const [reserving, setReserving] = useState<ScheduledReserve | null>(null)

  const lists = useMemo(() => {
    if (!data) return null
    const mine = items.filter((i) => i.wallet_id === wallet.id)
    const rules = classifyOccurrences(data.rules.map(toRuleRef), handledKeys(data, mine), today)
    // Installment payments (spec 9.5): same states, no skip. A snapshot saved before installments has no plans: none are shown until the next load fills them in.
    const inst = planSnapshot(data)
    const payments = inst ? classifyPayments(inst.plans, handledPayments(inst.planLinks, mine), today) : { due: [], upcoming: [], earlierTotal: 0 }
    // Card interest charges (spec 7.2): same states, Confirm and Not charged. A snapshot saved before card statements shows none until the next load.
    const cards = data.cards ? cardViews(data.cards, data.accounts, items, wallet.id, today).flatMap((v) => (v.ok ? [v.interest] : [])) : []
    const charges = { due: cards.flatMap((l) => l.due), upcoming: cards.flatMap((l) => l.upcoming), earlierTotal: cards.reduce((n, l) => n + l.earlierTotal, 0) }
    const rows = (os: OccurrenceRef[], ps: PaymentRef[], cs: InterestCharge[]): DueRow[] =>
      [
        ...os.map((o): DueRow => ({ key: `${o.ruleId}|${o.date}`, date: o.date, overdue: o.overdue, kind: 'rule', o })),
        ...ps.map((p): DueRow => ({ key: `inst:${p.planId}|${p.number}`, date: p.date, overdue: p.overdue, kind: 'payment', p })),
        ...cs.map((c): DueRow => ({ key: `interest:${c.accountId}|${c.statementDate}`, date: c.date, overdue: c.overdue, kind: 'interest', c })),
      ].sort(byDate)
    return { due: rows(rules.due, payments.due, charges.due), upcoming: rows(rules.upcoming, payments.upcoming, charges.upcoming), earlierTotal: rules.earlierTotal + payments.earlierTotal + charges.earlierTotal, hasInterest: charges.due.length + charges.upcoming.length > 0 }
  }, [data, items, wallet.id, today])

  // Scheduled reserves: same functions as the Reserved view and the notification centre; a snapshot without funds (or without skips) shows none.
  const reserves = useMemo(() => {
    if (!dashboard?.funds) return null
    const mine = items.filter((i) => i.wallet_id === wallet.id)
    const figures = buildFunds(dashboard.funds, mine, wallet.id, fundEntryItems)
    return { figures, accounts: projectAccounts(dashboard, mine, wallet.id), lists: scheduledReserves(figures.funds, dashboard.funds.skips, today) }
  }, [dashboard, items, fundEntryItems, wallet.id, today])
  const reserveCount = reserves ? reserves.lists.due.length + reserves.lists.upcoming.length : 0

  if (isArchived(wallet) || !data || !lists || (lists.due.length === 0 && lists.upcoming.length === 0 && reserveCount === 0)) return null

  const ruleOf = (id: string) => data.rules.find((r) => r.id === id)
  const accountName = (id: string | null) => data.accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const title = (r: RecurringRule) => ruleTitle(r, data.accounts, data.categories)

  async function skip(o: OccurrenceRef) {
    if (!service) return
    const key = `${o.ruleId}|${o.date}`
    setBusyKey(key)
    setError(null)
    try {
      await service.skip(o.ruleId, o.date)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not skip this occurrence.')
    } finally {
      setBusyKey(null)
    }
  }

  async function skipReserve(r: ScheduledReserve) {
    if (!fundService) return
    const key = `fund:${r.view.fund.id}|${r.date}`
    setBusyKey(key)
    setError(null)
    try {
      await fundService.skip(r.view.fund.id, r.date)
      onReload?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not skip this reserve.')
    } finally {
      setBusyKey(null)
    }
  }

  async function notCharged(c: InterestCharge) {
    if (!cardService) return
    const key = `interest:${c.accountId}|${c.statementDate}`
    setBusyKey(key)
    setError(null)
    try {
      await cardService.skip(c.accountId, c.statementDate)
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not mark the interest as not charged.')
    } finally {
      setBusyKey(null)
    }
  }

  const interestRow = (c: InterestCharge, key: string) => {
    const name = accountName(c.accountId)
    const title = interestTitle(name, c.statementDate)
    return (
      <li key={key} className="due-item">
        <div className="due-top">
          <div className="due-body">
            <strong className="due-title">{title}</strong>
            <small className="tx-meta">Interest · <time dateTime={c.date}>{formatDay(c.date)}</time></small>
            {c.overdue && <span><Badge tone="over">Overdue</Badge></span>}
          </div>
          <strong className="due-amount"><Money minor={c.amount} prefix="−" /></strong>
        </div>
        <div className="actions">
          <Button onClick={() => onConfirm(interestPrefill(c, name))} aria-label={`Confirm ${title}`}>Confirm</Button>
          <Button variant="secondary" disabled={!online || busyKey !== null} onClick={() => void notCharged(c)} aria-label={`Not charged: ${title}`}>{busyKey === key ? 'Saving…' : 'Not charged'}</Button>
        </div>
      </li>
    )
  }

  const reserveRow = (r: ScheduledReserve) => {
    const key = `fund:${r.view.fund.id}|${r.date}`
    const title = reserveTitle(r.view.fund.name)
    const account = reserves?.accounts.find((a) => a.id === r.view.fund.account_id)
    return (
      <li key={key} className="due-item">
        <div className="due-top">
          <div className="due-body">
            <strong className="due-title">{title}</strong>
            <small className="tx-meta">{account?.name ?? 'Unknown account'} · <time dateTime={r.date}>{formatDay(r.date)}</time></small>
            {r.overdue && <span><Badge tone="over">Overdue</Badge></span>}
          </div>
          <strong className="due-amount"><Money minor={r.suggested} /></strong>
        </div>
        <div className="actions">
          <Button disabled={busyKey !== null} onClick={() => setReserving(r)} aria-label={`Reserve for ${r.view.fund.name}, ${formatDay(r.date)}`}>Reserve</Button>
          <Button variant="secondary" disabled={!online || busyKey !== null} onClick={() => void skipReserve(r)} aria-label={`Skip ${title}, ${formatDay(r.date)}`}>{busyKey === key ? 'Skipping…' : 'Skip'}</Button>
        </div>
      </li>
    )
  }
  const reserveFree = reserving && reserves ? freeOf(reserves.accounts.find((a) => a.id === reserving.view.fund.account_id)?.currentBalanceMinor ?? 0, reserves.figures.byAccount.get(reserving.view.fund.account_id) ?? 0) : 0

  const paymentRow = (p: PaymentRef, key: string, overdue: boolean) => {
    const plan = data.plans?.find((x) => x.id === p.planId)
    if (!plan) return null
    const title = paymentTitle(plan, p.number, data.accounts)
    return (
      <li key={key} className="due-item">
        <div className="due-top">
          <div className="due-body">
            <strong className="due-title">{title}</strong>
            <small className="tx-meta">Payment · <time dateTime={p.date}>{formatDay(p.date)}</time></small>
            {overdue && <span><Badge tone="over">Overdue</Badge></span>}
          </div>
          <strong className="due-amount"><Money minor={p.amount} prefix="↔" /></strong>
        </div>
        <div className="actions">
          <Button onClick={() => onConfirm(installmentPrefill(plan, p.number, data.accounts))} aria-label={`Confirm ${title}, ${formatDay(p.date)}`}>Confirm</Button>
        </div>
      </li>
    )
  }

  const row = (d: DueRow) => {
    if (d.kind === 'payment') return paymentRow(d.p, d.key, d.overdue)
    if (d.kind === 'interest') return interestRow(d.c, d.key)
    const o = d.o
    const r = ruleOf(o.ruleId)
    if (!r) return null
    const key = d.key
    return (
      <li key={key} className="due-item">
        <div className="due-top">
          <div className="due-body">
            <strong className="due-title">{title(r)}</strong>
            <small className="tx-meta">{r.type === 'transfer' ? 'Transfer' : accountName(r.account_id)} · <time dateTime={o.date}>{formatDay(o.date)}</time></small>
            {o.overdue && <span><Badge tone="over">Overdue</Badge></span>}
          </div>
          <strong className="due-amount"><Money minor={r.amount_minor} prefix={SIGN[r.type]} /></strong>
        </div>
        <div className="actions">
          <Button onClick={() => onConfirm(confirmPrefill(r, o.date))} aria-label={`Confirm ${title(r)}, ${formatDay(o.date)}`}>Confirm</Button>
          <Button variant="secondary" disabled={!online || busyKey !== null} onClick={() => void skip(o)} aria-label={`Skip ${title(r)}, ${formatDay(o.date)}`}>{busyKey === key ? 'Skipping…' : 'Skip'}</Button>
        </div>
      </li>
    )
  }

  return (
    <div className="card" data-testid="upcoming-due">
      <Section title="Upcoming & due">
        {stale && <p role="status" className="note">{staleNote(checking)}</p>}
        {!online && <p role="status" className="note">{NEEDS_CONNECTION}</p>}
        {!online && reserveCount > 0 && <p role="status" className="note">{SKIP_NEEDS_CONNECTION}</p>}
        {!online && lists.hasInterest && <p role="status" className="note">{TERMS_NEED_CONNECTION}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        {(lists.due.length > 0 || (reserves?.lists.due.length ?? 0) > 0) && (
          <>
            <h3 className="due-heading">Due</h3>
            <ul className="due-list">{lists.due.map(row)}{reserves?.lists.due.map(reserveRow)}</ul>
            {lists.earlierTotal + (reserves?.lists.earlierTotal ?? 0) > 0 && <p className="note">and {lists.earlierTotal + (reserves?.lists.earlierTotal ?? 0)} earlier. Confirm or skip the ones above and the next older ones will appear.</p>}
          </>
        )}
        {(lists.upcoming.length > 0 || (reserves?.lists.upcoming.length ?? 0) > 0) && (
          <>
            <h3 className="due-heading">Upcoming · next 7 days</h3>
            <ul className="due-list">{lists.upcoming.map(row)}{reserves?.lists.upcoming.map(reserveRow)}</ul>
          </>
        )}
      </Section>
      {reserving && (
        <EntryDialog
          open
          onClose={() => setReserving(null)}
          kind="reserve"
          fundName={reserving.view.fund.name}
          cap={reserveFree}
          occurrence={{ date: reserving.date, suggested: reserving.suggested }}
          save={async (v) => { if ((await saveFundEntry(wallet.id, reserving.view.fund.id, v)) === 'synced') onReload?.() }}
        />
      )}
    </div>
  )
}
