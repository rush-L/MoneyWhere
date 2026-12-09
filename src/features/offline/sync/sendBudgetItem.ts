import type { createBudgetService } from '../../budgets/budgetService'
import type { BudgetOutboxItem } from '../outbox/budgetOutbox'
import { IntegrityError } from './errors'

type Svc = Pick<ReturnType<typeof createBudgetService>, 'mutate'>

export const BUDGET_DUPLICATE_CONFLICT = "A budget for this category and month was set elsewhere first. The server's budget was kept."
export const BUDGET_CATEGORY_GONE = 'This category no longer exists.'
export const BUDGET_NOT_OWNER = 'Only the wallet owner can change budgets.'

/**
 * Sends one budget outbox item through the version-aware RPC. Every item has a mutation id, so a lost response replays
 * as ALREADY_APPLIED instead of a false conflict. A conflict is a valid mutation that lost (the server's budget is
 * kept); FORBIDDEN and a vanished category are permanent (BLOCKED, never retried, never dropped). Any other raw
 * error is rethrown for classifyFailure (network -> PENDING, 22xxx/23xxx -> BLOCKED, 5xx -> FAILED).
 */
export async function sendBudgetItem(svc: Svc, i: BudgetOutboxItem): Promise<'ok' | 'conflict' | { conflict: string }> {
  if (!i.mutation_id) throw new IntegrityError(`Queued ${i.op} for budget ${i.id} has no mutation id; not sent.`)
  let r
  try {
    r = await svc.mutate({ mutationId: i.mutation_id, op: i.op, id: i.id, walletId: i.wallet_id, expectedVersion: i.expected_version, payload: i.payload as Record<string, unknown> | null })
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '23503') throw new IntegrityError(BUDGET_CATEGORY_GONE)
    throw e
  }
  if (r.status === 'CONFLICT') return r.reason === 'duplicate' ? { conflict: BUDGET_DUPLICATE_CONFLICT } : 'conflict'
  if (r.status === 'FORBIDDEN') throw new IntegrityError(BUDGET_NOT_OWNER)
  return 'ok' // APPLIED, ALREADY_APPLIED, ALREADY_GONE
}
