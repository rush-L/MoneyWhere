// Wishlist (spec 9.4), offline layer: the link rides on the outbox CREATE, replay is idempotent, a second purchase is
// BLOCKED (never retried, dropped or rewritten), funding transfers are never limited, and the snapshot goes with sign-out.
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { boughtIds, itemFigures, linkedView, withWishlistLink, wishlistKey, type WishlistItem } from '../wishlist/wishlist'
import { createTransactionService } from '../transactions/transactionService'
import { itemToRow } from './outbox/projection'
import { describeSync } from './syncLabels'
import { classifyFailure, ITEM_BOUGHT_MESSAGE, ItemBoughtError } from './sync/errors'
import { syncOutbox } from './sync/syncEngine'
import { expense, fakeServer, freshStores, queued } from './testing'
import type { NewTransaction } from '../transactions/transaction'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const link = { wishlistItemId: 'i1' }
const purchase = (o: Partial<NewTransaction> = {}) => withWishlistLink(expense(o), link)
const fund = (amount = 10000): NewTransaction => withWishlistLink({ type: 'transfer', account_id: 'src', destination_account_id: 'fund', category_id: null, amount_minor: amount, date: '2026-12-01', note: null }, link)

function setup(user = 'A') {
  const state = { user }
  const server = fakeServer(() => state.user)
  const svc = createTransactionService(server.client)
  const run = (stores: Awaited<ReturnType<typeof freshStores>>, as = state.user) =>
    syncOutbox({ outbox: stores.outbox, userId: as, currentUserId: () => state.user, send: (i) => svc.send(i.id, i.user_id, i.payload!) })
  return { state, server, svc, run }
}

describe('funding and buying through the outbox', () => {
  it('queues a normal CREATE that carries the link, and replay sends it', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('t1', 'A', purchase()))
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { wishlist_item_id: 'i1', type: 'expense' } })
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.purchases.get('i1')).toBe('t1')
    expect(await s.outbox.list('A')).toEqual([])
  })
  it('any number of funding transfers per item sync; only purchases are limited to one', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('f1', 'A', fund()))
    await s.outbox.enqueue(queued('f2', 'A', fund(5000)))
    await s.outbox.enqueue(queued('f3', 'A', fund(7000)))
    expect(await run(s)).toEqual({ synced: 3, conflicted: 0, stoppedBy: null })
    expect(server.purchases.size).toBe(0)
  })
  it('an item queued before the feature (no link field) still syncs unchanged', async () => {
    const s = await freshStores()
    const { server, run } = setup()
    await s.outbox.enqueue(queued('old', 'A', expense()))
    expect((await s.outbox.list('A'))[0]!.payload).not.toHaveProperty('wishlist_item_id')
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.purchases.size).toBe(0)
  })
  it('lost response: the retry of the same UUID is idempotent and records one purchase', async () => {
    const s = await freshStores()
    let lose = true
    const state = { user: 'A' }
    const server = fakeServer(() => state.user, { loseResponse: () => lose })
    const svc = createTransactionService(server.client)
    const run = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => svc.send(i.id, i.user_id, i.payload!) })
    await s.outbox.enqueue(queued('t1', 'A', purchase()))
    expect(await run()).toMatchObject({ synced: 0, stoppedBy: 'network' })
    lose = false
    expect(await run()).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect([...server.rows.keys()]).toEqual(['t1'])
    expect(server.purchases.size).toBe(1)
  })
})

describe('a second purchase of the same item', () => {
  it('is BLOCKED with the plain message, unchanged, never retried or dropped; the other purchase stays the only one', async () => {
    expect(classifyFailure(new ItemBoughtError())).toBe('permanent')
    const s = await freshStores()
    const first = setup('B')
    await first.svc.send('theirs', 'B', purchase()) // another member / device got there first
    let sends = 0
    const svcA = createTransactionService(first.server.client)
    const send = (i: { id: string; user_id: string; payload: NewTransaction | null }) => { sends++; return svcA.send(i.id, i.user_id, i.payload!) }
    const payload = purchase()
    await s.outbox.enqueue(queued('mine', 'A', payload))
    const sync = () => syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send })
    expect(await sync()).toMatchObject({ synced: 0, conflicted: 0, stoppedBy: null })
    expect(await sync()).toMatchObject({ synced: 0 })
    expect(sends).toBe(1) // BLOCKED is never retried
    const [i] = await s.outbox.list('A')
    expect(i).toMatchObject({ id: 'mine', op: 'CREATE', status: 'BLOCKED', payload })
    expect(i!.last_error).toBe(ITEM_BOUGHT_MESSAGE)
    expect(ITEM_BOUGHT_MESSAGE).toBe('This item was already bought.')
    expect(first.server.rows.has('mine')).toBe(false)
    expect(first.server.purchases.get('i1')).toBe('theirs')
  })
  it('does not stop later items (a funding transfer queued after it still syncs), and the warning names the reason', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('theirs', 'B', purchase())
    await s.outbox.enqueue(queued('dup', 'A', purchase()))
    await s.outbox.enqueue(queued('withdraw', 'A', fund(2500)))
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect((await s.outbox.list('A')).map((i) => [i.id, i.status])).toEqual([['dup', 'BLOCKED']])
    expect(server.rows.has('withdraw')).toBe(true)
    expect(describeSync('BLOCKED', true, ITEM_BOUGHT_MESSAGE).text).toContain(ITEM_BOUGHT_MESSAGE)
  })
  it('the same-id replay of an already committed purchase is still success, not a second-purchase error', async () => {
    const s = await freshStores()
    const { server, svc, run } = setup('A')
    await svc.send('t1', 'A', purchase()) // earlier attempt committed
    await s.outbox.enqueue(queued('t1', 'A', purchase()))
    expect(await run(s)).toEqual({ synced: 1, conflicted: 0, stoppedBy: null })
    expect(server.purchases.size).toBe(1)
  })
  it('an online purchase that loses the race is refused with the same message', async () => {
    const svc = createTransactionService({ from: () => ({ insert: async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint "transactions_wishlist_purchase_key"', details: 'Key (wishlist_item_id)=(i1) already exists.' }, status: 409 }) }) } as never)
    await expect(svc.send('x', 'A', purchase())).rejects.toThrow(ITEM_BOUGHT_MESSAGE)
  })
  it('other unique violations keep their old meaning (the id\'s own key)', async () => {
    const svc = createTransactionService({ from: () => ({ insert: async () => ({ error: { code: '23505', message: 'duplicate key value violates unique constraint "transactions_pkey"' }, status: 409 }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'x', created_by: 'A' }, error: null }) }) }) }) } as never)
    await expect(svc.send('x', 'A', purchase())).resolves.toBeUndefined()
  })
})

