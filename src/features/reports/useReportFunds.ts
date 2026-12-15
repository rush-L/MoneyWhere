import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { FundsBaseline } from '../reserved/reserved'
import { loadFundsBaseline } from '../reserved/reservedData'

export interface ReportFunds {
  /** Each wallet's funds baseline (server, or this device's snapshot), once it loaded. */
  baselines: Record<string, FundsBaseline>
  /** Wallets whose baseline failed to load and has no snapshot. */
  failed: Record<string, true>
}

/**
 * The funds baseline of every selected wallet for the Reserved funds report (spec 13.1 report 16): the same read-through snapshot
 * the Dashboard saves. Each wallet loads on its own so one failure never hides the others, the newest load of a wallet wins, and
 * everything reloads after a sync and when `reloadKey` changes (Refresh / Retry). Fund changes are not broadcast.
 */
export function useReportFunds(walletIds: readonly string[], userId: string, reloadKey: number): ReportFunds {
  const { cache, syncedTick } = useOffline()
  const [baselines, setBaselines] = useState<Record<string, FundsBaseline>>({})
  const [failed, setFailed] = useState<Record<string, true>>({})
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
        setFailed((p) => ({ ...p, [id]: true }))
        return
      }
      const apply = (r: ReadResult<FundsBaseline>) => {
        if (!current()) return
        setBaselines((p) => ({ ...p, [id]: r.data }))
        setFailed((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)))
      }
      return loadFundsBaseline(cache, supabase, userId, id, initial ? apply : undefined).then(apply, () => {
        if (current()) setFailed((p) => ({ ...p, [id]: true }))
      })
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

  return { baselines, failed }
}
