import { describe, expect, it, vi } from 'vitest'
import { createSplitService, SplitError } from './splitService'

vi.spyOn(console, 'error').mockImplementation(() => {})
type Call = [string, ...unknown[]]

/** A chainable stand-in for the supabase-js query builder: records every call and resolves with `result`. */
function fakeClient(result: (table: string, calls: Call[]) => { data: unknown; error: unknown }, rpcResult: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const calls: Call[] = []
  const makeBuilder = (table: string) => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'range', 'returns', 'delete']) b[m] = (...a: unknown[]) => (calls.push([m, ...a]), b)
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(result(table, calls)).then(res)
    return b
  }
  const rpc = vi.fn().mockResolvedValue(rpcResult)
  return { client: { from: (t: string) => (calls.push(['from', t]), makeBuilder(t)), rpc } as never, calls, rpc }
}

describe('reads', () => {
  it('maps the split expenses: payer from the expense, shares with basis points for Percentage only', async () => {
    const { client, calls } = fakeClient((t) => ({
      data: t === 'transaction_splits'
        ? [
            { transaction_id: 't1', method: 'equal', transactions: { paid_by_user_id: 'a' }, shares: [{ user_id: 'a', amount_minor: 5, percentage_bp: null }, { user_id: null, amount_minor: 5, percentage_bp: null }] },
            { transaction_id: 't2', method: 'percentage', transactions: [{ paid_by_user_id: null }], shares: [{ user_id: 'b', amount_minor: 10, percentage_bp: 10000 }] },
          ]
        : [],
      error: null,
    }))
    const rows = await createSplitService(client).expenses('w1')
    expect(rows).toEqual([
      { id: 't1', method: 'equal', payer: 'a', shares: [{ user_id: 'a', amount_minor: 5 }, { user_id: null, amount_minor: 5 }] },
      { id: 't2', method: 'percentage', payer: null, shares: [{ user_id: 'b', amount_minor: 10, percentage_bp: 10000 }] },
    ])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w1'])
  })
  it('keeps the expense date (for the split notifications) when the server returns it, and omits the key otherwise', async () => {
    const { client } = fakeClient((t) => ({
      data: t === 'transaction_splits' ? [{ transaction_id: 't1', method: 'equal', transactions: { paid_by_user_id: 'a', date: '2026-11-03' }, shares: [{ user_id: 'a', amount_minor: 5, percentage_bp: null }] }, { transaction_id: 't2', method: 'equal', transactions: { paid_by_user_id: 'a' }, shares: [] }] : [],
      error: null,
    }))
    const rows = await createSplitService(client).expenses('w1')
    expect(rows[0]).toMatchObject({ id: 't1', date: '2026-11-03' })
    expect(Object.keys(rows[1] ?? {})).not.toContain('date')
  })
  it('lists settlements newest first, and the baseline needs both reads', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    expect(await createSplitService(client).baseline('w1')).toEqual({ expenses: [], settlements: [] })
    expect(calls).toContainEqual(['order', 'date', { ascending: false }])
    expect(calls).toContainEqual(['from', 'transaction_splits'])
    expect(calls).toContainEqual(['from', 'split_settlements'])
  })
  it('pages past the 1000-row cap so a share is never cut off', async () => {
    let page = 0
    const { client } = fakeClient(() => ({ data: Array.from({ length: page++ === 0 ? 1000 : 3 }, (_, i) => ({ transaction_id: `t${page}-${i}`, method: 'equal', transactions: null, shares: [] })), error: null }))
    expect(await createSplitService(client).expenses('w1')).toHaveLength(1003)
  })
  it('all-or-nothing: one failed read fails the baseline with a safe message', async () => {
    const { client } = fakeClient((t) => ({ data: t === 'split_settlements' ? null : [], error: t === 'split_settlements' ? { message: 'secret' } : null }))
    const p = createSplitService(client).baseline('w1')
    await expect(p).rejects.toBeInstanceOf(SplitError)
    await expect(p).rejects.toThrow('Could not load balances. Please try again.')
  })
})

describe('writes', () => {
  const v = { payer: 'b', receiver: 'a', amount_minor: 5000, date: '2026-11-03', note: null }
  it('records through the RPC only, with the parties, amount, date and note', async () => {
    const { client, rpc } = fakeClient(() => ({ data: [], error: null }))
    await createSplitService(client).record('w1', v)
    expect(rpc).toHaveBeenCalledWith('record_settlement', { p_wallet_id: 'w1', p_payer: 'b', p_receiver: 'a', p_amount_minor: 5000, p_date: '2026-11-03', p_note: null })
  })
  it('names why a settlement was refused', async () => {
    const refuse = (code: string) => createSplitService(fakeClient(() => ({ data: [], error: null }), { error: { code, message: 'x' } }).client).record('w1', v)
    await expect(refuse('42501')).rejects.toThrow(/only record a settlement you pay or receive/)
    await expect(refuse('22023')).rejects.toThrow(/two different people/)
    await expect(refuse('XX000')).rejects.toThrow('Could not record the settlement. Please try again.')
  })
  it('deletes one settlement; no row deleted (not the recorder or owner, or gone) is never reported as success', async () => {
    const ok = fakeClient(() => ({ data: [{ id: 's1' }], error: null }))
    await createSplitService(ok.client).remove('s1')
    expect(ok.calls).toContainEqual(['eq', 'id', 's1'])
    await expect(createSplitService(fakeClient(() => ({ data: [], error: null })).client).remove('s1')).rejects.toThrow(/Only the person who recorded this settlement, or the wallet owner/)
    await expect(createSplitService(fakeClient(() => ({ data: null, error: { code: 'x' } })).client).remove('s1')).rejects.toBeInstanceOf(SplitError)
  })
})
describe('pairwise detail columns', () => {
  it('selects and keeps the note and category of each split expense, omitting them when empty', async () => {
    const { client, calls } = fakeClient((t) => ({
      data: t === 'transaction_splits'
        ? [
            { transaction_id: 't1', method: 'equal', transactions: { paid_by_user_id: 'a', date: '2026-11-03', note: 'Dinner', category_id: 'c1' }, shares: [] },
            { transaction_id: 't2', method: 'equal', transactions: [{ paid_by_user_id: 'a', note: null, category_id: null }], shares: [] },
          ]
        : [],
      error: null,
    }))
    const rows = await createSplitService(client).expenses('w1')
    expect(calls).toContainEqual(['select', expect.stringContaining('transactions(paid_by_user_id, date, note, category_id, type)')])
    expect(rows[0]).toMatchObject({ note: 'Dinner', category_id: 'c1' })
    expect(Object.keys(rows[1] ?? {})).not.toContain('note')
    expect(Object.keys(rows[1] ?? {})).not.toContain('category_id')
  })
  it('keeps the type of each split transaction (the direction of the debt, spec 9.6) and never invents one', async () => {
    const { client } = fakeClient((t) => ({
      data: t === 'transaction_splits'
        ? [
            { transaction_id: 't1', method: 'equal', transactions: { paid_by_user_id: 'a', type: 'income' }, shares: [] },
            { transaction_id: 't2', method: 'equal', transactions: [{ paid_by_user_id: 'a', type: 'expense' }], shares: [] },
            { transaction_id: 't3', method: 'equal', transactions: { paid_by_user_id: 'a' }, shares: [] },
          ]
        : [],
      error: null,
    }))
    const rows = await createSplitService(client).expenses('w1')
    expect(rows.map((r) => r.type)).toEqual(['income', 'expense', undefined])
  })
})
