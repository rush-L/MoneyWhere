import type { SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import type { Account } from '../accounts/account'
import { createAccountService } from '../accounts/accountService'
import type { Category } from '../categories/category'
import { createCategoryService } from '../categories/categoryService'
import { createEventService } from '../events/eventService'
import type { WalletEvent } from '../events/events'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import { useOffline, useWatchWallet } from '../offline/hooks/OfflineProvider'
import { pendingIds } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { createTransactionService } from '../transactions/transactionService'
import { memberLabels } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import type { WishlistItem } from '../wishlist/wishlist'
import { createWishlistService } from '../wishlist/wishlistService'
import { fundsKey, reservedKey, type FundsBaseline } from './reserved'
import { createReservedFundService } from './reservedFundService'

/**
 * What the Reserved view and a fund's page read: the wallet's funds, entries and linked expenses (the baseline), its accounts (the
 * server balance; pending items are added by the projection), the wishlist items and events a fund can link to, the categories and
 * the member names. Saved per user and wallet for offline reading (spec 14). Pending outbox items are NOT in it.
 */
export interface ReservedSnapshot extends FundsBaseline {
  accounts: Account[]
  /** Pending outbox ids the server already had when this was saved (they are counted by the baseline). */
  confirmed: string[]
  categories: Category[]
  /** Wishlist items of this wallet; empty when they could not be loaded. */
  wishlist: WishlistItem[]
  boughtItemIds: string[]
  events: WalletEvent[]
  /** [userId, label] pairs of the wallet's current members; null when the member list could not be loaded. */
  labels: [string, string][] | null
}

/**
 * Network first, else this user's snapshot. All-or-nothing, except the parts that only label or prefill (member names, wishlist
 * items, events): a failure there leaves them empty / unknown instead of failing the page.
 */
export function loadReservedData(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, items: readonly OutboxItem[], onSettled?: (r: ReadResult<ReservedSnapshot>) => void) {
  return readThrough<ReservedSnapshot>(cache, reservedKey(userId, walletId), async () => {
    const funds = createReservedFundService(client)
    const [baseline, accounts, confirmed, categories, wishlist, bought, events, labels] = await Promise.all([
      funds.baseline(walletId),
      createAccountService(client).list(walletId),
      createTransactionService(client).existingIds(pendingIds(items, walletId)),
      createCategoryService(client).list(walletId),
      createWishlistService(client).list().then((l) => l.filter((i) => i.wallet_id === walletId), () => [] as WishlistItem[]),
      funds.boughtItemIds(walletId).catch(() => [] as string[]),
      createEventService(client).list(walletId).catch(() => [] as WalletEvent[]),
      createMembershipService(client).listMembers(walletId).then((m): [string, string][] => [...memberLabels(m, userId)], () => null),
    ])
    return { ...baseline, accounts, confirmed, categories, wishlist, boughtItemIds: bought, events, labels }
  }, onSettled)
}

/** Funds, entries and linked expenses only: what the Accounts page, a wishlist item and an event page need. Also saved by the Dashboard. */
export function loadFundsBaseline(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, onSettled?: (r: ReadResult<FundsBaseline>) => void) {
  return readThrough<FundsBaseline>(cache, fundsKey(userId, walletId), () => createReservedFundService(client).baseline(walletId), onSettled)
}

/**
 * Loads one snapshot: the saved one first (marked stale) while the server is asked, reloaded after a sync or when the connection
 * returns. `reload()` after a change needs server data. The newest load wins.
 */
export function useSnapshot<T>(walletId: string, run: (cache: Cache | null, client: SupabaseClient, items: readonly OutboxItem[], onSettled?: (r: ReadResult<T>) => void) => Promise<ReadResult<T>>) {
  const { cache, syncedTick, online, items } = useOffline()
  useWatchWallet(walletId)
  const seq = useRef(0)
  const tick0 = useRef(syncedTick)
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const [data, setData] = useState<T | null>(null)
  const [stale, setStale] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(
    (swr = false) => {
      if (!supabase) return Promise.resolve()
      const n = ++seq.current
      const apply = (r: ReadResult<T>) => {
        if (n !== seq.current) return
        setData(r.data)
        setStale(r.stale)
        setChecking(!!r.revalidating)
        setError(null)
      }
      return run(cache, supabase, itemsRef.current, swr ? apply : undefined).then(apply, (e: Error) => {
        if (n === seq.current) setError(e.message)
      })
    },
    [cache, run],
  )
  useEffect(() => {
    void load(syncedTick === tick0.current)
  }, [load, syncedTick, online])
  const reload = useCallback(() => load(), [load])
  return { data, stale, checking, error, reload }
}

export function useReservedData(walletId: string, userId: string) {
  const run = useCallback((cache: Cache | null, client: SupabaseClient, items: readonly OutboxItem[], onSettled?: (r: ReadResult<ReservedSnapshot>) => void) => loadReservedData(cache, client, userId, walletId, items, onSettled), [userId, walletId])
  return useSnapshot<ReservedSnapshot>(walletId, run)
}

export function useFundsBaseline(walletId: string, userId: string) {
  const run = useCallback((cache: Cache | null, client: SupabaseClient, _items: readonly OutboxItem[], onSettled?: (r: ReadResult<FundsBaseline>) => void) => loadFundsBaseline(cache, client, userId, walletId, onSettled), [userId, walletId])
  return useSnapshot<FundsBaseline>(walletId, run)
}
