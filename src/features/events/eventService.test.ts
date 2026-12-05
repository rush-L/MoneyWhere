import { describe, expect, it, vi } from 'vitest'
import { createEventService, EventError } from './eventService'
import type { ParsedEvent } from './events'

type Call = [string, ...unknown[]]

/** A chainable stand-in for the supabase-js query builder and rpc: records every call and resolves with `result`. */
function fakeClient(result: (calls: Call[], table?: string) => { data: unknown; error: unknown }) {
  const calls: Call[] = []
  const makeBuilder = (table: string) => {
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'range', 'returns']) {
      builder[m] = (...a: unknown[]) => {
        calls.push([m, ...a])
        return builder
      }
    }
    builder.then = (res: (v: unknown) => unknown) => Promise.resolve(result(calls, table)).then(res)
    return builder
  }
  return {
    client: {
      from: (t: string) => { calls.push(['from', t]); return makeBuilder(t) },
      rpc: (fn: string, args: unknown) => { calls.push(['rpc', fn, args]); return Promise.resolve(result(calls)) },
    } as never,
    calls,
  }
}

const parsed: ParsedEvent = { name: 'Trip', start_date: '2026-12-10', end_date: '2026-12-14', limit_minor: 500000, category_limits: [{ category_id: 'c1', limit_minor: 1000 }] }

describe('event service reads', () => {
  it('lists events with their category limits, scoped to the wallet', async () => {
    const { client, calls } = fakeClient((_c, table) => ({
      data: table === 'events'
        ? [{ id: 'e1', wallet_id: 'w', name: 'Trip', start_date: '2026-12-10', end_date: '2026-12-14', limit_minor: 5 }]
        : [{ event_id: 'e1', wallet_id: 'w', category_id: 'c1', limit_minor: 3 }],
      error: null,
    }))
    const list = await createEventService(client).list('w')
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w'])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 'e1', limitMinor: 5, categoryLimits: [{ categoryId: 'c1', limitMinor: 3 }] })
  })
  it('spending reads expenses and income only, six columns, inclusive date bounds', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createEventService(client).spending('w', '2026-12-10', '2026-12-14')
    expect(calls).toContainEqual(['select', 'id, type, amount_minor, category_id, date, paid_by_user_id'])
    expect(calls).toContainEqual(['in', 'type', ['expense', 'income']])
    expect(calls).toContainEqual(['gte', 'date', '2026-12-10'])
    expect(calls).toContainEqual(['lte', 'date', '2026-12-14'])
  })
  it('spending pages past the 1000-row cap so spending is never cut off', async () => {
    let page = 0
    const { client } = fakeClient(() => ({ data: Array.from({ length: page++ === 0 ? 1000 : 3 }, (_, i) => ({ id: `r${page}-${i}` })), error: null }))
    expect(await createEventService(client).spending('w', '2026-12-10', '2026-12-14')).toHaveLength(1003)
  })
  it('a failed read throws a safe message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { message: 'secret internals' } }))
    const e = await createEventService(client).list('w').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(EventError)
    expect((e as Error).message).toBe('Could not load events. Please try again.')
  })
})

describe('event service writes', () => {
  it('create sends the owner RPC with the parsed values and returns the new id', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'new-id', error: null }))
    expect(await createEventService(client).create('w', parsed)).toBe('new-id')
    expect(calls).toContainEqual(['rpc', 'create_event', { p_wallet_id: 'w', p_name: 'Trip', p_start: '2026-12-10', p_end: '2026-12-14', p_limit: 500000, p_category_limits: parsed.category_limits }])
  })
  it('update, end now and delete call their RPCs', async () => {
    const { client, calls } = fakeClient(() => ({ data: null, error: null }))
    const svc = createEventService(client)
    await svc.update('e1', parsed)
    await svc.endNow('e1', '2026-12-12')
    await svc.remove('e1')
    expect(calls.filter((c) => c[0] === 'rpc').map((c) => c[1])).toEqual(['update_event', 'end_event_now', 'delete_event'])
    expect(calls).toContainEqual(['rpc', 'end_event_now', { p_event_id: 'e1', p_today: '2026-12-12' }])
  })
  it.each([
    ['MWE01', JSON.stringify({ name: 'Beach', start: '2026-12-10', end: '2026-12-14' }), /overlap "Beach" \(10 Dec 2026 to 14 Dec 2026\)/],
    ['MWE01', undefined, /overlap another event/],
    ['MWE02', undefined, /archived category/],
    ['MWE03', undefined, /Only an active event/],
    ['MW002', undefined, /This wallet is archived/],
    ['42501', undefined, /Only the wallet owner/],
    ['23514', undefined, /Check the event/],
    ['XX000', undefined, /Could not save the event/],
  ])('maps %s to a user-safe message', async (code, details, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { code, details, message: 'raw db text' } }))
    const e = await createEventService(client).update('e1', parsed).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(EventError)
    expect((e as Error).message).toMatch(expected)
    expect((e as Error).message).not.toMatch(/raw db text/)
  })
})
