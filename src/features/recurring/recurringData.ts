import type { SupabaseClient } from '@supabase/supabase-js'
import type { Account } from '../accounts/account'
import { createAccountService } from '../accounts/accountService'
import type { Category } from '../categories/category'
import { createCategoryService } from '../categories/categoryService'
import { readThrough, type Cache, type ReadResult } from '../offline/db/cache'
import { createCardService } from '../cards/cardService'
import { createInstallmentService } from '../installments/installmentService'
import { recurringKey, type RecurringSnapshot } from './recurring'
import { createRecurringService } from './recurringService'

/** What the Recurring page and the Dashboard card read: the rule snapshot plus the names it needs. One per user and wallet; removed on sign-out with every other snapshot. */
export interface RecurringData extends RecurringSnapshot {
  accounts: Account[]
  categories: Category[]
}

/** Network first, else this device's snapshot (spec 14). All-or-nothing: a partial read never replaces the snapshot. */
export function loadRecurringData(cache: Cache | null, client: SupabaseClient, userId: string, walletId: string, onSettled?: (r: ReadResult<RecurringData>) => void) {
  return readThrough<RecurringData>(cache, recurringKey(userId, walletId), async () => {
    const [snapshot, installments, accounts, categories, cards] = await Promise.all([createRecurringService(client).load(walletId), createInstallmentService(client).load(walletId), createAccountService(client).list(walletId), createCategoryService(client).list(walletId), createCardService(client).load(walletId)])
    return { ...snapshot, ...installments, accounts, categories, cards }
  }, onSettled)
}
