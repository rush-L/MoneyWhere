import type { SupabaseClient } from '@supabase/supabase-js'
import type { Cache } from '../offline/db/cache'
import { memberLabels } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import type { Wallet } from '../wallets/wallet'
import { EMPTY_READ, groupActivity, type ActivityState, notificationsKey, parseReadState, type ActivityRow, type Notice, type ReadState } from './notifications'

/** Message is always safe to show to the user. */
export class NotificationError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The only columns the activity query reads. */
export const ACTIVITY_COLUMNS = 'id, wallet_id, created_by, created_at'

function fail(message: string, err: unknown): never {
  console.error('[notifications]', err)
  throw new NotificationError(message)
}

/**
 * Co-member activity (spec 16): transactions CREATED in the covered wallets by someone other than the user after `since`,
 * read under the user's normal session and RLS. Only id, wallet_id, created_by and created_at are requested, so no
 * amount, note, category or account ever leaves the database for this feature. Nothing is written.
 */
export function createNotificationService(client: SupabaseClient) {
  async function activitySince(userId: string, walletIds: readonly string[], since: string): Promise<ActivityRow[]> {
    if (walletIds.length === 0) return []
    // userId comes from the session; it is checked anyway because it is placed into a filter expression.
    if (!UUID.test(userId)) fail('Could not load activity. Please try again.', 'invalid user id')
    const { data, error } = await client
      .from('transactions')
      .select(ACTIVITY_COLUMNS)
      .in('wallet_id', [...walletIds])
      .or(`created_by.is.null,created_by.neq.${userId}`) // others' rows, and rows whose creator is now anonymized (null)
      .gt('created_at', since)
      .order('created_at', { ascending: false })
      .returns<ActivityRow[]>()
    if (error) fail('Could not load activity. Please try again.', error)
    return data
  }

  return {
    activitySince,

    /** The Activity lines: one per member per wallet. Member names come from the wallet's current members only. */
    async activity(userId: string, wallets: readonly Wallet[], since: string): Promise<Notice[]> {
      const rows = await activitySince(userId, wallets.map((w) => w.id), since)
      const wanted = [...new Set(rows.filter((r) => r.created_by !== userId).map((r) => r.wallet_id))]
      const members = createMembershipService(client)
      const labels = new Map<string, ReadonlyMap<string, string> | null>()
      await Promise.all(wanted.map(async (id) => {
        labels.set(id, await members.listMembers(id).then((m) => memberLabels(m, userId), () => null))
      }))
      return groupActivity(rows, userId, wallets, labels)
    },
  }
}

export type NotificationService = ReturnType<typeof createNotificationService>

// ---------------------------------------------------------------------------------------------------------
// Read state: one record per user in the IndexedDB cache store. The `${userId}:` prefix means sign-out purges it with
// every other snapshot (purgeUserSnapshots) and another user on the device never sees it.
// ---------------------------------------------------------------------------------------------------------
export async function loadReadState(cache: Cache | null, userId: string): Promise<ReadState> {
  if (!cache) return EMPTY_READ
  return parseReadState(await cache.get<unknown>(notificationsKey(userId)).catch(() => null))
}

export async function saveReadState(cache: Cache | null, userId: string, state: ReadState): Promise<void> {
  await cache?.put(notificationsKey(userId), state)
}

/**
 * What opening the centre shows for Activity (spec 16): the lines since the PREVIOUS last seen, then last seen moves to
 * `now`. First look (`lastSeen` null): no lines, no backlog (the first compute starts last seen). Offline: the note, and
 * last seen stays, so nothing is skipped silently. A failed fetch likewise leaves last seen where it was.
 * `lastSeen` in the result is the new value to store, or null for "leave it".
 */
export async function activityOnOpen(
  svc: Pick<NotificationService, 'activity'> | null,
  o: { userId: string; wallets: readonly Wallet[]; lastSeen: string | null; online: boolean; now: string },
): Promise<{ activity: ActivityState; lastSeen: string | null }> {
  if (!o.online) return { activity: { kind: 'offline' }, lastSeen: null }
  if (o.lastSeen === null || !svc) return { activity: { kind: 'ready', notices: [] }, lastSeen: null }
  try {
    return { activity: { kind: 'ready', notices: await svc.activity(o.userId, o.wallets, o.lastSeen) }, lastSeen: o.now }
  } catch {
    return { activity: { kind: 'error' }, lastSeen: null }
  }
}
