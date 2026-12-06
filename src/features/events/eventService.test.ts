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

const parsed: ParsedEvent = { name: 'Trip', start_date: '2026-12-10', end_date: '2026-12-14', limit_minor: 500000, category_limits: [{ category_id: 'c1', limit_minor: 1000 }], cover_accounts: [], cover_categories: [], repeat: null }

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
  it('spending reads expenses and income only, seven columns, inclusive date bounds', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createEventService(client).spending('w', '2026-12-10', '2026-12-14')
    expect(calls).toContainEqual(['select', 'id, type, amount_minor, category_id, date, paid_by_user_id, account_id'])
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
    expect(calls).toContainEqual(['rpc', 'create_event', { p_wallet_id: 'w', p_name: 'Trip', p_start: '2026-12-10', p_end: '2026-12-14', p_limit: 500000, p_category_limits: parsed.category_limits, p_cover_accounts: [], p_cover_categories: [], p_repeat_kind: null, p_repeat_months: null }])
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

describe('event follow-ups: reads', () => {
  it('lists the cover and repeat of each event and the previous link', async () => {
    const { client } = fakeClient((_c, table) => ({
      data: table === 'events' ? [{ id: 'e1', wallet_id: 'w', name: 'Trip', start_date: '2026-12-10', end_date: '2026-12-14', limit_minor: 5, repeat_kind: 'months', repeat_months: 3, previous_event_id: 'e0' }]
        : table === 'event_cover_accounts' ? [{ event_id: 'e1', account_id: 'a2' }, { event_id: 'e1', account_id: 'a1' }]
        : table === 'event_cover_categories' ? [{ event_id: 'e1', category_id: 'c1' }]
        : [],
      error: null,
    }))
    const [e] = await createEventService(client).list('w')
    expect(e).toMatchObject({ coverAccountIds: ['a1', 'a2'], coverCategoryIds: ['c1'], repeat: { kind: 'months', months: 3 }, previousEventId: 'e0' })
  })
  it('reads adjustments and adjusters scoped to the wallet, with minimal columns', async () => {
    const { client, calls } = fakeClient((_c, table) => ({ data: table === 'event_adjustments' ? [{ event_id: 'e1', transaction_id: 't1', kind: 'added' }, { event_id: 'e1', transaction_id: 't2', kind: 'excluded' }] : [{ user_id: 'u1' }], error: null }))
    const svc = createEventService(client)
    expect(await svc.adjustments('w')).toEqual([{ eventId: 'e1', transactionId: 't1', kind: 'added' }, { eventId: 'e1', transactionId: 't2', kind: 'excluded' }])
    expect(await svc.adjusters('w')).toEqual(['u1'])
    expect(calls).toContainEqual(['select', 'event_id, transaction_id, kind'])
    expect(calls).toContainEqual(['select', 'user_id'])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w'])
  })
  it('byIds asks for the ids in chunks of 100, in this wallet only', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createEventService(client).byIds('w', Array.from({ length: 230 }, (_, i) => `t${i}`))
    const ins = calls.filter((c) => c[0] === 'in')
    expect(ins.map((c) => (c[2] as string[]).length)).toEqual([100, 100, 30])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w'])
  })
  it('the picker reads one wallet\'s expenses between two dates, five columns plus the account', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createEventService(client).pickable('w', '2026-11-01', '2026-11-30')
    expect(calls).toContainEqual(['select', 'id, amount_minor, category_id, date, note, account_id'])
    expect(calls).toContainEqual(['eq', 'type', 'expense'])
    expect(calls).toContainEqual(['gte', 'date', '2026-11-01'])
    expect(calls).toContainEqual(['lte', 'date', '2026-11-30'])
  })
})

