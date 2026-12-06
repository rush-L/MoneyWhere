import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { membersKey, type Cache } from '../offline/db/cache'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { memberLabels, type Member } from './membership'
import { createMembershipService, type MembershipService } from './membershipService'

/**
 * The wallet's current members, saved per user and wallet whenever the list loads (spec 14, Split mode), so the offline expense form can offer them.
 * Network first; a failed or offline read falls back to the snapshot (`fromSnapshot`: it may be out of date, and the server re-checks on sync).
 * null = never saved on this device. The snapshot is removed on sign-out with every other one.
 */
export async function loadMembersSnapshot(cache: Cache | null, svc: Pick<MembershipService, 'listMembers'>, userId: string, walletId: string): Promise<{ members: Member[]; fromSnapshot: boolean } | null> {
  const key = membersKey(userId, walletId)
  try {
    if (navigator.onLine === false) throw new Error('offline')
    const members = await svc.listMembers(walletId)
    cache?.put(key, members).catch((e) => console.error('[offline] cache write failed', e))
    return { members, fromSnapshot: false }
  } catch {
    const saved = cache ? await cache.get<Member[]>(key).catch(() => null) : null
    return saved ? { members: saved, fromSnapshot: true } : null
  }
}

/** Members of one wallet for the Split section and the Balances view; reloads when `tick` changes (a sync or a Realtime change). */
export function useWalletMembers(walletId: string, userId: string, tick = 0) {
  const { cache } = useOffline()
  const svc = useMemo(() => (supabase ? createMembershipService(supabase) : null), [])
  const [state, setState] = useState<{ walletId: string; members: Member[] | null; fromSnapshot: boolean } | null>(null)
  useEffect(() => {
    if (!svc) return
    let live = true
    void loadMembersSnapshot(cache, svc, userId, walletId).then((r) => {
      if (!live) return
      // A refresh that failed keeps the live list we already have (never replaced by an older saved one).
      setState((prev) => (prev && prev.walletId === walletId && !prev.fromSnapshot && prev.members && (!r || r.fromSnapshot) ? prev : { walletId, members: r?.members ?? null, fromSnapshot: r?.fromSnapshot ?? false }))
    })
    return () => { live = false }
  }, [svc, cache, userId, walletId, tick])
  const current = state && state.walletId === walletId ? state : null
  const members = current?.members ?? null
  const labels = useMemo(() => (members ? memberLabels(members, userId) : null), [members, userId])
  return { members, labels, fromSnapshot: current?.fromSnapshot ?? false, loaded: current !== null }
}
