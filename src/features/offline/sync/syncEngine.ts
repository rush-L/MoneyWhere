import type { BudgetOutboxItem } from '../outbox/budgetOutbox'
import type { FundEntryOutboxItem } from '../outbox/fundEntryOutbox'
import type { EventChoiceOutboxItem } from '../outbox/eventChoiceOutbox'
import type { Outbox, OutboxItem } from '../outbox/outbox'
import { classifyFailure, describeFailure, IntegrityError } from './errors'

export interface SyncDeps {
  outbox: Outbox
  /** The user this run syncs for (the authenticated user when it started). */
  userId: string
  /** The authenticated user right now; re-read before every send. */
  currentUserId: () => string | null
  /**
   * Idempotent send of the item (insert / versioned update / versioned delete). Throws on failure. Returns
   * 'conflict' when the server changed the row first: a valid mutation that lost, not an error. `{ conflict: message }`
   * is the same with the message the item shows (default: the transaction text).
   */
  send: (item: OutboxItem) => Promise<'ok' | 'conflict' | { conflict: string } | void>
  /**
   * The same for budget items (kind 'budget', same outbox, same ordering and failure handling). Default text on
   * 'conflict': the budget was changed by someone else first. Without it a budget item is BLOCKED, never sent.
   */
  sendBudget?: (item: BudgetOutboxItem) => Promise<'ok' | 'conflict' | { conflict: string } | void>
  /** The same for reserve / release entries (kind 'fund_entry'). Without it an entry item is BLOCKED, never sent. */
  sendFundEntry?: (item: FundEntryOutboxItem) => Promise<'ok' | 'conflict' | { conflict: string } | void>
  /** The same for queued event choices (kind 'event_choice'). Without it such an item is BLOCKED, never sent. */
  sendEventChoice?: (item: EventChoiceOutboxItem) => Promise<'ok' | 'conflict' | { conflict: string } | void>
}

export interface SyncResult {
  synced: number
  conflicted: number
  stoppedBy: 'network' | 'transient' | 'user-changed' | null
}

/**
 * One replay run for one user, oldest first. Only that user's items are ever read; the per-item
 * `user_id` check is defence in depth. Other users' items stay PENDING, untouched, until they sign in.
 */
export async function syncOutbox(d: SyncDeps): Promise<SyncResult> {
  const { outbox, userId } = d
  let synced = 0
  let conflicted = 0
  await outbox.resetSyncing(userId)
  for (const item of await outbox.listSyncable(userId)) {
    if (d.currentUserId() !== userId) return { synced, conflicted, stoppedBy: 'user-changed' }
    if (item.user_id !== userId) {
      await outbox.markBlocked(item.id, 'user-mismatch: queued by a different user; not sent')
      continue
    }
    const live = await outbox.markSyncing(item) // send what is stored NOW: the user may have edited/removed it since the list
    if (!live) continue
    try {
      const isBudget = 'kind' in live && live.kind === 'budget'
      const isEntry = 'kind' in live && live.kind === 'fund_entry'
      const isChoice = 'kind' in live && live.kind === 'event_choice'
      if (isBudget && !d.sendBudget) throw new IntegrityError('No budget sender; budget change not sent.')
      if (isEntry && !d.sendFundEntry) throw new IntegrityError('No entry sender; entry not sent.')
      if (isChoice && !d.sendEventChoice) throw new IntegrityError('No event choice sender; event choice not sent.')
      if ('kind' in live && !isBudget && !isEntry && !isChoice) throw new IntegrityError('Unknown change type; not sent.')
      const result = await (isBudget ? d.sendBudget!(live as BudgetOutboxItem) : isEntry ? d.sendFundEntry!(live as FundEntryOutboxItem) : isChoice ? d.sendEventChoice!(live as EventChoiceOutboxItem) : d.send(live as OutboxItem))
      if (result === 'conflict' || (typeof result === 'object' && result !== null)) {
        await outbox.markConflict(item.id, typeof result === 'object' ? result.conflict : isEntry ? 'The fund was changed first; the server version was kept.' : isChoice ? 'The event choice was not applied: someone changed it first.' : isBudget ? 'The budget was changed by someone else first; the server version was kept.' : 'The transaction was changed by someone else first; the server version was kept.')
        conflicted++ // like BLOCKED: independent of later items, never retried
        continue
      }
      await outbox.complete(item.id)
      synced++
    } catch (e) {
      const error = describeFailure(e)
      const kind = classifyFailure(e)
      if (kind === 'permanent') {
        console.error('[sync] blocked', item.id, error)
        await outbox.markBlocked(item.id, error)
        continue // later items are independent appends
      }
      if (kind === 'network') await outbox.markPending(item.id, error)
      else await outbox.markFailed(item.id, error)
      return { synced, conflicted, stoppedBy: kind } // keep creation order: do not leapfrog the failed item
    }
  }
  return { synced, conflicted, stoppedBy: null }
}

/** At most one run per user at a time; a trigger during a run schedules exactly one more run. */
export function createSyncer(run: () => Promise<SyncResult>) {
  let running: Promise<void> | null = null
  let again = false
  const loop = async () => {
    do {
      again = false
      await run().catch((e) => console.error('[sync] run failed', e))
    } while (again)
    running = null
  }
  return () => {
    if (running) again = true
    else running = loop()
    return running
  }
}
