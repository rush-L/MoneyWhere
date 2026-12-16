import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { loadBaseline } from './notificationData'
import { activityOnOpen, createNotificationService, loadReadState, saveReadState } from './notificationService'
import { deliverAlert } from './deviceAlertService'
import { newForAlert, settleAlerts } from './deviceAlerts'
import { nextWakeMs, REMINDERS_CHANGED } from './reminders'
import { buildNotifications, settleRead, unreadNotices, type ActivityState, type Baseline, type Notice, type ReadState } from './notifications'

/** Visibility returns inside this window do not reload (the data was just loaded); opening the centre and syncs always do. */
const MIN_RELOAD_MS = 10_000

/**
 * Notification centre state (spec 16). Computed when the app opens, when the user returns to it, after a sync or
 * Realtime change (syncedTick), when the centre opens, and from one timer at the log reminder time or next midnight (spec 16, Reminders). Pending outbox items are applied live by
 * buildNotifications, so a queued confirmation drops its notification at once, like the Upcoming & due card.
 */
export function useNotifications(userId: string) {
  const { cache, items, fundEntryItems = NO_ENTRY_ITEMS, syncedTick, online } = useOffline()
  const service = useMemo(() => (supabase ? createNotificationService(supabase) : null), [])
  const [read, setRead] = useState<ReadState | null>(null) // null until this user's record has been read
  const [baseline, setBaseline] = useState<Baseline | null>(null)
  const [open, setOpen] = useState(false)
  const [openedWith, setOpenedWith] = useState<ReadonlySet<string>>(new Set()) // keys already read when the centre opened: the rest are "New"
  const [activity, setActivity] = useState<ActivityState>({ kind: 'idle' })
  const itemsRef = useRef(items)
  const entryItemsRef = useRef(fundEntryItems)
  const readRef = useRef(read)
  const baselineRef = useRef<Baseline | null>(null)
  const openRef = useRef(open)
  const onlineRef = useRef(online)
  const persisted = useRef<ReadState | null>(null)
  const scopeRef = useRef<{ live: boolean }>({ live: false }) // liveness of this (cache, userId); false once signed out, unmounted or switched
  const loadSeq = useRef(0)
  const openSeq = useRef(0)
  const loadedAt = useRef(0)
  useEffect(() => {
    itemsRef.current = items
    entryItemsRef.current = fundEntryItems
    readRef.current = read
    baselineRef.current = baseline
    openRef.current = open
    onlineRef.current = online
  }, [items, fundEntryItems, read, baseline, open, online])

  useEffect(() => {
    const scope = { live: true }
    scopeRef.current = scope
    return () => {
      scope.live = false
    }
  }, [cache, userId])

  // Prune cleared keys, start last seen on a first look and, while the centre is open, mark what is shown as read. Runs
  // from loads and open / close (never from an effect), so the read record only changes when something was computed.
  // Device alerts (spec 16): every newly listed key is considered once on this device and recorded as alerted whatever
  // happens next; deliverAlert shows one only while the app is hidden, alerts are on and the group is not muted.
  const alert = useCallback((fresh: readonly Notice[]) => {
    if (fresh.length === 0) return
    const scope = scopeRef.current
    deliverAlert(cache, userId, fresh, () => scope.live).catch((e) => console.error('[notifications] could not show a device alert', e))
  }, [cache, userId])

  const settle = useCallback((b: Baseline, isOpen: boolean) => {
    const c = buildNotifications(b, itemsRef.current, entryItemsRef.current)
    const now = new Date().toISOString()
    const cur = readRef.current
    setRead((prev) => (prev ? settleAlerts(settleRead(prev, c, isOpen, now), c.notices) : prev))
    if (cur && !isOpen) alert(newForAlert(cur, c.notices))
  }, [alert])

  useEffect(() => {
    let live = true
    void loadReadState(cache, userId).then((s) => {
      if (!live) return
      persisted.current = s
      const b = baselineRef.current // a load that finished before the record was read is settled now
      if (!b) return setRead(s)
      const c = buildNotifications(b, itemsRef.current, entryItemsRef.current)
      setRead(settleAlerts(settleRead(s, c, openRef.current, new Date().toISOString()), c.notices))
      if (!openRef.current) alert(newForAlert(s, c.notices))
    })
    return () => {
      live = false
    }
  }, [cache, userId, alert])

  const refresh = useCallback(async (): Promise<Baseline | null> => {
    if (!supabase) return null
    const n = ++loadSeq.current // newest load wins
    const scope = scopeRef.current
    loadedAt.current = Date.now()
    const b = await loadBaseline(cache, supabase, userId, itemsRef.current, new Date(), onlineRef.current)
    if (n === loadSeq.current && scope.live) {
      baselineRef.current = b
      setBaseline(b)
      settle(b, openRef.current)
    }
    return b
  }, [cache, userId, settle])

  useEffect(() => {
    void refresh()
  }, [refresh, syncedTick]) // app open (mount) and after a sync / Realtime change
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > MIN_RELOAD_MS) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])
  // Reminders (spec 16): a settings change on Profile recomputes at once; one timer recomputes at the log reminder time or the next midnight.
  useEffect(() => {
    const onChanged = () => void refresh()
    window.addEventListener(REMINDERS_CHANGED, onChanged)
    return () => window.removeEventListener(REMINDERS_CHANGED, onChanged)
  }, [refresh])
  const settings = baseline?.reminders
  useEffect(() => {
    if (!settings) return
    const id = window.setTimeout(() => void refresh(), nextWakeMs(settings, new Date()))
    return () => window.clearTimeout(id)
  }, [settings, refresh, baseline])

  const computed = useMemo(() => (baseline ? buildNotifications(baseline, items, fundEntryItems) : null), [baseline, items, fundEntryItems])

  useEffect(() => {
    if (!read || read === persisted.current) return
    persisted.current = read
    const scope = scopeRef.current
    saveReadState(cache, userId, read, () => scope.live).catch((e) => console.error('[notifications] could not save read state', e))
  }, [read, cache, userId])

  const openCentre = useCallback(async () => {
    const n = ++openSeq.current
    const scope = scopeRef.current
    const prev = readRef.current?.lastSeen ?? null
    setOpenedWith(new Set(readRef.current?.readKeys ?? []))
    openRef.current = true
    setOpen(true)
    if (baselineRef.current) settle(baselineRef.current, true) // what is listed now is read at once; the reload below settles anything new
    setActivity({ kind: 'loading' })
    const b = await refresh()
    if (n !== openSeq.current || !scope.live) return
    const r = await activityOnOpen(service, { userId, wallets: (b?.wallets ?? []).map((w) => w.wallet), lastSeen: prev, online: onlineRef.current, now: new Date().toISOString() })
    if (n !== openSeq.current || !scope.live) return
    setActivity(r.activity)
    const moved = r.lastSeen
    if (moved) setRead((p) => (p ? { ...p, lastSeen: moved } : p)) // moves only after the activity was actually fetched: nothing is skipped
  }, [refresh, settle, service, userId])

  const close = useCallback(() => {
    openSeq.current++
    openRef.current = false
    if (baselineRef.current) settle(baselineRef.current, true) // anything that appeared while it was open was shown, so it is read too
    setOpen(false)
  }, [settle])

  const unread = !open && computed && read ? unreadNotices(computed.notices, read).length : 0
  return {
    open,
    openCentre,
    close,
    loading: computed === null,
    notices: computed?.notices ?? [],
    missing: computed?.missing ?? [],
    unread,
    isNew: (key: string) => open && !openedWith.has(key),
    activity,
  }
}
