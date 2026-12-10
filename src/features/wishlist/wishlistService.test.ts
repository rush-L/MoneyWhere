import { describe, expect, it, vi } from 'vitest'
import { createWishlistService, LINKED_MESSAGE, WishlistError } from './wishlistService'
import type { NewItem } from './wishlist'

const v: NewItem = { wallet_id: 'w1', name: 'Laptop', target_minor: 100, funding_account_id: null, category_id: null, target_date: null, note: null, link: 'https://shop.example/x', decision: 'planned', wait_until: null }

/** A PostgREST stand-in whose terminal call resolves to `result` and which records what was written. */
function client(result: { data?: unknown; error?: { code?: string } | null }, sent: unknown[] = []) {
  const b: Record<string, unknown> = {}
  const done = () => Promise.resolve({ data: null, error: null, ...result })
  for (const m of ['select', 'eq', 'not', 'order']) b[m] = () => b
  b.insert = (row: unknown) => (sent.push(row), b)
  b.update = (row: unknown) => (sent.push(row), b)
  b.delete = () => b
  b.single = done
  b.then = (ok: (r: unknown) => unknown, bad: (e: unknown) => unknown) => done().then(ok, bad)
  return { from: () => b, rpc: () => done() } as never
}
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

describe('wishlist service', () => {
  it('create sends no id (the database generates it) and reads it back', async () => {
    const sent: Record<string, unknown>[] = []
    const id = await createWishlistService(client({ data: { id: 'new-id' } }, sent as unknown[])).create(v)
    expect(id).toBe('new-id')
    expect(sent[0]).not.toHaveProperty('id')
    expect(sent[0]).not.toHaveProperty('created_by')
  })
  it('a refused move after linked transactions says why, in plain words', async () => {
    const spy = quiet()
    await expect(createWishlistService(client({ error: { code: 'MW005' } })).update('i1', v)).rejects.toThrow(LINKED_MESSAGE)
    spy.mockRestore()
  })
  it('an update, decision change or delete that matches no row is reported as a permission problem', async () => {
    const spy = quiet()
    const svc = createWishlistService(client({ data: [] }))
    await expect(svc.update('i1', v)).rejects.toThrow(WishlistError)
    await expect(svc.setDecision('i1', 'cancelled')).rejects.toThrow(/creator|owner|added/)
    await expect(svc.remove('i1')).rejects.toThrow(/owner/)
    spy.mockRestore()
  })
  it('success paths resolve', async () => {
    const svc = createWishlistService(client({ data: [{ id: 'i1' }] }))
    await expect(svc.update('i1', v)).resolves.toBeUndefined()
    await expect(svc.setDecision('i1', 'planned')).resolves.toBeUndefined()
    await expect(svc.remove('i1')).resolves.toBeUndefined()
    await expect(svc.unassign('i1')).resolves.toBeUndefined()
  })
})

describe('wishlist service: Ask me later', () => {
  it('sends Waiting with the date', async () => {
    const sent: Record<string, unknown>[] = []
    await createWishlistService(client({ data: [{ id: 'i1' }] }, sent as unknown[])).askLater('i1', '2026-12-14')
    expect(sent[0]).toEqual({ decision: 'waiting', wait_until: '2026-12-14' })
  })
  it('maps no updated row to the permission message and an error to a safe one', async () => {
    const spy = quiet()
    await expect(createWishlistService(client({ data: [] })).askLater('i1', '2026-12-14')).rejects.toThrow(/creator|owner|added/)
    await expect(createWishlistService(client({ error: { code: 'XX' } })).askLater('i1', '2026-12-14')).rejects.toThrow('Could not save your choice. Please try again.')
    spy.mockRestore()
  })
})

describe('wishlist service: price history', () => {
  it('logPrice sends only the item, price, date and note (never an id or created_by)', async () => {
    const sent: Record<string, unknown>[] = []
    await createWishlistService(client({}, sent as unknown[])).logPrice({ item_id: 'i1', price_minor: 1500, seen_on: '2026-12-01', note: null })
    expect(sent[0]).toEqual({ item_id: 'i1', price_minor: 1500, seen_on: '2026-12-01', note: null })
  })
  it('maps refusals to safe messages', async () => {
    const spy = quiet()
    await expect(createWishlistService(client({ error: { code: '42501' } })).logPrice({ item_id: 'i1', price_minor: 1, seen_on: '2026-12-01', note: null })).rejects.toThrow('You can no longer see this item.')
    await expect(createWishlistService(client({ error: { code: '23514' } })).logPrice({ item_id: 'i1', price_minor: 1, seen_on: '2026-12-01', note: null })).rejects.toThrow(/date seen/)
    await expect(createWishlistService(client({ data: [] })).removePrice('p1')).rejects.toThrow(/logged this price/)
    await expect(createWishlistService(client({ error: { code: 'XX' } })).removePrice('p1')).rejects.toThrow('Could not delete the price. Please try again.')
    spy.mockRestore()
  })
  it('removePrice resolves when a row was deleted', async () => {
    await expect(createWishlistService(client({ data: [{ id: 'p1' }] })).removePrice('p1')).resolves.toBeUndefined()
  })
  it('a refused link is explained', async () => {
    const spy = quiet()
    await expect(createWishlistService(client({ error: { code: '23514' } })).update('i1', v)).rejects.toThrow(/https/)
    spy.mockRestore()
  })
})
