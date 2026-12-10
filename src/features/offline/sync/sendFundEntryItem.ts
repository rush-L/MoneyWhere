import { ALREADY_RESERVED } from '../../reserved/reserved'
import { ENTRY_FUND_GONE, ENTRY_NOT_MEMBER, type FundEntryOutcome } from '../../reserved/reservedFundService'
import type { NewEntry } from '../../reserved/reserved'
import type { FundEntryOutboxItem } from '../outbox/fundEntryOutbox'
import { IntegrityError } from './errors'

type Svc = { entryMutate: (m: { id: string; walletId: string; fundId: string; entry: NewEntry }) => Promise<FundEntryOutcome> }

/**
 * Sends one queued reserve / release entry through add_fund_entry (spec 14). The entry's UUID is the idempotency key, so a lost
 * response replays as ALREADY_APPLIED. A deleted fund is a conflict the server wins (CONFLICT, never retried); a former member or
 * non-member, an occurrence already recorded elsewhere and an invalid entry are permanent (BLOCKED, never retried, never dropped).
 * Any other raw error is rethrown for classifyFailure (network -> PENDING, 22xxx/23xxx -> BLOCKED, 5xx -> FAILED).
 */
export async function sendFundEntryItem(svc: Svc, i: FundEntryOutboxItem): Promise<'ok' | { conflict: string }> {
  const r = await svc.entryMutate({ id: i.id, walletId: i.wallet_id, fundId: i.fund_id, entry: i.payload })
  switch (r.status) {
    case 'APPLIED':
    case 'ALREADY_APPLIED': return 'ok'
    case 'FUND_GONE': return { conflict: ENTRY_FUND_GONE }
    case 'FORBIDDEN': throw new IntegrityError(ENTRY_NOT_MEMBER)
    case 'OCCURRENCE_TAKEN': throw new IntegrityError(ALREADY_RESERVED)
    default: throw new IntegrityError('The server did not accept this entry.')
  }
}
