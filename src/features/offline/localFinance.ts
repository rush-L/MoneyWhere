import type { Account } from '../accounts/account'
import type { createAccountService } from '../accounts/accountService'
import { buildDashboard, type DashboardData, type DashboardInputs } from '../dashboard/dashboard'
import type { createDashboardServiceFor } from '../dashboard/dashboardService'
import { asSplitExpenses, type ReportInputs, type ReportRow } from '../reports/report'
import type { SplitExpense } from '../../domain/finance'
import { projectSplits, splitsTyped, typedBaseline } from '../split/split'
import type { createReportsServiceFor } from '../reports/reportsService'
import { incomePlansKey } from '../incomePlans/incomePlans'
import { buildFunds, fundsKey } from '../reserved/reserved'
import type { createTransactionService } from '../transactions/transactionService'
import { readThrough, type Cache, type ReadResult } from './db/cache'
import { carryAvailable, projectBudgets } from '../budgets/budgetProjection'
import { budgetsOfMonth } from '../budgets/carry'
import type { BudgetOutboxItem } from './outbox/budgetOutbox'
import type { FundEntryOutboxItem } from './outbox/fundEntryOutbox'
import type { OutboxItem } from './outbox/outbox'
import { localBalances, localSpend, pendingEffect } from './outbox/projection'

/**
 * Local financial state = server baseline (network, else the per-user snapshot) + pending outbox items, replayed
 * through the domain. Loaders return the baseline; `project*` are pure and run on every render, so a queued item
 * shows immediately and a synced one drops out without a refetch. No IndexedDB or React in the projections.
 */
export const accountsKey = (userId: string, walletId: string) => `${userId}:accounts:${walletId}`
export const categoriesKey = (userId: string, walletId: string) => `${userId}:categories:${walletId}`
export const budgetsKey = (userId: string, walletId: string, month: string) => `${userId}:budgets:${walletId}:${month}`
export const dashboardKey = (userId: string, walletId: string, month: string) => `${userId}:dashboard:${walletId}:${month}`

export interface AccountsSnapshot {
  accounts: Account[]
  /** Pending outbox ids the server already had when the snapshot was taken (they are counted by the baseline). */
  confirmed: string[]
}

/** Ids worth asking the server about: this wallet's unsynced items that can affect totals (BLOCKED never do). */
export const pendingIds = (items: readonly OutboxItem[], walletId: string): string[] =>
  items.filter((i) => i.wallet_id === walletId && i.status !== 'BLOCKED').map((i) => i.id)

export function loadAccounts(
  cache: Cache | null,
  svc: { accounts: Pick<ReturnType<typeof createAccountService>, 'list'>; tx: Pick<ReturnType<typeof createTransactionService>, 'existingIds'> },
  userId: string,
  walletId: string,
  items: readonly OutboxItem[],
  onSettled?: (r: ReadResult<AccountsSnapshot>) => void,
) {
  return readThrough<AccountsSnapshot>(cache, accountsKey(userId, walletId), async () => {
    const [accounts, confirmed] = await Promise.all([svc.accounts.list(walletId), svc.tx.existingIds(pendingIds(items, walletId))])
    return { accounts, confirmed }
  }, onSettled)
}

/** The same data without its split baseline: what a snapshot saved before split incomes (no transaction types) reads as. */
const withoutSplits = <T extends { splits?: unknown }>(d: T): T => {
  const copy = { ...d }
  delete copy.splits
  return copy
}

