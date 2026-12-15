import type { SupabaseClient } from '@supabase/supabase-js'
import type { Minor, Transaction } from '../../domain/finance'
import type { SendFailure } from '../offline/sync/errors'
import { BUDGET_COLUMNS, budgetFromRow, shiftMonth, type Budget, type BudgetRow } from './budget'

/** Message is always safe to show to the user. */
export class BudgetError extends Error {}
/** The budget changed (or vanished) since the user loaded it; nothing was written. */
export class BudgetConflictError extends BudgetError {}

export type BudgetMutationOutcome =
  | { status: 'APPLIED' | 'ALREADY_APPLIED'; version: number }
  | { status: 'ALREADY_GONE' | 'FORBIDDEN' }
  | { status: 'CONFLICT'; reason: 'version_mismatch' | 'not_found'; version?: number }
  | { status: 'CONFLICT'; reason: 'duplicate'; id?: string }

export const BUDGET_DUPLICATE_MESSAGE = 'A budget for that category and month already exists.'
export const BUDGET_FORBIDDEN_MESSAGE = 'Only the wallet owner can change budgets.'

/** The original error is kept as `cause`, so the offline layer can tell a network failure from a real refusal. */
function fail(message: string, err: unknown): never {
  console.error('[budgets]', err)
  throw new BudgetError(message, { cause: err })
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
    /**
     * The one write path (online and offline replay): the version check, the owner check and the write happen
     * atomically in apply_budget_mutation. A conflict is a normal result, not an error; real failures are thrown raw
     * ({code, message, status}) for the sync engine to classify.
     */
    async mutate(m: { mutationId: string; op: 'CREATE' | 'UPDATE' | 'DELETE'; id: string; walletId: string; expectedVersion: number | null; payload: Record<string, unknown> | null }): Promise<BudgetMutationOutcome> {
      const { data, error, status } = await client.rpc('apply_budget_mutation', {
        p_mutation_id: m.mutationId, p_op: m.op, p_budget_id: m.id, p_wallet_id: m.walletId, p_expected_version: m.expectedVersion, p_payload: m.payload,
      })
      if (error) throw { code: error.code, message: error.message, status } satisfies SendFailure
      return data as BudgetMutationOutcome
    },
    /** `id` is the budget's UUID, made once by the caller (an offline item keeps it), so a retry can never create a second budget. */
    async create(walletId: string, b: { category_id: string; month: string; amount_minor: Minor; rollover?: boolean }, id: string = crypto.randomUUID(), mutationId: string = crypto.randomUUID()): Promise<void> {
      const r = await this.mutate({ mutationId, op: 'CREATE', id, walletId, expectedVersion: null, payload: { ...b, rollover: b.rollover === true } })
        .catch((e) => fail('Could not create the budget. Please try again.', e))
      if (r.status === 'APPLIED' || r.status === 'ALREADY_APPLIED') return
      if (r.status === 'CONFLICT' && r.reason === 'duplicate') throw new BudgetError(BUDGET_DUPLICATE_MESSAGE)
      if (r.status === 'FORBIDDEN') throw new BudgetError(BUDGET_FORBIDDEN_MESSAGE)
      fail('Could not create the budget. Please try again.', r)
    },
    /** Only the amount and the rollover setting can change. `expectedVersion` is the version the user saw; if someone changed it since, nothing is overwritten. */
    async update(walletId: string, id: string, expectedVersion: number | undefined, b: { amount_minor: Minor; rollover: boolean }, mutationId: string = crypto.randomUUID()): Promise<void> {
      const r = await this.mutate({ mutationId, op: 'UPDATE', id, walletId, expectedVersion: expectedVersion ?? null, payload: { amount_minor: b.amount_minor, rollover: b.rollover } })
        .catch((e) => fail('Could not save the budget. Please try again.', e))
      if (r.status === 'APPLIED' || r.status === 'ALREADY_APPLIED') return
      if (r.status === 'CONFLICT') throw new BudgetConflictError('Someone changed this budget first. Your change was not saved; the latest version is shown.')
      if (r.status === 'FORBIDDEN') throw new BudgetError(BUDGET_FORBIDDEN_MESSAGE)
      fail('Could not save the budget. Please try again.', r)
    },
    async remove(walletId: string, id: string, expectedVersion: number | undefined, mutationId: string = crypto.randomUUID()): Promise<void> {
      const r = await this.mutate({ mutationId, op: 'DELETE', id, walletId, expectedVersion: expectedVersion ?? null, payload: null })
        .catch((e) => fail('Could not delete the budget. Please try again.', e))
      if (r.status === 'APPLIED' || r.status === 'ALREADY_APPLIED' || r.status === 'ALREADY_GONE') return
      if (r.status === 'CONFLICT') throw new BudgetConflictError('Someone changed this budget, so it was not deleted. The latest version is shown.')
      if (r.status === 'FORBIDDEN') throw new BudgetError(BUDGET_FORBIDDEN_MESSAGE)
      fail('Could not delete the budget. Please try again.', r)
    },
  }
}
