// Hosted verification for spec 12.3 (Reserved funds). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/reserved_funds
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { NewFund } from '../../src/features/reserved/reserved'
import { createReservedFundService, ReservedFundError } from '../../src/features/reserved/reservedFundService'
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
const tag = `mwfunds${Date.now()}`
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
async function account(u: U, w: string, type: string, name: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type, opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const fundOf = (account_id: string, over: Partial<NewFund> = {}): NewFund => ({ account_id, name: `${tag} fund`, target_amount_minor: 500_000, target_date: null, note: null, wishlist_item_id: null, event_id: null, ...over })
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ReservedFundError ? e.message : String(e)))
const spend = (u: U, id: string, account_id: string, category_id: string, fund: string | null, over: Record<string, unknown> = {}) =>
  u.c.from('transactions').insert({ id, account_id, category_id, type: 'expense', amount_minor: 10_000, date: new Date().toISOString().slice(0, 10), reserved_fund_id: fund, ...over })

let A: U, B: U, C: U, D: U
let WA: string, WD: string, food: string, cash: string, bank: string, card: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  food = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Food').single()).data!.id
  ;[cash, bank, card] = [await account(A, WA, 'cash', 'Cash'), await account(A, WA, 'bank', 'Bank'), await account(A, WA, 'credit_card', 'Card')]
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
})

describe('reserved funds on the hosted DEV project', () => {
  it('owner and member create, edit, reserve and release; a former member and an outsider see nothing', async () => {
    const svcA = createReservedFundService(A.c)
    const svcB = createReservedFundService(B.c)
    const id = await svcB.create(WA, fundOf(cash))
    expect((await svcA.list(WA)).find((f) => f.id === id)).toMatchObject({ name: `${tag} fund`, account_id: cash, created_by: B.id })
    await svcA.update(id, fundOf(cash, { name: `${tag} renamed`, target_amount_minor: 900_000 }))
    await svcA.addEntry(id, { kind: 'reserve', amount_minor: 200_000, entry_date: '2026-11-01', note: null })
    await svcB.addEntry(id, { kind: 'release', amount_minor: 50_000, entry_date: '2026-11-02', note: 'back' })
    const entries = (await svcA.listEntries(WA)).filter((e) => e.fund_id === id)
    expect(entries.map((e) => e.kind).sort()).toEqual(['release', 'reserve'])
    expect(new Set(entries.map((e) => e.created_by))).toEqual(new Set([A.id, B.id]))
    expect(await createReservedFundService(C.c).list(WA)).toEqual([]) // former member
    expect(await createReservedFundService(D.c).list(WA)).toEqual([]) // outsider
    expect(await failure(createReservedFundService(D.c).create(WA, fundOf(cash)))).not.toBeNull()
    expect(await failure(createReservedFundService(C.c).addEntry(id, { kind: 'reserve', amount_minor: 1, entry_date: '2026-11-01', note: null }))).not.toBeNull()
    await svcB.remove(id)
  })
  it('refuses a credit account and an entry edit; the account cannot change with linked expenses', async () => {
    const svc = createReservedFundService(A.c)
    expect(await failure(svc.create(WA, fundOf(card)))).toMatch(/cash, e-wallet or bank/)
    const id = await svc.create(WA, fundOf(cash))
    await svc.addEntry(id, { kind: 'reserve', amount_minor: 100_000, entry_date: '2026-11-01', note: null })
    const entry = (await svc.listEntries(WA)).find((e) => e.fund_id === id)!
    expect((await A.c.from('reserved_fund_entries').update({ amount_minor: 1 }).eq('id', entry.id).select('id')).error).not.toBeNull()
    const t = crypto.randomUUID()
    expect((await spend(A, t, cash, food, id)).error).toBeNull()
    expect(await failure(svc.update(id, fundOf(bank)))).toMatch(/cannot change while expenses/)
    // type / account of the linked expense are locked (MW009)
    const moved = await A.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: t, p_expected_version: 1, p_payload: { account_id: bank, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 10_000, date: new Date().toISOString().slice(0, 10), note: null }, p_own_only: false })
    expect(moved.error?.code).toBe('MW009')
    // an account that holds a fund cannot be deleted
    // (it also has a transaction here, so the delete policy filters it out: no row deleted, or 23503 from the fund FK)
    const del = await A.c.from('accounts').delete().eq('id', cash).select('id')
    if (del.error) expect(del.error.code).toBe('23503')
    else expect(del.data).toHaveLength(0)
    await svc.remove(id) // the expense keeps its link: "From a deleted fund"
    const row = (await A.c.from('transactions').select('reserved_fund_id').eq('id', t).single()).data as { reserved_fund_id: string }
    expect(row.reserved_fund_id).toBe(id)
  })
  it('a link on income, another account, or a missing fund behaves as specified', async () => {
    const svc = createReservedFundService(A.c)
    const id = await svc.create(WA, fundOf(cash))
    expect((await spend(A, crypto.randomUUID(), cash, food, id, { type: 'income' })).error).not.toBeNull()
    expect((await spend(A, crypto.randomUUID(), bank, food, id)).error).not.toBeNull()
    const gone = crypto.randomUUID()
    const t = crypto.randomUUID()
    expect((await spend(A, t, cash, food, gone)).error).toBeNull() // a fund that does not exist: recorded without the link
    expect(((await A.c.from('transactions').select('reserved_fund_id').eq('id', t).single()).data as { reserved_fund_id: string | null }).reserved_fund_id).toBeNull()
    await svc.remove(id)
  })
  it('only the creator or the owner deletes a fund', async () => {
    const id = await createReservedFundService(B.c).create(WA, fundOf(cash))
    const other = await createReservedFundService(A.c).create(WA, fundOf(cash, { name: `${tag} owner's` }))
    expect(await failure(createReservedFundService(B.c).remove(other))).not.toBeNull()
    await createReservedFundService(A.c).remove(id) // the owner deletes a member's fund
    await createReservedFundService(A.c).remove(other)
  })
})
