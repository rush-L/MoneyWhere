// Hosted verification for spec 9.3 split templates (migration 20261116000000_recurring_split_template). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/recurring_split
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users are removed at the end through delete_my_account, after their wallets are deleted.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTransactionService } from '../../src/features/transactions/transactionService'
import type { NewTransaction } from '../../src/features/transactions/transaction'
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
const tag = `mwrecsplit${Date.now()}`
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

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, food: string

type Share = { user_id: string | null; amount_minor: number; percentage_bp?: number | null }
const equal = (amount: number, users: string[]) => ({ method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: Math.floor(amount / users.length) + (i === 0 ? amount % users.length : 0) })) })
const rule = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(), type: 'expense', amount_minor: 9_000, account_id: cash, destination_account_id: null, category_id: food, paid_by_user_id: null,
  note: tag, frequency: 'monthly', interval_count: 1, start_date: '2026-12-01', end_date: null, ...over,
})
const insertRule = async (u: U, r: Record<string, unknown>) => (await u.c.from('recurring_rules').insert(r)).error?.code ?? null
const templateOf = async (u: U, id: string) => ((await u.c.from('recurring_rules').select('split_template').eq('id', id).single()).data as { split_template: { method: string; shares: Share[] } | null }).split_template

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'split' })).error).toBeNull()
  cash = crypto.randomUUID()
  const r = await A.c.from('accounts').insert({ id: cash, wallet_id: WA, name: 'Cash', type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  const cats = await A.c.from('categories').select('id, kind').eq('wallet_id', WA)
  food = (cats.data as { id: string; kind: string }[]).find((c) => c.kind === 'expense')!.id
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, C, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('recurring split templates on the hosted DEV project', () => {
  it('stores a valid template on an expense or income rule; refuses a transfer, outsiders and bad sums', async () => {
    const ok = rule({ split_template: equal(9_000, [A.id, B.id, C.id]) })
    expect(await insertRule(A, ok)).toBeNull()
    expect((await templateOf(B, ok.id))?.shares.map((s) => s.amount_minor)).toEqual([3_000, 3_000, 3_000])
    expect(await insertRule(A, rule({ type: 'income', category_id: null, split_template: equal(9_000, [A.id]) }))).toBeNull() // an income rule may carry one (spec 9.3)
    expect(await insertRule(A, rule({ type: 'transfer', category_id: null, split_template: equal(9_000, [A.id]) }))).not.toBeNull() // a transfer never
    expect(await insertRule(A, rule({ split_template: equal(9_000, [A.id, D.id]) }))).toBe('MW011') // D is not a member here
    expect(await insertRule(A, rule({ split_template: { method: 'exact', shares: [{ user_id: A.id, amount_minor: 1 }] } }))).toBe('MW012')
    expect(await insertRule(D, rule({ split_template: equal(9_000, [D.id]) }))).not.toBeNull() // outsider cannot write into the wallet
  })
  it('only who may edit the rule changes its template; a type change clears it', async () => {
    const mine = rule({ split_template: equal(9_000, [A.id, B.id]) })
    expect(await insertRule(A, mine)).toBeNull()
    const b = await B.c.from('recurring_rules').update({ split_template: equal(9_000, [B.id]) }).eq('id', mine.id).select('id')
    expect(b.data ?? []).toEqual([]) // RLS: not B's rule
    const own = rule({ split_template: equal(9_000, [B.id, C.id]) })
    expect(await insertRule(B, own)).toBeNull()
    expect((await A.c.from('recurring_rules').update({ split_template: equal(9_000, [A.id, B.id, C.id]) }).eq('id', own.id).select('id')).data).toHaveLength(1) // owner manages all
    expect((await A.c.from('recurring_rules').update({ type: 'income', category_id: null, split_template: null }).eq('id', mine.id)).error).toBeNull() // the client clears it on an expense <-> income change
    expect(await templateOf(A, mine.id)).toBeNull()
  })
  it('a confirmation carries the split like any expense, and leaves the template unchanged', async () => {
    const r = rule({ split_template: equal(9_000, [A.id, B.id, C.id]) })
    expect(await insertRule(A, r)).toBeNull()
    const id = crypto.randomUUID()
    const t: NewTransaction = { type: 'expense', account_id: cash, destination_account_id: null, category_id: food, amount_minor: 9_000, date: '2026-12-01', note: tag, split: equal(9_000, [A.id, B.id, C.id]) as NewTransaction['split'] }
    await createTransactionService(B.c).send(id, B.id, { ...t, recurring_rule_id: r.id, occurrence_date: '2026-12-01' } as NewTransaction)
    const shares = ((await A.c.from('transaction_split_shares').select('amount_minor').eq('transaction_id', id)).data ?? []) as { amount_minor: number }[]
    expect(shares.map((s) => s.amount_minor)).toEqual([3_000, 3_000, 3_000])
    expect((await templateOf(A, r.id))?.shares).toHaveLength(3)
  })
  it('a participant who left: an unchanged template is kept, an amount change is refused, a new template without them is accepted', async () => {
    const r = rule({ split_template: equal(9_000, [A.id, C.id]) })
    expect(await insertRule(A, r)).toBeNull()
    expect((await C.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull()
    expect((await A.c.from('recurring_rules').update({ note: `${tag} edited` }).eq('id', r.id)).error).toBeNull()
    expect((await A.c.from('recurring_rules').update({ amount_minor: 8_000 }).eq('id', r.id)).error?.code).toBe('MW012') // shares no longer add up (checked before the members)
    expect((await A.c.from('recurring_rules').update({ amount_minor: 8_000, split_template: equal(8_000, [A.id, C.id]) }).eq('id', r.id)).error?.code).toBe('MW011') // recomputed but still names C
    expect((await A.c.from('recurring_rules').update({ amount_minor: 8_000, split_template: equal(8_000, [A.id, B.id]) }).eq('id', r.id)).error).toBeNull()
  })
  it('account deletion makes the user a null participant in retained templates', async () => {
    const r = rule({ split_template: equal(9_000, [A.id, B.id]) })
    expect(await insertRule(A, r)).toBeNull()
    expect((await B.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })).error).toBeNull()
    const tpl = await templateOf(A, r.id)
    expect(tpl?.shares.map((s) => s.user_id)).toEqual([A.id, null])
    expect(tpl?.shares.map((s) => s.amount_minor)).toEqual([4_500, 4_500])
  })
})
