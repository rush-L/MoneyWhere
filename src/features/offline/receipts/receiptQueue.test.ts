// Receipts kept on the device (spec 9.7.2): the store, its limits and its per-user scoping.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MSG, RECEIPT_MAX_BYTES } from '../../receipts/receipts'
import { purgeUserSnapshots } from '../db/cache'
import { DB_NAME, openOfflineDb, OUTBOX, CACHE, RECEIPT_QUEUE } from '../db/idb'
import { createReceiptQueue, QUEUE_MSG, RECEIPT_QUEUE_MAX_BYTES, ReceiptQueueError } from './receiptQueue'
import { freshStores } from '../testing'

const file = (bytes: number | string, mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf' = 'image/jpeg') => {
  const blob = typeof bytes === 'string' ? new Blob([bytes]) : new Blob([new Uint8Array(bytes)])
  return { blob, mime, size: blob.size }
}
const keep = (q: Awaited<ReturnType<typeof freshStores>>['receipts'], files: ReturnType<typeof file>[], o: { user?: string; tx?: string; wallet?: string } = {}) =>
  q.keep({ user_id: o.user ?? 'A', wallet_id: o.wallet ?? 'w1', transaction_id: o.tx ?? 't1', files })

// Browsers provide the IDBKeyRange global; the fake IndexedDB used in tests only exports it.
beforeAll(() => { ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange })
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('keep and list', () => {
  it('keeps every file of a save and lists them without bytes, in picked order', async () => {
    const { receipts } = await freshStores()
    expect(await keep(receipts, [file('one'), file('three', 'application/pdf')])).toBe(2)
    const list = await receipts.list('A')
    expect(list).toHaveLength(2)
    expect(list.map((r) => r.mime)).toEqual(['image/jpeg', 'application/pdf'])
    expect(list.map((r) => r.size)).toEqual([3, 5])
    expect(list[0]).toMatchObject({ user_id: 'A', wallet_id: 'w1', transaction_id: 't1', status: 'WAITING', attempt_count: 0, last_error: null })
    expect('bytes' in list[0]!).toBe(false)
    expect(await receipts.hasAny('A')).toBe(true)
    expect([...(await receipts.countsByTransaction('A'))]).toEqual([['t1', 2]])
  })
  it('round-trips the bytes', async () => {
    const { receipts } = await freshStores()
    await keep(receipts, [file('hello receipt')])
    const [meta] = await receipts.list('A')
    const rec = await receipts.get('A', meta!.id)
    expect(new TextDecoder().decode(rec!.bytes)).toBe('hello receipt')
  })
  it('notifies subscribers on a change', async () => {
    const { receipts } = await freshStores()
    const cb = vi.fn()
    const off = receipts.subscribe(cb)
    await keep(receipts, [file('a')])
    expect(cb).toHaveBeenCalledTimes(1)
    off()
    await keep(receipts, [file('b')], { tx: 't2' })
    expect(cb).toHaveBeenCalledTimes(1)
  })
})

