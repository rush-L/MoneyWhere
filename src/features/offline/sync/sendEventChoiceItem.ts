import { ADJUST_DENIED, CHOICE_CONFLICT, CHOICE_NOT_EXPENSE, NOT_AN_EXPENSE_CODE, type ChoiceCall, type ChoiceResult } from '../../events/eventService'
import type { EventChoiceOutboxItem } from '../outbox/eventChoiceOutbox'
import { IntegrityError } from './errors'

export const CHOICE_TX_NOT_SYNCED = 'The expense did not sync, so its event choice was not sent.'

/** The call a queued choice makes: its own id is not sent (the call is declarative), the base is read against the date's event. */
export const choiceCall = (i: Pick<EventChoiceOutboxItem, 'wallet_id' | 'transaction_id' | 'payload' | 'base'>): ChoiceCall => ({
  walletId: i.wallet_id,
  transactionId: i.transaction_id,
  choice: i.payload.choice,
  eventId: i.payload.choice === 'add' ? i.payload.event_id : null,
  dateEventId: i.payload.date_event_id,
  baseAddedTo: i.base.added_to,
  baseExcluded: i.payload.date_event_id !== null && i.base.excluded_from.includes(i.payload.date_event_id),
})

/**
 * Sends one queued event choice (spec 14). Replaying is safe: the server answers UNCHANGED when the expense already is in the chosen
 * state, and GONE when the expense was deleted (both done). CONFLICT = someone changed it first (the server wins). Not allowed / not an
 * expense, or the expense's own item ended BLOCKED or CONFLICT, are permanent: BLOCKED, never retried or dropped. Any other raw error is
 * rethrown for classifyFailure (network -> PENDING, 5xx -> FAILED).
 */
export async function sendEventChoiceItem(
  svc: { setChoice: (c: ChoiceCall) => Promise<ChoiceResult> },
  i: EventChoiceOutboxItem,
  txItemStatus: (transactionId: string) => Promise<string | undefined> | string | undefined,
): Promise<'ok' | { conflict: string }> {
  const txStatus = await txItemStatus(i.transaction_id)
  if (txStatus === 'BLOCKED' || txStatus === 'CONFLICT') throw new IntegrityError(CHOICE_TX_NOT_SYNCED)
  let r: ChoiceResult
  try {
    r = await svc.setChoice(choiceCall(i))
  } catch (e) {
    const code = ((e as { cause?: { code?: string } } | null)?.cause ?? (e as { code?: string } | null))?.code
    if (code === '42501') throw new IntegrityError(ADJUST_DENIED)
    if (code === NOT_AN_EXPENSE_CODE) throw new IntegrityError(CHOICE_NOT_EXPENSE)
    throw (e as { cause?: unknown } | null)?.cause ?? e
  }
  return r === 'CONFLICT' ? { conflict: CHOICE_CONFLICT } : 'ok'
}
