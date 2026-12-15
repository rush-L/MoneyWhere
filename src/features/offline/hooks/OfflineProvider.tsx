import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { supabase } from '../../../lib/supabase'
import type { NewTransaction, TransactionRow } from '../../transactions/transaction'
import { ARCHIVED_MESSAGE } from '../../wallets/wallet'
import { CATEGORY_KIND_MESSAGE, createTransactionService, isCategoryKindError, isWalletArchivedError, TransactionError } from '../../transactions/transactionService'
import { createCache, type Cache } from '../db/cache'
import { openOfflineDb } from '../db/idb'
import { BudgetError, createBudgetService } from '../../budgets/budgetService'
import type { Budget } from '../../budgets/budget'
import { createOutbox, type Outbox, type OutboxItem } from '../outbox/outbox'
import { editBudget as editBudgetItem, enqueueBudget, listBudgetItems, removeBudget as removeBudgetItem, type BudgetOutboxItem, type BudgetPayload } from '../outbox/budgetOutbox'
import { sendBudgetItem } from '../sync/sendBudgetItem'
import { enqueueFundEntry, listFundEntryItems, type FundEntryOutboxItem } from '../outbox/fundEntryOutbox'
import { sendFundEntryItem } from '../sync/sendFundEntryItem'
import { createReservedFundService, ReservedFundError } from '../../reserved/reservedFundService'
import type { NewEntry } from '../../reserved/reserved'
import { dropChoicesFor, hasOpenChoice, listEventChoiceItems, queueEventChoice, type EventChoiceBase, type EventChoiceOutboxItem, type EventChoicePayload } from '../outbox/eventChoiceOutbox'
import { choiceCall, sendEventChoiceItem } from '../sync/sendEventChoiceItem'
import { CHOICE_CONFLICT, createEventService, EventError } from '../../events/eventService'
import { CardTermsGoneError, InterestTakenError, classifyFailure, ITEM_BOUGHT_MESSAGE, ItemBoughtError, OCCURRENCE_TAKEN_MESSAGE, OccurrenceTakenError, PAYMENT_TAKEN_MESSAGE, PaymentTakenError, SplitRefusedError } from '../sync/errors'
import { subscribeWalletChanges, type RealtimeStatus } from '../realtime/walletChanges'
import { sendItem } from '../sync/sendItem'
import { createSyncer, syncOutbox } from '../sync/syncEngine'
import { createReceiptService } from '../../receipts/receiptService'
import type { PickedReceipt } from '../../receipts/pendingReceipts'
import { NOT_SAVED_REASON } from '../../receipts/pendingReceipts'
import { createReceiptQueue, QUEUE_MSG, ReceiptQueueError, type QueuedReceiptView, type ReceiptQueue } from '../receipts/receiptQueue'
import { uploadQueuedReceipts } from '../sync/uploadQueuedReceipts'