export function loadDashboard(
  cache: Cache | null,
  svc: ReturnType<typeof createDashboardServiceFor>,
  userId: string,
  walletId: string,
  month: string,
  items: readonly OutboxItem[],
  onSettled?: (r: ReadResult<DashboardInputs>) => void,
) {
  // A saved split baseline without transaction types (from before split incomes) is dropped here, so every reader treats it as "no splits".
  const untyped = (d: DashboardInputs): DashboardInputs => (d.splits && !typedBaseline(d.splits) ? withoutSplits(d) : d)
  return readThrough<DashboardInputs>(cache, dashboardKey(userId, walletId, month), async () => {
    const d = await svc.load(walletId, month, pendingIds(items, walletId))
    // the Accounts page reads the same baseline, so it also works offline after only the Dashboard was opened
    cache?.put(accountsKey(userId, walletId), { accounts: d.accounts, confirmed: d.confirmed }).catch((e) => console.error('[offline] cache write failed', e))
    // the Accounts, Wishlist and Events pages read the same funds baseline (spec 12.3)
    if (d.funds) cache?.put(fundsKey(userId, walletId), d.funds).catch((e) => console.error('[offline] cache write failed', e))
    // the Plans view and the transaction list read the same income plans baseline (spec 12.4)
    if (d.incomePlans) cache?.put(incomePlansKey(userId, walletId), d.incomePlans).catch((e) => console.error('[offline] cache write failed', e))
    return d
  }, onSettled && ((r) => onSettled({ ...r, data: untyped(r.data) }))).then((r) => ({ ...r, data: untyped(r.data) }))
}

/**
 * Accounts referenced by this wallet's pending transactions: the source and, for a transfer, the destination.
 * Built on pendingEffect, so the same items count here as in balances (BLOCKED and CONFLICT never do). Rows the server
 * already has are not listed: their accounts report `hasTransactions` themselves.
 */
export function pendingAccountUse(s: { confirmed: readonly string[] }, items: readonly OutboxItem[], walletId: string): Set<string> {
  const ids = new Set<string>()
  for (const t of livePendingRows(s.confirmed, items, walletId)) {
    ids.add(t.account_id)
    if (t.destination_account_id) ids.add(t.destination_account_id)
  }
  return ids
}

/**
 * Categories used by this wallet's pending expenses and incomes (an income may carry an income category). Transfers carry
 * no category and never count, even if a payload had one. Same live rows as the balances (PENDING, SYNCING, FAILED; never BLOCKED or CONFLICT). This reads only
 * this device's outbox: a queued expense on another member's device cannot be seen from here.
 * `confirmed`: ids the server already has (none are known on the Categories page, so a send that actually succeeded
 * but is still queued counts as pending: that can only block a delete the server would refuse anyway).
 */
export function pendingCategoryUse(s: { confirmed: readonly string[] }, items: readonly OutboxItem[], walletId: string): Set<string> {
  const ids = new Set<string>()
  for (const t of livePendingRows(s.confirmed, items, walletId)) if (t.type !== 'transfer' && t.category_id) ids.add(t.category_id)
  return ids
}

/** The single reading of the outbox shared by both: new pending rows plus the new state of pending edits. */
function livePendingRows(confirmed: readonly string[], items: readonly OutboxItem[], walletId: string) {
  const e = pendingEffect(confirmed.map((id) => ({ id })), items, walletId)
  return [...e.added, ...e.overlaid.values()]
}

export const projectAccounts = (s: { accounts: readonly Account[]; confirmed: readonly string[] }, items: readonly OutboxItem[], walletId: string): Account[] =>
  localBalances(s.accounts, s.confirmed.map((id) => ({ id })), items, walletId)

/** Dashboard numbers from the same pending-aware balances and spending the other pages use (no second formula). */
export const projectDashboard = (s: DashboardInputs, items: readonly OutboxItem[], walletId: string, today?: string, budgetItems: readonly BudgetOutboxItem[] = [], entryItems: readonly FundEntryOutboxItem[] = []): DashboardData =>
  buildDashboard({
    ...withBudgetChanges(s, budgetItems, walletId),
    // funds + pending linked expenses and queued entries (a queued Spend from fund or Reserve moves Reserved at once); a snapshot without funds shows no Reserved figure
    fundFigures: s.funds ? buildFunds(s.funds, items, walletId, entryItems) : null,
    accounts: projectAccounts(s, items, walletId),
    // expense + income baseline rows go through one projection, so pending income/expenses show and synced ones count once
    // the chain months' rows (rollover) join the same list: a pending edit of an earlier expense then moves the carry too
    spend: localSpend([...s.spend, ...(s.income ?? []), ...(s.carry?.spend ?? [])], s.confirmed.map((id) => ({ id })), items, walletId),
    income: [], // already merged into spend above; avoids counting it twice
  }, today)

