import { useMemo, useState } from 'react'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { PageHeader } from '../../ui/PageHeader'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { formatDate } from '../../ui/formatDate'
import { Badge } from '../../ui/Badge'
import { formatPeso } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { isCreditType } from '../accounts/account'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { projectAccounts } from '../offline/localFinance'
import { describeSync, staleNote } from '../offline/syncLabels'
import { participantLabel } from '../wallets/membership'
import { isArchived, type Wallet } from '../wallets/wallet'
import { isWishlistItemOpen, wishlistFundPrefill, type QuickPrefill } from '../wishlist/wishlist'
import { EntryDialog, type Occurrence } from './EntryDialog'
import { FundCard } from './ReservedOverview'
import { FundFormDialog } from './FundFormDialog'
import { canDeleteFund, canSpendFrom, freeOf, FROM_INCOME_PLAN, fundSchedule, fundSpendPrefill, handledReserveKeys, linkLabel, nextScheduledDate, NEEDS_CONNECTION, scheduledReserves, scheduleText, skipsOfFund } from './reserved'
import { buildFunds } from './reserved'
import { useReservedData } from './reservedData'
import { createReservedFundService } from './reservedFundService'
import { linkChoices, useCanWriteFunds } from './ReservedView'
import { todayLocal } from '../transactions/transaction'
import type { EntryKind } from '../../domain/finance'

