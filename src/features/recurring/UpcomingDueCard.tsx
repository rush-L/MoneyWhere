import { useMemo, useState } from 'react'
import { classifyOccurrences, type OccurrenceRef } from '../../domain/finance'
import { classifyPayments, handledPayments, installmentPrefill, paymentTitle, type InstallmentPrefill, type PaymentRef } from '../installments/installments'
import { useOffline } from '../offline/hooks/OfflineProvider'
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
export type DuePrefill = ConfirmPrefill | InstallmentPrefill

/** One line of the card: a recurring occurrence or an installment payment, sorted together by date. */
type DueRow = { key: string; date: string; overdue: boolean; kind: 'rule'; o: OccurrenceRef } | { key: string; date: string; overdue: boolean; kind: 'payment'; p: PaymentRef }
const byDate = (a: DueRow, b: DueRow) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Dashboard "Upcoming & due" (spec 9.3): due occurrences first (overdue marked), then those in the next 7 days. Computed
 * on the device from the rule snapshot plus server links, skips and EVERY outbox item. Confirm works offline (it opens the
 * add form); Skip needs a connection. Hidden when there is nothing to show, for a wallet with no rules, and for an
 * archived wallet. A failed load shows nothing rather than blocking the Dashboard.
 */
export function UpcomingDueCard({ wallet, userId, onConfirm }: { wallet: Wallet; userId: string; onConfirm: (p: DuePrefill) => void }) {
  const { items, online } = useOffline()
  const { data, stale, checking, reload } = useRecurringData(wallet.id, userId)
  const today = useMemo(() => todayLocal(), [])
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const service = useMemo(() => (supabase ? createRecurringService(supabase) : null), [])

  const lists = useMemo(() => {
    if (!data) return null
    const mine = items.filter((i) => i.wallet_id === wallet.id)
    const rules = classifyOccurrences(data.rules.map(toRuleRef), handledKeys(data, mine), today)
    // Installment payments (spec 9.5): same states, no skip. A snapshot saved before installments has no plans: none are shown until the next load fills them in.
    const inst = planSnapshot(data)
    const payments = inst ? classifyPayments(inst.plans, handledPayments(inst.planLinks, mine), today) : { due: [], upcoming: [], earlierTotal: 0 }
    const rows = (os: OccurrenceRef[], ps: PaymentRef[]): DueRow[] =>
      [...os.map((o): DueRow => ({ key: `${o.ruleId}|${o.date}`, date: o.date, overdue: o.overdue, kind: 'rule', o })), ...ps.map((p): DueRow => ({ key: `inst:${p.planId}|${p.number}`, date: p.date, overdue: p.overdue, kind: 'payment', p }))].sort(byDate)
    return { due: rows(rules.due, payments.due), upcoming: rows(rules.upcoming, payments.upcoming), earlierTotal: rules.earlierTotal + payments.earlierTotal }
  }, [data, items, wallet.id, today])

  if (isArchived(wallet) || !data || !lists || (lists.due.length === 0 && lists.upcoming.length === 0)) return null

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
        {error && <p role="alert" className="error">{error}</p>}
        {lists.due.length > 0 && (
          <>
            <h3 className="due-heading">Due</h3>
            <ul className="due-list">{lists.due.map(row)}</ul>
            {lists.earlierTotal > 0 && <p className="note">and {lists.earlierTotal} earlier. Confirm or skip the ones above and the next older ones will appear.</p>}
          </>
        )}
        {lists.upcoming.length > 0 && (
          <>
            <h3 className="due-heading">Upcoming · next 7 days</h3>
            <ul className="due-list">{lists.upcoming.map(row)}</ul>
          </>
        )}
      </Section>
    </div>
  )
}
