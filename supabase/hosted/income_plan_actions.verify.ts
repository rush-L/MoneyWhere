// Hosted verification for spec 9.3 / 12.4 (Income plan actions, migration 20261128000000_income_plan_actions). NOT part of `npm test`
// (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/income_plan_actions
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs; the app's own service). Made-up amounts only.
// Throwaway users (@example.com, tag mwb29) delete themselves in afterAll through delete_my_account; leftovers are swept by cleanup.mjs.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIncomePlanService, IncomePlanError } from '../../src/features/incomePlans/incomePlanService'
import { ALREADY_PLANNED, type PlanLine } from '../../src/features/incomePlans/incomePlans'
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
const tag = `mwb29${Date.now()}`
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
async function fund(u: U, w: string, account_id: string, name: string) {
  const r = await u.c.from('reserved_funds').insert({ wallet_id: w, account_id, name }).select('id').single()
  if (r.error) throw r.error
  return (r.data as { id: string }).id
}
async function income(u: U, account_id: string, category_id: string, amount_minor: number, link?: { rule: string; date: string }) {
  const id = crypto.randomUUID()
  const row: Record<string, unknown> = { id, account_id, category_id, type: 'income', amount_minor, date: link?.date ?? '2026-12-01', note: tag }
  if (link) Object.assign(row, { recurring_rule_id: link.rule, occurrence_date: link.date })
  const r = await u.c.from('transactions').insert(row)
  if (r.error) throw r.error
  return id
}
async function rule(u: U, account_id: string, income_plan_id: string | null) {
  const id = crypto.randomUUID()
  const r = await u.c.from('recurring_rules').insert({ id, account_id, type: 'income', amount_minor: 100000, frequency: 'monthly', interval_count: 1, start_date: '2026-12-01', note: tag, income_plan_id })
  if (r.error) throw r.error
  return id
}
const fl = (fund_id: string, pct_bp: number): PlanLine => ({ dest_kind: 'fund', category_id: null, fund_id, other_label: null, pct_bp, fixed_minor: null })
const other = (label: string, pct_bp: number | null, fixed_minor: number | null = null): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: label, pct_bp, fixed_minor })
const message = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof IncomePlanError ? e.message : e instanceof Error ? e.message : String(e)))
const entries = (u: U, fundId: string) => u.c.from('reserved_fund_entries').select('kind, amount_minor, entry_date, created_by, allocation_id').eq('fund_id', fundId).then((r) => r.data as { kind: string; amount_minor: number; entry_date: string; created_by: string; allocation_id: string | null }[])

let A: U, B: U, D: U
let WA: string, WD: string, cash: string, salary: string, fundA: string

beforeAll(async () => {
  ;[A, B, D] = [await user('a'), await user('b'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  cash = await account(A, WA, 'Cash')
  const cats = await A.c.from('categories').select('id, kind').eq('wallet_id', WA)
  salary = (cats.data as { id: string; kind: string }[]).find((c) => c.kind === 'income')!.id
  fundA = await fund(A, WA, cash, 'Emergency')
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('income plan actions on the hosted DEV project', () => {
  it('Reserve now: a member applies and reserves in one call; the entry has the server amount, income date, creator and link', async () => {
    const t = await income(A, cash, salary, 123457)
    const id = await createIncomePlanService(B.c).applyAndReserve(t, null, [fl(fundA, 1000)], [fundA])
    const mine = (await entries(A, fundA)).filter((e) => e.allocation_id === id)
    expect(mine).toEqual([{ kind: 'reserve', amount_minor: 12345, entry_date: '2026-12-01', created_by: B.id, allocation_id: id }])
  })
  it('a refused allocation reserves nothing; a fund that is not a line is refused; an outsider is denied', async () => {
    const before = (await entries(A, fundA)).length
    const t = await income(A, cash, salary, 100000)
    await createIncomePlanService(A.c).applyAndReserve(t, null, [other('Savings', 1000)], [])
    expect(await message(createIncomePlanService(A.c).applyAndReserve(t, null, [fl(fundA, 1000)], [fundA]))).toBe(ALREADY_PLANNED)
    const t2 = await income(A, cash, salary, 100000)
    expect(await message(createIncomePlanService(A.c).applyAndReserve(t2, null, [other('Savings', 1000)], [fundA]))).toMatch(/^Check the plan/)
    expect(await message(createIncomePlanService(D.c).applyAndReserve(t2, null, [fl(fundA, 1000)], [fundA]))).not.toBeNull()
    expect((await entries(A, fundA)).length).toBe(before)
    // The link cannot be written directly.
    expect((await B.c.from('reserved_fund_entries').insert({ fund_id: fundA, kind: 'reserve', amount_minor: 1, allocation_id: crypto.randomUUID() })).error).not.toBeNull()
  })
  it('removing the allocation keeps the entry, unlinked', async () => {
    const t = await income(A, cash, salary, 100000)
    const id = await createIncomePlanService(A.c).applyAndReserve(t, null, [fl(fundA, 500)], [fundA])
    await createIncomePlanService(A.c).removeAllocation(id)
    const left = (await entries(A, fundA)).filter((e) => e.amount_minor === 5000 && e.allocation_id === null)
    expect(left.length).toBeGreaterThanOrEqual(1)
  })
  it('automatic plan: a confirmed occurrence of an income rule with a plan gets it, by who confirmed, without reserving', async () => {
    const p = await createIncomePlanService(A.c).savePlan(WA, null, 'Salary plan', [fl(fundA, 1000), other('Savings', 1000)])
    const r = await rule(B, cash, p)
    const before = (await entries(A, fundA)).length
    const t = await income(A, cash, salary, 100000, { rule: r, date: '2026-12-01' })
    const a = (await createIncomePlanService(B.c).allocations(WA)).find((x) => x.transaction_id === t)
    expect(a).toMatchObject({ plan_id: p, plan_name: 'Salary plan', created_by: A.id, auto_applied: true })
    expect((await entries(A, fundA)).length).toBe(before)
    // Over the amount: the income is saved without a plan.
    const big = await createIncomePlanService(A.c).savePlan(WA, null, 'Big', [other('Rent', null, 500000)])
    const r2 = await rule(A, cash, big)
    const t2 = await income(A, cash, salary, 100000, { rule: r2, date: '2026-12-01' })
    expect((await createIncomePlanService(A.c).allocations(WA)).some((x) => x.transaction_id === t2)).toBe(false)
  })
  it('a plan of another wallet cannot be set on a rule; an outsider cannot set one', async () => {
    const pd = await createIncomePlanService(D.c).savePlan(WD, null, 'D plan', [other('Savings', 1000)])
    const r = await rule(A, cash, null)
    expect((await A.c.from('recurring_rules').update({ income_plan_id: pd }).eq('id', r)).error).not.toBeNull()
    const upd = await D.c.from('recurring_rules').update({ income_plan_id: null }).eq('id', r).select('id')
    expect(upd.data ?? []).toEqual([])
  })
})
