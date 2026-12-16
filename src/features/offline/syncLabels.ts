import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { ALREADY_RESERVED } from '../reserved/reserved'
import { ENTRY_FUND_GONE, ENTRY_INVALID, ENTRY_NOT_MEMBER } from '../reserved/reservedFundService'
import type { OutboxStatus } from './outbox/outbox'
import { BUDGET_CATEGORY_GONE, BUDGET_DUPLICATE_CONFLICT, BUDGET_NOT_OWNER } from './sync/sendBudgetItem'
import { FUND_LINK_LOCKED_MESSAGE, ITEM_BOUGHT_MESSAGE, OCCURRENCE_TAKEN_MESSAGE, PAYMENT_TAKEN_MESSAGE, SPLIT_MEMBER_MESSAGE, SPLIT_SHARES_MESSAGE, SPLIT_TYPE_MESSAGE, SETTLEMENT_TRANSFER_MESSAGE, WALLET_TRANSFER_MESSAGE, LOAN_EXTRA_DELETE_MESSAGE, LOAN_EXTRA_LOCKED_MESSAGE, LOAN_EXTRA_PAID_OFF_MESSAGE, WALLET_ARCHIVED_CODE } from './sync/errors'

/** Shown whenever data comes from this device's snapshot instead of the server. */
export const staleNote = (revalidating: boolean) =>
  revalidating ? 'Showing data saved on this device. Checking for updates…' : 'Showing data saved on this device. Reconnect to refresh.'

/**
 * Unsynced changes of one wallet. `issues`: FAILED, BLOCKED or CONFLICT (need attention). `pending`: the rest.
 * `counted`: those that move the figures shown on screen (projection ignores BLOCKED and CONFLICT items).
 */
export function syncCounts(items: readonly { wallet_id: string; status: string }[], walletId: string): { issues: number; pending: number; counted: number } {
  const mine = items.filter((i) => i.wallet_id === walletId)
  const issues = mine.filter((i) => i.status === 'FAILED' || i.status === 'BLOCKED' || i.status === 'CONFLICT').length
  return { issues, pending: mine.length - issues, counted: mine.filter((i) => i.status !== 'BLOCKED' && i.status !== 'CONFLICT').length }
}

export type SyncTone = 'info' | 'warn' | 'error'

/**
 * The same for a queued reserve / release entry (spec 14). Entries are never edited, so there is no `editable`. BLOCKED shows the
 * stored reason (not a member, already recorded) when it is one of ours, else a generic sentence; CONFLICT says the fund is gone.
 */
export function describeEntrySync(status: Exclude<OutboxStatus, 'SYNCED'>, lastError?: string | null): { text: string; tone: SyncTone } {
  switch (status) {
    case 'PENDING':
      return { text: '↻ Saved on this device · waiting to sync', tone: 'info' }
    case 'SYNCING':
      return { text: '↻ Syncing…', tone: 'info' }
    case 'FAILED':
      return { text: '⚠ Not synced yet. It is saved on this device and will be retried automatically.', tone: 'warn' }
    case 'BLOCKED': {
      const known = [ENTRY_NOT_MEMBER, ALREADY_RESERVED, ENTRY_INVALID].find((m) => lastError?.includes(m))
      return { text: `⚠ Not synced: ${known ?? 'the server rejected this entry.'} It is not counted. Dismiss it to remove it from this device.`, tone: 'error' }
    }
    case 'CONFLICT':
      return { text: `⚠ Not recorded: ${ENTRY_FUND_GONE.replace(/^This fund/, 'the fund')}`, tone: 'error' }
  }
}

/**
 * The same for a budget change (spec 12): plain language only. `editable`: never sent, so nothing can be in doubt.
 * `lastError`: a BLOCKED item says why (not the owner, category gone, duplicate month); CONFLICT says the server's budget won.
 */
export function describeBudgetSync(status: Exclude<OutboxStatus, 'SYNCED'>, attempted: boolean, lastError?: string | null): { text: string; tone: SyncTone; editable: boolean } {
  switch (status) {
    case 'PENDING':
      return attempted
        ? { text: '↻ Waiting to sync. It can be changed again once the server confirms it.', tone: 'info', editable: false }
        : { text: '↻ Saved on this device · waiting to sync', tone: 'info', editable: true }
    case 'SYNCING':
      return { text: '↻ Syncing…', tone: 'info', editable: false }
    case 'FAILED':
      return { text: '⚠ Not synced yet. It is saved on this device and will be retried automatically.', tone: 'warn', editable: false }
    case 'BLOCKED':
      if (lastError?.includes(BUDGET_NOT_OWNER)) return { text: `⚠ Not synced: ${BUDGET_NOT_OWNER} Dismiss it to see the budget as the server has it.`, tone: 'error', editable: false }
      if (lastError?.includes(BUDGET_CATEGORY_GONE)) return { text: `⚠ Not synced: ${BUDGET_CATEGORY_GONE} Dismiss it to see the budget as the server has it.`, tone: 'error', editable: false }
      return { text: "⚠ Not synced: the server rejected this budget change. It exists only on this device and isn't counted by the server. Dismiss it to see the budget as the server has it.", tone: 'error', editable: false }
    case 'CONFLICT':
      if (lastError?.includes(BUDGET_DUPLICATE_CONFLICT)) return { text: `⚠ Your offline budget wasn't applied: ${BUDGET_DUPLICATE_CONFLICT}`, tone: 'error', editable: false }
      return { text: "⚠ Your offline budget change wasn't applied: someone changed this budget first. The server version is shown.", tone: 'error', editable: false }
  }
}

