import { IDBKeyRange } from 'fake-indexeddb'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createDashboardService } from '../dashboard/dashboardService'
import { incomePlansKey, incomePlansMonthKey, type IncomePlansBaseline } from './incomePlans'
import { freshStores } from '../offline/testing'

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})

const baseline: IncomePlansBaseline = { plans: [], allocations: [] }
const M = '2026-11-01'
const deps = () => ({
  accounts: { list: async () => [] },
  categories: { list: async () => [] },
  budgets: { listAll: async () => [], spendingRange: async () => [], spending: async () => [], income: async () => [] },
  transactions: { existingIds: async () => [] },
})

describe('income plans in the Dashboard snapshot (spec 12.4, 14)', () => {
  it('saves the wallet plans and allocations with the dashboard load', async () => {
    const d = await createDashboardService({ ...deps(), incomePlans: { baseline: async () => baseline } } as never).load('w', M)
    expect(d.incomePlans).toEqual(baseline)
  })
  it('a failed plans read hides only the Plans view, never the rest of the Dashboard; it is never saved as "no plans"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = await createDashboardService({ ...deps(), incomePlans: { baseline: async () => { throw new Error('relation does not exist') } } } as never).load('w', M)
    expect(d).not.toHaveProperty('incomePlans')
  })
  it('a dashboard without the plans (no service) has no plans key', async () => {
    expect(await createDashboardService(deps() as never).load('w', M)).not.toHaveProperty('incomePlans')
  })
})

describe('sign-out', () => {
  it('removes the plan snapshots of that user only', async () => {
    const { cache } = await freshStores()
    await cache.put(incomePlansKey('A', 'w1'), baseline)
    await cache.put(incomePlansMonthKey('A', 'w1', M), { month: M })
    await cache.put(incomePlansKey('B', 'w1'), baseline)
    await cache.clearUser('A')
    expect(await cache.get(incomePlansKey('A', 'w1'))).toBeNull()
    expect(await cache.get(incomePlansMonthKey('A', 'w1', M))).toBeNull()
    expect(await cache.get(incomePlansKey('B', 'w1'))).not.toBeNull()
  })
})
