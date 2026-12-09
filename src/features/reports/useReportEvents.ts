import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { loadEventData } from '../events/eventData'
import type { EventSnapshot } from '../events/eventSnapshot'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'

export interface ReportEvents {
  /** Each wallet's events snapshot (server, or this device's), once it loaded. */
  snapshots: Record<string, EventSnapshot>
  /** Wallets whose events failed to load and have no snapshot. */
  failed: Record<string, true>
}

/**
 * The events data of every selected wallet for the Events report (spec 13.1 report 17): the same read-through snapshot the Events
 * view saves. Each wallet loads on its own (one failure never hides the others), the newest load of a wallet wins, and everything
 * reloads after a sync and when `reloadKey` changes (Refresh / Retry). Event changes are not broadcast. Mirrors useReportFunds.
 */
export function useReportEvents(walletIds: readonly string[], userId: string, reloadKey: number): ReportEvents {
  const { cache, syncedTick } = useOffline()
  const [snapshots, setSnapshots] = useState<Record<string, EventSnapshot>>({})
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
      const apply = (r: ReadResult<EventSnapshot>) => {
        if (!current()) return
        setSnapshots((p) => ({ ...p, [id]: r.data }))
        setFailed((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== id)))
      }
      return loadEventData(cache, supabase, userId, id, initial ? apply : undefined).then(apply, () => {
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

  return { snapshots, failed }
}
