// Hosted verification for spec 9.5 / 9.6 splits on a new installment purchase and its fee (migration 20261117000000_installment_split).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/installment_split
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users are removed at the end through delete_my_account, after their wallets are deleted.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SplitData } from '../../src/domain/finance'
import { createInstallmentService } from '../../src/features/installments/installmentService'
import type { NewPlan } from '../../src/features/installments/installments'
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
const tag = `mwinstsplit${Date.now()}`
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

let A: U, B: U, C: U
let W: string, card: string, food: string, fees: string

const equal = (amount: number, users: string[]): SplitData => ({ method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: Math.floor(amount / users.length) + (i === 0 ? amount % users.length : 0) })) })
const exact = (a: number, b: number, ua: string, ub: string): SplitData => ({ method: 'exact', shares: [{ user_id: ua, amount_minor: a }, { user_id: ub, amount_minor: b }] })
const newPlan = (o: Partial<NewPlan> & { fee?: number } = {}): NewPlan => {
  const fee = o.fee ?? 0
  return {
    planId: crypto.randomUUID(), accountId: card, payFromId: null, principal: 90_000, fee, count: 3, firstDate: '2026-12-31', note: tag, existingPurchaseId: null,
    newPurchase: { id: crypto.randomUUID(), categoryId: food, date: '2026-12-01', note: tag, paidBy: A.id }, feeTransactionId: fee > 0 ? crypto.randomUUID() : null, feeCategoryId: fee > 0 ? fees : null,
    purchaseSplit: null, feeSplit: null, ...o,
  }
}
const shares = async (id: string | null | undefined) =>
  ((await A.c.from('transaction_split_shares').select('user_id, amount_minor').eq('transaction_id', id ?? '')).data ?? []) as { user_id: string; amount_minor: number }[]
const methodOf = async (id: string | null | undefined) => ((await A.c.from('transaction_splits').select('method').eq('transaction_id', id ?? '')).data as { method: string }[] | null)?.[0]?.method ?? null
const exists = async (table: string, id: string) => ((await A.c.from(table).select('id').eq('id', id)).data ?? []).length > 0
const sum = (s: { amount_minor: number }[]) => s.reduce((t, x) => t + x.amount_minor, 0)

beforeAll(async () => {
  ;[A, B, C] = [await user('a'), await user('b'), await user('c')]
  W = await wallet(A, `${tag} A`)
  await join(A, W, B)
  await join(A, W, C)
  expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: W, p_mode: 'split' })).error).toBeNull()
  card = crypto.randomUUID()
  const r = await A.c.from('accounts').insert({ id: card, wallet_id: W, name: 'Card', type: 'credit_card', opening_balance_minor: 0 })
  if (r.error) throw r.error
  const cats = await A.c.from('categories').select('id, kind').eq('wallet_id', W)
  const expense = (cats.data as { id: string; kind: string }[]).filter((c) => c.kind === 'expense')
  food = expense[0]!.id
  fees = expense[1]?.id ?? food
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', W)
  for (const u of [A, B, C]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('installment purchase and fee splits on the hosted DEV project', () => {
  it('stores the purchase split and the fee split, each adding up to its amount', async () => {
    const p = newPlan({ fee: 1_000, purchaseSplit: equal(90_000, [A.id, B.id, C.id]), feeSplit: equal(1_000, [A.id, B.id, C.id]) })
    await createInstallmentService(A.c).create(p)
    const ps = await shares(p.newPurchase!.id)
    const fs = await shares(p.feeTransactionId)
    expect([sum(ps), sum(fs)]).toEqual([90_000, 1_000])
    expect(ps).toHaveLength(3)
    expect(fs).toHaveLength(3)
  })
  it('an Exact purchase with an Equal fee among the same people', async () => {
    const p = newPlan({ fee: 1_001, purchaseSplit: exact(60_000, 30_000, A.id, B.id), feeSplit: equal(1_001, [A.id, B.id]) })
    await createInstallmentService(A.c).create(p)
    expect(await methodOf(p.newPurchase!.id)).toBe('exact')
    expect(await methodOf(p.feeTransactionId)).toBe('equal')
    expect(sum(await shares(p.feeTransactionId))).toBe(1_001)
  })
  it('an invalid fee split refuses everything: no plan, no purchase, no fee, no shares', async () => {
    const p = newPlan({ fee: 1_000, purchaseSplit: equal(90_000, [A.id, B.id]), feeSplit: equal(999, [A.id, B.id]) })
    await expect(createInstallmentService(A.c).create(p)).rejects.toThrow()
    expect(await exists('installment_plans', p.planId)).toBe(false)
    expect(await exists('transactions', p.newPurchase!.id)).toBe(false)
    expect(await exists('transactions', p.feeTransactionId!)).toBe(false)
    expect(await shares(p.newPurchase!.id)).toEqual([])
  })
  it('a participant who is not a member refuses everything', async () => {
    const outsider = await user('x')
    const p = newPlan({ fee: 1_000, purchaseSplit: equal(90_000, [A.id, B.id]), feeSplit: equal(1_000, [A.id, outsider.id]) })
    await expect(createInstallmentService(A.c).create(p)).rejects.toThrow(/no longer a member/)
    expect(await exists('installment_plans', p.planId)).toBe(false)
    await outsider.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
  })
  it('a retry with the same ids is idempotent and never duplicates shares', async () => {
    const p = newPlan({ fee: 1_000, purchaseSplit: equal(90_000, [A.id, B.id, C.id]), feeSplit: equal(1_000, [A.id, B.id, C.id]) })
    const svc = createInstallmentService(A.c)
    await svc.create(p)
    const again = await svc.create(p)
    expect(again.id).toBe(p.planId)
    expect(await shares(p.newPurchase!.id)).toHaveLength(3)
    expect(await shares(p.feeTransactionId)).toHaveLength(3)
  })
  it('Mark bought and Spend from fund style inserts carrying split_input still work', async () => {
    const id = crypto.randomUUID()
    const t: NewTransaction = { type: 'expense', account_id: card, destination_account_id: null, category_id: food, amount_minor: 9_000, date: '2026-12-01', note: tag, split: equal(9_000, [A.id, B.id, C.id]) }
    await createTransactionService(B.c).send(id, B.id, t)
    expect(sum(await shares(id))).toBe(9_000)
  })
})