interface OfflineValue {
  /** Browser connectivity hint only. Supabase may still be unreachable; the sync engine decides on real failures. */
  online: boolean
  /** The signed-in user's outbox, oldest first (all statuses). */
  items: readonly OutboxItem[]
  /** The signed-in user's offline budget changes, oldest first (all statuses). Never part of `items`. */
  budgetItems: readonly BudgetOutboxItem[]
  /** The signed-in user's queued reserve / release entries, oldest first (all statuses). Never part of `items`. */
  fundEntryItems: readonly FundEntryOutboxItem[]
  /** The signed-in user's queued event choices, oldest first (all statuses). Never part of `items`. */
  eventChoiceItems: readonly EventChoiceOutboxItem[]
  /** Bumps whenever a sync run confirmed an item or a Realtime change arrived for the watched wallet; pages reload server data on change. */
  syncedTick: number
  /** Connection state of the watched wallet's Realtime channel. Optional: the app works without it. */
  realtime: RealtimeStatus
  /** Pages call this (via useWatchWallet) to say which wallet is open; one channel at a time. */
  setWatchedWallet: (walletId: string | null) => void
  cache: Cache | null
  /** Online with an empty queue: straight to Supabase. Otherwise (or if the network fails): queued on the device. */
  saveTransaction: (walletId: string, t: NewTransaction, id?: string) => Promise<'synced' | 'queued'>
  /**
   * Edit / delete. A transaction with an open outbox item is folded into it (one mutation reaches the server).
   * Otherwise online goes through the version-aware RPC; if Supabase is unreachable, the user's OWN transaction is
   * queued (same mutation id, so a lost response is safe). Another user's transaction (owner) is online-only.
   * Throws TransactionConflictError / OutboxBusyError / Error with a message safe to show.
   */
  editTransaction: (walletId: string, row: TxRef, t: NewTransaction) => Promise<'synced' | 'queued'>
  deleteTransaction: (walletId: string, row: TxRef) => Promise<'synced' | 'queued'>
  /**
   * Monthly budgets (owner only, enforced by the server). Same rules as transactions: an open item for the budget is
   * folded into; otherwise online goes straight to the version-aware RPC and a network failure queues the SAME ids;
   * offline queues. Throws a message safe to show (BudgetConflictError when someone changed the budget first).
   */
  saveBudget: (walletId: string, b: { category_id: string; month: string; amount_minor: number; rollover: boolean }) => Promise<'synced' | 'queued'>
  editBudget: (walletId: string, budget: Budget, change: { amount_minor: number; rollover: boolean }) => Promise<'synced' | 'queued'>
  deleteBudget: (walletId: string, budget: Budget) => Promise<'synced' | 'queued'>
  /**
   * Reserve into / release from a fund (spec 12.3, 14). Online with an empty queue: straight to add_fund_entry. Otherwise (or if
   * the network fails): queued with the SAME entry id, so a lost response is safe. Throws a message safe to show.
   */
  saveFundEntry: (walletId: string, fundId: string, entry: NewEntry) => Promise<'synced' | 'queued'>
  /**
   * The transaction form's Event choice (spec 12.2, 14), after the transaction itself was saved (`txResult`). An open choice for the
   * expense is folded into; otherwise, when the transaction reached the server and the device is online, one direct call (a network
   * failure queues the SAME id); otherwise it is queued after the transaction. 'unchanged' = nothing to send. Throws a message safe to
   * show (EventError, OutboxBusyError); a conflict throws EventError with the conflict text.
   */
  setEventChoice: (walletId: string, a: { transactionId: string; payload: EventChoicePayload; base: EventChoiceBase }, txResult: 'synced' | 'queued') => Promise<'synced' | 'queued' | 'unchanged'>
  /**
   * The signed-in user's receipts kept on this device until their transaction syncs (spec 9.7.2), oldest first, without the file bytes.
   * Optional for callers and tests that predate the queue: read it with a default.
   */
  queuedReceipts?: readonly QueuedReceiptView[]
  /** The device can keep receipts (IndexedDB opened). False: the picker offline is replaced by the old note. */
  receiptsAvailable?: boolean
  /** Keeps the picked files of a queued transaction on this device, all or none, then starts a sync. Never throws; `error` is safe to show. */
  keepReceipts?: (walletId: string, transactionId: string, picked: readonly PickedReceipt[]) => Promise<{ kept: number; error: string | null }>
  /** Not uploaded -> Waiting again (attempts reset), then a sync starts. */
  retryReceipt?: (id: string) => Promise<void>
  /** Removes a kept receipt from this device (the user confirmed). */
  discardReceipt?: (id: string) => Promise<void>
  /** Keep server version: drop a CONFLICT/BLOCKED item. A dismissed never-saved create turns its receipts Not uploaded. */
  discardItem: (id: string) => Promise<void>
  /** A FRESH IndexedDB read (not React state): does this user's outbox (or receipt queue) hold ANY item, in any status? Read-only. */
  hasPendingChanges: () => Promise<boolean>
}

/** What an edit/delete needs to know about the row the user is looking at. */
export type TxRef = TransactionRow

const Ctx = createContext<OfflineValue | null>(null)

