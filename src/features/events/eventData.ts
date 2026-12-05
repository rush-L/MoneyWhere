import type { SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createCategoryService } from '../categories/categoryService'
import type { Category } from '../categories/category'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import type { OutboxItem } from '../offline/outbox/outbox'
import { localSpend } from '../offline/outbox/projection'
import { memberLabels } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import { supabase } from '../../lib/supabase'
import { createEventService, type EventTxRow } from './eventService'
import type { EventTx, WalletEvent } from './events'

/**
 * What the Events view, an event's summary and the Dashboard card read: the wallet's events, its categories, the expense and
 * income rows spanning the events (server baseline) and the member names for the payer list (null = could not be loaded).
 * Saved per user and wallet for offline reading (spec 14). Pending outbox items are NOT in it: see eventRows.
 */
export interface EventSnapshot {
  events: WalletEvent[]
  categories: Category[]
  spend: EventTxRow[]
  /** [userId, label] pairs of the wallet's current members; null when the member list could not be loaded. */
  labels: [string, string][] | null
}

export const eventsKey = (userId: string, walletId: string) => `${userId}:events:${walletId}`

/**
 * Network first, else this user's snapshot. All-or-nothing, except the member names (they only label the payers), so a
 * failure there leaves the labels unknown ("Another member") instead of failing the page.
 * ponytail: one read of every row between the first start and the last end; move to a SQL aggregate if events get long.
 */
export function loadEventData(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, onSettled?: (r: ReadResult<EventSnapshot>) => void) {
  return readThrough<EventSnapshot>(cache, eventsKey(userId, walletId), async () => {
    const svc = createEventService(client)
    const [events, categories, labels] = await Promise.all([
      svc.list(walletId),
      createCategoryService(client).list(walletId),
      createMembershipService(client).listMembers(walletId).then((m): [string, string][] => [...memberLabels(m, userId)], () => null),
    ])
    const spend = events.length ? await svc.spending(walletId, events.reduce((a, e) => (e.startDate < a ? e.startDate : a), events[0]!.startDate), events.reduce((a, e) => (e.endDate > a ? e.endDate : a), events[0]!.endDate)) : []
    return { events, categories, spend, labels }
  }, onSettled)
}

/**
 * The server rows plus this device's pending outbox items, through the SAME projection Budgets use (BLOCKED and CONFLICT never
 * count, a synced row counts once). Pending rows are full transaction rows, so they carry the payer too.
 */
export const eventRows = (s: EventSnapshot, items: readonly OutboxItem[], walletId: string): EventTx[] =>
  localSpend(s.spend, [], items, walletId) as EventTx[]

/**
 * Loads one wallet's event data: the saved snapshot first (marked stale) while the server is asked, reloaded after a sync or
 * when the connection returns. `reload()` after a change needs server data. The newest load wins.
 */
export function useEventData(walletId: string, userId: string) {
  const { cache, syncedTick, online } = useOffline()
  useWatchWallet(walletId)
  const seq = useRef(0)
  const tick0 = useRef(syncedTick)
  const [data, setData] = useState<EventSnapshot | null>(null)
  const [stale, setStale] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    (swr = false) => {
      if (!supabase) return Promise.resolve()
      const n = ++seq.current
      const apply = (r: ReadResult<EventSnapshot>) => {
        if (n !== seq.current) return
        setData(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setError(null)
      }
      return loadEventData(cache, supabase, userId, walletId, swr ? apply : undefined).then(apply, (e: Error) => {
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
