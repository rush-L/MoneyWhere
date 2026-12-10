import type { Category } from '../categories/category'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { EventChoiceOutboxItem } from '../offline/outbox/eventChoiceOutbox'
import { localSpend } from '../offline/outbox/projection'
import type { EventTxRow } from './eventService'
import { linkExpenses, type EventAdjustment, type EventLinks, type EventTx, type WalletEvent } from './events'

/** An account as the cover pickers and the cover text need it. */
export interface EventAccount {
  id: string
  name: string
}

/**
 * What the Events view, an event's page, the Dashboard card and the notification centre read: the wallet's events (with cover, repeat
 * and previous event), its categories and accounts, the transaction rows (the events' days, the 90 days before the first start and the
 * expenses added from elsewhere), the adjustments, who may adjust and the member names (null = could not be loaded).
 * Saved per user and wallet for offline reading (spec 14). Pending outbox items are NOT in it: see eventRows.
 */
export interface EventSnapshot {
  events: WalletEvent[]
  categories: Category[]
  /** Accounts of the wallet (id and name only). */
  accounts: EventAccount[]
  spend: EventTxRow[]
  /** [userId, label] pairs of the wallet's current members; null when the member list could not be loaded. */
  labels: [string, string][] | null
  adjustments: EventAdjustment[]
  /** Members the owner allowed to adjust event expenses (user ids). The owner always may. */
  adjusters: string[]
  /**
   * False for a snapshot saved before the follow-ups: it has no cover, adjustments or baseline rows, so every event reads as covering
   * everything with no adjustments and the comparison says "Comparison needs a connection" until the next load.
   */
  comparable: boolean
}

/** Accepts a snapshot of any age (an old one lacks the follow-up fields) and returns a complete one. Idempotent. */
export function normalizeEventSnapshot(raw: Partial<EventSnapshot> & Pick<EventSnapshot, 'events' | 'categories' | 'spend'>): EventSnapshot {
  const current = raw.comparable === true && Array.isArray(raw.adjustments)
  return {
    events: raw.events.map((e) => ({
      ...e,
      coverAccountIds: e.coverAccountIds ?? [],
      coverCategoryIds: e.coverCategoryIds ?? [],
      repeat: e.repeat ?? null,
      previousEventId: e.previousEventId ?? null,
    })),
    categories: raw.categories,
    accounts: raw.accounts ?? [],
    spend: raw.spend,
    labels: raw.labels ?? null,
    adjustments: raw.adjustments ?? [],
    adjusters: raw.adjusters ?? [],
    comparable: current,
  }
}

/**
 * The server rows plus this device's pending outbox items, through the SAME projection Budgets use (BLOCKED and CONFLICT never
 * count, a synced row counts once). Pending rows are full transaction rows, so they carry the payer and the account too.
 */
export const eventRows = (s: EventSnapshot, items: readonly OutboxItem[], walletId: string): EventTx[] =>
  localSpend(s.spend, [], items, walletId) as EventTx[]

/** Which event each expense counts toward, from the snapshot's events and adjustments and the given rows (pending items included). */
export const eventLinks = (s: EventSnapshot, rows: readonly EventTx[]): EventLinks => linkExpenses(s.events, s.adjustments, rows, s.categories)

/** Transaction ids that have an outbox item on this device, or a queued event choice: not saved on the server yet (or being changed), so not adjustable. */
export function pendingTransactionIds(items: readonly OutboxItem[], walletId: string, choices: readonly EventChoiceOutboxItem[] = []): Set<string> {
  return new Set([...items.filter((i) => i.wallet_id === walletId).map((i) => i.id), ...choices.filter((i) => i.wallet_id === walletId).map((i) => i.transaction_id)])
}

/** Whether the signed-in user may add, exclude, remove and include again: the owner, or a member the owner allowed. The server decides anyway. */
export const mayAdjust = (role: 'owner' | 'member', userId: string, s: Pick<EventSnapshot, 'adjusters'>): boolean => role === 'owner' || s.adjusters.includes(userId)
