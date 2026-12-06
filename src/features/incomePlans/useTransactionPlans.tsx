import { useMemo, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import type { Category } from '../categories/category'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { TransactionRow } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { AllocationDialog, type IncomeRef } from './AllocationDialog'
import { createIncomePlanService } from './incomePlanService'
import { allocationBadge, type Allocation } from './incomePlans'
import { useIncomePlans } from './incomePlansData'
import { categoryChoices } from './LineEditor'

/**
 * Income plans in the transaction list (spec 12.4): the "Plan · name" marker, and Plan this income / Edit plan / Remove plan on an income
 * that is saved on the server with no pending outbox item. Writes need a connection and confirmed data, and are never queued. Allowed in an
 * archived wallet. The server decides who may do what; the buttons only follow it.
 */
export function useTransactionPlans({ wallet, userId, categories, fundNames, onNotice }: { wallet: Wallet; userId: string; categories: readonly Category[]; fundNames: Record<string, string> | undefined; onNotice: (m: string) => void }) {
  const { online, items } = useOffline()
  const plans = useIncomePlans(wallet.id, userId)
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
    return confirm === a.id ? (
      <>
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
        save={async (planId, lines) => { await service.apply(applyTo!.id, planId, lines); onNotice('Plan applied to this income.'); await plans.reload() }}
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

  return { badge, actions, dialogs }
}