const subscribeOnline = (cb: () => void) => {
  addEventListener('online', cb)
  addEventListener('offline', cb)
  return () => {
    removeEventListener('online', cb)
    removeEventListener('offline', cb)
  }
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)

/** Mounted only while a user is authenticated; remounted (key) when the user changes. */
export function OfflineProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const online = useOnline()
  const [stores, setStores] = useState<{ outbox: Outbox; cache: Cache; receiptQueue: ReceiptQueue } | null>(null)
  const [opened, setOpened] = useState(false) // the IndexedDB open attempt has finished (either way)
  const [items, setItems] = useState<readonly OutboxItem[]>([])
  const [budgetItems, setBudgetItems] = useState<readonly BudgetOutboxItem[]>([])
  const [fundEntryItems, setFundEntryItems] = useState<readonly FundEntryOutboxItem[]>([])
  const [eventChoiceItems, setEventChoiceItems] = useState<readonly EventChoiceOutboxItem[]>([])
  const [queuedReceipts, setQueuedReceipts] = useState<readonly QueuedReceiptView[]>([])
  const [syncedTick, setSyncedTick] = useState(0)
  const [watchedWallet, setWatchedWallet] = useState<string | null>(null)
  const [realtime, setRealtime] = useState<RealtimeStatus>('DISCONNECTED')
  const userRef = useRef(userId)
  useEffect(() => {
    userRef.current = userId
  }, [userId])

  useEffect(() => {
    openOfflineDb().then(
      (db) => {
        setStores({ outbox: createOutbox(db), cache: createCache(db), receiptQueue: createReceiptQueue(db) })
        setOpened(true)
      },
      (e) => {
        console.error('[offline] IndexedDB unavailable', e) // app keeps working online
        setOpened(true)
      },
    )
  }, [])

  const txService = useMemo(() => (supabase ? createTransactionService(supabase) : null), [])
  const budgetService = useMemo(() => (supabase ? createBudgetService(supabase) : null), [])
  const fundService = useMemo(() => (supabase ? createReservedFundService(supabase) : null), [])
  const eventService = useMemo(() => (supabase ? createEventService(supabase) : null), [])
  const receiptService = useMemo(() => (supabase ? createReceiptService(supabase) : null), [])
  const syncRef = useRef<(() => Promise<void>) | null>(null)

  // Outbox view + sync triggers: session available / app start (this effect), browser back online, queueing.
  useEffect(() => {
    if (!stores) return
    const refresh = () => {
      void stores.outbox.list(userId).then(setItems, (e) => console.error('[offline]', e))
      void listBudgetItems(stores.outbox, userId).then(setBudgetItems, (e) => console.error('[offline]', e))
      void listFundEntryItems(stores.outbox, userId).then(setFundEntryItems, (e) => console.error('[offline]', e))
      void listEventChoiceItems(stores.outbox, userId).then(setEventChoiceItems, (e) => console.error('[offline]', e))
    }
    refresh()
    const refreshReceipts = () => void stores.receiptQueue.list(userId).then(setQueuedReceipts, (e) => console.error('[offline]', e))
    refreshReceipts()
    const offReceipts = stores.receiptQueue.subscribe(refreshReceipts)
    const off = stores.outbox.subscribe(refresh)
    const sync = createSyncer(async () => {
      // Offline: no attempt at all. An attempt that fails still marks the item "may have reached the server", which
      // would make an offline-created transaction uneditable; an item that was never sent can still be edited.
      if (!navigator.onLine || !txService || !budgetService || !fundService) return { synced: 0, conflicted: 0, stoppedBy: null }
      const r = await syncOutbox({
        outbox: stores.outbox,
        userId,
        currentUserId: () => userRef.current,
        send: (i) => sendItem(txService, i),
        sendBudget: (i) => sendBudgetItem(budgetService, i),
        sendFundEntry: (i) => sendFundEntryItem(fundService, i),
        ...(eventService ? { sendEventChoice: (i: EventChoiceOutboxItem) => sendEventChoiceItem(eventService, i, async (id) => (await stores.outbox.list(userId)).find((t) => t.id === id)?.status) } : {}),
      })
      // Receipts kept on the device go right after the outbox, in the same run (spec 9.7.2), only when the outbox finished cleanly.
      let receiptsDone = 0
      if (receiptService && r.stoppedBy === null && navigator.onLine) {
        const openCreateIds = new Set((await stores.outbox.list(userId)).filter((i) => i.op === 'CREATE').map((i) => i.id))
        const u = await uploadQueuedReceipts({ queue: stores.receiptQueue, userId, currentUserId: () => userRef.current, openCreateIds, add: (txId, blob, mime, id) => receiptService.add(txId, blob, mime, id) })
        receiptsDone = u.uploaded + u.failed
      }
      if (r.synced + r.conflicted + receiptsDone > 0) setSyncedTick((n) => n + 1)
      return r
    })
    syncRef.current = sync
    void sync()
    const onOnline = () => {
      setSyncedTick((n) => n + 1) // reload server data so "saved on this device" notices clear even with an empty queue
      void sync()
    }
    addEventListener('online', onOnline)
    return () => {
      syncRef.current = null
      off()
      offReceipts()
      removeEventListener('online', onOnline)
    }
  }, [stores, txService, budgetService, fundService, eventService, receiptService, userId])

  // Realtime = invalidation only: a (debounced) change bumps the same tick a finished sync does, and pages reload.
  // The provider is keyed on the user, so logout / user switch unmounts this effect and closes the channel.
  useEffect(() => {
    if (!supabase || !watchedWallet) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = subscribeWalletChanges(
      supabase,
      watchedWallet,
      () => {
        clearTimeout(timer)
        timer = setTimeout(() => setSyncedTick((n) => n + 1), 300) // coalesce bursts (a 3-item sync = 3 events)
      },
      setRealtime,
    )
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [watchedWallet])

  const saveTransaction = useCallback(
    async (walletId: string, t: NewTransaction, givenId?: string) => {
      const id = givenId ?? crypto.randomUUID() // the one UUID: local row, IndexedDB, Supabase (a caller may supply it, e.g. to set an event choice after the save)
      if (navigator.onLine && txService && stores && (await stores.outbox.listSyncable(userId)).length === 0) {
        try {
          await txService.send(id, userId, t)
          return 'synced' as const
        } catch (e) {
          if (classifyFailure(e) !== 'network') {
            console.error('[transactions]', e)
            throw new Error(e instanceof OccurrenceTakenError ? OCCURRENCE_TAKEN_MESSAGE : e instanceof ItemBoughtError ? ITEM_BOUGHT_MESSAGE : e instanceof PaymentTakenError ? PAYMENT_TAKEN_MESSAGE : e instanceof SplitRefusedError || e instanceof InterestTakenError || e instanceof CardTermsGoneError ? e.message : isCategoryKindError(e) ? CATEGORY_KIND_MESSAGE : isWalletArchivedError(e) ? ARCHIVED_MESSAGE : 'Could not save the transaction. Please try again.', { cause: e })
          }
          // Browser said online but Supabase is unreachable: fall through to the queue (same id, so a lost response is safe).
        }
      }
      if (!stores) throw new Error('Offline storage is unavailable on this device. Connect to the internet and try again.')
      await stores.outbox.enqueue({ id, user_id: userId, wallet_id: walletId, payload: t })
      void syncRef.current?.()
      return 'queued' as const
    },
    [stores, txService, userId],
  )

  // Shared by edit and delete. Returns 'synced' when the server took it, 'queued' when it is in the outbox.
  const mutateOrQueue = useCallback(
    async (row: TxRef, direct: (mutationId: string) => Promise<void>, queue: (mutationId: string) => Promise<void>, fold: () => Promise<void>) => {
      if (!stores) throw new Error('Offline storage is unavailable on this device. Connect to the internet and try again.')
      if ((await stores.outbox.list(userId)).some((i) => i.id === row.id)) {
        await fold() // an open item for this transaction: fold into it (throws OutboxBusyError if it cannot be)
        void syncRef.current?.()
        return 'queued' as const
      }
      const own = row.created_by === userId
      const mutationId = crypto.randomUUID()
      if (navigator.onLine && txService) {
        try {
          await direct(mutationId)
          return 'synced' as const
        } catch (e) {
          if (!(e instanceof TransactionError) || classifyFailure(e.cause) !== 'network') throw e
          // unreachable: fall through. Same mutationId, so if the server did commit, the replay is ALREADY_APPLIED.
        }
      }
      if (!own) throw new Error('You need an internet connection to change another member\'s transaction.')
      if (row.version === undefined) throw new Error('This transaction was saved before editing offline was supported. Connect to the internet to change it.')
      await queue(mutationId)
      void syncRef.current?.()
      return 'queued' as const
    },
    [stores, txService, userId],
  )

  const editTransaction = useCallback(
    (walletId: string, row: TxRef, t: NewTransaction) =>
      mutateOrQueue(
        row,
        (mid) => txService!.update(row.id, row.version, t, mid),
        (mid) => stores!.outbox.edit({ id: row.id, user_id: userId, wallet_id: walletId, expected_version: row.version!, payload: t, base: row, mutation_id: mid }),
        () => stores!.outbox.edit({ id: row.id, user_id: userId, wallet_id: walletId, expected_version: row.version ?? 0, payload: t, base: row }),
      ),
    [mutateOrQueue, txService, stores, userId],
  )
  const deleteTransaction = useCallback(
    async (walletId: string, row: TxRef) => {
      const r = await mutateOrQueue(
        row,
        (mid) => txService!.remove(row.id, row.version, mid),
        (mid) => stores!.outbox.remove({ id: row.id, user_id: userId, wallet_id: walletId, expected_version: row.version ?? null, base: row, mutation_id: mid }),
        () => stores!.outbox.remove({ id: row.id, user_id: userId, wallet_id: walletId, expected_version: row.version ?? null, base: row }),
      )
      await dropChoicesFor(stores!.outbox, userId, row.id) // its never-sent event choice goes with it (spec 14)
      // Its receipts kept on this device go too (spec 9.7.2); a refused delete threw above and kept them.
      await stores!.receiptQueue.removeForTransaction(userId, row.id).catch((e) => console.error('[offline] receipts', e))
      return r
    },
    [mutateOrQueue, txService, stores, userId],
  )
  const setEventChoice = useCallback(
    async (walletId: string, a: { transactionId: string; payload: EventChoicePayload; base: EventChoiceBase }, txResult: 'synced' | 'queued') => {
      if (!stores) throw new Error('Offline storage is unavailable on this device. Connect to the internet and try again.')
      const item = { transaction_id: a.transactionId, user_id: userId, wallet_id: walletId, payload: a.payload, base: a.base }
      const queue = async (id?: string) => {
        const r = await queueEventChoice(stores.outbox, { ...item, ...(id ? { id } : {}) })
        void syncRef.current?.()
        return r === 'queued' ? ('queued' as const) : ('unchanged' as const)
      }
      if (await hasOpenChoice(stores.outbox, userId, a.transactionId)) return queue() // fold (throws OutboxBusyError if it cannot be)
      const id = crypto.randomUUID()
      if (txResult === 'synced' && navigator.onLine && eventService) {
        try {
          if ((await eventService.setChoice(choiceCall(item))) === 'CONFLICT') throw new EventError(CHOICE_CONFLICT)
          return 'synced' as const
        } catch (e) {
          if (!(e instanceof EventError) || classifyFailure(e.cause) !== 'network') throw e
          // unreachable: queue the same id; the call is declarative, so a committed-but-lost one replays as UNCHANGED
        }
      }
      return queue(id)
    },
    [stores, eventService, userId],
  )
  // Budgets: the same decision flow as saveTransaction / mutateOrQueue, over the budget outbox items.
  const budgetWrite = useCallback(
    async (budgetId: string, o: { createNew: boolean; direct: (mutationId: string) => Promise<void>; queue: (mutationId: string) => Promise<void>; fold: () => Promise<void>; version?: number }) => {
      if (!stores) throw new Error('Offline storage is unavailable on this device. Connect to the internet and try again.')
      if (!o.createNew && (await listBudgetItems(stores.outbox, userId)).some((i) => i.id === budgetId)) {
        await o.fold() // an open item for this budget: fold into it (throws OutboxBusyError if it cannot be)
        void syncRef.current?.()
        return 'queued' as const
      }
      const mutationId = crypto.randomUUID()
      if (navigator.onLine && budgetService && (!o.createNew || (await stores.outbox.listSyncable(userId)).length === 0)) {
        try {
          await o.direct(mutationId)
          return 'synced' as const
        } catch (e) {
          if (!(e instanceof BudgetError) || classifyFailure(e.cause) !== 'network') throw e
          // unreachable: fall through to the queue with the SAME ids, so a committed-but-lost response replays as ALREADY_APPLIED
        }
      }
      if (!o.createNew && o.version === undefined) throw new Error('This budget was saved before offline changes were supported. Connect to the internet to change it.')
      await o.queue(mutationId)
      void syncRef.current?.()
      return 'queued' as const
    },
    [stores, budgetService, userId],
  )
  const saveBudget = useCallback(
    (walletId: string, b: { category_id: string; month: string; amount_minor: number; rollover: boolean }) => {
      const id = crypto.randomUUID() // the one UUID of the new budget: IndexedDB and Supabase
      const payload: BudgetPayload = { category_id: b.category_id, month: b.month, amount_minor: b.amount_minor, rollover: b.rollover }
      return budgetWrite(id, {
        createNew: true,
        direct: (mid) => budgetService!.create(walletId, b, id, mid),
        queue: (mid) => enqueueBudget(stores!.outbox, { id, user_id: userId, wallet_id: walletId, payload, mutation_id: mid }),
        fold: async () => {},
      })
    },
    [budgetWrite, budgetService, stores, userId],
  )
  const editBudget = useCallback(
    (walletId: string, budget: Budget, change: { amount_minor: number; rollover: boolean }) =>
      budgetWrite(budget.id, {
        createNew: false,
        version: budget.version,
        direct: (mid) => budgetService!.update(walletId, budget.id, budget.version, change, mid),
        queue: (mid) => editBudgetItem(stores!.outbox, { id: budget.id, user_id: userId, wallet_id: walletId, expected_version: budget.version!, payload: change, base: budget, mutation_id: mid }),
        fold: () => editBudgetItem(stores!.outbox, { id: budget.id, user_id: userId, wallet_id: walletId, expected_version: budget.version ?? 0, payload: change, base: budget }),
      }),
    [budgetWrite, budgetService, stores, userId],
  )
  const deleteBudget = useCallback(
    (walletId: string, budget: Budget) =>
      budgetWrite(budget.id, {
        createNew: false,
        version: budget.version,
        direct: (mid) => budgetService!.remove(walletId, budget.id, budget.version, mid),
        queue: (mid) => removeBudgetItem(stores!.outbox, { id: budget.id, user_id: userId, wallet_id: walletId, expected_version: budget.version ?? null, base: budget, mutation_id: mid }),
        fold: () => removeBudgetItem(stores!.outbox, { id: budget.id, user_id: userId, wallet_id: walletId, expected_version: budget.version ?? null, base: budget }),
      }),
    [budgetWrite, budgetService, stores, userId],
  )
  const saveFundEntry = useCallback(
    async (walletId: string, fundId: string, entry: NewEntry) => {
      const id = crypto.randomUUID() // the one UUID of the entry: IndexedDB and Supabase
      if (navigator.onLine && fundService && stores && (await stores.outbox.listSyncable(userId)).length === 0) {
        try {
          await fundService.addEntry(walletId, fundId, entry, id)
          return 'synced' as const
        } catch (e) {
          if (!(e instanceof ReservedFundError) || classifyFailure(e.cause) !== 'network') throw e
          // unreachable: fall through to the queue with the SAME id, so a committed-but-lost response replays as ALREADY_APPLIED
        }
      }
      if (!stores) throw new Error('Offline storage is unavailable on this device. Connect to the internet and try again.')
      await enqueueFundEntry(stores.outbox, { id, user_id: userId, wallet_id: walletId, fund_id: fundId, payload: entry })
      void syncRef.current?.()
      return 'queued' as const
    },
    [stores, fundService, userId],
  )
  const discardItem = useCallback(
    async (id: string) => {
      if (!stores) return
      const item = (await stores.outbox.list(userId)).find((i) => i.id === id)
      await stores.outbox.discard(id)
      // A never-saved create was dismissed: its receipts cannot be added, but nothing is dropped silently (spec 9.7.2).
      if (item && item.op === 'CREATE' && (item.status === 'CONFLICT' || item.status === 'BLOCKED')) {
        await stores.receiptQueue.failForTransaction(userId, id, NOT_SAVED_REASON).catch((e) => console.error('[offline] receipts', e))
      }
    },
    [stores, userId],
  )
  const hasPendingChanges = useCallback(async () => (stores ? (await stores.outbox.hasAny(userId)) || (await stores.receiptQueue.hasAny(userId)) : false), [stores, userId])
  const keepReceipts = useCallback(
    async (walletId: string, transactionId: string, picked: readonly PickedReceipt[]) => {
      if (!stores) return { kept: 0, error: QUEUE_MSG.other }
      try {
        const kept = await stores.receiptQueue.keep({ user_id: userId, wallet_id: walletId, transaction_id: transactionId, files: picked })
        void syncRef.current?.() // the transaction may already be on the server: nothing else would start the upload
        return { kept, error: null }
      } catch (e) {
        return { kept: 0, error: e instanceof ReceiptQueueError ? e.message : QUEUE_MSG.other }
      }
    },
    [stores, userId],
  )
  const retryReceipt = useCallback(
    async (id: string) => {
      await stores?.receiptQueue.retry(userId, id)
      void syncRef.current?.()
    },
    [stores, userId],
  )
  const discardReceipt = useCallback(async (id: string) => void (await stores?.receiptQueue.discard(userId, id)), [stores, userId])

  const value = useMemo(
    () => ({ online, items, budgetItems, fundEntryItems, eventChoiceItems, syncedTick, realtime: watchedWallet ? realtime : ('DISCONNECTED' as const), setWatchedWallet, cache: stores?.cache ?? null, saveTransaction, editTransaction, deleteTransaction, saveBudget, editBudget, deleteBudget, saveFundEntry, setEventChoice, discardItem, hasPendingChanges, queuedReceipts, receiptsAvailable: !!stores, keepReceipts, retryReceipt, discardReceipt }),
    [online, items, budgetItems, fundEntryItems, eventChoiceItems, syncedTick, realtime, watchedWallet, stores, saveTransaction, editTransaction, deleteTransaction, saveBudget, editBudget, deleteBudget, saveFundEntry, setEventChoice, discardItem, hasPendingChanges, queuedReceipts, keepReceipts, retryReceipt, discardReceipt],
  )
  // Pages load on mount: wait for the (millisecond) IndexedDB open so their first read can already use the snapshot
  // instead of starting a network request that offline can only fail slowly.
  return <Ctx.Provider value={value}>{opened ? children : <p role="status" className="center">Loading…</p>}</Ctx.Provider>
}

export function useOffline(): OfflineValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useOffline must be used inside <OfflineProvider>')
  return v
}

/** Mark `walletId` as the open wallet for Realtime. Unmount / wallet change / navigation hands over to the next page. */
export function useWatchWallet(walletId: string) {
  const { setWatchedWallet } = useOffline()
  useEffect(() => {
    setWatchedWallet(walletId)
    return () => setWatchedWallet(null)
  }, [walletId, setWatchedWallet])
}
