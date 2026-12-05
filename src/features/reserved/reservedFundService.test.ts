import { describe, expect, it, vi } from 'vitest'
import { accountInUseMessage, ALREADY_RESERVED, NO_SCHEDULE, type NewFund } from './reserved'
import { ACCOUNT_LOCKED_MESSAGE, CREDIT_MESSAGE, createReservedFundService, DENIED, LINK_TAKEN_MESSAGE, ReservedFundError, writeMessage } from './reservedFundService'

type Call = [string, ...unknown[]]

/** A chainable stand-in for the supabase-js query builder: records every call and resolves with `result`. */
function fakeClient(result: (calls: Call[], table?: string) => { data: unknown; error: unknown }) {
  const calls: Call[] = []
  const makeBuilder = (table: string) => {
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'not', 'order', 'range', 'returns', 'insert', 'update', 'delete', 'single']) {
      builder[m] = (...a: unknown[]) => {
        calls.push([m, ...a])
        return builder
      }
    }
    builder.then = (res: (v: unknown) => unknown) => Promise.resolve(result(calls, table)).then(res)
    return builder
  }
  return { client: { from: (t: string) => { calls.push(['from', t]); return makeBuilder(t) } } as never, calls }
}

const fund: NewFund = { account_id: 'a1', name: 'Christmas', target_amount_minor: 100000, target_date: null, note: null, wishlist_item_id: null, event_id: null, ...NO_SCHEDULE }

describe('reads', () => {
  it('lists the funds, entries and linked expenses of one wallet', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    const svc = createReservedFundService(client)
    await svc.baseline('w')
    expect(calls).toContainEqual(['from', 'reserved_funds'])
    expect(calls).toContainEqual(['from', 'reserved_fund_entries'])
    expect(calls).toContainEqual(['from', 'transactions'])
    expect(calls).toContainEqual(['from', 'reserved_fund_skips'])
    expect(calls.filter((c) => c[0] === 'eq' && c[1] === 'wallet_id').length).toBe(4)
    expect(calls).toContainEqual(['not', 'reserved_fund_id', 'is', null])
  })
  it('pages past the 1000-row cap so a linked expense is never cut off', async () => {
    let page = 0
    const { client } = fakeClient(() => ({ data: Array.from({ length: page++ === 0 ? 1000 : 2 }, (_, i) => ({ id: `r${page}-${i}` })), error: null }))
    expect(await createReservedFundService(client).listLinked('w')).toHaveLength(1002)
  })
  it('names maps fund ids to names', async () => {
    const { client } = fakeClient(() => ({ data: [{ id: 'f1', name: 'Christmas' }], error: null }))
    expect(await createReservedFundService(client).names('w')).toEqual({ f1: 'Christmas' })
  })
  it('a failed read throws a safe message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { message: 'secret internals' } }))
    const e = await createReservedFundService(client).list('w').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ReservedFundError)
    expect((e as Error).message).not.toContain('secret')
  })
})

describe('writes', () => {
  it('create sends the wallet and the fields, never the creator, and reads the id back', async () => {
    const { client, calls } = fakeClient(() => ({ data: { id: 'new' }, error: null }))
    expect(await createReservedFundService(client).create('w', fund)).toBe('new')
    expect(calls).toContainEqual(['insert', { wallet_id: 'w', ...fund }])
    expect(JSON.stringify(calls)).not.toContain('created_by')
  })
  it('an entry is an insert of the fund, kind, amount, date and note only', async () => {
    const { client, calls } = fakeClient(() => ({ data: null, error: null }))
    await createReservedFundService(client).addEntry('f1', { kind: 'reserve', amount_minor: 500, entry_date: '2026-11-01', note: null })
    expect(calls).toContainEqual(['from', 'reserved_fund_entries'])
    expect(calls).toContainEqual(['insert', { fund_id: 'f1', kind: 'reserve', amount_minor: 500, entry_date: '2026-11-01', note: null }])
    expect(calls.some((c) => c[0] === 'update' || c[0] === 'delete')).toBe(false) // entries are never edited or deleted
  })
  it('update that touches no row (hidden by RLS) is reported, delete likewise', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: [], error: null }))
    const svc = createReservedFundService(client)
    await expect(svc.update('f1', fund)).rejects.toBeInstanceOf(ReservedFundError)
    await expect(svc.remove('f1')).rejects.toThrow(DENIED)
  })
  it('maps database refusals to sentences, and keeps the fallback for anything else', () => {
    expect(writeMessage({ code: 'MW008', message: 'a reserved fund must be held on a cash, e-wallet or bank account' }, 'x')).toBe(CREDIT_MESSAGE)
    expect(writeMessage({ code: 'MW008', message: 'the account cannot change while the fund has linked expenses' }, 'x')).toBe(ACCOUNT_LOCKED_MESSAGE)
    expect(writeMessage({ code: '23505' }, 'x')).toBe(LINK_TAKEN_MESSAGE)
    expect(writeMessage({ code: '23514' }, 'x')).toMatch(/Check the fund/)
    expect(writeMessage({ code: 'XX000', message: 'secret' }, 'fallback')).toBe('fallback')
  })
  it('a refused write throws a safe message without internals', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { code: 'MW008', message: 'a reserved fund must be held on a cash, e-wallet or bank account (secret detail)' } }))
    const e = await createReservedFundService(client).create('w', fund).catch((x: unknown) => x)
    expect((e as Error).message).toBe(CREDIT_MESSAGE)
  })
})

