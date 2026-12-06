// Hosted verification for spec 12.4 (Income plans, migration 20261114000000_income_plans). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/income_plans
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs; the app's own service). Made-up amounts only.
// Throwaway users (@example.com) delete themselves in afterAll through delete_my_account; leftovers are swept by cleanup.mjs.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIncomePlanService, IncomePlanError } from '../../src/features/incomePlans/incomePlanService'
import { ALREADY_PLANNED, OVER_INCOME, type PlanLine } from '../../src/features/incomePlans/incomePlans'
import { assertDevProject } from './guard.mjs'

assertDevProject() // refuses unless .env.local, the linked project and the approved dev list agree

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const URL = env.VITE_SUPABASE_URL!
const KEY = env.VITE_SUPABASE_ANON_KEY!
const tag = `mwplans${Date.now()}`
const PW = `Tx!${Math.random().toString(36).slice(2)}Aa1`
const anon = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
type U = { c: SupabaseClient; id: string }
async function user(n: string): Promise<U> {
  const c = anon()
  const { data, error } = await c.auth.signUp({ email: `moneywhere.test+${tag}${n}@example.com`, password: PW })
  if (error || !data.session) throw new Error(`signup ${n}: ${error?.message ?? 'no session (email confirm on?)'}`)
  return { c, id: data.user!.id }
}
const wallet = async (u: U, name: string) => {
  const { data, error } = await u.c.rpc('create_wallet', { p_name: name })
  if (error) throw error
  return (data as { id: string }).id
}
async function join(owner: U, w: string, u: U) {
  const { data, error } = await owner.c.rpc('create_wallet_invitation', { p_wallet_id: w })
  if (error) throw error
  const r = await u.c.rpc('accept_wallet_invitation', { p_token: (data as { token: string }).token })
  if (r.error) throw r.error
}
async function account(u: U, w: string, name: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
async function income(u: U, account_id: string, category_id: string, amount_minor: number) {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, account_id, category_id, type: 'income', amount_minor, date: '2026-12-01', note: tag })
  if (r.error) throw r.error
  return id
}
const other = (label: string, pct_bp: number | null, fixed_minor: number | null = null): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: label, pct_bp, fixed_minor })
const message = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof IncomePlanError ? e.message : e instanceof Error ? e.message : String(e)))

let A: U, B: U, D: U
let WA: string, WD: string, cash: string, salary: string, food: string

