import { describe, expect, it } from 'vitest'
import type { Budget } from '../budgets/budget'
import type { BudgetMutationOutcome } from '../budgets/budgetService'
import { editBudget, enqueueBudget, listBudgetItems, removeBudget, type BudgetPayload } from './outbox/budgetOutbox'
import { OutboxBusyError } from './outbox/outbox'
import { sendBudgetItem } from './sync/sendBudgetItem'
import { IntegrityError } from './sync/errors'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { createTransactionService } from '../transactions/transactionService'
import { expense, fakeServer, freshStores, queued } from './testing'

type Stores = Awaited<ReturnType<typeof freshStores>>
type Mutation = Parameters<Parameters<typeof sendBudgetItem>[0]['mutate']>[0]

const create: BudgetPayload = { category_id: 'food', month: '2026-10-01', amount_minor: 800000, rollover: false }
const base = (o: Partial<Budget> = {}): Budget => ({ id: 'b1', walletId: 'w1', categoryId: 'food', month: '2026-10-01', amountMinor: 800000, rollover: false, version: 1, ...o })
const mk = (s: Stores, id = 'b1', user = 'A', payload = create, mutation_id?: string) => enqueueBudget(s.outbox, { id, user_id: user, wallet_id: 'w1', payload, mutation_id })
const edit = (s: Stores, id = 'b1', user = 'A', amount = 900000) => editBudget(s.outbox, { id, user_id: user, wallet_id: 'w1', expected_version: 1, payload: { amount_minor: amount, rollover: true }, base: base({ id }) })
const del = (s: Stores, id = 'b1', user = 'A') => removeBudget(s.outbox, { id, user_id: user, wallet_id: 'w1', expected_version: 1, base: base({ id }) })
const items = (s: Stores, user = 'A') => listBudgetItems(s.outbox, user)

/** A tiny server for apply_budget_mutation: budgets by id with versions, a ledger, a down switch and lost responses. */
function budgetServer(opts: { down?: () => boolean; lose?: () => boolean; owner?: () => boolean; rawError?: () => { code: string; message: string; status: number } | null } = {}) {
  const rows = new Map<string, { category: string; month: string; amount: number; version: number }>()
  const ledger = new Map<string, number>()
  const calls: Mutation[] = []
  const outcomeFor = (m: Mutation): BudgetMutationOutcome => {
    const prev = ledger.get(m.mutationId)
    if (prev !== undefined) return { status: 'ALREADY_APPLIED', version: prev }
    if (opts.owner && !opts.owner()) return { status: 'FORBIDDEN' }
    const row = rows.get(m.id)
    const p = m.payload as { category_id: string; month: string; amount_minor: number } | null
    let version = 1
    if (m.op === 'CREATE') {
      if (row) { ledger.set(m.mutationId, row.version); return { status: 'ALREADY_APPLIED', version: row.version } }
      const dup = [...rows.entries()].find(([, r]) => r.category === p!.category_id && r.month === p!.month)
      if (dup) return { status: 'CONFLICT', reason: 'duplicate', id: dup[0] }
      rows.set(m.id, { category: p!.category_id, month: p!.month, amount: p!.amount_minor, version: 1 })
    } else if (!row) return m.op === 'DELETE' ? { status: 'ALREADY_GONE' } : { status: 'CONFLICT', reason: 'not_found' }
    else if (row.version !== m.expectedVersion) return { status: 'CONFLICT', reason: 'version_mismatch', version: row.version }
    else if (m.op === 'UPDATE') { row.amount = p!.amount_minor; version = ++row.version } else { rows.delete(m.id); version = row.version }
    ledger.set(m.mutationId, version)
    return { status: 'APPLIED', version }
  }
  const svc = {
    mutate: async (m: Mutation) => {
      if (opts.down?.()) throw { message: 'TypeError: Failed to fetch', status: 0 }
      const raw = opts.rawError?.()
      if (raw) throw raw
      calls.push(m)
      const r = outcomeFor(m)
      if (opts.lose?.()) throw { message: 'TypeError: Failed to fetch', status: 0 }
      return r
    },
  }
  return { rows, ledger, calls, svc }
}

function runner(stores: Stores, bs: ReturnType<typeof budgetServer>, tx?: ReturnType<typeof fakeServer>, state = { user: 'A' }) {
  const txSvc = createTransactionService((tx ?? fakeServer(() => state.user)).client)
  return (as = state.user) => syncOutbox({ outbox: stores.outbox, userId: as, currentUserId: () => state.user, send: (i) => sendItem(txSvc, i), sendBudget: (i) => sendBudgetItem(bs.svc, i) })
}