describe('Funded, the purchase and dismissal use the outbox in every status', () => {
  const item: WishlistItem = { id: 'i1', wallet_id: 'w1', created_by: 'A', name: 'Laptop', target_minor: 100000, funding_account_id: 'fund', category_id: null, target_date: null, wait_until: null, note: null, decision: 'planned', created_at: 'x' }
  it('a queued fund moves Funded at once; a BLOCKED one does not; a BLOCKED purchase still counts as bought until dismissed', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('f1', 'A', fund(30000)))
    await s.outbox.enqueue(queued('f2', 'A', fund(40000)))
    await s.outbox.enqueue(queued('p1', 'A', purchase()))
    await s.outbox.markBlocked('f2', 'x')
    await s.outbox.markBlocked('p1', ITEM_BOUGHT_MESSAGE)
    const v = linkedView([], await s.outbox.list('A'))
    expect(itemFigures(item, v.counted).funded).toBe(30000)
    expect(boughtIds(v).has('i1')).toBe(true)
    await s.outbox.discard('p1')
    expect(boughtIds(linkedView([], await s.outbox.list('A'))).has('i1')).toBe(false) // the server's state shows again
  })
  it('a pending row shows as a linked transaction on this device', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('f1', 'A', fund()))
    expect(itemToRow((await s.outbox.list('A'))[0]!)).toMatchObject({ wishlist_item_id: 'i1', sync: 'PENDING', type: 'transfer' })
  })
})

describe('the link is never changed by an edit', () => {
  it('folding an edit into an unsent purchase keeps its link', async () => {
    const s = await freshStores()
    await s.outbox.enqueue(queued('t1', 'A', purchase()))
    await s.outbox.edit({ id: 't1', user_id: 'A', wallet_id: 'w1', expected_version: 0, payload: expense({ amount_minor: 99900 }), base: { id: 't1', ...expense() } as never })
    expect((await s.outbox.list('A'))[0]).toMatchObject({ op: 'CREATE', payload: { amount_minor: 99900, wishlist_item_id: 'i1' } })
  })
  it('an edit payload (even one carrying a link) never sends it to the update RPC', async () => {
    const calls: unknown[] = []
    const svc = createTransactionService({ rpc: async (_: string, args: unknown) => (calls.push(args), { data: { status: 'APPLIED', version: 2 }, error: null }) } as never)
    await svc.update('t1', 1, purchase())
    expect((calls[0] as { p_payload: Record<string, unknown> }).p_payload).not.toHaveProperty('wishlist_item_id')
  })
  it('an UPDATE queued over a server row keeps no link in its payload', async () => {
    const s = await freshStores()
    const base = { id: 't9', ...fund(), created_by: 'A', paid_by_user_id: null, version: 3 } as never
    await s.outbox.edit({ id: 't9', user_id: 'A', wallet_id: 'w1', expected_version: 3, payload: fund(1234), base })
    expect((await s.outbox.list('A'))[0]!.payload).not.toHaveProperty('wishlist_item_id')
  })
})

describe('the wishlist snapshot', () => {
  it('is per user and removed on sign-out with the other snapshots; the outbox is kept', async () => {
    const { cache, outbox } = await freshStores()
    await cache.put(wishlistKey('u1'), { items: [] })
    await cache.put(wishlistKey('u2'), { items: [] })
    await outbox.enqueue(queued('t1', 'u1', purchase()))
    await cache.clearUser('u1')
    expect(await cache.get(wishlistKey('u1'))).toBeNull()
    expect(await cache.get(wishlistKey('u2'))).not.toBeNull()
    expect(await outbox.list('u1')).toHaveLength(1)
  })
})