describe('limits: nothing is kept on any refusal', () => {
  const refused = async (q: Awaited<ReturnType<typeof freshStores>>['receipts'], files: ReturnType<typeof file>[], message: string, o = {}) => {
    const before = (await q.list('A')).length
    const err = await keep(q, files, o).catch((e) => e)
    expect(err).toBeInstanceOf(ReceiptQueueError)
    expect(err.message).toBe(message)
    expect((await q.list('A')).length).toBe(before)
  }
  it('a wrong type refuses the whole save, even when the first file is fine', async () => {
    const { receipts } = await freshStores()
    await refused(receipts, [file('ok'), { blob: new Blob(['x']), mime: 'text/html' as never, size: 1 }], MSG.type)
  })
  it('0 bytes and more than 2 MB', async () => {
    const { receipts } = await freshStores()
    await refused(receipts, [file('ok'), file(0)], MSG.type)
    await refused(receipts, [file('ok'), file(RECEIPT_MAX_BYTES + 1)], MSG.size)
    expect(await keep(receipts, [file(RECEIPT_MAX_BYTES)])).toBe(1) // exactly 2 MB is fine
  })
  it('a 6th receipt for one transaction, counting those already kept', async () => {
    const { receipts } = await freshStores()
    await refused(receipts, Array.from({ length: 6 }, () => file('x')), MSG.perTx)
    await keep(receipts, Array.from({ length: 3 }, () => file('x')))
    await refused(receipts, [file('x'), file('x'), file('x')], MSG.perTx) // 3 + 3
    expect(await keep(receipts, [file('x'), file('x')])).toBe(2) // 3 + 2 = 5
    await refused(receipts, [file('x')], MSG.perTx)
    expect(await keep(receipts, [file('x')], { tx: 't2' })).toBe(1) // another transaction has its own 5
  })
  it('the 25 MB device cap counts what is already kept for this user only', async () => {
    const { receipts } = await freshStores()
    const twoMb = () => file(RECEIPT_MAX_BYTES)
    for (let i = 0; i < 12; i++) await keep(receipts, [twoMb()], { tx: `t${i}` }) // 24 MB
    await refused(receipts, [twoMb()], QUEUE_MSG.cap, { tx: 'tx' })
    expect(await keep(receipts, [file(RECEIPT_QUEUE_MAX_BYTES - 12 * RECEIPT_MAX_BYTES)], { tx: 'exact' })).toBe(1) // up to exactly 25 MB
    expect(await keep(receipts, [twoMb()], { user: 'B', tx: 'b1' })).toBe(1) // the cap is per user
    expect(await receipts.list('B')).toHaveLength(1)
  })
  it('a quota error maps to the out-of-space message and keeps nothing', async () => {
    const s = await freshStores()
    const failing = createReceiptQueue(new Proxy(s.db, {
      get(target, prop) {
        if (prop !== 'transaction') return Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop)
        return (...a: Parameters<IDBDatabase['transaction']>) => {
          const tx = target.transaction(...a)
          return new Proxy(tx, {
            get(t, p) {
              if (p !== 'objectStore') { const v = Reflect.get(t, p); return typeof v === 'function' ? v.bind(t) : v }
              return (n: string) => new Proxy(t.objectStore(n), {
                get(o, q) {
                  if (q === 'add') return () => { throw new DOMException('full', 'QuotaExceededError') }
                  const v = Reflect.get(o, q)
                  return typeof v === 'function' ? v.bind(o) : v
                },
              })
            },
          })
        }
      },
    }))
    const err = await keep(failing, [file('a'), file('b')]).catch((e) => e)
    expect(err).toBeInstanceOf(ReceiptQueueError)
    expect(err.message).toBe('This device is out of storage space.')
    expect(await s.receipts.list('A')).toEqual([])
  })
  it('any other storage failure says it could not keep them', async () => {
    const s = await freshStores()
    s.db.close()
    const err = await keep(s.receipts, [file('a')]).catch((e) => e)
    expect(err).toBeInstanceOf(ReceiptQueueError)
    expect(err.message).toBe('Could not keep the receipts on this device.')
  })
})

describe('status changes', () => {
  it('markAttempt counts and stays waiting; markFailed, retry and discard', async () => {
    const { receipts } = await freshStores()
    await keep(receipts, [file('a'), file('b')])
    const [a, b] = await receipts.list('A')
    expect(await receipts.markAttempt('A', a!.id, 'lost')).toBe(1)
    expect(await receipts.markAttempt('A', a!.id, 'lost')).toBe(2)
    expect((await receipts.list('A'))[0]).toMatchObject({ status: 'WAITING', attempt_count: 2, last_error: 'lost' })
    await receipts.markFailed('A', a!.id, 'refused')
    expect((await receipts.list('A'))[0]).toMatchObject({ status: 'FAILED', last_error: 'refused' })
    await receipts.retry('A', a!.id)
    expect((await receipts.list('A'))[0]).toMatchObject({ status: 'WAITING', attempt_count: 0, last_error: null })
    await receipts.discard('A', b!.id)
    expect((await receipts.list('A')).map((r) => r.id)).toEqual([a!.id])
  })
  it('failForTransaction turns only that transaction into Not uploaded', async () => {
    const { receipts } = await freshStores()
    await keep(receipts, [file('a'), file('b')])
    await keep(receipts, [file('c')], { tx: 't2' })
    expect(await receipts.failForTransaction('A', 't1', 'The transaction was not saved, so this receipt could not be added.')).toBe(2)
    const list = await receipts.list('A')
    expect(list.filter((r) => r.status === 'FAILED').map((r) => r.transaction_id)).toEqual(['t1', 't1'])
    expect(list.find((r) => r.transaction_id === 't2')!.status).toBe('WAITING')
  })
  it('removeForTransaction removes that transaction only and says how many', async () => {
    const { receipts } = await freshStores()
    await keep(receipts, [file('a'), file('b')])
    await keep(receipts, [file('c')], { tx: 't2' })
    expect(await receipts.removeForTransaction('A', 't1')).toBe(2)
    expect((await receipts.list('A')).map((r) => r.transaction_id)).toEqual(['t2'])
    expect(await receipts.removeForTransaction('A', 'nope')).toBe(0)
  })
})