describe('budget outbox: enqueue, fold, drop', () => {
  it('a CREATE always has a mutation id and no expected version', async () => {
    const s = await freshStores()
    await mk(s)
    expect((await items(s))[0]).toMatchObject({ kind: 'budget', op: 'CREATE', expected_version: null, status: 'PENDING', attempt_count: 0, payload: create })
    expect((await items(s))[0]!.mutation_id).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('an edit of an untouched CREATE stays a CREATE with the new amount and setting', async () => {
    const s = await freshStores()
    await mk(s, 'b1', 'A', create, 'mid1')
    await edit(s)
    const all = await items(s)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ op: 'CREATE', mutation_id: 'mid1', payload: { ...create, amount_minor: 900000, rollover: true } })
  })
  it('an edit with no open item is an UPDATE at the version the user saw; a second edit folds into it', async () => {
    const s = await freshStores()
    await edit(s)
    await edit(s, 'b1', 'A', 950000)
    const all = await items(s)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ op: 'UPDATE', expected_version: 1, payload: { amount_minor: 950000, rollover: true }, base: { id: 'b1', version: 1 } })
  })
  it('removing an untouched CREATE drops it locally; nothing is ever sent', async () => {
    const s = await freshStores()
    await mk(s)
    await del(s)
    expect(await items(s)).toEqual([])
    const bs = budgetServer()
    expect(await runner(s, bs)()).toEqual({ synced: 0, conflicted: 0, stoppedBy: null })
    expect(bs.calls).toEqual([])
  })
  it('removing an untouched UPDATE makes a DELETE at the same expected version; a DELETE stays one', async () => {
    const s = await freshStores()
    await edit(s)
    await del(s)
    expect((await items(s))[0]).toMatchObject({ op: 'DELETE', expected_version: 1, payload: null })
    await del(s)
    expect(await items(s)).toHaveLength(1)
  })
  it('a delete with no open item is a DELETE', async () => {
    const s = await freshStores()
    await del(s)
    expect((await items(s))[0]).toMatchObject({ op: 'DELETE', expected_version: 1 })
  })
  it('an item already attempted, syncing, blocked or in conflict cannot be rewritten', async () => {
    const s = await freshStores()
    await mk(s)
    await s.outbox.markSyncing({ id: 'b1' })
    await expect(edit(s)).rejects.toThrow(/syncing right now/)
    await s.outbox.markPending('b1', 'net')
    await expect(edit(s)).rejects.toThrow(/already attempted/)
    await expect(del(s)).rejects.toBeInstanceOf(OutboxBusyError)
    await s.outbox.markBlocked('b1', 'x')
    await expect(edit(s)).rejects.toThrow('Dismiss the sync warning on this budget first.')
    await s.outbox.markConflict('b1', 'x')
    await expect(del(s)).rejects.toThrow('Dismiss the sync warning on this budget first.')
    expect((await items(s))[0]).toMatchObject({ op: 'CREATE', status: 'CONFLICT' })
  })
  it("another user's item is never rewritten", async () => {
    const s = await freshStores()
    await mk(s, 'b1', 'B')
    await expect(edit(s, 'b1', 'A')).rejects.toBeInstanceOf(OutboxBusyError)
    await expect(del(s, 'b1', 'A')).rejects.toBeInstanceOf(OutboxBusyError)
    expect((await items(s, 'B'))[0]!.payload).toEqual(create)
  })
  it('a queued DELETE blocks edits', async () => {
    const s = await freshStores()
    await del(s)
    await expect(edit(s)).rejects.toBeInstanceOf(OutboxBusyError)
  })
  it('discard drops a BLOCKED or CONFLICT item only', async () => {
    const s = await freshStores()
    await mk(s)
    await s.outbox.discard('b1')
    expect(await items(s)).toHaveLength(1)
    await s.outbox.markBlocked('b1', 'x')
    await s.outbox.discard('b1')
    expect(await items(s)).toEqual([])
  })
})

