import type { SupabaseClient } from '@supabase/supabase-js'
import { useCallback } from 'react'
import type { Budget } from '../budgets/budget'
import { createBudgetService, type SpendRow } from '../budgets/budgetService'
import type { Category } from '../categories/category'
import { createCategoryService } from '../categories/categoryService'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import type { OutboxItem } from '../offline/outbox/outbox'
import { createReservedFundService } from '../reserved/reservedFundService'
import { useSnapshot } from '../reserved/reservedData'
import { createIncomePlanService } from './incomePlanService'
import { incomePlansKey, incomePlansMonthKey, type FundEntryRef, type IncomePlansBaseline } from './incomePlans'


/**
 * What the Plans view needs for ONE month on top of the baseline: the categories, the month's budgets, expenses and incomes (pending
 * outbox items are overlaid by the view, not saved here), the funds and the month's reserve / release entries. Saved per user, wallet
 * and month for offline reading (spec 14).
 */
export interface PlansMonthSnapshot {
  month: string
  cats: Category[]
  budgets: Budget[]
  spend: SpendRow[]
  income: SpendRow[]
  funds: { id: string; name: string }[]
  entries: FundEntryRef[]
}

/** The wallet's plans and allocations. Also written by the Dashboard load, so it exists offline after only the Dashboard was opened. */
export function loadIncomePlans(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, onSettled?: (r: ReadResult<IncomePlansBaseline>) => void) {
  return readThrough<IncomePlansBaseline>(cache, incomePlansKey(userId, walletId), () => createIncomePlanService(client).baseline(walletId), onSettled)
}

export function loadPlansMonth(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, month: string, onSettled?: (r: ReadResult<PlansMonthSnapshot>) => void) {
  return readThrough<PlansMonthSnapshot>(cache, incomePlansMonthKey(userId, walletId, month), async () => {
    const budgets = createBudgetService(client)
    const prefix = month.slice(0, 7)
    const [cats, monthBudgets, spend, income, funds, entries] = await Promise.all([
      createCategoryService(client).list(walletId),
      budgets.list(walletId, month),
      budgets.spending(walletId, month),
      budgets.income(walletId, month),
      createReservedFundService(client).list(walletId),
      createReservedFundService(client).listEntries(walletId),
    ])
    return {
      month,
      cats,
      budgets: monthBudgets,
      spend,
      income,
      funds: funds.map((f) => ({ id: f.id, name: f.name })),
      entries: entries.filter((e) => e.entry_date.startsWith(prefix)).map((e) => ({ fund_id: e.fund_id, kind: e.kind, amount_minor: e.amount_minor, entry_date: e.entry_date })),
    }
  }, onSettled)
}

export function useIncomePlans(walletId: string, userId: string) {
  const run = useCallback((cache: Cache | null, client: SupabaseClient, _items: readonly OutboxItem[], onSettled?: (r: ReadResult<IncomePlansBaseline>) => void) => loadIncomePlans(cache, client, userId, walletId, onSettled), [userId, walletId])
  return useSnapshot<IncomePlansBaseline>(walletId, run)
}

export function usePlansMonth(walletId: string, userId: string, month: string) {
  const run = useCallback((cache: Cache | null, client: SupabaseClient, _items: readonly OutboxItem[], onSettled?: (r: ReadResult<PlansMonthSnapshot>) => void) => loadPlansMonth(cache, client, userId, walletId, month, onSettled), [userId, walletId, month])
  return useSnapshot<PlansMonthSnapshot>(walletId, run)
}
