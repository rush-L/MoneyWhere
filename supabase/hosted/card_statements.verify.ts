// Hosted verification for spec 7.2 card statements and interest (migration 20261202000000_card_statements).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/card_statements
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users (tag mwb33…) are removed at the end through delete_my_account, after their wallets are deleted.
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
const tag = `mwb33card${Date.now()}`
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
const card = async (u: U, w: string, dueDay: number | null = 5) => {
  const id = crypto.randomUUID()
  const { error } = await u.c.from('accounts').insert({ id, wallet_id: w, name: `Card ${id.slice(0, 4)}`, type: 'credit_card', due_day: dueDay })
  if (error) throw error
  return id
}
const expenseCat = async (u: U, w: string) =>
  ((await u.c.from('categories').select('id, kind, parent_id').eq('wallet_id', w)).data as { id: string; kind: string; parent_id: string | null }[]).find((c) => c.kind === 'expense' && c.parent_id === null)!.id
const terms = (account_id: string) => ({ account_id, statement_day: 15, track_from: '2026-10-15', rate_bps: 300, min_pct_bps: 300, min_amount_minor: 50000 })
const charge = (u: U, acc: string, cat: string, statement: string, id = crypto.randomUUID()) =>
  u.c.from('transactions').insert({ id, account_id: acc, category_id: cat, type: 'expense', amount_minor: 3000, date: '2026-11-15', interest_statement_date: statement })

let A: U, M: U, F: U, O: U
let WA: string, WO: string, cat: string

beforeAll(async () => {
  ;[A, M, F, O] = [await user('a'), await user('m'), await user('f'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  await join(A, WA, M)
  await join(A, WA, F)
  expect((await F.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull() // F is now a former member
  cat = await expenseCat(A, WA)
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, M, F, O]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('card statements on the hosted DEV project', () => {
  it('the owner sets terms; a member reads them; member, former member and outsider cannot write them', async () => {
    const c = await card(A, WA)
    for (const u of [M, F, O]) expect((await u.c.from('card_terms').insert(terms(c)).select()).error).not.toBeNull()
    expect((await A.c.from('card_terms').insert(terms(c))).error).toBeNull()
    expect(((await M.c.from('card_terms').select('account_id').eq('account_id', c)).data ?? []).length).toBe(1)
    for (const u of [F, O]) expect((await u.c.from('card_terms').select('account_id').eq('account_id', c)).data).toEqual([])
    for (const u of [M, F, O]) expect((await u.c.from('card_terms').update({ rate_bps: 999 }).eq('account_id', c).select()).data ?? []).toEqual([])
    expect((await A.c.from('card_terms').update({ rate_bps: 250 }).eq('account_id', c).select()).data).toHaveLength(1)
  })
  it('a card without a due day is refused; clearing the due day is refused while terms exist', async () => {
    expect((await A.c.from('card_terms').insert(terms(await card(A, WA, null)))).error?.code).toBe('MWC01')
    const c = await card(A, WA)
    await A.c.from('card_terms').insert(terms(c))
    expect((await A.c.from('accounts').update({ due_day: null }).eq('id', c)).error?.code).toBe('MWC01')
  })
  it('a member confirms interest once; a second confirmation hits the unique key; Not charged is refused then', async () => {
    const c = await card(A, WA)
    await A.c.from('card_terms').insert(terms(c))
    expect((await charge(M, c, cat, '2026-10-15')).error).toBeNull()
    const dup = await charge(A, c, cat, '2026-10-15')
    expect(`${dup.error?.message} ${dup.error?.details}`).toContain('transactions_card_interest_key')
    expect((await M.c.from('card_interest_skips').insert({ account_id: c, statement_date: '2026-10-15' })).error?.code).toBe('MWC02')
  })
  it('Not charged: any member marks and undoes; former member and outsider cannot; a confirmation removes the mark', async () => {
    const c = await card(A, WA)
    await A.c.from('card_terms').insert(terms(c))
    for (const u of [F, O]) expect((await u.c.from('card_interest_skips').insert({ account_id: c, statement_date: '2026-11-15' })).error).not.toBeNull()
    expect((await M.c.from('card_interest_skips').insert({ account_id: c, statement_date: '2026-11-15' })).error).toBeNull()
    expect((await charge(A, c, cat, '2026-11-15')).error).toBeNull()
    expect((await A.c.from('card_interest_skips').select('statement_date').eq('account_id', c)).data).toEqual([])
    expect((await M.c.from('card_interest_skips').insert({ account_id: c, statement_date: '2026-12-15' })).error).toBeNull()
    expect((await M.c.from('card_interest_skips').delete().eq('account_id', c).select()).data).toHaveLength(1)
  })
  it('the account of an interest expense is locked through the mutation RPC', async () => {
    const c = await card(A, WA)
    await A.c.from('card_terms').insert(terms(c))
    const other = await card(A, WA)
    const id = crypto.randomUUID()
    expect((await charge(A, c, cat, '2026-10-15', id)).error).toBeNull()
    const payload = { account_id: other, destination_account_id: null, category_id: cat, type: 'expense', amount_minor: 3000, date: '2026-11-15', note: null }
    const r = await A.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: id, p_expected_version: 1, p_payload: payload, p_own_only: false })
    expect(r.error?.code).toBe('MWC03')
  })
})
