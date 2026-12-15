/** Tiny promise wrappers over IndexedDB. Browser code lives here, never in src/domain. */

export const DB_NAME = 'moneywhere-offline'
export const OUTBOX = 'outbox'
export const CACHE = 'cache'
export const RECEIPT_QUEUE = 'receipt_queue'
export const DB_VERSION = 2

export const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

/** Resolves when the transaction has committed (not merely when its requests succeeded). */
export const committed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })

/**
 * v1: `outbox` (auto-increment `seq` = creation order; unique `id` = the transaction UUID; `user_id` index)
 * and `cache` (key → JSON snapshot of the data needed to create a transaction offline).
 * v2: `receipt_queue` (receipts kept on the device until their transaction syncs, spec 9.7.2; key `id` = the receipt id;
 * `user_id` and `transaction_id` indexes). The upgrade keeps everything in the v1 stores.
 */
export function openOfflineDb(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IDBDatabase> {
  const open = factory.open(name, DB_VERSION)
  open.onupgradeneeded = (e) => {
    const db = open.result
    if (e.oldVersion < 1) {
      const outbox = db.createObjectStore(OUTBOX, { keyPath: 'seq', autoIncrement: true })
      outbox.createIndex('id', 'id', { unique: true })
      outbox.createIndex('user_id', 'user_id')
      db.createObjectStore(CACHE, { keyPath: 'key' })
    }
    if (e.oldVersion < 2) {
      const queue = db.createObjectStore(RECEIPT_QUEUE, { keyPath: 'id' })
      queue.createIndex('user_id', 'user_id')
      queue.createIndex('transaction_id', 'transaction_id')
    }
  }
  return request(open).then((db) => {
    db.onversionchange = () => db.close() // a newer tab may upgrade the schema: never block it
    return db
  })
}
