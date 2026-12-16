import type { SupabaseClient } from '@supabase/supabase-js'
import { createAccountService } from '../accounts/accountService'
import { createBudgetService } from '../budgets/budgetService'
import { createCategoryService } from '../categories/categoryService'
import { createTransactionService } from '../transactions/transactionService'
import { createSplitService } from '../split/splitService'
import { createMembershipService } from '../wallets/membershipService'
import type { ReportInputs } from './report'

/** Message is always safe to show to the user. */
export class ReportsError extends Error {}

type Deps = {
  transactions: Pick<ReturnType<typeof createTransactionService>, 'list' | 'existingIds'>
  categories: Pick<ReturnType<typeof createCategoryService>, 'list'>
  budgets: Pick<ReturnType<typeof createBudgetService>, 'listAll'>
  accounts: Pick<ReturnType<typeof createAccountService>, 'list'>
  members: Pick<ReturnType<typeof createMembershipService>, 'listMembers'>
  /** Optional so older callers and tests still build; without it the data has no splits (Whose share then leaves the wallet out). */
  splits?: Pick<ReturnType<typeof createSplitService>, 'expenses'>
  /** Optional like `splits`; without it the data has no settlements (My share of Net Worth then leaves the wallet out). */
  settlements?: Pick<ReturnType<typeof createSplitService>, 'settlements'>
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
        const [transactions, categories, budgets, accounts, members, confirmed, splits, settlements] = await Promise.all([
          d.transactions.list(walletId),
          d.categories.list(walletId),
          d.budgets.listAll(walletId),
          d.accounts.list(walletId),
          d.members.listMembers(walletId),
          d.transactions.existingIds(pendingIds),
          d.splits ? d.splits.expenses(walletId) : Promise.resolve(undefined),
          d.settlements ? d.settlements.settlements(walletId) : Promise.resolve(undefined),
        ])
        // Allowlist: only the fields the reports read are kept (and cached): the five figures plus each transaction's account,
        // destination account, payer (paid_by_user_id, for the member reports) note (for the transactions CSV, spec 13.1) and the two schedule links (recurring rule, interest-for payment: the Forecast leaves those out of the usual average), each account's id, name, type and opening
        // balance, and each CURRENT member's id, display name, role and join date (what memberLabels names them by). Each settlement keeps its payer, receiver, amount and date only. Creators, holders, emails and avatars are dropped.
        // The members call is part of the all-or-nothing load, so a failure falls back to the saved snapshot, which keeps its members.
        return {
          transactions: transactions.map(({ id, type, amount_minor, category_id, date, account_id, destination_account_id, wallet_transfer_leg, paid_by_user_id, note, recurring_rule_id, interest_for_transaction_id }) => ({ id, type, amount_minor, category_id, date, account_id, destination_account_id: destination_account_id ?? null, ...(wallet_transfer_leg ? { wallet_transfer_leg } : {}), paid_by_user_id: paid_by_user_id ?? null, note: note ?? null, recurring_rule_id: recurring_rule_id ?? null, interest_for_transaction_id: interest_for_transaction_id ?? null })),
          categories,
          budgets,
          accounts: accounts.map(({ id, name, type, openingBalanceMinor }) => ({ id, name, type, openingBalanceMinor })),
          members: members.map(({ userId, displayName, role, joinedAt }) => ({ userId, displayName, role, joinedAt })),
          confirmed,
          // Split shares for Whose share (spec 13.1 report 12): transaction id, its type, method and each share's participant, amount and percentage only (no payer, no creator).
          // Part of the all-or-nothing load, so a failure falls back to the snapshot. Every member of the wallet can already read them.
          ...(splits ? { splits: splits.map(({ id, type, method, shares }) => ({ id, ...(type ? { type } : {}), method, shares: shares.map((s) => ({ user_id: s.user_id, amount_minor: s.amount_minor, ...(s.percentage_bp !== undefined ? { percentage_bp: s.percentage_bp } : {}) })) })) } : {}),
          // Settlements for the split balance of My share of Net Worth (spec 13.1 report 14): payer, receiver, amount and date only (no id, note or recorder). Part of the
          // all-or-nothing load, so a failure falls back to the snapshot. Every member of the wallet can already read them.
          ...(settlements ? { settlements: settlements.map(({ payer_user_id, receiver_user_id, amount_minor, date }) => ({ payer_user_id, receiver_user_id, amount_minor, date })) } : {}),
        }
      } catch (e) {
        console.error('[reports]', e)
        throw new ReportsError("We couldn't load your reports. Please try again.")
      }
    },
  }
}

export const createReportsServiceFor = (c: SupabaseClient) =>
  createReportsService({ transactions: createTransactionService(c), categories: createCategoryService(c), budgets: createBudgetService(c), accounts: createAccountService(c), members: createMembershipService(c), splits: createSplitService(c), settlements: createSplitService(c) })