describe('event follow-ups: writes', () => {
  it('create sends the cover and repeat; Create next adds the previous event and the device date', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'new', error: null }))
    const v: ParsedEvent = { ...parsed, cover_accounts: ['a1'], cover_categories: ['c1'], repeat: { kind: 'months', months: 4 } }
    await createEventService(client).create('w', v, { eventId: 'e0', today: '2026-12-06' })
    expect(calls).toContainEqual(['rpc', 'create_event', expect.objectContaining({ p_cover_accounts: ['a1'], p_cover_categories: ['c1'], p_repeat_kind: 'months', p_repeat_months: 4, p_previous_event_id: 'e0', p_today: '2026-12-06' })])
  })
  it('update always sends "none" when the repeat is off, so an edit never keeps a stale one', async () => {
    const { client, calls } = fakeClient(() => ({ data: null, error: null }))
    await createEventService(client).update('e1', parsed)
    expect(calls).toContainEqual(['rpc', 'update_event', expect.objectContaining({ p_repeat_kind: 'none', p_repeat_months: null, p_cover_accounts: [], p_cover_categories: [] })])
  })
  it('adjust, set the permission', async () => {
    const { client, calls } = fakeClient(() => ({ data: null, error: null }))
    const svc = createEventService(client)
    await svc.addExpense('e1', 't1')
    await svc.excludeExpense('e1', 't1')
    await svc.removeAdjustment('e1', 't1')
    await svc.setAdjuster('w', 'u1', true)
    expect(calls.filter((c) => c[0] === 'rpc')).toEqual([
      ['rpc', 'add_event_expense', { p_event_id: 'e1', p_transaction_id: 't1' }],
      ['rpc', 'exclude_event_expense', { p_event_id: 'e1', p_transaction_id: 't1' }],
      ['rpc', 'remove_event_adjustment', { p_event_id: 'e1', p_transaction_id: 't1' }],
      ['rpc', 'set_event_adjuster', { p_wallet_id: 'w', p_user_id: 'u1', p_allowed: true }],
    ])
  })
  it.each([
    ['MWE05', /Only an expense of this wallet/],
    ['MWE06', /already added to this event/],
    ['MWE07', /Remove it from there first/],
    ['23505', /Reload and try again/],
    ['42501', /Only the wallet owner, or a member the owner allowed/],
    ['XX000', /Could not add the expense/],
  ])('an adjustment refusal %s reads as a safe message', async (code, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { code, message: 'raw db text' } }))
    const e = await createEventService(client).addExpense('e1', 't1').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(EventError)
    expect((e as Error).message).toMatch(expected)
    expect((e as Error).message).not.toMatch(/raw db text/)
  })
  it.each([
    ['MWE04', /archived category cannot be added to the cover/],
    ['MWE08', /does not repeat/],
    ['MWE09', /not ended/],
    ['MWE10', /already has a next event/],
  ])('Create next refusal %s reads as a safe message', async (code, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { code, message: 'raw db text' } }))
    const e = await createEventService(client).create('w', parsed as ParsedEvent, { eventId: 'e0', today: '2026-12-06' }).catch((x: unknown) => x)
    expect((e as Error).message).toMatch(expected)
  })
  it('setAdjuster maps a refusal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const denied = fakeClient(() => ({ data: null, error: { code: '42501' } }))
    expect(((await createEventService(denied.client).setAdjuster('w', 'u', true).catch((x: unknown) => x)) as Error).message).toMatch(/Only the wallet owner/)
    const gone = fakeClient(() => ({ data: null, error: { code: 'P0002' } }))
    expect(((await createEventService(gone.client).setAdjuster('w', 'u', true).catch((x: unknown) => x)) as Error).message).toMatch(/no longer a member/)
  })
})

describe('a covered account or category cannot be deleted: the message names the event', () => {
  it('names one event, or several', async () => {
    const answer = (events: string[]) => fakeClient((_c, table) => ({ data: table === 'events' ? events.map((name) => ({ name })) : [{ event_id: 'e1' }], error: null }))
    expect(await createEventService(answer(['Trip']).client).inUseMessage('account', 'a1')).toBe('The event "Trip" uses this account in the cover, so it cannot be deleted. Change the event first.')
    expect(await createEventService(answer(['Trip', 'Christmas']).client).inUseMessage('category', 'c1')).toMatch(/The events "Trip" and "Christmas" use this category/)
  })
  it('null when no event uses it', async () => {
    const { client } = fakeClient(() => ({ data: [], error: null }))
    expect(await createEventService(client).inUseMessage('account', 'a1')).toBeNull()
  })
})
