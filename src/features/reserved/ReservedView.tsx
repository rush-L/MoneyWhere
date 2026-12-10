import { useMemo, useState, type ReactNode } from 'react'
import { availableToSpend, walletTotals } from '../../domain/finance'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { PageHeader } from '../../ui/PageHeader'
import { State } from '../../ui/State'
import { isCreditType } from '../accounts/account'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { FundEntryIssues } from './FundEntryIssues'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { projectAccounts } from '../offline/localFinance'
import { staleNote, syncCounts } from '../offline/syncLabels'
import { participantLabel } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { FundFormDialog } from './FundFormDialog'
import { ReservedOverview } from './ReservedOverview'
import { buildFunds, freeOf, linkLabel, NEEDS_CONNECTION } from './reserved'
import { useReservedData, type ReservedSnapshot } from './reservedData'
import { createReservedFundService } from './reservedFundService'

/** Online and showing confirmed server data: the only time fund writes are offered (the server decides anyway). Allowed in an archived wallet, like budgets. */
export const useCanWriteFunds = (stale: boolean) => {
  const { online } = useOffline()
  return online && !stale
}

/** Wishlist items and events that are still free to link (no fund yet), plus the one a fund being edited already has. */
export const linkChoices = (data: Pick<ReservedSnapshot, 'wishlist' | 'events' | 'funds'>, currentFundId?: string) => {
  const takenItems = new Set(data.funds.filter((f) => f.id !== currentFundId).map((f) => f.wishlist_item_id))
  const takenEvents = new Set(data.funds.filter((f) => f.id !== currentFundId).map((f) => f.event_id))
  return { items: data.wishlist.filter((i) => !takenItems.has(i.id)), events: data.events.filter((e) => !takenEvents.has(e.id)) }
}

/** The Reserved view of the Budgets tab (spec 12.3). */
export function ReservedView({ wallet, userId, onOpen, viewSwitch, onBack }: { wallet: Wallet; userId: string; onOpen: (id: string) => void; viewSwitch: ReactNode; onBack?: () => void }) {
  const { items, online, fundEntryItems = NO_ENTRY_ITEMS } = useOffline()
  const { data, stale, checking, error, reload } = useReservedData(wallet.id, userId)
  const service = useMemo(() => (supabase ? createReservedFundService(supabase) : null), [])
  const [formOpen, setFormOpen] = useState(false)
  const canWrite = useCanWriteFunds(stale)

  const accounts = data ? projectAccounts(data, items, wallet.id) : []
  const figures = data ? buildFunds(data, items, wallet.id, fundEntryItems) : null
  const assets = accounts.filter((a) => !isCreditType(a.type))
  const totals = walletTotals(accounts)
  const labels = data?.labels ? new Map(data.labels) : null
  const itemNames = new Map((data?.wishlist ?? []).map((i) => [i.id, i.name]))
  const eventNames = new Map((data?.events ?? []).map((e) => [e.id, e.name]))
  const unsynced = syncCounts(items, wallet.id).counted
  const unsyncedEntries = syncCounts(fundEntryItems, wallet.id).counted
  const choices = data ? linkChoices(data) : { items: [], events: [] }

  return (
    <>
      <PageHeader
        title={onBack ? `${wallet.name} · Budgets` : 'Budgets'}
        level={onBack ? 1 : 2}
        onBack={onBack}
        backLabel="Dashboard"
        actions={canWrite && assets.length > 0 ? <Button className="add-desktop" onClick={() => setFormOpen(true)}>+ Add fund</Button> : undefined}
      />
      {canWrite && assets.length > 0 && <button type="button" className="fab" aria-label="Add reserved fund" onClick={() => setFormOpen(true)}>+</button>}
      {viewSwitch}
      {error && online && <State kind="error" action={<Button onClick={() => void reload()}>Retry</Button>}>{error}</State>}
      {!data && !error && online && <State kind="loading">Loading reserved funds…</State>}
      {!data && !online && <State kind="empty">Reserved funds aren&apos;t available offline yet. Connect to the internet to see them.</State>}
      {stale && data && <p role="status" className="note">{staleNote(checking)}</p>}
      {!online && data && <p className="note info">{NEEDS_CONNECTION}</p>}
      {unsynced > 0 && data && <p role="status" className="note info">Includes {unsynced} transaction change{unsynced === 1 ? '' : 's'} not yet saved to the server.</p>}
      {unsyncedEntries > 0 && data && <p role="status" className="note info">Includes {unsyncedEntries} reserve or release entr{unsyncedEntries === 1 ? 'y' : 'ies'} not yet saved to the server.</p>}
      <FundEntryIssues walletId={wallet.id} fundName={(id) => data?.funds.find((f) => f.id === id)?.name ?? null} />
      {data && figures && figures.funds.length === 0 && (
        <State kind="empty" action={canWrite && assets.length > 0 ? <Button onClick={() => setFormOpen(true)}>Add your first fund</Button> : undefined}>
          {assets.length === 0 ? 'Add a cash, e-wallet or bank account first. A reserved fund sets money aside on one of them.' : 'No reserved funds yet. A fund sets money aside for something, like Christmas or a laptop, without moving it.'}
        </State>
      )}
      {data && figures && figures.funds.length > 0 && (
        <ReservedOverview
          totalBalance={totals.totalBalance}
          reserved={figures.reserved}
          available={availableToSpend(totals.totalBalance, figures.reserved)}
          accounts={assets.map((a) => { const r = figures.byAccount.get(a.id) ?? 0; return { id: a.id, name: a.name, balance: a.currentBalanceMinor, reserved: r, free: freeOf(a.currentBalanceMinor, r) } })}
          funds={figures.funds}
          accountName={(id) => accounts.find((a) => a.id === id)?.name ?? 'Unknown account'}
          creator={(v) => participantLabel(v.fund.created_by, userId, labels)}
          link={(v) => linkLabel(v.fund, itemNames, eventNames)}
          onOpen={onOpen}
        />
      )}
      {canWrite && data && service && (
        <FundFormDialog
          open={formOpen}
          onClose={() => setFormOpen(false)}
          editing={null}
          accounts={assets}
          items={choices.items}
          events={choices.events}
          accountLocked={false}
          save={async (v) => { await service.create(wallet.id, v); await reload() }}
        />
      )}
    </>
  )
}
