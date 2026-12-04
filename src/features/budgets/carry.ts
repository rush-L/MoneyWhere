import { chainStartMonth } from '../../domain/finance'
import { toRolloverBudget, type Budget } from './budget'
import type { createBudgetService, SpendRow } from './budgetService'

/**
 * What a month needs, besides its own rows, to compute carry-over (spec 12.1): every budget of the wallet (all months,
 * so earlier chain links, the next month's budget and the previous month's setting are all there) and the expense rows
 * of the chain months, from the earliest month a carry reaching the target month needs up to, not including, the
 * target month. Saved in the offline snapshot so the carry also works offline.
 */
export interface CarryData {
  budgets: Budget[]
  spend: SpendRow[]
}

type Svc = Pick<ReturnType<typeof createBudgetService>, 'listAll' | 'spendingRange'>

/** Budgets first (the chain start comes from them), then only the expense range that chain needs; no chain, no range read. */
export async function loadCarry(svc: Svc, walletId: string, month: string): Promise<CarryData> {
  const budgets = await svc.listAll(walletId)
  const start = chainStartMonth(budgets.map(toRolloverBudget), month)
  return { budgets, spend: start ? await svc.spendingRange(walletId, start, month) : [] }
}

/** The target month's own budgets out of every budget of the wallet. */
export const budgetsOfMonth = (all: readonly Budget[], month: string): Budget[] => all.filter((b) => b.month === month)
