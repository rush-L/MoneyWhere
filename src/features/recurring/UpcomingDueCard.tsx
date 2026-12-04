import { useMemo, useState } from 'react'
import { classifyOccurrences, type OccurrenceRef } from '../../domain/finance'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { staleNote } from '../offline/syncLabels'
import { formatDay, todayLocal } from '../transactions/transaction'
import { isArchived, type Wallet } from '../wallets/wallet'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { supabase } from '../../lib/supabase'
import { confirmPrefill, handledKeys, NEEDS_CONNECTION, toRuleRef, type ConfirmPrefill, type RecurringRule } from './recurring'
import { createRecurringService } from './recurringService'
import { useRecurringData } from './useRecurringData'

const SIGN: Record<string, string> = { income: '+', expense: '−', transfer: '↔' }

/**
 * Dashboard "Upcoming & due" (spec 9.3): due occurrences first (overdue marked), then those in the next 7 days. Computed
 * on the device from the rule snapshot plus server links, skips and EVERY outbox item. Confirm works offline (it opens the
 * add form); Skip needs a connection. Hidden when there is nothing to show, for a wallet with no rules, and for an
 * archived wallet. A failed load shows nothing rather than blocking the Dashboard.
 */
export function UpcomingDueCard({ wallet, userId, onConfirm }: { wallet: Wallet; userId: string; onConfirm: (p: ConfirmPrefill) => void }) {
  const { items, online } = useOffline()
  const { data, stale, checking, reload } = useRecurringData(wallet.id, userId)
  const today = useMemo(() => todayLocal(), [])
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const service = useMemo(() => (supabase ? createRecurringService(supabase) : null), [])

  const lists = useMemo(() => {
    if (!data) return null
    const mine = items.filter((i) => i.wallet_id === wallet.id)
    return classifyOccurrences(data.rules.map(toRuleRef), handledKeys(data, mine), today)
  }, [data, items, wallet.id, today])

  if (isArchived(wallet) || !data || !lists || (lists.due.length === 0 && lists.upcoming.length === 0)) return null

  const ruleOf = (id: string) => data.rules.find((r) => r.id === id)
  const accountName = (id: string | null) => data.accounts.find((a) => a.id === id)?.name ?? 'Unknown account'
  const title = (r: RecurringRule) => r.note?.trim() || (r.type === 'transfer' ? `${accountName(r.account_id)} → ${accountName(r.destination_account_id)}` : r.category_id ? (data.categories.find((c) => c.id === r.category_id)?.name ?? 'Recurring') : 'Income')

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

  const row = (o: OccurrenceRef) => {
    const r = ruleOf(o.ruleId)
    if (!r) return null
    const key = `${o.ruleId}|${o.date}`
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
