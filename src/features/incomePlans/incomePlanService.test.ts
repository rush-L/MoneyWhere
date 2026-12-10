import { describe, expect, it, vi } from 'vitest'
import { createIncomePlanService, DENIED, IncomePlanError, writeMessage } from './incomePlanService'
import { ALREADY_PLANNED, OVER_INCOME, type PlanLine } from './incomePlans'

type Call = [string, ...unknown[]]
function fakeClient(result: (calls: Call[], table?: string) => { data: unknown; error: unknown }) {
  const calls: Call[] = []
  const makeBuilder = (table: string) => {
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'range', 'returns', 'delete']) {
      builder[m] = (...a: unknown[]) => {
        calls.push([m, ...a])
        return builder
      }
    }
    builder.then = (res: (v: unknown) => unknown) => Promise.resolve(result(calls, table)).then(res)
    return builder
  }
  const client = {
    from: (t: string) => { calls.push(['from', t]); return makeBuilder(t) },
    rpc: (fn: string, args: unknown) => { calls.push(['rpc', fn, args]); return Promise.resolve(result(calls, fn)) },
  }
  return { client: client as never, calls }
}
const line = (o: Partial<PlanLine> = {}): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 2000, fixed_minor: null, ...o })

describe('reads', () => {
  it('reads plans with ordered lines, scoped to the wallet', async () => {
    const { client, calls } = fakeClient(() => ({
      data: [{ id: 'p', wallet_id: 'w', name: 'N', created_by: 'u', created_at: 't', income_plan_lines: [{ ...line({ other_label: 'B' }), position: 1 }, { ...line({ other_label: 'A' }), position: 0 }] }],
      error: null,
    }))
    const plans = await createIncomePlanService(client).plans('w')
    expect(plans[0]!.lines.map((l) => l.other_label)).toEqual(['A', 'B'])
    expect(plans[0]).not.toHaveProperty('income_plan_lines')
    expect(calls).toContainEqual(['from', 'income_plans'])
    expect(calls).toContainEqual(['eq', 'wallet_id', 'w'])
  })
  it('reads allocations with the income, accepting an object or a one-element array, and skips one whose income is not readable', async () => {
    const inc = { id: 't', amount_minor: 1000, date: '2026-11-01', paid_by_user_id: null }
    const { client } = fakeClient(() => ({
      data: [
        { id: 'a1', wallet_id: 'w', transaction_id: 't', plan_id: null, plan_name: null, created_by: null, created_at: 't', income_allocation_lines: [], income: inc },
        { id: 'a2', wallet_id: 'w', transaction_id: 't2', plan_id: null, plan_name: null, created_by: null, created_at: 't', income_allocation_lines: null, income: [inc] },
        { id: 'a3', wallet_id: 'w', transaction_id: 't3', plan_id: null, plan_name: null, created_by: null, created_at: 't', income_allocation_lines: [], income: null },
      ],
      error: null,
    }))
    const a = await createIncomePlanService(client).allocations('w')
    expect(a.map((x) => x.id)).toEqual(['a1', 'a2'])
    expect(a[0]!.income).toEqual(inc)
  })
  it('pages past the 1000-row cap', async () => {
    let page = 0
    const { client } = fakeClient(() => ({ data: Array.from({ length: page++ === 0 ? 1000 : 2 }, (_, i) => ({ id: `r${page}-${i}`, income_plan_lines: [] })), error: null }))
    expect(await createIncomePlanService(client).plans('w')).toHaveLength(1002)
  })
  it('a failed read throws a safe message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: null, error: { message: 'secret internals' } }))
    const e = await createIncomePlanService(client).baseline('w').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(IncomePlanError)
    expect((e as Error).message).not.toContain('secret')
  })
})

