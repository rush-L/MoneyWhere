import type { SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createCategoryService } from '../categories/categoryService'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { withPendingChoices } from '../offline/outbox/eventChoiceOutbox'
import { memberLabels } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import { supabase } from '../../lib/supabase'
import { addDays } from '../../domain/finance'
import { createEventService, type EventTxRow } from './eventService'
import { normalizeEventSnapshot, type EventSnapshot } from './eventSnapshot'

export { eventLinks, eventRows, mayAdjust, normalizeEventSnapshot, pendingTransactionIds, type EventAccount, type EventSnapshot } from './eventSnapshot'

export const eventsKey = (userId: string, walletId: string) => `${userId}:events:${walletId}`

/** Days of rows read before the earliest start: the comparison with normal spending looks 90 days back (spec 12.2). */
export const BASELINE_LOOKBACK_DAYS = 90

/**
 * Network first, else this user's snapshot (an old one is completed by normalizeEventSnapshot). All-or-nothing, except the member
 * names (they only label the payers), so a failure there leaves the labels unknown ("Another member") instead of failing the page.
 * Reads the rows from 90 days before the first start to the last end, plus the expenses added to an event from outside that span.
 * ponytail: one read of every row in that span; move to a SQL aggregate if events get long.
 */
export function loadEventData(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, onSettled?: (r: ReadResult<EventSnapshot>) => void) {
  const norm = (r: ReadResult<EventSnapshot>): ReadResult<EventSnapshot> => ({ ...r, data: normalizeEventSnapshot(r.data) })
  return readThrough<EventSnapshot>(cache, eventsKey(userId, walletId), async () => {
    const svc = createEventService(client)
    const [events, categories, accounts, adjustments, adjusters, labels] = await Promise.all([
      svc.list(walletId),
      createCategoryService(client).list(walletId),
      svc.accounts(walletId),
      svc.adjustments(walletId),
      svc.adjusters(walletId),
      createMembershipService(client).listMembers(walletId).then((m): [string, string][] => [...memberLabels(m, userId)], () => null),
    ])
    let spend: EventTxRow[] = []
    if (events.length) {
      const first = events.reduce((a, e) => (e.startDate < a ? e.startDate : a), events[0]!.startDate)
      const last = events.reduce((a, e) => (e.endDate > a ? e.endDate : a), events[0]!.endDate)
      spend = await svc.spending(walletId, addDays(first, -BASELINE_LOOKBACK_DAYS), last)
      const have = new Set(spend.map((r) => r.id))
      const missing = [...new Set(adjustments.filter((a) => a.kind === 'added' && !have.has(a.transactionId)).map((a) => a.transactionId))]
      if (missing.length) spend = [...spend, ...(await svc.byIds(walletId, missing))]
    }
    return { events, categories, accounts, spend, labels, adjustments, adjusters, comparable: true }
  }, onSettled ? (r) => onSettled(norm(r)) : undefined).then(norm)
}

/**
 * Loads one wallet's event data: the saved snapshot first (marked stale) while the server is asked, reloaded after a sync or
 * when the connection returns. `reload()` after a change needs server data. The newest load wins. `data.adjustments` include this
 * device's waiting event choices (spec 14); `serverAdjustments` are the loaded ones alone (the base a new choice starts from).
 */
export function useEventData(walletId: string, userId: string) {
  const { cache, syncedTick, online, eventChoiceItems } = useOffline()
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
  const shown = useMemo(() => (data ? { ...data, adjustments: withPendingChoices(data.adjustments, eventChoiceItems, walletId) } : null), [data, eventChoiceItems, walletId])
  return { data: shown, serverAdjustments: data?.adjustments ?? null, stale, checking, error, reload }
}
