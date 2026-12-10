import type { SupabaseClient } from '@supabase/supabase-js'
import { ALREADY_PLANNED, LINE_COLUMNS, OVER_INCOME, PLAN_COLUMNS, type Allocation, type IncomePlan, type IncomePlansBaseline, type PlanLine } from './incomePlans'

/** Message is always safe to show to the user. */
export class IncomePlanError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[income plans]', err)
  throw new IncomePlanError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would hide plans or allocations
const LOAD = 'Could not load income plans. Please try again.'
export const DENIED = 'Only the person who created this, or the wallet owner, can do that.'
export const NOT_FOUND = 'This plan no longer exists, or you are not a member of the wallet.'

/** Database refusals as a sentence the person can act on. Anything unknown keeps the fallback. */
export function writeMessage(e: unknown, fallback: string): string {
  const { code, message } = (e ?? {}) as { code?: string; message?: string }
  switch (code) {
    case 'MW014': return `Check the plan: ${message ? message.charAt(0).toUpperCase() + message.slice(1) : 'a line or the name is not valid'}.`
    case 'MW015': return OVER_INCOME
    case 'MW016':
    case '23505': return ALREADY_PLANNED
    case 'MW017': return 'Only an income can have a plan.'
    case '42501': return 'You cannot change this plan, or the income is not in your wallet.'
    default: return fallback
  }
}

interface LineRow extends PlanLine {
  position: number
}
const toLines = (rows: readonly LineRow[] | null | undefined): PlanLine[] =>
  [...(rows ?? [])].sort((a, b) => a.position - b.position).map(({ dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor }) => ({ dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor }))

type PlanRow = Omit<IncomePlan, 'lines'> & { income_plan_lines: LineRow[] | null }
type Income = Allocation['income']
type AllocationRow = Omit<Allocation, 'lines' | 'income'> & { income_allocation_lines: LineRow[] | null; income: Income | Income[] | null }

const payload = (lines: readonly PlanLine[]) => lines.map(({ dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor }) => ({ dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor }))

/** Plan and allocation writes need a connection (spec 14): nothing here is queued. The database generates the ids and sets the creator. */
export function createIncomePlanService(client: SupabaseClient) {
  async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
    const all: T[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await read(from, from + PAGE - 1)
      if (error || !data) fail(LOAD, error)
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }
  return {
    /** Every plan of the wallet with its lines, oldest first (RLS limits rows to current members). */
    async plans(walletId: string): Promise<IncomePlan[]> {
      const rows = await pageAll<PlanRow>((a, b) => client.from('income_plans').select(`${PLAN_COLUMNS}, income_plan_lines(${LINE_COLUMNS})`).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<PlanRow[]>())
      return rows.map(({ income_plan_lines, ...p }) => ({ ...p, lines: toLines(income_plan_lines) }))
    },
    /** Every allocation of the wallet with its lines and the CURRENT amount, date and payer of its income. */
    async allocations(walletId: string): Promise<Allocation[]> {
      const rows = await pageAll<AllocationRow>((a, b) =>
        client.from('income_allocations').select(`id, wallet_id, transaction_id, plan_id, plan_name, created_by, created_at, auto_applied, income_allocation_lines(${LINE_COLUMNS}), income:transactions(id, amount_minor, date, paid_by_user_id)`).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<AllocationRow[]>())
      return rows.flatMap(({ income_allocation_lines, income, ...a }) => {
        const inc = Array.isArray(income) ? income[0] : income
        return inc ? [{ ...a, lines: toLines(income_allocation_lines), income: inc }] : []
      })
    },
    /** What the Dashboard snapshot, the Plans view and the transaction list need. All-or-nothing. */
    async baseline(walletId: string): Promise<IncomePlansBaseline> {
      const [plans, allocations] = await Promise.all([this.plans(walletId), this.allocations(walletId)])
      return { plans, allocations }
    },
    /** Creates (planId null) or edits a plan and replaces all its lines in one call. Returns the plan id. */
    async savePlan(walletId: string, planId: string | null, name: string, lines: readonly PlanLine[]): Promise<string> {
      const { data, error } = await client.rpc('save_income_plan', { p_wallet_id: walletId, p_plan_id: planId, p_name: name, p_lines: payload(lines) })
      if (error) fail(writeMessage(error, 'Could not save the plan. Please try again.'), error)
      return data as string
    },
    /** Removes the plan only: allocations made from it stay. Creator or wallet owner only (the database decides). */
    async removePlan(id: string): Promise<void> {
      const { data, error } = await client.from('income_plans').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the plan. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
    /** Applies lines to an income (planId null = started blank). Refused when they add up to more than the income. */
    async apply(transactionId: string, planId: string | null, lines: readonly PlanLine[]): Promise<string> {
      const { data, error } = await client.rpc('apply_income_allocation', { p_transaction_id: transactionId, p_plan_id: planId, p_lines: payload(lines) })
      if (error) fail(writeMessage(error, 'Could not apply the plan. Please try again.'), error)
      return data as string
    },
    /**
     * Applies lines AND writes one reserve entry per listed fund in one call (spec 12.4, Reserve now): all or nothing. The server computes
     * each amount from the income; only call it after the person ticked and confirmed. With no fund it is a plain apply.
     */
    async applyAndReserve(transactionId: string, planId: string | null, lines: readonly PlanLine[], fundIds: readonly string[]): Promise<string> {
      if (fundIds.length === 0) return this.apply(transactionId, planId, lines)
      const { data, error } = await client.rpc('apply_income_plan', { p_transaction_id: transactionId, p_plan_id: planId, p_lines: payload(lines), p_reserve_fund_ids: fundIds })
      if (error) fail(writeMessage(error, 'Could not apply the plan. Nothing was reserved. Please try again.'), error)
      return data as string
    },
    async updateAllocation(id: string, lines: readonly PlanLine[]): Promise<void> {
      const { error } = await client.rpc('update_income_allocation', { p_allocation_id: id, p_lines: payload(lines) })
      if (error) fail(error.code === '42501' ? DENIED : writeMessage(error, 'Could not save the plan for this income. Please try again.'), error)
    },
    async removeAllocation(id: string): Promise<void> {
      const { data, error } = await client.from('income_allocations').delete().eq('id', id).select('id')
      if (error) fail('Could not remove the plan. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
  }
}

