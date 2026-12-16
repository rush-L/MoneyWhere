// Transfer to another wallet (spec 10.1, 14), offline layer: an edit or delete of either side queued before the device knew it was linked is
// refused by the server (MW025). It becomes BLOCKED with the spec message, is never retried and never dropped.
import type { SupabaseClient } from '@supabase/supabase-js'
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { createTransactionService } from '../transactions/transactionService'
import type { TransactionRow } from '../transactions/transaction'
import { describeSync } from './syncLabels'
import { classifyFailure, WALLET_TRANSFER_MESSAGE, WalletTransferLockedError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { expense, freshStores } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const side = (leg: 'out' | 'in'): TransactionRow => ({
  id: 't1', type: 'transfer', account_id: 'acc1', destination_account_id: null, category_id: null, amount_minor: 50000, date: '2026-12-01', note: null, created_by: 'A', paid_by_user_id: null, version: 1, wallet_transfer_id: 'L', wallet_transfer_leg: leg,
})

function server() {
  const rpcs: Record<string, unknown>[] = []
  const client = {
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args)
      return { data: null, error: { code: 'MW025', message: 'this transfer moves money between two wallets' }, status: 400 }
    },
  } as unknown as SupabaseClient
  return { rpcs, svc: createTransactionService(client) }
}

describe('a queued edit or delete of either side of a transfer to another wallet', () => {
  it('MW025 is a rule violation: classified permanent, with the spec message', () => {
    expect(classifyFailure(new WalletTransferLockedError())).toBe('permanent')
    expect(classifyFailure({ code: 'MW025', message: 'x', status: 400 })).toBe('permanent')
    expect(WALLET_TRANSFER_MESSAGE).toBe('This transfer moves money between two wallets. Edit or delete it from its details, online.')
  })
  it.each([['edit', 'out'], ['edit', 'in'], ['delete', 'out'], ['delete', 'in']] as const)('a queued %s of the %s side becomes BLOCKED with the message and is never retried or dropped', async (kind, leg) => {
    const s = await freshStores()
    const { svc, rpcs } = server()
    const base = side(leg)
    if (kind === 'edit') await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 1, payload: expense({ amount_minor: 40000 }), base, mutation_id: 'm1' })
    else await s.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 1, base, mutation_id: 'm1' })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    const [item] = await s.outbox.list('A')
    expect(item).toMatchObject({ status: 'BLOCKED', last_error: WALLET_TRANSFER_MESSAGE })
    expect(describeSync('BLOCKED', true, item!.last_error).text).toContain(WALLET_TRANSFER_MESSAGE)
    await run()
    expect(rpcs).toHaveLength(1) // never retried
    expect(await s.outbox.list('A')).toHaveLength(1) // never dropped
  })
  it('online, the transaction service reports it with the same message', async () => {
    const { svc } = server()
    await expect(svc.update('t1', 1, expense({ amount_minor: 40000 }))).rejects.toThrow(WALLET_TRANSFER_MESSAGE)
    await expect(svc.remove('t1', 1)).rejects.toThrow(WALLET_TRANSFER_MESSAGE)
  })
})
