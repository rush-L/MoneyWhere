import { useMemo, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { isCreditType, type Account } from '../accounts/account'
import type { Category } from '../categories/category'
import { buildFunds, freeOf } from '../reserved/reserved'
import { useFundsBaseline } from '../reserved/reservedData'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { TransactionRow } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { AllocationDialog, type IncomeRef, type ReserveContext } from './AllocationDialog'
import { createIncomePlanService } from './incomePlanService'
import { allocationBadge, reservedFromAllocation, reserveKeepNote, type Allocation, type ReserveFundInfo } from './incomePlans'
import { useIncomePlans } from './incomePlansData'
import { categoryChoices } from './LineEditor'

/**
 * Income plans in the transaction list (spec 12.4): the "Plan · name" marker, and Plan this income / Edit plan / Remove plan on an income
 * that is saved on the server with no pending outbox item. Writes need a connection and confirmed data, and are never queued. Allowed in an
 * archived wallet. The server decides who may do what; the buttons only follow it.
 */
export function useTransactionPlans({ wallet, userId, categories, fundNames, accounts, onNotice }: { wallet: Wallet; userId: string; categories: readonly Category[]; fundNames: Record<string, string> | undefined; accounts: readonly Account[]; onNotice: (m: string) => void }) {
  const { online, items } = useOffline()
  const plans = useIncomePlans(wallet.id, userId)
  const fundsData = useFundsBaseline(wallet.id, userId) // Reserve now (spec 12.4): fund accounts, Free money, and the Remove plan note
  const service = useMemo(() => (supabase ? createIncomePlanService(supabase) : null), [])
  const [applyTo, setApplyTo] = useState<IncomeRef | null>(null)
  const [editing, setEditing] = useState<Allocation | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const data = plans.data
  const byTx = useMemo(() => new Map((data?.allocations ?? []).map((a) => [a.transaction_id, a])), [data])
  const live = online && !plans.stale && !!data && !!service
  const choices = useMemo(() => categoryChoices(categories), [categories])
  const funds = useMemo(() => Object.entries(fundNames ?? {}).map(([id, name]) => ({ id, name })), [fundNames])
  const mayManage = (a: Allocation) => wallet.role === 'owner' || (a.created_by !== null && a.created_by === userId)

  // Free money per asset account = balance (pending outbox items counted, as passed in) - Reserved on it; the reserve form's cap (spec 12.3).
  // Only from server-fresh fund data: Apply is online only, and a stale baseline could under-count what is reserved.
  const reserve = useMemo((): ReserveContext | null => {
    const b = fundsData.data
    if (!b || fundsData.stale) return null
    const byAccount = buildFunds(b, items, wallet.id).byAccount
    const assets = accounts.filter((a) => !isCreditType(a.type))
    const free = new Map(assets.map((a) => [a.id, freeOf(a.currentBalanceMinor, byAccount.get(a.id) ?? 0)]))
    const names = new Map(assets.map((a) => [a.id, a.name]))
    const funds = new Map<string, ReserveFundInfo>(b.funds.filter((f) => names.has(f.account_id)).map((f) => [f.id, { name: f.name, accountId: f.account_id, accountName: names.get(f.account_id)! }]))
    return { funds, free }
  }, [fundsData.data, fundsData.stale, items, wallet.id, accounts])
  const keptReserve = (a: Allocation) => (fundsData.data ? reservedFromAllocation(fundsData.data.entries, a.id) : 0)

  /** "Plan · name", "Plan" (started blank) or null. Shown whenever the baseline is known. */
  const badge = (t: TransactionRow): string | null => {
    const a = byTx.get(t.id)
    return t.type === 'income' && a ? allocationBadge(a) : null
  }

  const actions = (t: TransactionRow & { sync?: unknown }): ReactNode => {
    if (t.type !== 'income' || !live || t.sync || items.some((i) => i.id === t.id)) return null
    const a = byTx.get(t.id)
    if (!a) {
      return <Button variant="secondary" onClick={() => { setError(null); setApplyTo({ id: t.id, amount_minor: t.amount_minor, date: t.date }) }}>Plan this income</Button>
    }
    if (!mayManage(a)) return null
    const kept = confirm === a.id ? keptReserve(a) : 0
    return confirm === a.id ? (
      <>
        {kept > 0 && <p className="note info">{reserveKeepNote(kept)}</p>}
        <Button variant="danger" disabled={busy} onClick={() => void remove(a)}>Confirm remove</Button>
        <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
      </>
    ) : (
      <>
        <Button variant="secondary" onClick={() => { setError(null); setEditing(a) }}>Edit plan</Button>
        <Button variant="ghost" className="text-danger" onClick={() => setConfirm(a.id)}>Remove plan</Button>
      </>
    )
  }

  async function remove(a: Allocation) {
    if (!service) return
    setBusy(true)
    setError(null)
    try {
      await service.removeAllocation(a.id)
      setConfirm(null)
      onNotice('Plan removed from this income.')
      await plans.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const dialogs = service && (
    <>
      {error && <p role="alert" className="error">{error}</p>}
      <AllocationDialog
        open={applyTo !== null}
        onClose={() => setApplyTo(null)}
        income={applyTo}
        plans={data?.plans ?? []}
        categories={choices}
        funds={funds}
        reserve={reserve}
        save={async (planId, lines, fundIds) => {
          await service.applyAndReserve(applyTo!.id, planId, lines, fundIds)
          onNotice(fundIds.length > 0 ? 'Plan applied to this income and the money reserved.' : 'Plan applied to this income.')
          await Promise.all([plans.reload(), fundIds.length > 0 ? fundsData.reload() : null])
        }}
      />
      <AllocationDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        income={editing ? { id: editing.income.id, amount_minor: editing.income.amount_minor, date: editing.income.date } : null}
        allocation={editing}
        plans={data?.plans ?? []}
        categories={choices}
        funds={funds}
        save={async (_p, lines) => { await service.updateAllocation(editing!.id, lines); onNotice('Plan saved for this income.'); await plans.reload() }}
      />
    </>
  )

  /** The name of one of the wallet's plans, or null when it is not known on this device. */
  const planName = (id: string): string | null => data?.plans.find((p) => p.id === id)?.name ?? null

  return { badge, actions, dialogs, planName }
}
