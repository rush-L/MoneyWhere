import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { IncomePlansBaseline } from '../incomePlans/incomePlans'
import { loadIncomePlans } from '../incomePlans/incomePlansData'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { loadRecurringData, type RecurringData } from '../recurring/recurringData'

export interface ReportSchedules {
  /** Each wallet's recurring snapshot (rules, skips, links, installment plans), once it loaded. */
  recurring: Record<string, RecurringData>
  /** Each wallet's income plans, once they loaded. */
  plans: Record<string, IncomePlansBaseline>
  /** Wallets whose recurring data / income plans failed to load and have no snapshot. */
  failedRecurring: Record<string, true>
  failedPlans: Record<string, true>
}

/**
 * The scheduled items behind the Forecast (spec 13.1 report 18): per selected wallet the Upcoming & due snapshot (rules, skips, links, installment
 * plans) and the income plans, both read through to this device's snapshot. Each wallet and each kind loads on its own, so one failure never hides
 * the rest; the newest load wins; everything reloads after a sync and when `reloadKey` changes (Refresh / Retry). Rule and plan changes are not broadcast.
 */
export function useReportSchedules(walletIds: readonly string[], userId: string, reloadKey: number): ReportSchedules {
  const { cache, syncedTick } = useOffline()
  const [recurring, setRecurring] = useState<Record<string, RecurringData>>({})
  const [plans, setPlans] = useState<Record<string, IncomePlansBaseline>>({})
  const [failedRecurring, setFailedRecurring] = useState<Record<string, true>>({})
  const [failedPlans, setFailedPlans] = useState<Record<string, true>>({})
  const seqs = useRef(new Map<string, number>())
  const started = useRef(new Set<string>())
  const idsRef = useRef(walletIds)
  useEffect(() => {
    idsRef.current = walletIds
  }, [walletIds])

  const load = useCallback(
    (id: string, initial: boolean) => {
      const n = (seqs.current.get(id) ?? 0) + 1
      seqs.current.set(id, n)
      const current = () => seqs.current.get(id) === n
      if (!supabase) {
        setFailedRecurring((p) => ({ ...p, [id]: true }))
        setFailedPlans((p) => ({ ...p, [id]: true }))
        return
      }
      const without = (p: Record<string, true>) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)) as Record<string, true>
      const applyRecurring = (r: ReadResult<RecurringData>) => {
        if (!current()) return
        setRecurring((p) => ({ ...p, [id]: r.data }))
        setFailedRecurring(without)
      }
      const applyPlans = (r: ReadResult<IncomePlansBaseline>) => {
        if (!current()) return
        setPlans((p) => ({ ...p, [id]: r.data }))
        setFailedPlans(without)
      }
      return Promise.all([
        loadRecurringData(cache, supabase, userId, id, initial ? applyRecurring : undefined).then(applyRecurring, () => {
          if (current()) setFailedRecurring((p) => ({ ...p, [id]: true }))
        }),
        loadIncomePlans(cache, supabase, userId, id, initial ? applyPlans : undefined).then(applyPlans, () => {
          if (current()) setFailedPlans((p) => ({ ...p, [id]: true }))
        }),
      ])
    },
    [cache, userId],
  )

  const key = walletIds.join(',')
  useEffect(() => {
    for (const id of key === '' ? [] : key.split(',')) {
      if (started.current.has(id)) continue
      started.current.add(id)
      void load(id, true)
    }
  }, [key, load])
  const first = useRef({ tick: syncedTick, reload: reloadKey })
  useEffect(() => {
    if (syncedTick === first.current.tick && reloadKey === first.current.reload) return
    for (const id of idsRef.current) void load(id, false)
  }, [syncedTick, reloadKey, load])

  return useMemo(() => ({ recurring, plans, failedRecurring, failedPlans }), [recurring, plans, failedRecurring, failedPlans])
}
