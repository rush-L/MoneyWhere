import { describe, expect, it, vi } from 'vitest'
import { accountInUseMessage, type NewFund } from './reserved'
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

const fund: NewFund = { account_id: 'a1', name: 'Christmas', target_amount_minor: 100000, target_date: null, note: null, wishlist_item_id: null, event_id: null }

describe('reads', () => {
  it('lists the funds, entries and linked expenses of one wallet', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    const svc = createReservedFundService(client)
    await svc.baseline('w')
    expect(calls).toContainEqual(['from', 'reserved_funds'])
    expect(calls).toContainEqual(['from', 'reserved_fund_entries'])
    expect(calls).toContainEqual(['from', 'transactions'])
    expect(calls.filter((c) => c[0] === 'eq' && c[1] === 'wallet_id').length).toBe(3)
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
