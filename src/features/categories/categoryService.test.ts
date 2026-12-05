import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import type { Category } from './category'
import { createCategoryService, CategoryError } from './categoryService'

type Result = { data?: unknown; error?: { code?: string; message?: string; details?: string } | null }
/** A chainable PostgREST stand-in: awaiting it yields the scripted result of that table. */
function fakeClient(script: Record<string, Result | ((op: string) => Result)>) {
  const log: { table: string; op: string; args: unknown[] }[] = []
  const from = (table: string) => {
    let op = 'select'
    const run = () => {
      const r = script[table]
      const res = typeof r === 'function' ? r(op) : (r ?? { data: [], error: null })
      return Promise.resolve({ data: res.data ?? null, error: res.error ?? null })
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'or', 'order']) b[m] = (...args: unknown[]) => (log.push({ table, op: m, args }), b)
    for (const m of ['insert', 'update', 'delete']) b[m] = (...args: unknown[]) => ((op = m), log.push({ table, op: m, args }), b)
    b.returns = run
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad)
    return b
  }
  return { client: { from } as unknown as SupabaseClient, log }
}
const cat: Category = { id: 'c1', walletId: 'w', parentId: null, name: 'Food', kind: 'expense' }
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

describe('setArchived', () => {
  it('writes archived_at only, and null to unarchive', async () => {
    const { client, log } = fakeClient({ categories: { data: [{ id: 'c1' }] } })
    await createCategoryService(client).setArchived(cat, true)
    await createCategoryService(client).setArchived(cat, false)
    const updates = log.filter((l) => l.op === 'update').map((l) => l.args[0] as Record<string, unknown>)
    expect(Object.keys(updates[0]!)).toEqual(['archived_at'])
    expect(typeof updates[0]!.archived_at).toBe('string')
    expect(updates[1]).toEqual({ archived_at: null })
  })
  it('names the budget month when the server refuses (MW004)', async () => {
    quiet()
    const { client } = fakeClient({ categories: { error: { code: 'MW004', details: 'budget:2026-12-01' } } })
    await expect(createCategoryService(client).setArchived(cat, true)).rejects.toThrow(/December 2026/)
  })
  it('names the rule when the server refuses (MW004)', async () => {
    quiet()
    const { client } = fakeClient({ categories: { error: { code: 'MW004', details: 'rule:r9' } }, recurring_rules: { data: [{ note: 'Gym', type: 'expense', amount_minor: 1, frequency: 'monthly', interval_count: 1 }] } })
    await expect(createCategoryService(client).setArchived(cat, true)).rejects.toThrow(/"Gym"/)
  })
  it('falls back to a safe message when the detail is missing or the rule cannot be read', async () => {
    quiet()
    const a = fakeClient({ categories: { error: { code: 'MW004' } } })
    await expect(createCategoryService(a.client).setArchived(cat, true)).rejects.toThrow(/budget for this month or later, or by a recurring rule/)
    const b = fakeClient({ categories: { error: { code: 'MW004', details: 'rule:r9' } }, recurring_rules: { data: [] } })
    await expect(createCategoryService(b.client).setArchived(cat, true)).rejects.toBeInstanceOf(CategoryError)
  })
  it('reports a permission problem when no row was updated', async () => {
    quiet()
    await expect(createCategoryService(fakeClient({ categories: { data: [] } }).client).setArchived(cat, true)).rejects.toThrow(/Only the wallet owner/)
  })
})

describe('setColor', () => {
  it('writes the colour name, or null to clear it', async () => {
    const { client, log } = fakeClient({ categories: { data: [{ id: 'c1' }] } })
    await createCategoryService(client).setColor(cat, 'teal')
    await createCategoryService(client).setColor(cat, null)
    expect(log.filter((l) => l.op === 'update').map((l) => l.args[0])).toEqual([{ color: 'teal' }, { color: null }])
  })
  it('reports a permission problem when no row was updated', async () => {
    quiet()
    await expect(createCategoryService(fakeClient({ categories: { data: [] } }).client).setColor(cat, 'teal')).rejects.toThrow(/Only the wallet owner/)
  })
})

describe('create and rename duplicates', () => {
  const rows = [{ id: 'a', wallet_id: 'w', parent_id: null, name: 'Gym', kind: 'expense', archived_at: '2026-11-01T00:00:00Z', color: null }, { id: 'b', wallet_id: 'w', parent_id: null, name: 'Pets', kind: 'expense', archived_at: null, color: null }]
  const dup = (op: string) => (op === 'insert' || op === 'update' ? { error: { code: '23505' } } : { data: rows })
  it('an archived category with the name gets the unarchive hint; an active one the plain message', async () => {
    quiet()
    const svc = createCategoryService(fakeClient({ categories: dup }).client)
    await expect(svc.create('w', 'gym', null)).rejects.toThrow('An archived category has that name. Unarchive it instead.')
    await expect(svc.create('w', 'Pets', null)).rejects.toThrow('A category with that name already exists in this wallet.')
    await expect(svc.rename({ ...cat, id: 'z' }, 'Gym')).rejects.toThrow('An archived category has that name. Unarchive it instead.')
  })
  it('sends the colour only for a top-level category', async () => {
    const { client, log } = fakeClient({ categories: { data: [] } })
    const svc = createCategoryService(client)
    await svc.create('w', 'A', null, 'expense', 'blue')
    await svc.create('w', 'B', 'p', 'expense', 'blue')
    await svc.create('w', 'C', null)
    const ins = log.filter((l) => l.op === 'insert').map((l) => l.args[0] as Record<string, unknown>)
    expect(ins[0]!.color).toBe('blue')
    expect('color' in ins[1]!).toBe(false)
    expect('color' in ins[2]!).toBe(false)
  })
})
