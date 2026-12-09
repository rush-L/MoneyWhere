import { chainStartMonth } from '../../domain/finance'
import type { BudgetOutboxItem } from '../offline/outbox/budgetOutbox'
import { toRolloverBudget, type Budget } from './budget'

/**
 * Server budgets + this device's open budget changes (spec 12, 14), the same idea as the transaction projection:
 * PENDING, SYNCING and FAILED items count; BLOCKED and CONFLICT never do (the server's budget stands). Pure.
 *
 *  CREATE  adds the budget, unless the server already has that id (the server wins) or already has a budget for that
 *          category and month (the send would end in a duplicate conflict).
 *  UPDATE  sets amount and rollover on the server's budget, unless that budget changed (version) or is gone: the
 *          send can only end in CONFLICT, so nothing is applied.
 *  DELETE  removes the budget (same exceptions).
 *
 * `server` may be one month's budgets or every budget of the wallet; pass `month` for a month list so a queued CREATE
 * of another month is not added to it. `pending` maps the id of every shown budget that carries an unsent change.
 */
export function projectBudgets(server: readonly Budget[], items: readonly BudgetOutboxItem[], walletId: string, month?: string): { budgets: Budget[]; pending: Map<string, BudgetOutboxItem> } {
  const byId = new Map(server.map((b) => [b.id, b]))
  const taken = new Set(server.map((b) => `${b.categoryId}|${b.month}`))
  const removed = new Set<string>()
  const changed = new Map<string, Budget>()
  const added: Budget[] = []
  const pending = new Map<string, BudgetOutboxItem>()
  for (const i of items) {
    if (i.wallet_id !== walletId || i.status === 'BLOCKED' || i.status === 'CONFLICT' || i.status === 'SYNCED') continue
    const p = i.payload
    if (i.op === 'CREATE') {
      if (!p?.category_id || !p.month || byId.has(i.id) || taken.has(`${p.category_id}|${p.month}`) || (month !== undefined && p.month !== month)) continue
      added.push({ id: i.id, walletId, categoryId: p.category_id, month: p.month, amountMinor: p.amount_minor, rollover: p.rollover === true })
      taken.add(`${p.category_id}|${p.month}`)
      pending.set(i.id, i)
      continue
    }
    const row = byId.get(i.id)
    if (!row || (row.version !== undefined && i.expected_version !== null && row.version !== i.expected_version)) continue
    if (i.op === 'DELETE') removed.add(i.id)
    else if (p) {
      changed.set(i.id, { ...row, amountMinor: p.amount_minor, rollover: p.rollover === true })
      pending.set(i.id, i)
    }
  }
  const budgets = [...server.filter((b) => !removed.has(b.id)).map((b) => changed.get(b.id) ?? b), ...added]
  return { budgets, pending }
}

/**
 * Can the carry still be trusted after the changes? The saved baseline holds the expense rows of the chain months back
 * to the earliest month the SERVER's budgets reach. A queued change that makes a chain reach further back (or start where
 * the server has none) has no spending rows to compute from: the carry is then unavailable, never silently zero.
 */
export function carryAvailable(server: readonly Budget[], projected: readonly Budget[], month: string): boolean {
  const after = chainStartMonth(projected.map(toRolloverBudget), month)
  if (after === null) return true
  const before = chainStartMonth(server.map(toRolloverBudget), month)
  return before !== null && before <= after
}

export const BUDGET_PENDING_CATEGORY_MESSAGE = 'This category has a budget change waiting to sync on this device. Sync or dismiss it first.'

/** Does any budget change of this wallet, in ANY status (an unresolved one still names the category), use one of these categories? */
export const budgetItemUsesCategory = (items: readonly BudgetOutboxItem[], walletId: string, categoryIds: readonly string[]): boolean =>
  items.some((i) => i.wallet_id === walletId && categoryIds.includes(i.payload?.category_id ?? i.base?.categoryId ?? ''))