describe('the two kinds share one outbox', () => {
  it('list() never returns budget items and listBudgetItems never returns transactions', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A'))
    await mk(s)
    expect((await s.outbox.list('A')).map((i) => i.id)).toEqual(['t1'])
    expect((await items(s)).map((i) => i.id)).toEqual(['b1'])
    expect((await s.outbox.listAny('A')).map((i) => i.id)).toEqual(['t1', 'b1'])
  })
  it('hasAny counts a budget-only outbox (account deletion must not run over it)', async () => {
    const s = await freshStores()
    expect(await s.outbox.hasAny('A')).toBe(false)
    await mk(s)
    expect(await s.outbox.hasAny('A')).toBe(true)
    expect(await s.outbox.hasAny('B')).toBe(false)
  })
  it('listSyncable covers both kinds in creation order; resetSyncing resets a budget item', async () => {
    const s = await freshStores()
    await mk(s, 'b1')
    await s.outbox.enqueue(queued('t1', 'A'))
    await mk(s, 'b2', 'A', { ...create, category_id: 'rent' })
    expect((await s.outbox.listSyncable('A')).map((i) => i.id)).toEqual(['b1', 't1', 'b2'])
    await s.outbox.markSyncing({ id: 'b2' })
    await s.outbox.resetSyncing('A')
    expect((await items(s)).find((i) => i.id === 'b2')!.status).toBe('PENDING')
  })
  it('markSyncing returns the stored budget record', async () => {
    const s = await freshStores()
    await mk(s)
    expect(await s.outbox.markSyncing({ id: 'b1' })).toMatchObject({ kind: 'budget', status: 'SYNCING', attempt_count: 1 })
  })
})

describe('sync run', () => {
  it('replays transaction and budget items in creation order with the right sender', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    const tx = fakeServer(() => 'A')
    await mk(s, 'b1')
    await s.outbox.enqueue(queued('t1', 'A', expense()))
    await mk(s, 'b2', 'A', { ...create, category_id: 'rent' })
    expect(await runner(s, bs, tx)()).toEqual({ synced: 3, conflicted: 0, stoppedBy: null })
    expect(bs.calls.map((c) => [c.op, c.id, c.walletId])).toEqual([['CREATE', 'b1', 'w1'], ['CREATE', 'b2', 'w1']])
    expect(tx.sent).toEqual(['t1'])
    expect(await s.outbox.hasAny('A')).toBe(false)
  })
  it('sends UPDATE and DELETE at their expected version', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    bs.rows.set('b1', { category: 'food', month: '2026-10-01', amount: 1, version: 1 })
    bs.rows.set('b2', { category: 'rent', month: '2026-10-01', amount: 1, version: 1 })
    await edit(s, 'b1')
    await del(s, 'b2')
    await runner(s, bs)()
    expect(bs.calls.map((c) => [c.op, c.expectedVersion])).toEqual([['UPDATE', 1], ['DELETE', 1]])
    expect(bs.rows.get('b1')).toMatchObject({ amount: 900000, version: 2 })
    expect(bs.rows.has('b2')).toBe(false)
  })
  it('a lost response replays as ALREADY_APPLIED: completed, one budget', async () => {
    const s = await freshStores()
    let lose = true
    const bs = budgetServer({ lose: () => lose })
    const run = runner(s, bs)
    await mk(s)
    expect(await run()).toMatchObject({ synced: 0, stoppedBy: 'network' })
    expect((await items(s))[0]).toMatchObject({ status: 'PENDING', attempt_count: 1 })
    lose = false
    expect(await run()).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(bs.rows.size).toBe(1)
    expect(await items(s)).toEqual([])
  })
  it('a stale UPDATE becomes CONFLICT with the budget text and is not retried by the next run', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    bs.rows.set('b1', { category: 'food', month: '2026-10-01', amount: 5, version: 4 })
    await edit(s)
    const run = runner(s, bs)
    expect(await run()).toEqual({ synced: 0, conflicted: 1, stoppedBy: null })
    expect((await items(s))[0]).toMatchObject({ status: 'CONFLICT', last_error: 'The budget was changed by someone else first; the server version was kept.' })
    await run()
    expect(bs.calls).toHaveLength(1)
    expect(bs.rows.get('b1')).toMatchObject({ amount: 5, version: 4 })
  })
  it('an UPDATE of a budget that vanished is a CONFLICT, never recreated', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    await edit(s)
    await runner(s, bs)()
    expect((await items(s))[0]!.status).toBe('CONFLICT')
    expect(bs.rows.size).toBe(0)
  })
  it('a DELETE of a vanished budget is done', async () => {
    const s = await freshStores()
    await del(s)
    expect(await runner(s, budgetServer())()).toMatchObject({ synced: 1 })
  })
  it('a duplicate category and month is a CONFLICT with its own message', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    bs.rows.set('other', { category: 'food', month: '2026-10-01', amount: 1, version: 1 })
    await mk(s)
    await runner(s, bs)()
    expect((await items(s))[0]).toMatchObject({ status: 'CONFLICT', last_error: "A budget for this category and month was set elsewhere first. The server's budget was kept." })
    expect(bs.rows.size).toBe(1)
  })
  it('FORBIDDEN blocks the item with the message, is never retried and never dropped', async () => {
    const s = await freshStores()
    const bs = budgetServer({ owner: () => false })
    await mk(s)
    const run = runner(s, bs)
    await run()
    expect((await items(s))[0]).toMatchObject({ status: 'BLOCKED', last_error: 'Only the wallet owner can change budgets.' })
    await run()
    expect(bs.calls).toHaveLength(1)
    expect(await items(s)).toHaveLength(1)
  })
  it('a deleted category (23503) blocks with its message', async () => {
    const s = await freshStores()
    await mk(s)
    await runner(s, budgetServer({ rawError: () => ({ code: '23503', message: 'fk', status: 409 }) }))()
    expect((await items(s))[0]).toMatchObject({ status: 'BLOCKED', last_error: 'This category no longer exists.' })
  })
  it('a check violation (23514) blocks; a 5xx is FAILED and stops the run', async () => {
    const s = await freshStores()
    await mk(s, 'b1')
    await mk(s, 'b2', 'A', { ...create, category_id: 'rent' })
    await runner(s, budgetServer({ rawError: () => ({ code: '23514', message: 'check', status: 400 }) }))()
    expect((await items(s)).map((i) => i.status)).toEqual(['BLOCKED', 'BLOCKED'])
    const s2 = await freshStores()
    await mk(s2, 'b1')
    await mk(s2, 'b2', 'A', { ...create, category_id: 'rent' })
    const r = await runner(s2, budgetServer({ rawError: () => ({ code: '', message: 'boom', status: 503 }) }))()
    expect(r.stoppedBy).toBe('transient')
    expect((await items(s2)).map((i) => i.status)).toEqual(['FAILED', 'PENDING'])
  })
  it('a network failure stays PENDING and the run stops before later items (a transaction after it is not sent)', async () => {
    const s = await freshStores()
    const tx = fakeServer(() => 'A')
    await mk(s)
    await s.outbox.enqueue(queued('t1', 'A'))
    const r = await runner(s, budgetServer({ down: () => true }), tx)()
    expect(r.stoppedBy).toBe('network')
    expect(tx.sent).toEqual([])
    expect((await items(s))[0]!.status).toBe('PENDING')
    expect(await s.outbox.list('A')).toHaveLength(1)
  })
  it('a missing mutation id is an integrity error, not a send', async () => {
    const bs = budgetServer()
    const item = { kind: 'budget', id: 'b', op: 'CREATE', wallet_id: 'w1', user_id: 'A', mutation_id: '', expected_version: null, base: null, payload: create } as never
    await expect(sendBudgetItem(bs.svc, item)).rejects.toBeInstanceOf(IntegrityError)
    expect(bs.calls).toEqual([])
  })
})