describe('users and sign-out', () => {
  it("never lists, counts, changes or removes another user's records", async () => {
    const { receipts } = await freshStores()
    await keep(receipts, [file('a')], { user: 'A' })
    const [a] = await receipts.list('A')
    expect(await receipts.list('B')).toEqual([])
    expect(await receipts.hasAny('B')).toBe(false)
    expect((await receipts.countsByTransaction('B')).size).toBe(0)
    expect(await receipts.get('B', a!.id)).toBeNull()
    await receipts.markFailed('B', a!.id, 'x')
    await receipts.markAttempt('B', a!.id, 'x')
    await receipts.retry('B', a!.id)
    await receipts.discard('B', a!.id)
    await receipts.remove('B', a!.id)
    expect(await receipts.removeForTransaction('B', 't1')).toBe(0)
    expect(await receipts.failForTransaction('B', 't1', 'x')).toBe(0)
    expect((await receipts.list('A'))[0]).toMatchObject({ id: a!.id, status: 'WAITING', attempt_count: 0, last_error: null })
  })
  it("another user's 5-per-transaction count is separate (same transaction id)", async () => {
    const { receipts } = await freshStores()
    await keep(receipts, Array.from({ length: 5 }, () => file('x')), { user: 'A' })
    expect(await keep(receipts, [file('x')], { user: 'B' })).toBe(1)
  })
  it('purgeUserSnapshots (sign-out) keeps the receipts', async () => {
    const factory = new IDBFactory()
    const open = () => openOfflineDb(factory, 'signout-receipts')
    const db = await open()
    await keep(createReceiptQueue(db), [file('a')])
    db.close()
    await purgeUserSnapshots('A', open)
    const again = await open()
    expect(await createReceiptQueue(again).list('A')).toHaveLength(1)
    again.close()
  })
})

describe('IndexedDB upgrade v1 -> v2', () => {
  it('adds the receipt store and keeps the outbox and cache data', async () => {
    const factory = new IDBFactory()
    // A v1 database exactly as the first release created it.
    const v1 = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = factory.open(DB_NAME, 1)
      r.onupgradeneeded = () => {
        const db = r.result
        const outbox = db.createObjectStore(OUTBOX, { keyPath: 'seq', autoIncrement: true })
        outbox.createIndex('id', 'id', { unique: true })
        outbox.createIndex('user_id', 'user_id')
        db.createObjectStore(CACHE, { keyPath: 'key' })
      }
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    const tx = v1.transaction([OUTBOX, CACHE], 'readwrite')
    tx.objectStore(OUTBOX).add({ id: 't1', user_id: 'A', wallet_id: 'w1', created_at: 'x', status: 'PENDING', attempt_count: 0, last_error: null, payload: { amount_minor: 5 } })
    tx.objectStore(CACHE).put({ key: 'A:wallets', value: [1, 2] })
    await new Promise((res) => { tx.oncomplete = res })
    v1.close()

    const db = await openOfflineDb(factory)
    expect(db.version).toBe(2)
    expect([...db.objectStoreNames].sort()).toEqual([CACHE, OUTBOX, RECEIPT_QUEUE].sort())
    const outbox = await new Promise<{ id: string }[]>((res) => { const r = db.transaction(OUTBOX).objectStore(OUTBOX).index('user_id').getAll('A'); r.onsuccess = () => res(r.result) })
    expect(outbox.map((i) => i.id)).toEqual(['t1'])
    const cached = await new Promise<{ value: number[] }>((res) => { const r = db.transaction(CACHE).objectStore(CACHE).get('A:wallets'); r.onsuccess = () => res(r.result) })
    expect(cached.value).toEqual([1, 2])
    const q = createReceiptQueue(db)
    await keep(q, [file('a')])
    expect(await q.list('A')).toHaveLength(1)
    db.close()
  })
})