/** One fund: its entries and linked expenses, newest first, with Reserve, Release, Spend from fund, Edit and Delete (spec 12.3). */
export function FundPage({ wallet, userId, fundId, onBack, onSpend, level = 1, backLabel = 'Reserved' }: { wallet: Wallet; userId: string; fundId: string; onBack: () => void; onSpend: (p: QuickPrefill) => void; level?: 1 | 2; backLabel?: string }) {
  const { items, online } = useOffline()
  const { data, stale, checking, error, reload } = useReservedData(wallet.id, userId)
  const service = useMemo(() => (supabase ? createReservedFundService(supabase) : null), [])
  const canWrite = useCanWriteFunds(stale)
  const [entryKind, setEntryKind] = useState<EntryKind | null>(null)
  const [occurrence, setOccurrence] = useState<Occurrence | null>(null) // the scheduled reserve being recorded, if any
  const [editOpen, setEditOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const archived = isArchived(wallet)

  const header = <PageHeader title="Fund" level={level} onBack={onBack} backLabel={backLabel} />
  if (error && !data) return <>{header}{online ? <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{error}</State> : <State kind="empty">This fund isn&apos;t saved on this device yet. Connect to the internet to see it.</State>}</>
  if (!data) return <>{header}<State kind="loading">Loading fund…</State></>
  const figures = buildFunds(data, items, wallet.id)
  const view = figures.funds.find((f) => f.fund.id === fundId)
  if (!view) return <>{header}<State kind="empty">This fund no longer exists.</State></>

  const { fund } = view
  const accounts = projectAccounts(data, items, wallet.id)
  const account = accounts.find((a) => a.id === fund.account_id)
  const free = account ? freeOf(account.currentBalanceMinor, figures.byAccount.get(account.id) ?? 0) : 0
  const labels = data.labels ? new Map(data.labels) : null
  const itemNames = new Map(data.wishlist.map((i) => [i.id, i.name]))
  const eventNames = new Map(data.events.map((e) => [e.id, e.name]))
  const who = (id: string | null) => participantLabel(id, userId, labels)
  const isOwner = wallet.role === 'owner'
  const choices = linkChoices(data, fund.id)
  const assets = accounts.filter((a) => !isCreditType(a.type))
  const today = todayLocal()
  // Scheduled reserving (spec 12.3): the same functions as the Dashboard card and the notification centre. A snapshot saved before it has no schedule and no skips.
  const schedule = fundSchedule(fund)
  const mine = scheduledReserves([view], data.skips, today)
  const occurrences = [...mine.due, ...mine.upcoming]
  const nextDate = schedule ? nextScheduledDate(schedule, handledReserveKeys(view.entries, data.skips), fund.id, today) : null
  const skipped = skipsOfFund(data.skips, fund.id)

  // Spend from fund: the add-expense form with the fund's account; a fund linked to a wishlist item that is not bought yet opens Mark bought with both links.
  function spend() {
    const item = fund.wishlist_item_id ? data!.wishlist.find((i) => i.id === fund.wishlist_item_id) : undefined
    const open = item && isWishlistItemOpen(item) && !data!.boughtItemIds.includes(item.id)
    onSpend(open ? wishlistFundPrefill(item, fund, view!.reserved, today) : fundSpendPrefill(fund, view!.reserved, today))
  }

  async function run(action: () => Promise<void>, after?: () => void) {
    setBusy(true)
    setActionError(null)
    try {
      await action()
      after?.()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title={fund.name}
        level={level}
        onBack={onBack}
        backLabel={backLabel}
        actions={canWrite ? <Button variant="secondary" onClick={() => { setActionError(null); setEditOpen(true) }}>Edit</Button> : undefined}
      />
      {stale && <p role="status" className="note">{staleNote(checking)}</p>}
      {!online && <p className="note info">{NEEDS_CONNECTION}</p>}
      <FundCard view={view} accountName={account?.name ?? 'Unknown account'} creator={who(fund.created_by)} link={linkLabel(fund, itemNames, eventNames)}>
        <div className="actions rf-actions">
          <Button disabled={!canWrite || busy} onClick={() => { setActionError(null); setOccurrence(null); setEntryKind('reserve') }}>Reserve</Button>
          <Button variant="secondary" disabled={!canWrite || busy || view.reserved <= 0} onClick={() => { setActionError(null); setEntryKind('release') }}>Release</Button>
          <Button variant="secondary" disabled={!canSpendFrom(archived, view.reserved)} onClick={spend}>Spend from fund</Button>
        </div>
        {archived && <p className="note info">This wallet is archived, so nothing can be spent from the fund. Funds can still be changed.</p>}
        {account && <p className="rf-free">Free on {account.name}: <Money minor={free} />{free < 0 && <> · Over-reserved</>}</p>}
        {canDeleteFund(fund, userId, isOwner) && !confirmDelete && <div className="actions"><Button variant="ghost" className="text-danger" disabled={!canWrite || busy} onClick={() => { setActionError(null); setConfirmDelete(true) }}>Delete fund</Button></div>}
      </FundCard>
      {confirmDelete && (
        <div className="card ev-confirm" role="alertdialog" aria-label="Delete this fund?">
          <p>Delete this fund? Its entries are removed and its money is released. Your transactions and balances are not affected; expenses spent from it keep a note that they came from a deleted fund.</p>
          <div className="actions">
            <Button variant="danger" disabled={busy} onClick={() => void run(() => service!.remove(fund.id), onBack)}>Confirm delete</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {actionError && <p role="alert" className="error">{actionError}</p>}

      {(schedule || skipped.length > 0) && (
        <div className="card" data-testid="fund-schedule">
          <Section title="Scheduled reserve">
            {schedule ? <p className="rf-note"><strong>{scheduleText(schedule)}</strong></p> : <p className="ev-empty">No schedule.</p>}
            {schedule && view.progress?.full && <p className="note">Fully reserved: nothing is due while the target is met.</p>}
            {schedule && !view.progress?.full && occurrences.length === 0 && <p className="note">{nextDate ? `Next on ${formatDate(nextDate)}.` : 'The schedule has ended.'}</p>}
            {occurrences.length > 0 && (
              <ul className="rf-list">
                {occurrences.map((o) => (
                  <li key={o.date}>
                    <span className="rf-item"><strong>{formatDate(o.date)}{o.overdue && <> <Badge tone="over">Overdue</Badge></>}</strong><small>Suggested {formatPeso(o.suggested)}</small></span>
                    <span className="actions">
                      <Button disabled={!canWrite || busy} onClick={() => { setActionError(null); setOccurrence({ date: o.date, suggested: o.suggested }); setEntryKind('reserve') }} aria-label={`Reserve for ${formatDate(o.date)}`}>Reserve</Button>
                      <Button variant="secondary" disabled={!canWrite || busy} onClick={() => void run(async () => { await service!.skip(fund.id, o.date); await reload() })} aria-label={`Skip ${formatDate(o.date)}`}>Skip</Button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {mine.earlierTotal > 0 && <p className="note">and {mine.earlierTotal} earlier. Reserve or skip the ones above and the next older ones will appear.</p>}
            {skipped.length > 0 && (
              <>
                <h3 className="due-heading">Skipped</h3>
                <ul className="rf-list rf-skipped">
                  {skipped.map((k) => (
                    <li key={k.occurrence_date}>
                      <span className="rf-item"><strong>{formatDate(k.occurrence_date)}</strong></span>
                      <Button variant="ghost" disabled={!canWrite || busy} onClick={() => void run(async () => { await service!.unskip(fund.id, k.occurrence_date); await reload() })} aria-label={`Unskip ${formatDate(k.occurrence_date)}`}>Unskip</Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>
        </div>
      )}

      <div className="card">
        <Section title="Entries">
          {view.entries.length === 0 ? <p className="ev-empty">No entries yet. Reserve money to start.</p> : (
            <ul className="rf-list">
              {view.entries.map((e) => (
                <li key={e.id}>
                  <span className="rf-item"><strong>{e.kind === 'reserve' ? 'Reserved' : 'Released'}</strong><small>{formatDate(e.entry_date)} · {who(e.created_by)}{e.allocation_id ? ` · ${FROM_INCOME_PLAN}` : ''}{e.note ? ` · ${e.note}` : ''}</small></span>
                  <Money minor={e.amount_minor} prefix={e.kind === 'reserve' ? '+' : '−'} />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="card">
        <Section title="Spent from this fund">
          {view.expenses.length === 0 ? <p className="ev-empty">Nothing spent from this fund yet.</p> : (
            <ul className="rf-list">
              {view.expenses.map((t) => {
                const q = items.find((i) => i.id === t.id)
                const d = q ? describeSync(q.status === 'SYNCED' ? 'PENDING' : q.status, q.attempt_count > 0, q.last_error) : null
                return (
                  <li key={t.id}>
                    <span className="rf-item"><strong>{t.note?.trim() || 'Expense'}</strong><small>{formatDate(t.date)} · {who(t.paid_by_user_id)}</small>{d && <small>{d.text}</small>}</span>
                    <Money minor={t.amount_minor} prefix="−" />
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
      </div>

      {canWrite && service && (
        <>
          <EntryDialog
            open={entryKind !== null}
            onClose={() => setEntryKind(null)}
            kind={entryKind ?? 'reserve'}
            fundName={fund.name}
            cap={entryKind === 'release' ? view.reserved : free}
            occurrence={occurrence}
            save={async (v) => { await service.addEntry(fund.id, v); await reload() }}
          />
          <FundFormDialog
            open={editOpen}
            onClose={() => setEditOpen(false)}
            editing={fund}
            accounts={assets}
            items={choices.items}
            events={choices.events}
            accountLocked={view.expenses.length > 0 || data.linked.some((t) => t.reserved_fund_id === fund.id)}
            save={async (v) => { await service.update(fund.id, v); await reload() }}
          />
        </>
      )}
    </>
  )
}
