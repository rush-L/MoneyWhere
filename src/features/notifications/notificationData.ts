import type { SupabaseClient } from '@supabase/supabase-js'
import { currentMonth } from '../budgets/budget'
import { createDashboardServiceFor } from '../dashboard/dashboardService'
import { readThrough, walletsKey, type Cache } from '../offline/db/cache'
import { loadEventData } from '../events/eventData'
import { loadDashboard } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { loadRecurringData } from '../recurring/recurringData'
import { loadFundsBaseline } from '../reserved/reservedData'
import { todayLocal } from '../transactions/transaction'
import { loadMembersSnapshot } from '../wallets/membersSnapshot'
import { createMembershipService } from '../wallets/membershipService'
import { createWalletService } from '../wallets/walletService'
import { activeWallets, type Wallet } from '../wallets/wallet'
import { loadWishlistData } from '../wishlist/wishlistData'
import type { Baseline, WalletBaseline } from './notifications'
import { localTime } from './reminders'
import { loadLoggedOn, loadReminderSettings } from './reminderService'

/**
 * Server baselines for the centre, from the loaders the Dashboard, the Upcoming & due card and the Wishlist already use
 * (same snapshot keys): network first, else this device's snapshot. A wallet (or the wishlist) that fails with no saved
 * snapshot comes back null and is reported as missing, never as "nothing due". Never throws. Pending outbox items are
 * NOT applied here; buildNotifications does that on every render, like the pages do.
 */
export async function loadBaseline(cache: Cache | null, client: SupabaseClient, userId: string, outbox: readonly OutboxItem[], now = new Date(), online = true): Promise<Baseline> {
  const today = todayLocal(now)
  const month = currentMonth(now)
  // Reminders (spec 16): this device's settings, and whether a transaction was recorded today (asked only when the log reminder could show).
  const reminders = await loadReminderSettings(cache, userId)
  const time = localTime(now)
  const loggedOn = reminders.log.enabled && time >= reminders.log.time ? await loadLoggedOn(cache, client, userId, today, now, online) : null
  const extra = { reminders, time, loggedOn }
  let wallets: Wallet[]
  try {
    wallets = (await readThrough(cache, walletsKey(userId), () => createWalletService(client).list(userId))).data
  } catch {
    return { userId, today, walletsLoaded: false, wallets: [], wishlist: null, ...extra }
  }
  const dashboards = createDashboardServiceFor(client)
  const [perWallet, wishlist] = await Promise.all([
    Promise.all(activeWallets(wallets).map(async (wallet): Promise<WalletBaseline> => {
      const [inputs, recurring, funds, events] = await Promise.allSettled([
        loadDashboard(cache, dashboards, userId, wallet.id, month, outbox),
        loadRecurringData(cache, client, userId, wallet.id),
        loadFundsBaseline(cache, client, userId, wallet.id), // same snapshot key the Dashboard, Reserved view and Accounts page use
        loadEventData(cache, client, userId, wallet.id), // same snapshot key the Events view, an event's page and the Dashboard card use
      ])
      const data = inputs.status === 'fulfilled' ? inputs.value.data : null
      // Member names for the split notices (spec 16), only for wallets with split data: network first, else this device's members snapshot. Never fails the wallet.
      const withSplits = wallet.mode === 'split' || (!!data?.splits && (data.splits.expenses.length > 0 || data.splits.settlements.length > 0)) || outbox.some((i) => i.wallet_id === wallet.id && !!i.payload?.split)
      const members = withSplits ? (await loadMembersSnapshot(cache, createMembershipService(client), userId, wallet.id))?.members ?? null : undefined
      return { wallet, inputs: data, recurring: recurring.status === 'fulfilled' ? recurring.value.data : null, funds: funds.status === 'fulfilled' ? funds.value.data : null, events: events.status === 'fulfilled' ? events.value.data : null, ...(members !== undefined ? { members } : {}) }
    })),
    loadWishlistData(cache, client, userId, outbox).then((r) => r.data, () => null),
  ])
  return { userId, today, walletsLoaded: true, wallets: perWallet, wishlist, ...extra }
}
