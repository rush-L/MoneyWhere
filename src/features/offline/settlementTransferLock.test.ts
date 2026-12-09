// Settlements recorded with a transfer (spec 9.6, 14), offline layer: an edit or delete of the transfer queued before the device knew it was
// linked is refused by the server (MW024). It becomes BLOCKED with the settlement message, is never retried, dropped or rewritten.
import type { SupabaseClient } from '@supabase/supabase-js'
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { createTransactionService } from '../transactions/transactionService'
import type { TransactionRow } from '../transactions/transaction'
import { describeSync } from './syncLabels'
import { classifyFailure, SETTLEMENT_TRANSFER_MESSAGE, SettlementTransferLockedError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { expense, freshStores } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const transfer: TransactionRow = {
  id: 't1', type: 'transfer', account_id: 'acc1', destination_account_id: 'acc2', category_id: null, amount_minor: 50000, date: '2026-11-10', note: null, created_by: 'A', paid_by_user_id: null, version: 3,
}

function server() {
  const rpcs: Record<string, unknown>[] = []
  const client = {
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args)
      return { data: null, error: { code: 'MW024', message: 'this transfer belongs to a settlement' }, status: 400 }
    },
  } as unknown as SupabaseClient
  return { rpcs, svc: createTransactionService(client) }
}

describe('a queued edit or delete of a settlement transfer', () => {
  it('MW024 is a rule violation: classified permanent', () => {
    expect(classifyFailure(new SettlementTransferLockedError())).toBe('permanent')
    expect(classifyFailure({ code: 'MW024', message: 'x', status: 400 })).toBe('permanent')
    expect(SETTLEMENT_TRANSFER_MESSAGE).toBe('This transfer belongs to a settlement. Delete the settlement in Balances instead.')
  })
  it.each(['edit', 'delete'] as const)('a queued %s becomes BLOCKED with the message and is never retried', async (kind) => {
    const s = await freshStores()
    const { svc, rpcs } = server()
    if (kind === 'edit') await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: expense({ amount_minor: 40000 }), base: transfer, mutation_id: 'm1' })
    else await s.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, base: transfer, mutation_id: 'm1' })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    const [item] = await s.outbox.list('A')
    expect(item).toMatchObject({ status: 'BLOCKED', last_error: SETTLEMENT_TRANSFER_MESSAGE })
    expect(describeSync('BLOCKED', true, item!.last_error).text).toContain(SETTLEMENT_TRANSFER_MESSAGE)
    await run()
    expect(rpcs).toHaveLength(1) // never retried
    expect(await s.outbox.list('A')).toHaveLength(1) // never dropped
  })
  it('online, the service reports it with the same message', async () => {
    const { svc } = server()
    await expect(svc.update('t1', 3, expense({ amount_minor: 40000 }))).rejects.toThrow(SETTLEMENT_TRANSFER_MESSAGE)
    await expect(svc.remove('t1', 3)).rejects.toThrow(SETTLEMENT_TRANSFER_MESSAGE)
  })
})
