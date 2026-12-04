/**
 * Per-device convenience: the account last used for a transaction, per user and wallet.
 * Stores only an opaque account UUID. It is a UX default, never trusted: it is applied only when the id is among the
 * wallet's currently loaded accounts, and the server/RLS still validates the saved transaction. Every access is guarded
 * (storage can be missing, full or blocked).
 */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

const PREFIX = 'moneywhere.lastAccount.'

export const lastAccountKey = (userId: string, walletId: string) => `${PREFIX}${userId}.${walletId}`

/** The browser's localStorage, or null when unavailable. */
export function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The remembered account id if it is one of `accountIds`, else ''. */
export function readLastAccount(storage: KeyValueStorage | null, userId: string, walletId: string, accountIds: readonly string[]): string {
  try {
    const id = storage?.getItem(lastAccountKey(userId, walletId))
    return id && accountIds.includes(id) ? id : ''
  } catch {
    return ''
  }
}

export function writeLastAccount(storage: KeyValueStorage | null, userId: string, walletId: string, accountId: string): void {
  if (!accountId) return
  try {
    storage?.setItem(lastAccountKey(userId, walletId), accountId)
  } catch {
    /* convenience only */
  }
}

/** Removes every remembered account of this user (all wallets). Other users' keys are untouched. */
export function clearLastAccounts(storage: KeyValueStorage | null, userId: string): void {
  try {
    if (!storage) return
    const prefix = `${PREFIX}${userId}.`
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k?.startsWith(prefix)) keys.push(k)
    }
    for (const k of keys) storage.removeItem(k)
  } catch {
    /* convenience only */
  }
}