describe('scheduled reserving', () => {
  it('an occurrence entry sends its occurrence date; 23505 reads as already recorded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = fakeClient(() => ({ data: null, error: null }))
    await createReservedFundService(ok.client).addEntry('f1', { kind: 'reserve', amount_minor: 500, entry_date: '2026-12-01', note: null, occurrence_date: '2026-12-01' })
    expect(ok.calls).toContainEqual(['insert', { fund_id: 'f1', kind: 'reserve', amount_minor: 500, entry_date: '2026-12-01', note: null, occurrence_date: '2026-12-01' }])
    const dup = fakeClient(() => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "reserved_fund_entries_occurrence_key"' } }))
    const e = await createReservedFundService(dup.client).addEntry('f1', { kind: 'reserve', amount_minor: 500, entry_date: '2026-12-01', note: null, occurrence_date: '2026-12-01' }).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ReservedFundError)
    expect((e as Error).message).toBe(ALREADY_RESERVED)
    expect((e as Error).message).toBe('This reserve was already recorded.')
    expect((e as Error).message).not.toContain('reserved_fund_entries_occurrence_key')
  })
  it('skip inserts the fund and date only; MW010 reads as already recorded; an existing skip counts as done', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = fakeClient(() => ({ data: null, error: null }))
    await createReservedFundService(ok.client).skip('f1', '2026-12-01')
    expect(ok.calls).toContainEqual(['from', 'reserved_fund_skips'])
    expect(ok.calls).toContainEqual(['insert', { fund_id: 'f1', occurrence_date: '2026-12-01' }])
    const taken = fakeClient(() => ({ data: null, error: { code: 'MW010', message: 'occurrence already reserved (secret)' } }))
    const e = await createReservedFundService(taken.client).skip('f1', '2026-12-01').catch((x: unknown) => x)
    expect((e as Error).message).toBe(ALREADY_RESERVED)
    const twice = fakeClient(() => ({ data: null, error: { code: '23505', message: 'dup' } }))
    await expect(createReservedFundService(twice.client).skip('f1', '2026-12-01')).resolves.toBeUndefined()
    const other = fakeClient(() => ({ data: null, error: { code: 'XX000', message: 'internals' } }))
    const o = await createReservedFundService(other.client).skip('f1', '2026-12-01').catch((x: unknown) => x)
    expect((o as Error).message).toBe('Could not skip this reserve. Please try again.')
  })
  it('unskip deletes one fund and date; a failure is safe', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = fakeClient(() => ({ data: null, error: null }))
    await createReservedFundService(ok.client).unskip('f1', '2026-12-01')
    expect(ok.calls).toContainEqual(['delete'])
    expect(ok.calls).toContainEqual(['eq', 'fund_id', 'f1'])
    expect(ok.calls).toContainEqual(['eq', 'occurrence_date', '2026-12-01'])
    const bad = fakeClient(() => ({ data: null, error: { code: 'XX000', message: 'internals' } }))
    const e = await createReservedFundService(bad.client).unskip('f1', '2026-12-01').catch((x: unknown) => x)
    expect((e as Error).message).toBe('Could not undo the skip. Please try again.')
  })
  it('a fund save with a schedule sends the five columns; clearing sends nulls', async () => {
    const { client, calls } = fakeClient(() => ({ data: [{ id: 'f1' }], error: null }))
    const svc = createReservedFundService(client)
    await svc.update('f1', { ...fund, schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null })
    expect(calls).toContainEqual(['update', expect.objectContaining({ schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null })])
    await svc.update('f1', fund)
    expect(calls).toContainEqual(['update', expect.objectContaining(NO_SCHEDULE)])
  })
  it('a refused schedule (23514) reads as a check-the-fund sentence', () => {
    expect(writeMessage({ code: '23514', message: 'violates check constraint "reserved_funds_schedule_check"' }, 'x')).toMatch(/schedule/)
  })
})

describe('account deletion message', () => {
  it('names the funds held on the account', async () => {
    const { client, calls } = fakeClient(() => ({ data: [{ name: 'Christmas' }], error: null }))
    expect(await createReservedFundService(client).inUseMessage('a1')).toBe(accountInUseMessage([{ name: 'Christmas' }]))
    expect(calls).toContainEqual(['eq', 'account_id', 'a1'])
  })
  it('is null when no fund uses the account, or the read fails', async () => {
    expect(await createReservedFundService(fakeClient(() => ({ data: [], error: null })).client).inUseMessage('a1')).toBeNull()
    expect(await createReservedFundService(fakeClient(() => ({ data: null, error: { message: 'x' } })).client).inUseMessage('a1')).toBeNull()
  })
})
