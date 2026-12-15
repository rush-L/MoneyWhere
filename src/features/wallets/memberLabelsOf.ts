import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { loadMembersSnapshot } from './membersSnapshot'
import { memberLabels } from './membership'
import { createMembershipService } from './membershipService'

/**
 * Member labels of several wallets by wallet id (null = not loaded yet or never saved), for the few places that name people of another wallet
 * than the one on screen (a settlement's wallet in the transfer's list, spec 9.6). Same network-first, snapshot fallback as `useWalletMembers`.
 */
export function useMemberLabelsOf(walletIds: readonly string[], userId: string, tick = 0): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const { cache } = useOffline()
  const svc = useMemo(() => (supabase ? createMembershipService(supabase) : null), [])
  const [byWallet, setByWallet] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map())
  const key = [...new Set(walletIds)].sort().join(',')
  useEffect(() => {
    if (!svc || !key) return
    let live = true
    for (const id of key.split(',')) {
      void loadMembersSnapshot(cache, svc, userId, id).then((r) => {
        if (live && r) setByWallet((prev) => new Map(prev).set(id, memberLabels(r.members, userId)))
      })
    }
    return () => { live = false }
  }, [svc, cache, userId, key, tick])
  return byWallet
}
