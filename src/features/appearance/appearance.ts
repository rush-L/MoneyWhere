/** Per-device light/dark choice (spec 4.1). Kept in this browser's local storage; never in the account. */
export type Appearance = 'system' | 'light' | 'dark'
export type Scheme = 'light' | 'dark'

export const APPEARANCE_KEY = 'moneywhere.appearance'
export const APPEARANCES: readonly Appearance[] = ['system', 'light', 'dark']

const defaultStorage = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function isAppearance(v: unknown): v is Appearance {
  return v === 'system' || v === 'light' || v === 'dark'
}

/** Missing, invalid or unreadable storage means System. */
export function readAppearance(storage: Storage | null = defaultStorage()): Appearance {
  try {
    const v = storage?.getItem(APPEARANCE_KEY)
    return isAppearance(v) ? v : 'system'
  } catch {
    return 'system'
  }
}

/** Returns whether the choice was stored; never throws (private mode, quota, blocked storage). */
export function saveAppearance(choice: Appearance, storage: Storage | null = defaultStorage()): boolean {
  try {
    if (!storage) return false
    storage.setItem(APPEARANCE_KEY, choice)
    return true
  } catch {
    return false
  }
}

export function resolveScheme(choice: Appearance, prefersDark: boolean): Scheme {
  return choice === 'dark' || (choice === 'system' && prefersDark) ? 'dark' : 'light'
}
