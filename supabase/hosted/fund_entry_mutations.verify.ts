// Hosted verification for spec 12.3 / 14 offline reserve and release entries (migration 20261130000000_fund_entry_mutations).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/fund_entry_mutations
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users (tag mwb31…) are removed at the end through delete_my_account, after their wallets are deleted.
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
const tag = `mwb31ent${Date.now()}`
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
const account = async (u: U, w: string, name: string) => {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type: 'bank', opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const fund = async (u: U, w: string, acc: string) => {
  const { data, error } = await u.c.from('reserved_funds').insert({ wallet_id: w, account_id: acc, name: 'Trip' }).select('id').single<{ id: string }>()
  if (error) throw error
  return data.id
}
const add = async (u: U, w: string, f: string, o: { id?: string; kind?: string; amount?: number; occ?: string | null } = {}) => {
  const { data, error } = await u.c.rpc('add_fund_entry', { p_id: o.id ?? crypto.randomUUID(), p_wallet_id: w, p_fund_id: f, p_kind: o.kind ?? 'reserve', p_amount_minor: o.amount ?? 50_000, p_entry_date: '2026-12-01', p_note: null, p_occurrence_date: o.occ ?? null })
  if (error) throw error
  return (data as { status: string }).status
}
const entriesOf = async (f: string) => ((await A.c.from('reserved_fund_entries').select('id, created_by').eq('fund_id', f)).data ?? []) as { id: string; created_by: string }[]

let A: U, M: U, F: U, O: U
let WA: string, WO: string, fA: string, fO: string

beforeAll(async () => {
  ;[A, M, F, O] = [await user('a'), await user('m'), await user('f'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  await join(A, WA, M)
  await join(A, WA, F)
  expect((await F.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull() // F is now a former member
  fA = await fund(A, WA, await account(A, WA, 'Bank'))
  fO = await fund(O, WO, await account(O, WO, 'Bank'))
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, M, F, O]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('offline reserve and release entries on the hosted DEV project', () => {
  it('owner and member add entries with their client id; a replay of the same id writes nothing', async () => {
    const id = crypto.randomUUID()
    expect(await add(A, WA, fA, { id })).toBe('APPLIED')
    expect(await add(A, WA, fA, { id })).toBe('ALREADY_APPLIED')
    expect(await add(M, WA, fA, { kind: 'release', amount: 1_000 })).toBe('APPLIED')
    const rows = await entriesOf(fA)
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.id === id)?.created_by).toBe(A.id)
  })
  it('one entry per scheduled occurrence', async () => {
    expect(await add(M, WA, fA, { occ: '2026-12-05' })).toBe('APPLIED')
    expect(await add(A, WA, fA, { occ: '2026-12-05' })).toBe('OCCURRENCE_TAKEN')
  })
  it('a former member and an outsider are FORBIDDEN; a fund of another wallet is FUND_GONE; nothing written', async () => {
    const before = (await entriesOf(fA)).length
    expect(await add(F, WA, fA)).toBe('FORBIDDEN')
    expect(await add(O, WA, fA)).toBe('FORBIDDEN')
    expect(await add(O, WO, fA)).toBe('FUND_GONE')
    expect(await add(A, WA, fO)).toBe('FUND_GONE')
    expect(await entriesOf(fA)).toHaveLength(before)
    expect((await O.c.from('reserved_fund_entries').select('id').eq('fund_id', fO)).data).toHaveLength(0)
  })
  it('an invalid entry is an error; a deleted fund is FUND_GONE', async () => {
    const { error } = await A.c.rpc('add_fund_entry', { p_id: crypto.randomUUID(), p_wallet_id: WA, p_fund_id: fA, p_kind: 'reserve', p_amount_minor: 0, p_entry_date: '2026-12-01', p_note: null, p_occurrence_date: null })
    expect(error?.code).toBe('23514')
    const gone = await fund(A, WA, (await A.c.from('reserved_funds').select('account_id').eq('id', fA).single<{ account_id: string }>()).data!.account_id)
    expect((await A.c.from('reserved_funds').delete().eq('id', gone)).error).toBeNull()
    expect(await add(M, WA, gone)).toBe('FUND_GONE')
  })
})