/**
 * The month's budgets and the rollover budgets with this device's pending budget changes applied (BLOCKED and CONFLICT
 * never count). If a change makes a carry chain reach further back than the saved spending rows, the carry is dropped
 * (the Dashboard then says it is unavailable), never shown as zero. No budget items = the input unchanged.
 */
function withBudgetChanges(s: DashboardInputs, budgetItems: readonly BudgetOutboxItem[], walletId: string): DashboardInputs {
  if (!budgetItems.some((i) => i.wallet_id === walletId)) return s
  const all = s.carry ? projectBudgets(s.carry.budgets, budgetItems, walletId) : null
  return {
    ...s,
    budgets: all ? budgetsOfMonth(all.budgets, s.month) : projectBudgets(s.budgets, budgetItems, walletId, s.month).budgets,
    carry: s.carry && all && carryAvailable(s.carry.budgets, all.budgets, s.month) ? { ...s.carry, budgets: all.budgets } : undefined,
  }
}

export const reportsKey = (userId: string, walletId: string) => `${userId}:reports:${walletId}`

/** Reports baseline of one wallet: network first, else this device's snapshot (purged on sign-out like the others). */
export function loadReports(
  cache: Cache | null,
  svc: ReturnType<typeof createReportsServiceFor>,
  userId: string,
  walletId: string,
  items: readonly OutboxItem[],
  onSettled?: (r: ReadResult<ReportInputs>) => void,
) {
  const untyped = (d: ReportInputs): ReportInputs => (d.splits && !splitsTyped(d.splits) ? withoutSplits(d) : d) // saved before split incomes: no splits
  return readThrough<ReportInputs>(cache, reportsKey(userId, walletId), () => svc.load(walletId, pendingIds(items, walletId)), onSettled && ((r) => onSettled({ ...r, data: untyped(r.data) }))).then((r) => ({ ...r, data: untyped(r.data) }))
}

/**
 * One wallet's rows for Reports: the whole history plus pending outbox items, through the SAME localSpend the Dashboard
 * uses (BLOCKED and CONFLICT never count, synced rows count once). The domain functions then pick each month.
 *
 * Payer for the member reports: a queued create whose payload has no paid_by_user_id ("keep the default" in the form) is
 * counted under the item's owner, because the server sets paid_by to the creator when it is empty and an outbox item is only
 * ever sent by the user who queued it (itemToRow does this; a transfer has none). A queued edit with no payer keeps the row's
 * payer, even null (Former member). Rows carry account ids and destination ids from the payload for the account analysis.
 */
export const projectReportRows = (s: ReportInputs, items: readonly OutboxItem[], walletId: string): ReportRow[] =>
  localSpend(s.transactions, s.confirmed.map((id) => ({ id })), items, walletId)

/**
 * One wallet's split expenses and incomes for Reports' *Whose share*: the saved shares + pending outbox splits through the SAME projectSplits Balances uses
 * (PENDING, SYNCING and FAILED count; BLOCKED and CONFLICT never). `undefined` = the saved data has no splits (a snapshot from before Whose share, or one whose splits have no type: from before split incomes).
 */
export const projectReportSplits = (s: ReportInputs, items: readonly OutboxItem[], walletId: string): SplitExpense[] | undefined =>
  s.splits && splitsTyped(s.splits) ? projectSplits(asSplitExpenses(s.splits), [...s.transactions, ...s.confirmed.map((id) => ({ id }))], items, walletId).expenses : undefined