/**
 * What the user is told about a transaction the server has not confirmed. Plain language only: raw error text
 * never reaches the screen. `editable` = safe to change on this device (never sent, so nothing can be in doubt).
 * `attempted`: a send was already tried, so the server may already have the row (a lost response).
 * `lastError`: the stored error of the item; a BLOCKED item rejected because the wallet was archived says so (spec section 5).
 */
export function describeSync(status: Exclude<OutboxStatus, 'SYNCED'>, attempted: boolean, lastError?: string | null): { text: string; tone: SyncTone; editable: boolean } {
  switch (status) {
    case 'PENDING':
      return attempted
        ? { text: '↻ Waiting to sync. It can be edited again once the server confirms it.', tone: 'info', editable: false }
        : { text: '↻ Saved on this device · waiting to sync', tone: 'info', editable: true }
    case 'SYNCING':
      return { text: '↻ Syncing…', tone: 'info', editable: false }
    case 'FAILED':
      return { text: '⚠ Not synced yet. It is saved on this device and will be retried automatically.', tone: 'warn', editable: false }
    case 'BLOCKED':
      if (lastError?.includes(WALLET_ARCHIVED_CODE)) return { text: `⚠ Not synced: ${ARCHIVED_MESSAGE} It exists only on this device. Dismiss it, or ask the owner to unarchive and enter it again.`, tone: 'error', editable: false }
      if (lastError?.includes(OCCURRENCE_TAKEN_MESSAGE)) return { text: `⚠ Not synced: ${OCCURRENCE_TAKEN_MESSAGE} It exists only on this device and isn't counted by the server. Dismiss it to see the occurrence again.`, tone: 'error', editable: false }
      if (lastError?.includes(ITEM_BOUGHT_MESSAGE)) return { text: `⚠ Not synced: ${ITEM_BOUGHT_MESSAGE} It exists only on this device and isn't counted by the server. Dismiss it to see the item as the server has it.`, tone: 'error', editable: false }
      if (lastError?.includes(PAYMENT_TAKEN_MESSAGE)) return { text: `⚠ Not synced: ${PAYMENT_TAKEN_MESSAGE} It exists only on this device and isn't counted by the server. Dismiss it to see the payment again.`, tone: 'error', editable: false }
      if (lastError?.includes(FUND_LINK_LOCKED_MESSAGE)) return { text: `⚠ Not synced: ${FUND_LINK_LOCKED_MESSAGE} Dismiss this change to see the expense as the server has it.`, tone: 'error', editable: false }
      if (lastError?.includes(SETTLEMENT_TRANSFER_MESSAGE)) return { text: `⚠ Not synced: ${SETTLEMENT_TRANSFER_MESSAGE} Dismiss this change to see the transfer as the server has it.`, tone: 'error', editable: false }
      if (lastError?.includes(WALLET_TRANSFER_MESSAGE)) return { text: `⚠ Not synced: ${WALLET_TRANSFER_MESSAGE} Dismiss this change to see the transfer as the server has it.`, tone: 'error', editable: false }
      for (const m of [LOAN_EXTRA_LOCKED_MESSAGE, LOAN_EXTRA_DELETE_MESSAGE, LOAN_EXTRA_PAID_OFF_MESSAGE]) {
        if (lastError?.includes(m)) return { text: `⚠ Not synced: ${m} Dismiss this change to see the transfer as the server has it.`, tone: 'error', editable: false }
      }
      for (const m of [SPLIT_MEMBER_MESSAGE, SPLIT_SHARES_MESSAGE, SPLIT_TYPE_MESSAGE]) {
        if (lastError?.includes(m)) return { text: `⚠ Not synced: ${m}. It exists only on this device and isn't counted by the server. Dismiss it and enter the expense again.`, tone: 'error', editable: false }
      }
      return { text: "⚠ Not synced: the server rejected this change. It exists only on this device and isn't counted by the server.", tone: 'error', editable: false }
    case 'CONFLICT':
      return { text: "⚠ Your offline change wasn't applied: someone changed this transaction first. The server version is shown.", tone: 'error', editable: false }
  }
}
