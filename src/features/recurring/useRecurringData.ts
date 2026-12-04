import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { loadRecurringData, type RecurringData } from './recurringData'

/**
 * Loads the wallet's recurring data: the saved snapshot first (marked stale) while the server is asked, reloaded after
 * a sync or when the connection returns. `reload()` after a change needs server data (it falls back to the snapshot
 * only when offline). The newest load wins.
 */
export function useRecurringData(walletId: string, userId: string) {
  const { cache, syncedTick, online } = useOffline()
  const seq = useRef(0)
  const tick0 = useRef(syncedTick)
  const [data, setData] = useState<RecurringData | null>(null)
  const [stale, setStale] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    (swr = false) => {
      if (!supabase) return Promise.resolve()
      const n = ++seq.current
      const apply = (r: ReadResult<RecurringData>) => {
        if (n !== seq.current) return
        setData(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setError(null)
      }
      return loadRecurringData(cache, supabase, userId, walletId, swr ? apply : undefined).then(apply, (e: Error) => {
        if (n === seq.current) setError(e.message)
      })
    },
    [cache, userId, walletId],
  )
  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick, online])
  const reload = useCallback(() => load(), [load])
  return { data, stale, checking, error, reload }
}