describe('writes', () => {
  it('savePlan sends only the destination and amount fields, never a creator or a wallet for an edit, and returns the id', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'new-id', error: null }))
    const id = await createIncomePlanService(client).savePlan('w', null, 'Salary', [{ ...line(), extra: 'x' } as PlanLine])
    expect(id).toBe('new-id')
    expect(calls).toContainEqual(['rpc', 'save_income_plan', { p_wallet_id: 'w', p_plan_id: null, p_name: 'Salary', p_lines: [line()] }])
  })
  it('apply and update call the RPCs', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'a1', error: null }))
    const svc = createIncomePlanService(client)
    expect(await svc.apply('t', 'p', [line()])).toBe('a1')
    await svc.updateAllocation('a1', [line()])
    expect(calls).toContainEqual(['rpc', 'apply_income_allocation', { p_transaction_id: 't', p_plan_id: 'p', p_lines: [line()] }])
    expect(calls).toContainEqual(['rpc', 'update_income_allocation', { p_allocation_id: 'a1', p_lines: [line()] }])
  })
  it('maps database refusals to sentences', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const refuse = (code: string, message = 'x') => createIncomePlanService(fakeClient(() => ({ data: null, error: { code, message } })).client).apply('t', null, [line()]).catch((e: Error) => e.message)
    expect(await refuse('MW015')).toBe(OVER_INCOME)
    expect(await refuse('MW016')).toBe(ALREADY_PLANNED)
    expect(await refuse('23505')).toBe(ALREADY_PLANNED)
    expect(await refuse('MW017')).toBe('Only an income can have a plan.')
    expect(await refuse('MW014', 'a category can appear once')).toBe('Check the plan: A category can appear once.')
    expect(await refuse('XX000')).toBe('Could not apply the plan. Please try again.')
    expect(writeMessage({ code: '42501' }, 'f')).toContain('cannot change')
  })
  it('deleting reports a missing row as denied (RLS hides rows the caller may not delete)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client } = fakeClient(() => ({ data: [], error: null }))
    const svc = createIncomePlanService(client)
    expect(await svc.removePlan('p').catch((e: Error) => e.message)).toBe(DENIED)
    expect(await svc.removeAllocation('a').catch((e: Error) => e.message)).toBe(DENIED)
    const ok = fakeClient(() => ({ data: [{ id: 'p' }], error: null }))
    await expect(createIncomePlanService(ok.client).removePlan('p')).resolves.toBeUndefined()
  })
})

describe('Reserve now (spec 12.4)', () => {
  it('applyAndReserve sends the ticked funds with the lines in one apply_income_plan call', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'alloc', error: null }))
    const id = await createIncomePlanService(client).applyAndReserve('t1', 'p1', [line({ dest_kind: 'fund', fund_id: 'f1', other_label: null })], ['f1'])
    expect(id).toBe('alloc')
    expect(calls).toEqual([['rpc', 'apply_income_plan', { p_transaction_id: 't1', p_plan_id: 'p1', p_lines: [{ dest_kind: 'fund', category_id: null, fund_id: 'f1', other_label: null, pct_bp: 2000, fixed_minor: null }], p_reserve_fund_ids: ['f1'] }]])
  })
  it('with nothing ticked it is a plain apply (the old call)', async () => {
    const { client, calls } = fakeClient(() => ({ data: 'alloc', error: null }))
    await createIncomePlanService(client).applyAndReserve('t1', null, [line()], [])
    expect(calls[0]![1]).toBe('apply_income_allocation')
  })
  it('a refusal says nothing was reserved, or names the rule', async () => {
    const svc = (error: unknown) => createIncomePlanService(fakeClient(() => ({ data: null, error })).client)
    await expect(svc({ code: 'XX000' }).applyAndReserve('t', null, [line()], ['f1'])).rejects.toThrow('Could not apply the plan. Nothing was reserved. Please try again.')
    await expect(svc({ code: 'MW016' }).applyAndReserve('t', null, [line()], ['f1'])).rejects.toThrow(ALREADY_PLANNED)
    await expect(svc({ code: 'MW014', message: 'a reserve must be more than zero' }).applyAndReserve('t', null, [line()], ['f1'])).rejects.toBeInstanceOf(IncomePlanError)
  })
  it('allocations read the automatic flag', async () => {
    const { client, calls } = fakeClient(() => ({ data: [], error: null }))
    await createIncomePlanService(client).allocations('w')
    expect(String(calls.find((c) => c[0] === 'select')![1])).toContain('auto_applied')
  })
})
