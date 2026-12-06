import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { createCategoryService } from '../categories/categoryService'
import { readThrough } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { categoriesKey } from '../offline/localFinance'

/**
 * Category id -> name for a wallet, from the same categories snapshot the Categories page keeps (network first, snapshot offline). null while
 * unknown (nothing loaded or saved): the pairwise detail then falls back to "Split expense". Names are display-only; a failure changes nothing else.
 */
export function useCategoryNames(userId: string, walletId: string): ReadonlyMap<string, string> | null {
  const { cache, online, syncedTick } = useOffline()
  const [names, setNames] = useState<ReadonlyMap<string, string> | null>(null)
  useEffect(() => {
    if (!supabase) return
    const service = createCategoryService(supabase)
    let live = true
    readThrough(cache, categoriesKey(userId, walletId), () => service.list(walletId)).then(
      (r) => live && setNames(new Map(r.data.map((c) => [c.id, c.name]))),
      () => {}, // no names: "Split expense"
    )
    return () => {
      live = false
    }
  }, [cache, userId, walletId, online, syncedTick])
  return names
}
