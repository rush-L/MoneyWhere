import type { SupabaseClient } from '@supabase/supabase-js'
import { createBudgetService } from '../budgets/budgetService'
import { createCategoryService } from '../categories/categoryService'
import { createTransactionService } from '../transactions/transactionService'
import type { ReportInputs } from './report'

/** Message is always safe to show to the user. */
export class ReportsError extends Error {}

type Deps = {
  transactions: Pick<ReturnType<typeof createTransactionService>, 'list' | 'existingIds'>
  categories: Pick<ReturnType<typeof createCategoryService>, 'list'>
  budgets: Pick<ReturnType<typeof createBudgetService>, 'listAll'>
}

/**
 * Read-only: orchestrates the existing services with the user's session, so RLS applies. One wallet at a time and
 * all-or-nothing (a partial wallet would show wrong totals). Returns the server baseline only; the page overlays
 * pending outbox items with `projectReportRows`. `pendingIds` = this wallet's unsynced outbox ids: the one extra
 * query finds which of them the server already counted.
 */
export function createReportsService(d: Deps) {
  return {
    async load(walletId: string, pendingIds: readonly string[] = []): Promise<ReportInputs> {
      try {
        const [transactions, categories, budgets, confirmed] = await Promise.all([
          d.transactions.list(walletId),
          d.categories.list(walletId),
          d.budgets.listAll(walletId),
          d.transactions.existingIds(pendingIds),
        ])
        // Allowlist: only the five fields the reports read are kept (and cached); notes, payers and creators are dropped.
        return { transactions: transactions.map(({ id, type, amount_minor, category_id, date }) => ({ id, type, amount_minor, category_id, date })), categories, budgets, confirmed }
      } catch (e) {
        console.error('[reports]', e)
        throw new ReportsError("We couldn't load your reports. Please try again.")
      }
    },
  }
}

export const createReportsServiceFor = (c: SupabaseClient) =>
  createReportsService({ transactions: createTransactionService(c), categories: createCategoryService(c), budgets: createBudgetService(c) })
