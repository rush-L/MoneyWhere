// Recurring transactions (spec 9.3), offline layer: the link rides on the outbox CREATE, replay is idempotent, a duplicate
// confirmation is BLOCKED (never retried, dropped or rewritten), and outbox items in every status mark their occurrence handled.
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { classifyOccurrences, occurrenceKey } from '../../domain/finance'
import { handledKeys, recurringKey, withLink } from '../recurring/recurring'
import { createTransactionService } from '../transactions/transactionService'
import { walletKey } from './db/cache'
import { itemToRow } from './outbox/projection'
import { describeSync } from './syncLabels'
import { classifyFailure, OCCURRENCE_TAKEN_MESSAGE, OccurrenceTakenError } from './sync/errors'
import { syncOutbox } from './sync/syncEngine'
import { expense, fakeServer, freshStores, queued } from './testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const link = (rule: string, date: string) => ({ ruleId: rule, date })
const confirmed = (rule = 'r1', date = '2026-10-01') => withLink(expense(), link(rule, date))

function setup(user = 'A') {
  const state = { user }
  const server = fakeServer(() => state.user)
  const svc = createTransactionService(server.client)
  const run = (stores: Awaited<ReturnType<typeof freshStores>>, as = state.user) =>
    syncOutbox({ outbox: stores.outbox, userId: as, currentUserId: () => state.user, send: (i) => svc.send(i.id, i.user_id, i.payload!) })
  return { state, server, svc, run }
}

describe('confirm through the outbox', () => {
  it('queues a normal CREATE that carries the link, and replay sends it', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('t1', 'A', confirmed()))
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { recurring_rule_id: 'r1', occurrence_date: '2026-10-01' } })
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.occurrences.get('r1|2026-10-01')).toBe('t1') // the link reached the server insert
    expect(await s.outbox.list('A')).toEqual([])
  })
  it('an item queued before the feature (no link fields) still syncs unchanged', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('old', 'A', expense()))
    expect((await s.outbox.list('A'))[0]!.payload).not.toHaveProperty('recurring_rule_id')
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.rows.has('old')).toBe(true)
    expect(server.occurrences.size).toBe(0)
  })
  it('lost response: the retry of the same UUID is idempotent and records one transaction', async () => {
    const s = await freshStores()
    let lose = true
    const state = { user: 'A' }
    const server = fakeServer(() => state.user, { loseResponse: () => lose })
    const svc = createTransactionService(server.client)
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => svc.send(i.id, i.user_id, i.payload!) })
    await s.outbox.enqueue(queued('t1', 'A', confirmed()))
    expect(await run()).toMatchObject({ synced: 0, stoppedBy: 'network' })
    lose = false
    expect(await run()).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect([...server.rows.keys()]).toEqual(['t1'])
    expect(server.occurrences.size).toBe(1)
  })
})

describe('a second confirmation of the same occurrence', () => {
  it('is BLOCKED with the plain message, unchanged, never retried or dropped; the other transaction stays the only one', async () => {
    expect(classifyFailure(new OccurrenceTakenError())).toBe('permanent')
    const s = await freshStores()
    const first = setup('B')
    await first.svc.send('theirs', 'B', confirmed()) // another member / device got there first
    const state = { user: 'A' }
    let sends = 0
    const svcA = createTransactionService(first.server.client)
    const send = (i: { id: string; user_id: string; payload: ReturnType<typeof confirmed> | null }) => { sends++; return svcA.send(i.id, i.user_id, i.payload!) }
    const payload = confirmed()
    await s.outbox.enqueue(queued('mine', 'A', payload))
    const sync = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => state.user, send })
    expect(await sync()).toMatchObject({ synced: 0, conflicted: 0, stoppedBy: null })
    expect(await sync()).toMatchObject({ synced: 0 })
    expect(sends).toBe(1) // BLOCKED is never retried
    const [i] = await s.outbox.list('A')
    expect(i).toMatchObject({ id: 'mine', op: 'CREATE', status: 'BLOCKED', payload })
    expect(i!.last_error).toBe(OCCURRENCE_TAKEN_MESSAGE)
    expect(OCCURRENCE_TAKEN_MESSAGE).toBe('This occurrence was already recorded.')
    expect(first.server.rows.has('mine')).toBe(false)
    expect(first.server.occurrences.get('r1|2026-10-01')).toBe('theirs')
  })
  it('does not stop later items, and the visible warning names the reason', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('theirs', 'B', confirmed())
    await s.outbox.enqueue(queued('dup', 'A', confirmed()))
    await s.outbox.enqueue(queued('other', 'A', confirmed('r1', '2026-11-01')))
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect((await s.outbox.list('A')).map((i) => [i.id, i.status])).toEqual([['dup', 'BLOCKED']])
    expect(server.occurrences.get('r1|2026-11-01')).toBe('other')
    expect(describeSync('BLOCKED', true, OCCURRENCE_TAKEN_MESSAGE).text).toContain(OCCURRENCE_TAKEN_MESSAGE)
  })
  it('the same-id replay of an already committed confirmation is still success, not a duplicate error', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('t1', 'A', confirmed()) // earlier attempt committed
    await s.outbox.enqueue(queued('t1', 'A', confirmed()))
    // the real database reports the id key first; the fake says "duplicate key" for the id, as before
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.occurrences.size).toBe(1)
  })
  it('an online confirmation that loses the race is refused with the same message', async () => {
    const svc = createTransactionService({ from: () => ({ insert: async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint "transactions_recurring_occurrence_key"', details: 'Key (recurring_rule_id, occurrence_date)=(r1, 2026-10-01) already exists.' }, status: 409 }) }) } as never)
    await expect(svc.send('x', 'A', confirmed())).rejects.toThrow(OCCURRENCE_TAKEN_MESSAGE)
  })
})

describe('the link is never changed by an edit', () => {
  it('folding an edit into an unsent confirmation keeps its link', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', confirmed()))
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 0, payload: expense({ amount_minor: 99900 }), base: { id: 't1', ...expense() } as never })
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { amount_minor: 99900, recurring_rule_id: 'r1', occurrence_date: '2026-10-01' } })
  })
  it('an edit payload (even one carrying a link) never sends it to the update RPC', async () => {
    const calls: unknown[] = []
    const svc = createTransactionService({ rpc: async (_: string, args: unknown) => (calls.push(args), { data: { status: 'APPLIED', version: 2 }, error: null }) } as never)
    await svc.update('t1', 1, confirmed('r9', '2027-01-01'))
    const payload = (calls[0] as { p_payload: Record<string, unknown> }).p_payload
    expect(payload).not.toHaveProperty('recurring_rule_id')
    expect(payload).not.toHaveProperty('occurrence_date')
  })
})

