import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { ReadResult } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import type { WishlistSnapshot } from './wishlist'
import { loadWishlistData } from './wishlistData'

/**
 * Loads the Wishlist tab: the saved snapshot first (marked stale) while the server is asked, reloaded after a sync or when
 * the connection returns. `reload()` after a change needs server data. The newest load wins.
 */
export function useWishlistData(userId: string) {
  const { cache, syncedTick, online, items } = useOffline()
  const seq = useRef(0)
  const tick0 = useRef(syncedTick)
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const [data, setData] = useState<WishlistSnapshot | null>(null)
  const [stale, setStale] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    (swr = false) => {
      if (!supabase) return Promise.resolve()
      const n = ++seq.current
      const apply = (r: ReadResult<WishlistSnapshot>) => {
        if (n !== seq.current) return
        setData(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setError(null)
      }
      return loadWishlistData(cache, supabase, userId, itemsRef.current, swr ? apply : undefined).then(apply, (e: Error) => {
        if (n === seq.current) setError(e.message)
      })
    },
    [cache, userId],
  )
  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick, online])
  const reload = useCallback(() => load(), [load])
  return { data, stale, checking, error, reload }
}
