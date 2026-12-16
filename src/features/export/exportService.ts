import type { SupabaseClient } from '@supabase/supabase-js'
import { createAccountService } from '../accounts/accountService'
import { createBudgetService } from '../budgets/budgetService'
import { createEventService } from '../events/eventService'
import { createCardService } from '../cards/cardService'
import { createCategoryService } from '../categories/categoryService'
import { createProfileService } from '../profile/profileService'
import { createIncomePlanService } from '../incomePlans/incomePlanService'
import { createInstallmentService } from '../installments/installmentService'
import { createRecurringService } from '../recurring/recurringService'
import { createReceiptService } from '../receipts/receiptService'
import { createReservedFundService } from '../reserved/reservedFundService'
import { createSplitService } from '../split/splitService'
import { createWishlistService } from '../wishlist/wishlistService'
import { createTransactionService } from '../transactions/transactionService'
import { createWalletTransferService } from '../walletTransfers/walletTransferService'
import { createMembershipService } from '../wallets/membershipService'
import { createWalletService } from '../wallets/walletService'
import { buildExport, type ExportDocument, type WalletExportInput } from './dataExport'

/** Message is always safe to show to the user. */
export class ExportError extends Error {}

export interface ExportProgress {
  done: number
  total: number
  label: string
}

/**
 * Fresh reads through the existing RLS-authorized services, as the signed-in user: nothing is cached, elevated or
 * taken from IndexedDB. The data is not a database snapshot; `exported_at` records when it was assembled.
 * Wallets are read one after another, each with its own paged reads.
 */
export async function loadExport(client: SupabaseClient, userId: string, onProgress: (p: ExportProgress) => void = () => {}): Promise<ExportDocument> {
  const profiles = createProfileService(client)
  const wallets = createWalletService(client)
  const members = createMembershipService(client)
  const accounts = createAccountService(client)
  const categories = createCategoryService(client)
  const budgets = createBudgetService(client)
  const events = createEventService(client)
  const transactions = createTransactionService(client)
  const walletTransfers = createWalletTransferService(client)
  const recurring = createRecurringService(client)
  const wishlist = createWishlistService(client)
  const installments = createInstallmentService(client)
  const funds = createReservedFundService(client)
  const splits = createSplitService(client)
  const incomePlans = createIncomePlanService(client)
  const cards = createCardService(client)
  const receipts = createReceiptService(client)
  try {
    onProgress({ done: 0, total: 1, label: 'Loading your profile and wallets…' })
    const [profile, mine, allItems, prices] = await Promise.all([profiles.get(userId), wallets.list(userId), wishlist.list(), wishlist.listPrices()]) // RLS: own private items + items of the user's wallets
    const out: WalletExportInput[] = []
    for (const [i, wallet] of mine.entries()) {
      onProgress({ done: i + 1, total: mine.length + 1, label: `Loading wallet ${i + 1} of ${mine.length}: ${wallet.name}…` })
      const [m, a, c, b, ev, eva, evu, t, rules, skips, plans, rf, rfe, rfs, sp, se, ip, ia, ct, cs, rc, wt] = await Promise.all([
        members.listMembers(wallet.id),
        accounts.list(wallet.id),
        categories.list(wallet.id),
        budgets.listAll(wallet.id),
        events.list(wallet.id),
        events.adjustments(wallet.id),
        events.adjusters(wallet.id),
        transactions.list(wallet.id),
        recurring.list(wallet.id),
        recurring.listSkips(wallet.id),
        installments.list(wallet.id),
        funds.list(wallet.id),
        funds.listEntries(wallet.id),
        funds.listSkips(wallet.id),
        splits.expenses(wallet.id),
        splits.settlements(wallet.id),
        incomePlans.plans(wallet.id),
        incomePlans.allocations(wallet.id),
        cards.listTerms(wallet.id),
        cards.listSkips(wallet.id),
        receipts.listForExport(wallet.id),
        walletTransfers.info(wallet.id),
      ])
      out.push({ wallet, members: m, accounts: a, categories: c, budgets: b, events: ev, eventAdjustments: eva, eventAdjusters: evu, transactions: t, walletTransfers: wt, recurringRules: rules, recurringSkips: skips, wishlistItems: allItems.filter((i) => i.wallet_id === wallet.id), installmentPlans: plans, reservedFunds: rf, reservedFundEntries: rfe, reservedFundSkips: rfs, splits: sp, settlements: se, incomePlans: ip, incomeAllocations: ia, cardTerms: ct, cardInterestSkips: cs, receipts: rc })
    }
    onProgress({ done: mine.length + 1, total: mine.length + 1, label: 'Building the file…' })
    return buildExport({ userId, exportedAt: new Date(), profile, wallets: out, privateWishlistItems: allItems.filter((i) => i.wallet_id === null), wishlistPrices: prices, incomeDeclaration: { netMonthlyIncomeMinor: profile.netMonthlyIncomeMinor, workHoursPerWeek: profile.workHoursPerWeek } })
  } catch (e) {
    console.error('[export]', e)
    throw new ExportError('Could not export your data. Check your connection and try again.')
  }
}
