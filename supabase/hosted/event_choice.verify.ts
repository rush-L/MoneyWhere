// Hosted verification for spec 12.2 / 14 queued event choices (migration 20261127000000_event_choice).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/event_choice
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users (tag mwb28…) are removed at the end through delete_my_account, after their wallets are deleted.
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
const tag = `mwb28ev${Date.now()}`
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
const account = async (u: U, w: string) => {
  const { data, error } = await u.c.from('accounts').insert({ id: crypto.randomUUID(), wallet_id: w, name: 'Cash', type: 'cash' }).select('id').single()
  if (error) throw error
  return (data as { id: string }).id
}
const food = async (u: U, w: string) =>
  ((await u.c.from('categories').select('id, name, kind, parent_id').eq('wallet_id', w)).data as { id: string; name: string; kind: string; parent_id: string | null }[]).find((c) => c.kind === 'expense' && c.parent_id === null)!.id
const event = async (u: U, w: string, name: string, start: string, end: string) => {
  const { data, error } = await u.c.rpc('create_event', { p_wallet_id: w, p_name: name, p_start: start, p_end: end, p_limit: 500_000, p_category_limits: null, p_cover_accounts: null, p_cover_categories: null, p_repeat_kind: null, p_repeat_months: null })
  if (error) throw error
  return data as string
}
const expense = async (u: U, acc: string, cat: string, date = '2027-03-02') => {
  const id = crypto.randomUUID()
  const { error } = await u.c.from('transactions').insert({ id, account_id: acc, category_id: cat, type: 'expense', amount_minor: 12_345, date })
  if (error) throw error
  return id
}
type Choice = { tx: string; choice: string; event?: string | null; dateEvent?: string | null; baseAdded?: string | null; baseExcluded?: boolean; wallet?: string }
const setChoice = (u: U, c: Choice) =>
  u.c.rpc('set_event_choice', { p_wallet_id: c.wallet ?? WA, p_transaction_id: c.tx, p_choice: c.choice, p_event_id: c.event ?? null, p_date_event_id: c.dateEvent ?? null, p_base_added_to: c.baseAdded ?? null, p_base_excluded: c.baseExcluded ?? false })
const state = async (tx: string) => ((await A.c.from('event_adjustments').select('event_id, kind').eq('transaction_id', tx).order('kind')).data ?? []) as { event_id: string; kind: string }[]

let A: U, B: U, M: U, F: U, O: U
let WA: string, WO: string, acc: string, cat: string, trip: string, xmas: string, evO: string

beforeAll(async () => {
  ;[A, B, M, F, O] = [await user('a'), await user('b'), await user('m'), await user('f'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  for (const u of [B, M, F]) await join(A, WA, u)
  for (const u of [B, F]) expect((await A.c.rpc('set_event_adjuster', { p_wallet_id: WA, p_user_id: u.id, p_allowed: true })).error).toBeNull()
  expect((await F.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull() // F was allowed, and is now a former member
  acc = await account(A, WA)
  cat = await food(A, WA)
  trip = await event(A, WA, 'Trip', '2027-03-01', '2027-03-10')
  xmas = await event(A, WA, 'Christmas', '2027-12-20', '2027-12-26')
  evO = await event(O, WO, 'Theirs', '2027-03-01', '2027-03-10')
}, 120_000)

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, B, M, F, O]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
}, 120_000)

describe('set_event_choice on the hosted DEV project', () => {
  it('owner: Add to, then a replay of the same call is UNCHANGED', async () => {
    const t = await expense(A, acc, cat)
    expect((await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })).data).toBe('APPLIED')
    expect((await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })).data).toBe('UNCHANGED')
    expect(await state(t)).toEqual([{ event_id: xmas, kind: 'added' }])
  })
  it('allowed member: No event, and a stale base is a CONFLICT that changes nothing', async () => {
    const t = await expense(A, acc, cat)
    expect((await setChoice(B, { tx: t, choice: 'none', dateEvent: trip })).data).toBe('APPLIED')
    expect((await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })).data).toBe('CONFLICT') // started from "by date"
    expect(await state(t)).toEqual([{ event_id: trip, kind: 'excluded' }])
  })
  it('a plain member, a former member and another wallet\'s owner are refused (42501); nothing written', async () => {
    const t = await expense(A, acc, cat)
    for (const u of [M, F, O]) expect((await setChoice(u, { tx: t, choice: 'add', event: xmas })).error?.code).toBe('42501')
    expect(await state(t)).toEqual([])
  })
  it('another wallet\'s event is a CONFLICT; a transaction outside the wallet is GONE; anon has no access', async () => {
    const t = await expense(A, acc, cat)
    expect((await setChoice(A, { tx: t, choice: 'add', event: evO })).data).toBe('CONFLICT')
    expect((await setChoice(O, { wallet: WO, tx: t, choice: 'add', event: evO })).data).toBe('GONE')
    expect((await anon().rpc('set_event_choice', { p_wallet_id: WA, p_transaction_id: t, p_choice: 'add', p_event_id: xmas, p_date_event_id: null, p_base_added_to: null, p_base_excluded: false })).error).not.toBeNull()
    expect(await state(t)).toEqual([])
  })
  it('two concurrent calls with the same base: one applies, the other is UNCHANGED or CONFLICT; one add at most', async () => {
    const t = await expense(A, acc, cat)
    const [r1, r2] = await Promise.all([setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip }), setChoice(B, { tx: t, choice: 'add', event: trip, dateEvent: trip })])
    const results = [r1.data, r2.data].sort()
    expect(results).toContain('APPLIED')
    expect(results.filter((r) => r === 'APPLIED')).toHaveLength(1)
    expect((await state(t)).filter((s) => s.kind === 'added')).toHaveLength(1)
  })
})
