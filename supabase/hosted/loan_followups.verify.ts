// Hosted verification for spec 9.5 "Loan follow-ups" (add-on interest, extra and early payments, long terms).
// NOT part of `npm test` (touches the real dev project). Run:
//   npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/loan_followups
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// The wallets and the test users are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loanSchedule } from '../../src/domain/finance/amortization'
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
const tag = `mwb40loan${Date.now()}`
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
async function account(u: U, w: string, name: string, type: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type, opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
async function category(u: U, w: string, name: string) {
  const r = await u.c.from('categories').insert({ wallet_id: w, name }).select('id').single()
  if (r.error) throw r.error
  return (r.data as { id: string }).id
}

let A: U, M: U, O: U
let WA: string, WO: string, cash: string, loan: string, interest: string

type Plan = { id: string; interest_method: string; annual_rate_bp: number; payment_count: number }
async function createPlan(u: U, o: { principal?: number; count?: number; rate?: number; method?: string } = {}): Promise<Plan> {
  const rate = o.rate ?? 1200
  const r = await u.c.rpc('create_loan_schedule', {
    p_plan_id: crypto.randomUUID(), p_account_id: loan, p_principal_minor: o.principal ?? 10_000_000, p_payment_count: o.count ?? 12, p_first_payment_date: '2026-12-15',
    p_annual_rate_bp: rate, p_interest_category_id: rate > 0 ? interest : null, p_pay_from_account_id: cash, p_note: `${tag} plan`, p_interest_method: o.method ?? 'annuity',
  })
  if (r.error) throw r.error
  return r.data as Plan
}
const confirm = async (u: U, planId: string, n: number, amount = 888_488) => {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, account_id: cash, type: 'transfer', destination_account_id: loan, amount_minor: amount, date: '2026-12-15', installment_plan_id: planId, installment_number: n })
  if (r.error) throw r.error
  return id
}
const extraArgs = (planId: string, amount: number, o: { tx?: string; id?: string } = {}) => ({
  p_extra_id: o.id ?? crypto.randomUUID(), p_transaction_id: o.tx ?? crypto.randomUUID(), p_plan_id: planId, p_from_account_id: cash, p_amount_minor: amount, p_date: '2026-12-20', p_note: null,
})
const interestOf = async (u: U, paymentId: string) =>
  ((await u.c.from('transactions').select('id, amount_minor').eq('interest_for_transaction_id', paymentId)).data ?? []) as { id: string; amount_minor: number }[]

beforeAll(async () => {
  ;[A, M, O] = [await user('a'), await user('m'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  await join(A, WA, M)
  cash = await account(A, WA, 'Cash', 'cash')
  loan = await account(A, WA, 'Car loan', 'loan')
  interest = await category(A, WA, 'Loan interest')
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, M, O]) {
    if (!u) continue
    const r = await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
    if (r.error || !(r.data as { ok?: boolean } | null)?.ok) console.error(`[${tag}] test user ${u.id} was not deleted`, r.error ?? r.data)
  }
})

describe('loan follow-ups (hosted)', () => {
  it('an add-on schedule is created, stored with its method, and the server schedule matches the device', async () => {
    const p = await createPlan(M, { method: 'add_on' })
    expect([p.interest_method, p.annual_rate_bp]).toEqual(['add_on', 1200])
    const s = await M.c.rpc('loan_schedule', { p_principal: 10_000_000, p_rate_bp: 1200, p_count: 12, p_method: 'add_on' })
    expect(s.error).toBeNull()
    expect((s.data as { payment_minor: number }[]).map((r) => Number(r.payment_minor))).toEqual(loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, method: 'add_on' }).rows.map((r) => r.payment))
    const bad = await createPlan(M, { method: 'add_on', rate: 0 }).catch((e: { code?: string }) => e)
    expect((bad as { code?: string }).code).toBe('MW006')
  })

  it('an extra payment recalculates the rest and the next confirmation records the recalculated interest', async () => {
    const p = await createPlan(A)
    await confirm(A, p.id, 1)
    const args = extraArgs(p.id, 2_000_000)
    const r = await M.c.rpc('record_loan_extra_payment', args)
    expect(r.error).toBeNull()
    expect((r.data as { after_payment: number }).after_payment).toBe(1)
    expect((await M.c.rpc('record_loan_extra_payment', args)).error).toBeNull() // a retry after a lost response
    expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(1)
    const pay2 = await confirm(M, p.id, 2, 1)
    const want = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 1, amount: 2_000_000 }] }).rows[1]!.interest
    expect((await interestOf(A, pay2))[0]?.amount_minor).toBe(want)
  })

  it('a payoff makes the rest not due: a late confirmation is recorded without interest; more than owed is refused', async () => {
    const p = await createPlan(A, { principal: 5_000_000, count: 6 })
    expect((await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 5_000_001))).error?.code).toBe('MW006')
    expect((await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 5_000_000))).error).toBeNull()
    expect((await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1))).error?.code).toBe('MW006') // already paid off
    const pay = await confirm(M, p.id, 1, 777)
    expect(await interestOf(A, pay)).toHaveLength(0)
  })

  it('a non-member is denied and cannot read the extra payments', async () => {
    const p = await createPlan(A)
    const denied = await O.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000))
    expect(denied.error?.code).toBe('42501')
    await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000))
    expect((await O.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data ?? []).toHaveLength(0)
    expect((await M.c.from('loan_extra_payments').insert({ id: crypto.randomUUID(), wallet_id: WA, plan_id: p.id, transaction_id: crypto.randomUUID(), after_payment: 0, amount_minor: 1 })).error).toBeTruthy()
  })

  it('the transfer is locked: amount edit refused, delete refused while a later payment exists, then allowed', async () => {
    const p = await createPlan(A)
    const tx = crypto.randomUUID()
    expect((await M.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1_000_000, { tx }))).error).toBeNull()
    const edit = await M.c.rpc('apply_transaction_mutation', {
      p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: tx, p_expected_version: 1,
      p_payload: { account_id: cash, destination_account_id: loan, category_id: null, type: 'transfer', amount_minor: 999_999, date: '2026-12-20', note: null }, p_own_only: true,
    })
    expect(edit.error?.code).toBe('MWL01')
    const later = await confirm(M, p.id, 1)
    const del = (id: string) => M.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'DELETE', p_transaction_id: id, p_expected_version: 1, p_payload: null, p_own_only: true })
    expect((await del(tx)).error?.code).toBe('MWL02')
    expect((await del(later)).error).toBeNull()
    expect((await del(tx)).error).toBeNull()
    expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(0)
  })
})
