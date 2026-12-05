import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createAccountService } from '../accounts/accountService'
import { createCategoryService } from '../categories/categoryService'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { ALREADY_RECORDED, type NewRule } from './recurring'
import { createRecurringService, RecurringError } from './recurringService'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }
/** A chainable PostgREST stand-in: every builder method returns itself; awaiting it (or .returns()) yields the scripted result of that table. */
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
    for (const m of ['select', 'eq', 'or', 'order', 'not', 'range']) b[m] = (...args: unknown[]) => (log.push({ table, op: m, args }), b)
    for (const m of ['insert', 'update', 'delete']) b[m] = (...args: unknown[]) => ((op = m), log.push({ table, op: m, args }), b)
    b.returns = run
    b.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad)
    return b
  }
  return { client: { from } as unknown as SupabaseClient, log }
}

const NEW_RULE: NewRule = { type: 'expense', amount_minor: 150000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: null, note: 'Rent', frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null }
const row = (i: number) => ({ rule_id: 'r1', occurrence_date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}` })

describe('skip and unskip', () => {
  it('a skip inserts only the rule and date (the database sets wallet and creator)', async () => {
    const { client, log } = fakeClient({ recurring_skips: { error: null } })
    await createRecurringService(client).skip('r1', '2026-10-01')
    expect(log.find((l) => l.op === 'insert')!.args[0]).toEqual({ rule_id: 'r1', occurrence_date: '2026-10-01' })
  })
  it('already skipped counts as done', async () => {
    await expect(createRecurringService(fakeClient({ recurring_skips: { error: { code: '23505' } } }).client).skip('r1', '2026-10-01')).resolves.toBeUndefined()
  })
  it('refused because a transaction is linked: says it was already recorded', async () => {
    const svc = createRecurringService(fakeClient({ recurring_skips: { error: { code: 'MW003' } } }).client)
    await expect(svc.skip('r1', '2026-10-01')).rejects.toThrow(ALREADY_RECORDED)
  })
  it('refused in an archived wallet: says so', async () => {
    const svc = createRecurringService(fakeClient({ recurring_skips: { error: { code: 'MW002' } } }).client)
    await expect(svc.skip('r1', '2026-10-01')).rejects.toThrow(ARCHIVED_MESSAGE)
    await expect(svc.unskip('r1', '2026-10-01')).rejects.toThrow(ARCHIVED_MESSAGE)
  })
  it('any other failure is a plain message and never raw database text', async () => {
    const svc = createRecurringService(fakeClient({ recurring_skips: { error: { code: 'XX000', message: 'secret internals' } } }).client)
    const e = await svc.skip('r1', '2026-10-01').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(RecurringError)
    expect((e as Error).message).not.toContain('secret')
  })
})

describe('rules', () => {
  it('create sends a client UUID and only the rule fields (no wallet, creator or pause time)', async () => {
    const { client, log } = fakeClient({ recurring_rules: { error: null } })
    await createRecurringService(client).create(NEW_RULE)
    const sent = log.find((l) => l.op === 'insert')!.args[0] as Record<string, unknown>
    expect(sent).toMatchObject({ ...NEW_RULE })
    expect(typeof sent.id).toBe('string')
    for (const k of ['wallet_id', 'created_by', 'paused_at']) expect(sent).not.toHaveProperty(k)
  })
  it('an update that changes no row is reported as a permission problem (RLS hides rules you cannot manage)', async () => {
    const svc = createRecurringService(fakeClient({ recurring_rules: { data: [], error: null } }).client)
    await expect(svc.update('r1', NEW_RULE)).rejects.toThrow(/created this rule, or the wallet owner/)
    await expect(svc.setPaused('r1', true)).rejects.toThrow(/created this rule, or the wallet owner/)
    await expect(svc.remove('r1')).rejects.toThrow(/created this rule, or the wallet owner/)
  })
  it('refusals from the server are explained in plain words', async () => {
    const kind = createRecurringService(fakeClient({ recurring_rules: { error: { code: 'MW001' } } }).client)
    await expect(kind.create(NEW_RULE)).rejects.toThrow(/category cannot be used/)
    const payer = createRecurringService(fakeClient({ recurring_rules: { error: { code: '42501' } } }).client)
    await expect(payer.create(NEW_RULE)).rejects.toThrow(/current member/)
  })
  it('pausing stamps a time and resuming clears it', async () => {
    const { client, log } = fakeClient({ recurring_rules: { data: [{ id: 'r1' }], error: null } })
    const svc = createRecurringService(client)
    await svc.setPaused('r1', true)
    await svc.setPaused('r1', false)
    const updates = log.filter((l) => l.op === 'update').map((l) => (l.args[0] as { paused_at: string | null }).paused_at)
    expect(typeof updates[0]).toBe('string')
    expect(updates[1]).toBeNull()
  })
})

describe('loading', () => {
  it('pages past the 1000-row cap so no handled occurrence is lost', async () => {
    const all = Array.from({ length: 2300 }, (_, i) => ({ recurring_rule_id: 'r1', occurrence_date: row(i).occurrence_date }))
    const ranges: number[][] = []
    const from = () => {
      let slice: [number, number] = [0, 0]
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'not']) b[m] = () => b
      b.range = (a: number, z: number) => ((slice = [a, z]), ranges.push(slice), b)
      b.returns = () => Promise.resolve({ data: all.slice(slice[0], slice[1] + 1), error: null })
      return b
    }
    const links = await createRecurringService({ from } as unknown as SupabaseClient).listLinks('w1')
    expect(links).toHaveLength(2300)
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
  })
  it('a failed read is an error, never a partial list', async () => {
    const svc = createRecurringService(fakeClient({ recurring_skips: { data: null, error: { code: 'x' } } }).client)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(svc.listSkips('w1')).rejects.toThrow(RecurringError)
  })
})

describe('deleting an account or category that a rule uses (spec 9.3)', () => {
  const fk = { code: '23503', message: 'violates foreign key' }
  const rules = { data: [{ note: 'Rent', type: 'expense', amount_minor: 150000, frequency: 'monthly', interval_count: 1 }], error: null }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  it('the account error names the rule', async () => {
    const { client } = fakeClient({ accounts: { data: null, error: fk }, recurring_rules: rules })
    await expect(createAccountService(client).remove({ id: 'a1' } as never)).rejects.toThrow('This account is used by the recurring rule "Rent". Change or delete it first.')
  })
  it('the category error names the rule', async () => {
    const { client } = fakeClient({ categories: { data: null, error: fk }, recurring_rules: rules })
    await expect(createCategoryService(client).remove({ id: 'c1' } as never)).rejects.toThrow('This category is used by the recurring rule "Rent". Change or delete it first.')
  })
  it('without a rule (history or a budget) the earlier messages stay', async () => {
    const none = { data: [], error: null }
    await expect(createCategoryService(fakeClient({ categories: { data: null, error: fk }, recurring_rules: none }).client).remove({ id: 'c1' } as never)).rejects.toThrow(/transaction history, a budget, an event limit or a recurring rule/)
    await expect(createAccountService(fakeClient({ accounts: { data: null, error: fk }, recurring_rules: none }).client).remove({ id: 'a1' } as never)).rejects.toThrow('Could not delete the account. Please try again.')
  })
})
