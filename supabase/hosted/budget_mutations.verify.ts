// Hosted verification for spec 12 / 14 offline budget writes (migration 20261124000000_budget_mutations).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/budget_mutations
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users (tag mwb25…) are removed at the end through delete_my_account, after their wallets are deleted.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
const tag = `mwb25bud${Date.now()}`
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
const expenseCats = async (u: U, w: string) =>
  ((await u.c.from('categories').select('id, kind, parent_id').eq('wallet_id', w)).data as { id: string; kind: string; parent_id: string | null }[])
    .filter((c) => c.kind === 'expense' && c.parent_id === null)
    .map((c) => c.id)

type R = { status: string; version?: number; reason?: string; id?: string }
const mutate = async (u: U, op: string, id: string, walletId: string, expected: number | null, payload: unknown, mid = crypto.randomUUID()) => {
  const { data, error } = await u.c.rpc('apply_budget_mutation', { p_mutation_id: mid, p_op: op, p_budget_id: id, p_wallet_id: walletId, p_expected_version: expected, p_payload: payload })
  if (error) throw error
  return data as R
}
const row = async (id: string) => ((await A.c.from('budgets').select('amount_minor, rollover, version').eq('id', id)).data as { amount_minor: number; rollover: boolean; version: number }[])[0] ?? null

let A: U, M: U, F: U, O: U
let WA: string, WO: string, cats: string[], catsO: string[]
const MONTH = '2026-11-01'

beforeAll(async () => {
  ;[A, M, F, O] = [await user('a'), await user('m'), await user('f'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  await join(A, WA, M)
  await join(A, WA, F)
  expect((await F.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull() // F is now a former member
  cats = await expenseCats(A, WA)
  catsO = await expenseCats(O, WO)
  expect(cats.length).toBeGreaterThan(1)
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, M, F, O]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('offline budget writes on the hosted DEV project', () => {
  const id = crypto.randomUUID()
  const create = { category_id: '', month: MONTH, amount_minor: 500_000, rollover: false }

  it('owner create, replay with the same mutation id and with the same budget id are idempotent', async () => {
    const mid = crypto.randomUUID()
    const p = { ...create, category_id: cats[0] }
    expect(await mutate(A, 'CREATE', id, WA, null, p, mid)).toMatchObject({ status: 'APPLIED', version: 1 })
    expect(await mutate(A, 'CREATE', id, WA, null, p, mid)).toMatchObject({ status: 'ALREADY_APPLIED' })
    expect(await mutate(A, 'CREATE', id, WA, null, p)).toMatchObject({ status: 'ALREADY_APPLIED' })
    expect((await A.c.from('budgets').select('id').eq('wallet_id', WA).eq('month', MONTH).eq('category_id', cats[0]!)).data).toHaveLength(1)
  })

  it('a second budget for the same category and month is a duplicate conflict, nothing written', async () => {
    const other = crypto.randomUUID()
    expect(await mutate(A, 'CREATE', other, WA, null, { ...create, category_id: cats[0] })).toMatchObject({ status: 'CONFLICT', reason: 'duplicate', id })
    expect((await A.c.from('budgets').select('id').eq('id', other)).data).toHaveLength(0)
  })

  it('update raises the version; a stale update is a conflict and changes nothing', async () => {
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 600_000, rollover: true })).toMatchObject({ status: 'APPLIED', version: 2 })
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: false })).toMatchObject({ status: 'CONFLICT', reason: 'version_mismatch', version: 2 })
    expect(await row(id)).toEqual({ amount_minor: 600_000, rollover: true, version: 2 })
  })

  it('a member, a former member and an outsider are FORBIDDEN and nothing changes', async () => {
    for (const u of [M, F, O]) {
      expect(await mutate(u, 'UPDATE', id, WA, 2, { amount_minor: 1, rollover: false })).toEqual({ status: 'FORBIDDEN' })
      expect(await mutate(u, 'DELETE', id, WA, 2, null)).toEqual({ status: 'FORBIDDEN' })
      expect(await mutate(u, 'CREATE', crypto.randomUUID(), WA, null, { ...create, category_id: cats[1] })).toEqual({ status: 'FORBIDDEN' })
    }
    expect(await row(id)).toEqual({ amount_minor: 600_000, rollover: true, version: 2 })
    expect((await A.c.from('budgets').select('id').eq('wallet_id', WA).eq('category_id', cats[1]!)).data).toHaveLength(0)
  })

  it('cross-wallet: the owner of another wallet cannot reach this budget', async () => {
    expect(await mutate(O, 'UPDATE', id, WO, 2, { amount_minor: 1, rollover: false })).toMatchObject({ status: 'CONFLICT', reason: 'not_found' })
    expect(await mutate(O, 'DELETE', id, WO, 2, null)).toEqual({ status: 'ALREADY_GONE' })
    expect(await row(id)).toEqual({ amount_minor: 600_000, rollover: true, version: 2 })
    // a budget in O's own wallet still works for O
    expect(await mutate(O, 'CREATE', crypto.randomUUID(), WO, null, { ...create, category_id: catsO[0] })).toMatchObject({ status: 'APPLIED' })
  })

  it('stale delete conflicts; a delete at the right version applies; deleting again is ALREADY_GONE', async () => {
    expect(await mutate(A, 'DELETE', id, WA, 1, null)).toMatchObject({ status: 'CONFLICT', reason: 'version_mismatch' })
    expect(await mutate(A, 'DELETE', id, WA, 2, null)).toMatchObject({ status: 'APPLIED' })
    expect(await row(id)).toBeNull()
    expect(await mutate(A, 'DELETE', id, WA, 2, null)).toEqual({ status: 'ALREADY_GONE' })
    expect(await mutate(A, 'UPDATE', id, WA, 2, { amount_minor: 1, rollover: false })).toMatchObject({ status: 'CONFLICT', reason: 'not_found' })
  })
})
