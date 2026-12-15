import type { SupabaseClient } from '@supabase/supabase-js'
import { createAccountService } from '../accounts/accountService'
import { createCategoryService } from '../categories/categoryService'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import { pendingIds } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { createProfileService } from '../profile/profileService'
import { createReservedFundService } from '../reserved/reservedFundService'
import { createTransactionService } from '../transactions/transactionService'
import { memberLabels } from '../wallets/membership'
import { createMembershipService } from '../wallets/membershipService'
import { createWalletService } from '../wallets/walletService'
import { wishlistKey, type WishlistSnapshot, type WishlistWalletData } from './wishlist'
import { createWishlistService } from './wishlistService'

/**
 * Network first, else this user's snapshot (spec 14). All-or-nothing: a partial read never replaces the snapshot. The
 * member list is the one best-effort part (it only supplies names), so a failure there leaves the labels unknown
 * ("Another member") instead of failing the whole tab.
 */
export function loadWishlistData(cache: Cache | null, client: SupabaseClient, userId: string, outbox: readonly OutboxItem[], onSettled?: (r: ReadResult<WishlistSnapshot>) => void) {
  return readThrough<WishlistSnapshot>(cache, wishlistKey(userId), async () => {
    const wishlist = createWishlistService(client)
    const accounts = createAccountService(client)
    const categories = createCategoryService(client)
    const members = createMembershipService(client)
    const tx = createTransactionService(client)
    const [items, linked, wallets, profile, prices] = await Promise.all([wishlist.list(), wishlist.listLinked(), createWalletService(client).list(userId), createProfileService(client).get(userId), wishlist.listPrices()])
    const perWallet = await Promise.all(wallets.map(async (wallet): Promise<WishlistWalletData> => {
      const [accs, cats, confirmed, labels, funds] = await Promise.all([
        accounts.list(wallet.id),
        categories.list(wallet.id),
        tx.existingIds(pendingIds(outbox, wallet.id)),
        members.listMembers(wallet.id).then((m) => [...memberLabels(m, userId)], () => null),
        createReservedFundService(client).baseline(wallet.id).catch(() => undefined), // only "Reserved ₱X" and the Mark bought link: never fails the tab
      ])
      return { wallet, accounts: accs, categories: cats, confirmed, labels, ...(funds ? { funds } : {}) }
    }))
    return {
      items,
      linked,
      wallets: perWallet,
      declaration: { net_monthly_income_minor: profile.netMonthlyIncomeMinor, work_hours_per_week: profile.workHoursPerWeek },
      prices,
    }
  }, onSettled)
}
