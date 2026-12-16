import type { SupabaseClient } from '@supabase/supabase-js'
import type { Cache } from '../offline/db/cache'
import { DEFAULT_REMINDERS, loggedOnKey, parseReminderSettings, REMINDERS_CHANGED, remindersKey, type ReminderSettings } from './reminders'

/**
 * Reminders (spec 16): the device side. Settings and the "recorded today" answer live in the IndexedDB cache store under
 * `${userId}:...`, so sign-out purges them with every snapshot and another user on the device never sees them.
 */
export async function loadReminderSettings(cache: Cache | null, userId: string): Promise<ReminderSettings> {
  if (!cache) return DEFAULT_REMINDERS
  return parseReminderSettings(await cache.get<unknown>(remindersKey(userId)).catch(() => null))
}

export async function saveReminderSettings(cache: Cache | null, userId: string, s: ReminderSettings): Promise<void> {
  if (!cache) throw new Error('Settings cannot be saved on this device.')
  await cache.put(remindersKey(userId), s)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(REMINDERS_CHANGED))
}

/** Local midnight of `now`, as an ISO instant (what `created_at` is compared with). */
export const startOfLocalDay = (now: Date): string => new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()

/**
 * The last local date a transaction created by the user is known on this device. Online, asks the server for one id of a
 * transaction created by the user since local midnight (RLS applies; no amount, note or account is read) and saves a yes.
 * A failed or offline check falls back to the saved answer. Never throws.
 */
export async function loadLoggedOn(cache: Cache | null, client: SupabaseClient | null, userId: string, today: string, now: Date, online: boolean): Promise<string | null> {
  const saved = cache ? await cache.get<unknown>(loggedOnKey(userId)).catch(() => null) : null
  const known = typeof saved === 'string' ? saved : null
  if (known === today || !online || !client) return known
  try {
    const { data, error } = await client.from('transactions').select('id').eq('created_by', userId).gte('created_at', startOfLocalDay(now)).limit(1)
    if (error || !data || data.length === 0) return known
    await cache?.put(loggedOnKey(userId), today).catch(() => undefined)
    return today
  } catch {
    return known
  }
}
