import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { countByTransaction, type Receipt } from './receipts'
import { createReceiptService } from './receiptService'

/**
 * The wallet's attached receipts (spec 9.7), online only: null while unknown (offline, loading, failed), so no receipt UI
 * shows a wrong count. Each load also cleans up receipts whose transaction was deleted (files first, then records).
 * `tick` reloads (e.g. after a sync); `reload()` too, resolving once the new list is in.
 */
export function useReceipts(walletId: string, online: boolean, tick: unknown) {
  const service = useMemo(() => (supabase ? createReceiptService(supabase) : null), [])
  const [state, setState] = useState<{ walletId: string; receipts: Receipt[] | null } | null>(null)
  const [bump, setBump] = useState<{ n: number; done: (() => void)[] }>({ n: 0, done: [] })

  useEffect(() => {
    if (!service || !online) return
    let live = true
    const waiting = bump.done
    service.list(walletId).then(
      (all) => {
        if (!live) return
        setState({ walletId, receipts: all.filter((r) => r.transactionId !== null) })
        if (all.some((r) => r.transactionId === null)) void service.cleanUpDetached(walletId, all)
      },
      () => { if (live) setState({ walletId, receipts: null }) }, // hidden rather than wrong
    ).finally(() => waiting.forEach((f) => f()))
    return () => { live = false }
  }, [service, walletId, online, tick, bump])

  const reload = useCallback(() => new Promise<void>((done) => setBump((b) => ({ n: b.n + 1, done: [done] }))), [])
  const receipts = online && state?.walletId === walletId ? state.receipts : null
  const counts = useMemo(() => (receipts ? countByTransaction(receipts) : null), [receipts])
  return { service, receipts, counts, reload }
}