beforeAll(async () => {
  ;[A, B, D] = [await user('a'), await user('b'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  cash = await account(A, WA, 'Cash')
  const cats = await A.c.from('categories').select('id, kind, parent_id').eq('wallet_id', WA)
  const rows = cats.data as { id: string; kind: string; parent_id: string | null }[]
  salary = rows.find((c) => c.kind === 'income')!.id
  food = rows.find((c) => c.kind === 'expense' && c.parent_id === null)!.id
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
  // Throwaway users: no wallets left, so each account deletion confirms an empty list.
  for (const u of [A, B, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('income plans on the hosted DEV project', () => {
  it('a member creates a plan, the owner edits it, and everyone in the wallet reads it; an outsider reads nothing', async () => {
    const id = await createIncomePlanService(B.c).savePlan(WA, null, 'Normal Salary', [other('Needs', 5000), other('Savings', 2000)])
    await createIncomePlanService(A.c).savePlan(WA, id, 'Renamed', [other('Needs', 5000), other('Savings', 2500)])
    const seenByB = await createIncomePlanService(B.c).plans(WA)
    expect(seenByB.find((p) => p.id === id)).toMatchObject({ name: 'Renamed', created_by: B.id, lines: [{ other_label: 'Needs', pct_bp: 5000 }, { other_label: 'Savings', pct_bp: 2500 }] })
    expect((await D.c.from('income_plans').select('id').eq('id', id)).data).toEqual([])
    expect(await message(createIncomePlanService(D.c).savePlan(WA, null, 'Hack', [other('x', 100)]))).not.toBeNull()
    expect((await A.c.from('income_plans').insert({ wallet_id: WA, name: 'direct' })).error).not.toBeNull() // no direct write grant
  })
  it('refuses percentages over 100%, duplicates and a foreign category', async () => {
    const svc = createIncomePlanService(A.c)
    expect(await message(svc.savePlan(WA, null, 'Over', [other('a', 6000), other('b', 4001)]))).toMatch(/100%/)
    expect(await message(svc.savePlan(WA, null, 'Dup', [other('Savings', 100), other(' savings', 100)]))).toMatch(/once/)
    const foreign = ((await D.c.from('categories').select('id').eq('wallet_id', WD).eq('kind', 'expense').is('parent_id', null).limit(1)).data as { id: string }[])[0]!.id
    expect(await message(svc.savePlan(WA, null, 'Foreign', [{ dest_kind: 'category', category_id: foreign, fund_id: null, other_label: null, pct_bp: 100, fixed_minor: null }]))).toMatch(/top-level expense category/)
  })
  it('applies a plan to an income: one allocation, over-income refused, exactly equal allowed, edit by creator or owner only', async () => {
    const t = await income(A, cash, salary, 100_000)
    const svc = createIncomePlanService(B.c)
    expect(await message(svc.apply(t, null, [other('a', null, 100_001)]))).toBe(OVER_INCOME)
    const id = await svc.apply(t, null, [other('a', 5000), other('b', null, 50_000)]) // exactly the income
    expect(await message(createIncomePlanService(A.c).apply(t, null, [other('c', 100)]))).toBe(ALREADY_PLANNED)
    expect(await message(createIncomePlanService(A.c).updateAllocation(id, [other('owner edit', 1000)]))).toBeNull() // the owner
    expect(await message(createIncomePlanService(D.c).updateAllocation(id, [other('x', 1000)]))).not.toBeNull() // an outsider
    const seen = await createIncomePlanService(A.c).allocations(WA)
    expect(seen.find((a) => a.id === id)).toMatchObject({ transaction_id: t, created_by: B.id, income: { amount_minor: 100_000 } })
  })
  it('deleting the income removes its allocation; deleting a plan keeps allocations', async () => {
    const svc = createIncomePlanService(A.c)
    const t = await income(A, cash, salary, 20_000)
    const plan = await svc.savePlan(WA, null, 'Doomed', [other('a', 1000)])
    const alloc = await svc.apply(t, plan, [other('a', 1000)])
    await svc.removePlan(plan)
    expect((await svc.allocations(WA)).find((a) => a.id === alloc)).toMatchObject({ plan_id: null, plan_name: 'Doomed' })
    expect((await A.c.from('transactions').delete().eq('id', t)).error).not.toBeNull() // direct delete is revoked: it goes through the mutation RPC
    const v = ((await A.c.from('transactions').select('version').eq('id', t).single()).data as { version: number }).version
    expect((await A.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'DELETE', p_transaction_id: t, p_expected_version: v })).error).toBeNull()
    expect((await svc.allocations(WA)).find((a) => a.id === alloc)).toBeUndefined()
  })
  it('changing an income into an expense deletes its allocation; plans change no balance', async () => {
    const svc = createIncomePlanService(A.c)
    const t = await income(A, cash, salary, 30_000)
    await svc.apply(t, null, [other('a', 1000)])
    const before = ((await A.c.from('transactions').select('id').eq('wallet_id', WA)).data ?? []).length
    const v = ((await A.c.from('transactions').select('version').eq('id', t).single()).data as { version: number }).version
    const r = await A.c.rpc('apply_transaction_mutation', {
      p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: t, p_expected_version: v,
      p_payload: { account_id: cash, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 30_000, date: '2026-12-01', note: tag },
    })
    expect(r.error).toBeNull()
    expect((await svc.allocations(WA)).find((a) => a.transaction_id === t)).toBeUndefined()
    expect(((await A.c.from('transactions').select('id').eq('wallet_id', WA)).data ?? []).length).toBe(before) // no transaction written by a plan
  })
})
