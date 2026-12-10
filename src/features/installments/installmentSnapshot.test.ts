// The plans snapshot is saved with the recurring snapshot (spec 14, 9.5): older snapshots still load and are revalidated.
import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it } from 'vitest'
import { freshStores } from '../offline/testing'
import { planSnapshot, recurringKey } from '../recurring/recurring'
import { loadRecurringData, type RecurringData } from '../recurring/recurringData'
import type { InstallmentPlan } from './installments'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const plan: InstallmentPlan = {
  id: 'p1', wallet_id: 'w1', account_id: 'visa', pay_from_account_id: null, principal_minor: 1000000, fee_minor: 0, payment_count: 3, first_payment_date: '2026-11-15', note: 'Laptop',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me',
}
const links = [{ installment_plan_id: 'p1', installment_number: 1 }]

/** A Supabase stand-in that serves each table's rows and lets a test make the plans table fail. */
function client(o: { failPlans?: boolean } = {}) {
  const from = (table: string) => {
    const rows: Record<string, unknown[]> = { recurring_rules: [], recurring_skips: [], transactions: links.map((l) => ({ ...l })), installment_plans: [plan] }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'not', 'range']) b[m] = () => b
    b.returns = () => Promise.resolve(table === 'installment_plans' && o.failPlans ? { data: null, error: { code: 'x' } } : { data: rows[table] ?? [], error: null })
    return b
  }
  const rpc = () => Promise.resolve({ data: [], error: null })
  return { from, rpc } as never
}

describe('planSnapshot', () => {
  it('is null for a snapshot saved before installments (unknown, never "no plans")', () => {
    expect(planSnapshot({})).toBeNull()
    expect(planSnapshot({ plans: [plan] })).toBeNull()
    expect(planSnapshot({ planLinks: [] })).toBeNull()
  })
  it('returns both lists when both are present, also when empty', () => {
    expect(planSnapshot({ plans: [], planLinks: [] })).toEqual({ plans: [], planLinks: [] })
    expect(planSnapshot({ plans: [plan], planLinks: links })).toEqual({ plans: [plan], planLinks: links })
  })
})

describe('loading with a saved snapshot', () => {
  it('an older snapshot without plans is shown at once (stale) and replaced by the loaded one with plans', async () => {
    const { cache } = await freshStores()
    const key = recurringKey('u1', 'w1')
    const old = { rules: [], skips: [], links: [], accounts: [], categories: [] } satisfies RecurringData
    await cache.put(key, old)
    const settled: unknown[] = []
    const first = await loadRecurringData(cache, client() as never, 'u1', 'w1', (r) => settled.push(r))
    expect(first).toMatchObject({ stale: true, revalidating: true })
    expect(planSnapshot(first.data)).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toHaveLength(1)
    const fresh = (settled[0] as { data: RecurringData; stale: boolean }).data
    expect((settled[0] as { stale: boolean }).stale).toBe(false)
    expect(planSnapshot(fresh)).toEqual({ plans: [{ ...plan, extras: [] }], planLinks: links }) // each plan carries its extra payments (none here)
    expect(planSnapshot((await cache.get<RecurringData>(key))!)).toEqual({ plans: [{ ...plan, extras: [] }], planLinks: links }) // saved with the recurring snapshot
  })
  it('a failed plans read fails the whole load (never a half snapshot) and keeps the saved one', async () => {
    const { cache } = await freshStores()
    const key = recurringKey('u1', 'w1')
    const saved = { rules: [], skips: [], links: [], accounts: [], categories: [], plans: [plan], planLinks: links } satisfies RecurringData
    await cache.put(key, saved)
    const r = await loadRecurringData(cache, client({ failPlans: true }) as never, 'u1', 'w1')
    expect(r).toMatchObject({ stale: true })
    expect(r.data).toEqual(saved)
    await expect(loadRecurringData(null, client({ failPlans: true }) as never, 'u1', 'w1')).rejects.toThrow()
  })
})