describe('handled occurrences (outbox items in every status)', () => {
  const ref = { id: 'r1', frequency: 'monthly' as const, interval: 1, startDate: '2026-12-01', endDate: null, paused: false }
  const due = (items: Parameters<typeof handledKeys>[1], links: { recurring_rule_id: string; occurrence_date: string }[] = []) =>
    classifyOccurrences([ref], handledKeys({ links, skips: [] }, items), '2026-12-05').due.length

  it('PENDING, SYNCING, FAILED, BLOCKED and CONFLICT items all mark the occurrence handled', async () => {
    for (const mark of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) {
      const s = await freshStores()
      await s.outbox.enqueue(queued('t1', 'A', confirmed('r1', '2026-12-01')))
      if (mark === 'SYNCING') await s.outbox.markSyncing({ id: 't1' })
      if (mark === 'FAILED') await s.outbox.markFailed('t1', 'x')
      if (mark === 'BLOCKED') await s.outbox.markBlocked('t1', 'x')
      if (mark === 'CONFLICT') await s.outbox.markConflict('t1', 'x')
      const items = await s.outbox.list('A')
      expect(items[0]!.status).toBe(mark)
      expect(due(items), mark).toBe(0)
    }
  })
  it('dismissing a blocked item makes the occurrence due again, unless the server has a linked transaction', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', confirmed('r1', '2026-12-01')))
    await s.outbox.markBlocked('t1', OCCURRENCE_TAKEN_MESSAGE)
    expect(due(await s.outbox.list('A'))).toBe(0)
    await s.outbox.discard('t1')
    expect(due(await s.outbox.list('A'))).toBe(1)
    expect(due(await s.outbox.list('A'), [{ recurring_rule_id: 'r1', occurrence_date: '2026-12-01' }])).toBe(0)
  })
  it('an unrelated outbox item, or an UPDATE/DELETE, does not hide an occurrence', () => {
    expect(due([{ op: 'CREATE', payload: expense() }])).toBe(1)
    expect(due([{ op: 'UPDATE', payload: confirmed('r1', '2026-12-01') }])).toBe(1)
    expect(handledKeys({ links: [], skips: [] }, [{ op: 'CREATE', payload: confirmed('r1', '2026-12-01') }]).has(occurrenceKey('r1', '2026-12-01'))).toBe(true)
  })
  it('a pending confirmation shows as a recurring row on this device', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', confirmed('r1', '2026-12-01')))
    expect(itemToRow((await s.outbox.list('A'))[0]!)).toMatchObject({ recurring_rule_id: 'r1', occurrence_date: '2026-12-01', sync: 'PENDING' })
  })
})

describe('the recurring snapshot', () => {
  it('is per user and wallet and removed on sign-out with the other snapshots; the outbox is kept', async () => {
    const { cache, outbox } = await freshStores()
    await cache.put(recurringKey('u1', 'w1'), { rules: [], skips: [], links: [] })
    await cache.put(recurringKey('u1', 'w2'), { rules: [], skips: [], links: [] })
    await cache.put(recurringKey('u2', 'w1'), { rules: [], skips: [], links: [] })
    await cache.put(walletKey('u1', 'w1'), { list: [] })
    await outbox.enqueue(queued('t1', 'u1', confirmed()))
    await cache.clearUser('u1')
    expect(await cache.get(recurringKey('u1', 'w1'))).toBeNull()
    expect(await cache.get(recurringKey('u1', 'w2'))).toBeNull()
    expect(await cache.get(recurringKey('u2', 'w1'))).not.toBeNull()
    expect(await outbox.list('u1')).toHaveLength(1)
  })
})
