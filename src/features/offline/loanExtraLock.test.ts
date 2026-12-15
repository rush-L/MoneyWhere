// Extra payments of a loan schedule (spec 9.5, Loan follow-ups), offline layer: an edit (MWL01) or delete (MWL02) of the transfer that the
// device queued before it knew the transfer was an extra payment is refused by the server. It becomes BLOCKED with the plain message,
// is never retried, dropped or rewritten.
import type { SupabaseClient } from '@supabase/supabase-js'
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { createTransactionService } from '../transactions/transactionService'
import type { TransactionRow } from '../transactions/transaction'
import { describeSync } from './syncLabels'
import { classifyFailure, LOAN_EXTRA_DELETE_MESSAGE, LOAN_EXTRA_LOCKED_MESSAGE, LOAN_EXTRA_PAID_OFF_MESSAGE, LoanExtraDeleteError, LoanExtraLockedError, LoanExtraPaidOffError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { expense, freshStores } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const transfer: TransactionRow = {
  id: 't1', type: 'transfer', account_id: 'acc1', destination_account_id: 'acc2', category_id: null, amount_minor: 50000, date: '2026-11-10', note: null, created_by: 'A', paid_by_user_id: null, version: 3,
}

function server(code: string) {
  const rpcs: Record<string, unknown>[] = []
  const client = {
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      rpcs.push(args)
      return { data: null, error: { code, message: 'refused' }, status: 400 }
    },
  } as unknown as SupabaseClient
  return { rpcs, svc: createTransactionService(client) }
}

describe('a queued edit or delete of an extra payment transfer', () => {
  it('MWL01 and MWL02 are rule violations: classified permanent', () => {
    expect(classifyFailure(new LoanExtraLockedError())).toBe('permanent')
    expect(classifyFailure(new LoanExtraDeleteError())).toBe('permanent')
    expect(classifyFailure({ code: 'MWL01', message: 'x', status: 400 })).toBe('permanent')
    expect(classifyFailure({ code: 'MWL02', message: 'x', status: 400 })).toBe('permanent')
  })
  it.each([
    ['edit', 'MWL01', LOAN_EXTRA_LOCKED_MESSAGE],
    ['delete', 'MWL02', LOAN_EXTRA_DELETE_MESSAGE],
  ] as const)('a queued %s becomes BLOCKED with the message and is never retried', async (kind, code, message) => {
    const s = await freshStores()
    const { svc, rpcs } = server(code)
    if (kind === 'edit') await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: expense({ amount_minor: 40000 }), base: transfer, mutation_id: 'm1' })
    else await s.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, base: transfer, mutation_id: 'm1' })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    const [item] = await s.outbox.list('A')
    expect(item).toMatchObject({ status: 'BLOCKED', last_error: message })
    expect(describeSync('BLOCKED', true, item!.last_error).text).toContain(message)
    await run()
    expect(rpcs).toHaveLength(1) // never retried
    expect(await s.outbox.list('A')).toHaveLength(1) // never dropped
  })
  it('online, the service reports them with the same messages', async () => {
    await expect(server('MWL01').svc.update('t1', 3, expense({ amount_minor: 40000 }))).rejects.toThrow(LOAN_EXTRA_LOCKED_MESSAGE)
    await expect(server('MWL02').svc.remove('t1', 3)).rejects.toThrow(LOAN_EXTRA_DELETE_MESSAGE)
  })
})

describe('MWL03: deleting an earlier extra payment of a paid-off loan (spec 9.5, Loan safety)', () => {
  it('is a permanent refusal with the plain message', () => {
    expect(classifyFailure(new LoanExtraPaidOffError())).toBe('permanent')
    expect(classifyFailure({ code: 'MWL03', message: 'x', status: 400 })).toBe('permanent')
    expect(LOAN_EXTRA_PAID_OFF_MESSAGE).toBe('This loan is paid off. Delete the payoff payment first.')
  })
  it('a queued delete becomes BLOCKED with the message, is never retried or dropped', async () => {
    const s = await freshStores()
    const { svc, rpcs } = server('MWL03')
    await s.outbox.remove({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 3, base: transfer, mutation_id: 'm1' })
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(svc, i) })
    expect(await run()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    const [item] = await s.outbox.list('A')
    expect(item).toMatchObject({ status: 'BLOCKED', last_error: LOAN_EXTRA_PAID_OFF_MESSAGE })
    expect(describeSync('BLOCKED', true, item!.last_error).text).toContain(LOAN_EXTRA_PAID_OFF_MESSAGE)
    await run()
    expect(rpcs).toHaveLength(1)
    expect(await s.outbox.list('A')).toHaveLength(1)
  })
  it('online, the service reports it with the same message', async () => {
    await expect(server('MWL03').svc.remove('t1', 3)).rejects.toThrow(LOAN_EXTRA_PAID_OFF_MESSAGE)
  })
})
