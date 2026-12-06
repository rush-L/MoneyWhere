import type { SupabaseClient } from '@supabase/supabase-js'
import { createAccountService } from '../accounts/accountService'
import { budgetsOfMonth, loadCarry } from '../budgets/carry'
import { createBudgetService } from '../budgets/budgetService'
import { createCategoryService } from '../categories/categoryService'
import { createReservedFundService } from '../reserved/reservedFundService'
import type { FundsBaseline } from '../reserved/reserved'
import { createIncomePlanService } from '../incomePlans/incomePlanService'
import type { IncomePlansBaseline } from '../incomePlans/incomePlans'
import { createSplitService } from '../split/splitService'
import type { SplitBaseline } from '../split/split'
import { createTransactionService } from '../transactions/transactionService'
import type { DashboardInputs } from './dashboard'

/** Message is always safe to show to the user. */
export class DashboardError extends Error {}

type Deps = {
  accounts: Pick<ReturnType<typeof createAccountService>, 'list'>
  categories: Pick<ReturnType<typeof createCategoryService>, 'list'>
  budgets: Pick<ReturnType<typeof createBudgetService>, 'listAll' | 'spendingRange' | 'spending' | 'income'>
  transactions: Pick<ReturnType<typeof createTransactionService>, 'existingIds'>
  /** Reserved funds (spec 12.3). Optional: without it, or when it fails, the snapshot has no funds and the Dashboard shows no Reserved figure. */
  reserved?: { baseline: (walletId: string) => Promise<FundsBaseline> }
  /** Split expenses and settlements (spec 9.6). Optional: without it, or when it fails, the snapshot has no splits and the Balances card says "Balances need a connection", never "All settled up". */
  split?: { baseline: (walletId: string) => Promise<SplitBaseline> }
  /** Income plans and allocations (spec 12.4). Optional: without it, or when it fails, the snapshot has no plans and the Plans view says "Plans need a connection", never "No plans yet". */
  incomePlans?: { baseline: (walletId: string) => Promise<IncomePlansBaseline> }
}

/**
 * Orchestrates the existing services; all reads use the user's session so RLS applies. All-or-nothing:
 * a partial result would show wrong totals. Returns the server baseline only (the page projects pending local
 * items on top, see `projectDashboard`). `pendingIds` = this wallet's unsynced outbox ids: the one extra query
 * finds which of them the server already counted. Account balances come from the server-side `account_summaries`
 * aggregate (no transaction history fetched).
 */
export function createDashboardService(d: Deps) {
  return {
    async load(walletId: string, month: string, pendingIds: readonly string[] = []): Promise<DashboardInputs> {
      try {
        const [accounts, categories, carry, spend, income, confirmed, funds, splits, incomePlans] = await Promise.all([
          d.accounts.list(walletId),
          d.categories.list(walletId),
          loadCarry(d.budgets, walletId, month), // every budget + the earlier months' spending a carry chain needs (spec 12.1)
          d.budgets.spending(walletId, month),
          d.budgets.income(walletId, month),
          d.transactions.existingIds(pendingIds),
          // Only Reserved / Available to spend depend on it, and they are hidden when unknown (never ₱0), so a failure here must not hide the rest of the Dashboard.
          d.reserved ? d.reserved.baseline(walletId).catch((e): undefined => { console.error('[dashboard] reserved funds', e); return undefined }) : undefined,
          // Only the Balances card depends on it, and it is never guessed (an unknown baseline is not "All settled up"), so a failure here must not hide the rest of the Dashboard.
          d.split ? d.split.baseline(walletId).catch((e): undefined => { console.error('[dashboard] balances', e); return undefined }) : undefined,
          // Only the Plans view depends on it, and an unknown baseline is never "No plans yet", so a failure here must not hide the rest of the Dashboard.
          d.incomePlans ? d.incomePlans.baseline(walletId).catch((e): undefined => { console.error('[dashboard] income plans', e); return undefined }) : undefined,
        ])
        return { month, accounts, budgets: budgetsOfMonth(carry.budgets, month), spend, income, carry, categories, confirmed, ...(funds ? { funds } : {}), ...(splits ? { splits } : {}), ...(incomePlans ? { incomePlans } : {}) }
      } catch (e) {
        console.error('[dashboard]', e)
        throw new DashboardError("We couldn't load your financial summary. Please try again.")
      }
    },
  }
}

export const createDashboardServiceFor = (c: SupabaseClient) =>
  createDashboardService({
    accounts: createAccountService(c),
    categories: createCategoryService(c),
    budgets: createBudgetService(c),
    transactions: createTransactionService(c),
    reserved: createReservedFundService(c),
    split: createSplitService(c),
    incomePlans: createIncomePlanService(c),
  })