describe('user scoping', () => {
  it("another user's budget items are never listed or sent; the run stops when the user changes", async () => {
    const s = await freshStores()
    const bs = budgetServer()
    await mk(s, 'bA', 'A')
    await mk(s, 'bB', 'B', { ...create, category_id: 'rent' })
    expect((await items(s, 'A')).map((i) => i.id)).toEqual(['bA'])
    const state = { user: 'A' }
    await runner(s, bs, undefined, state)()
    expect(bs.calls.map((c) => c.id)).toEqual(['bA'])
    expect((await items(s, 'B'))[0]).toMatchObject({ id: 'bB', status: 'PENDING', attempt_count: 0 })
    await mk(s, 'bA2', 'A', { ...create, category_id: 'gas' })
    state.user = 'B'
    expect(await runner(s, bs, undefined, state)('A')).toMatchObject({ stoppedBy: 'user-changed' })
    expect(bs.calls).toHaveLength(1)
  })
  it('items persist for another user and sync for the right one after a remount', async () => {
    const s = await freshStores()
    const bs = budgetServer()
    await mk(s, 'bB', 'B')
    await runner(s, bs, undefined, { user: 'A' })() // A signs in: nothing of B's is sent
    expect(bs.calls).toEqual([])
    expect(await runner(s, bs, undefined, { user: 'B' })()).toMatchObject({ synced: 1 })
    expect(bs.rows.has('bB')).toBe(true)
  })
})
