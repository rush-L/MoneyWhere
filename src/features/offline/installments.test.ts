// Installments (spec 9.5), offline layer: the link rides on the outbox CREATE, replay is idempotent, a second confirmation of
// the same payment is BLOCKED (never retried, dropped or rewritten), and edits never carry or change the link.
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { handledPayments, withInstallmentLink } from '../installments/installments'
import { createTransactionService } from '../transactions/transactionService'
import type { NewTransaction } from '../transactions/transaction'
import { describeSync } from './syncLabels'
import { classifyFailure, PAYMENT_TAKEN_MESSAGE, PaymentTakenError } from './sync/errors'
import { syncOutbox } from './sync/syncEngine'
import { fakeServer, freshStores, queued } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const base: NewTransaction = { type: 'transfer', account_id: 'cash', destination_account_id: 'visa', category_id: null, amount_minor: 343333, date: '2026-11-15', note: null }
const payment = (n = 1, planId = 'p1') => withInstallmentLink(base, { planId, number: n })

function setup(user = 'A') {
  const state = { user }
  const server = fakeServer(() => state.user)
  const svc = createTransactionService(server.client)
  const run = (stores: Awaited<ReturnType<typeof freshStores>>, as = state.user) =>
    syncOutbox({ outbox: stores.outbox, userId: as, currentUserId: () => state.user, send: (i) => svc.send(i.id, i.user_id, i.payload!) })
  return { state, server, svc, run }
}

describe('confirming a payment through the outbox', () => {
  it('queues a normal transfer CREATE that carries the link, counts as handled at once, and replay sends it', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('t1', 'A', payment(2)))
    const items = await s.outbox.list('A')
    expect(items[0]).toMatchObject({ op: 'CREATE', payload: { type: 'transfer', installment_plan_id: 'p1', installment_number: 2 } })
    expect(handledPayments([], items).has('p1|2')).toBe(true)
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.payments.get('p1|2')).toBe('t1')
    expect(await s.outbox.list('A')).toEqual([])
  })
  it('lost response: the retry of the same UUID is idempotent and records one payment', async () => {
    const s = await freshStores()
    let lose = true
    const state = { user: 'A' }
    const server = fakeServer(() => state.user, { loseResponse: () => lose })
    const svc = createTransactionService(server.client)
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => svc.send(i.id, i.user_id, i.payload!) })
    await s.outbox.enqueue(queued('t1', 'A', payment()))
    expect(await run()).toMatchObject({ synced: 0, stoppedBy: 'network' })
    lose = false
    expect(await run()).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect([...server.rows.keys()]).toEqual(['t1'])
    expect(server.payments.size).toBe(1)
  })
  it('an item queued before the feature (no link) still syncs unchanged, with no link field', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('old', 'A', base))
    expect((await s.outbox.list('A'))[0]!.payload).not.toHaveProperty('installment_plan_id')
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.payments.size).toBe(0)
  })
  it('editing an unsent confirmation keeps its link; the edit payload itself never carries one', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', payment(3)))
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 0, payload: { ...base, amount_minor: 100, installment_plan_id: 'other', installment_number: 9 }, base: { id: 't1', ...base } as never })
    const [i] = await s.outbox.list('A')
    expect(i!.payload).toMatchObject({ amount_minor: 100, installment_plan_id: 'p1', installment_number: 3 })
  })
})

describe('a second confirmation of the same payment', () => {
  it('is BLOCKED with the plain message, unchanged, never retried or dropped; the first payment stays the only one', async () => {
    expect(classifyFailure(new PaymentTakenError())).toBe('permanent')
    const s = await freshStores()
    const first = setup('B')
    await first.svc.send('theirs', 'B', payment())
    let sends = 0
    const svcA = createTransactionService(first.server.client)
    const send = (i: { id: string; user_id: string; payload: NewTransaction | null }) => { sends++; return svcA.send(i.id, i.user_id, i.payload!) }
    const mine = payment()
    await s.outbox.enqueue(queued('mine', 'A', mine))
    const sync = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send })
    expect(await sync()).toMatchObject({ synced: 0, conflicted: 0, stoppedBy: null })
    expect(await sync()).toMatchObject({ synced: 0 })
    expect(sends).toBe(1)
    const [i] = await s.outbox.list('A')
    expect(i).toMatchObject({ id: 'mine', op: 'CREATE', status: 'BLOCKED', payload: mine })
    expect(i!.last_error).toBe(PAYMENT_TAKEN_MESSAGE)
    expect(PAYMENT_TAKEN_MESSAGE).toBe('This payment was already recorded.')
    expect(first.server.rows.has('mine')).toBe(false)
    expect(first.server.payments.get('p1|1')).toBe('theirs')
    expect(handledPayments([], [i!]).has('p1|1')).toBe(true) // still handled until dismissed
    await s.outbox.discard('mine')
    expect(handledPayments([], await s.outbox.list('A')).has('p1|1')).toBe(false)
  })
  it('does not stop later items, and the warning names the reason', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('theirs', 'B', payment(1))
    await s.outbox.enqueue(queued('dup', 'A', payment(1)))
    await s.outbox.enqueue(queued('next', 'A', payment(2)))
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect((await s.outbox.list('A')).map((i) => [i.id, i.status])).toEqual([['dup', 'BLOCKED']])
    expect(server.rows.has('next')).toBe(true)
    expect(describeSync('BLOCKED', true, PAYMENT_TAKEN_MESSAGE).text).toContain(PAYMENT_TAKEN_MESSAGE)
  })
  it('the same-id replay of an already committed payment is still success, not a second-payment error', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('t1', 'A', payment())
    await s.outbox.enqueue(queued('t1', 'A', payment()))
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.payments.size).toBe(1)
  })
  it('an online confirmation that loses the race is refused with the same message', async () => {
    const svc = createTransactionService({ from: () => ({ insert: async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint "transactions_installment_payment_key"', details: 'Key (installment_plan_id, installment_number)=(p1, 1) already exists.' }, status: 409 }) }) } as never)
    await expect(svc.send('x', 'A', payment())).rejects.toThrow(PAYMENT_TAKEN_MESSAGE)
  })
})
