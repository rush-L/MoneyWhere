import type { SupabaseClient } from '@supabase/supabase-js'
import type { Minor, Transaction } from '../../domain/finance'
import { BUDGET_COLUMNS, budgetFromRow, shiftMonth, type Budget, type BudgetRow } from './budget'

/** Message is always safe to show to the user. */
export class BudgetError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[budgets]', err)
  throw new BudgetError(message)
}

export type SpendRow = Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'category_id' | 'date'>
const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would understate spending

/** One wallet's rows of one transaction type with fromMonth <= date < toMonthExclusive, five columns only, filtered and paged by the database. */
async function rangeRows(client: SupabaseClient, walletId: string, fromMonth: string, toMonthExclusive: string, type: 'expense' | 'income'): Promise<SpendRow[]> {
  const all: SpendRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client
      .from('transactions')
      .select('id, type, amount_minor, category_id, date')
      .eq('wallet_id', walletId)
      .eq('type', type)
      .gte('date', fromMonth)
      .lt('date', toMonthExclusive)
      .order('id')
      .range(from, from + PAGE - 1)
      .returns<SpendRow[]>()
    if (error) fail(type === 'income' ? 'Could not load income. Please try again.' : 'Could not load spending. Please try again.', error)
    all.push(...data)
    if (data.length < PAGE) return all
  }
}

const monthRows = (client: SupabaseClient, walletId: string, month: string, type: 'expense' | 'income') => rangeRows(client, walletId, month, shiftMonth(month, 1), type)

export function createBudgetService(client: SupabaseClient) {
  return {
    /** RLS limits rows to wallets the caller belongs to. */
    async list(walletId: string, month: string): Promise<Budget[]> {
      const { data, error } = await client.from('budgets').select(BUDGET_COLUMNS).eq('wallet_id', walletId).eq('month', month).returns<BudgetRow[]>()
      if (error) fail('Could not load budgets. Please try again.', error)
      return data.map(budgetFromRow)
    },
    /** Every budget of the wallet, all months (data export). Paged like the other lists; RLS limits rows to members. */
    async listAll(walletId: string): Promise<Budget[]> {
      const all: Budget[] = []
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await client
          .from('budgets')
          .select(BUDGET_COLUMNS)
          .eq('wallet_id', walletId)
          .order('month')
          .order('id')
          .range(from, from + PAGE - 1)
          .returns<BudgetRow[]>()
        if (error) fail('Could not load budgets. Please try again.', error)
        all.push(...data.map(budgetFromRow))
        if (data.length < PAGE) return all
      }
    },
    /**
     * Expenses of one wallet in one month, four columns only, filtered by the database (never the whole history).
     * ponytail: rolled up client-side by spendingByBudgetCategory; move to a SQL aggregate when a month's expense
     * rows get large.
     */
    async spending(walletId: string, month: string): Promise<SpendRow[]> {
      return monthRows(client, walletId, month, 'expense')
    },
    /**
     * Expenses with fromMonth <= date < toMonthExclusive (YYYY-MM-01 bounds): the earlier months a rollover chain needs.
     * Read-only, same five columns, paging and type filter as `spending`.
     */
    async spendingRange(walletId: string, fromMonth: string, toMonthExclusive: string): Promise<SpendRow[]> {
      return rangeRows(client, walletId, fromMonth, toMonthExclusive, 'expense')
    },
    /** Income of one wallet in one month (Dashboard Monthly Income). Same columns and paging as spending. */
    async income(walletId: string, month: string): Promise<SpendRow[]> {
      return monthRows(client, walletId, month, 'income')
    },
    async create(walletId: string, b: { category_id: string; month: string; amount_minor: Minor; rollover?: boolean }): Promise<void> {
      const { error } = await client.from('budgets').insert({ id: crypto.randomUUID(), wallet_id: walletId, ...b, rollover: b.rollover === true })
      if (error) fail(error.code === '23505' ? 'A budget for that category and month already exists.' : 'Could not create the budget. Please try again.', error)
    },
    /** Only the amount and the rollover setting can change. RLS hides rows from non-owners, so "no row updated" means no permission. */
    async update(id: string, b: { amount_minor: Minor; rollover: boolean }): Promise<void> {
      const { data, error } = await client.from('budgets').update({ amount_minor: b.amount_minor, rollover: b.rollover }).eq('id', id).select('id')
      if (error) fail('Could not save the budget. Please try again.', error)
      if (data.length === 0) fail('Could not save the budget. Only the wallet owner can edit it.', 'no rows updated')
    },
    async remove(id: string): Promise<void> {
      const { data, error } = await client.from('budgets').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the budget. Please try again.', error)
      if (data.length === 0) fail('Could not delete the budget. Only the wallet owner can delete it.', 'no rows deleted')
    },
  }
}
