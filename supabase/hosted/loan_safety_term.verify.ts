// Hosted verification for spec 9.5 "Loan safety and shortening the term" (migration 20261206000000).
// NOT part of `npm test` (touches the real dev project). Run only after that migration is on the dev project:
//   npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/loan_safety_term
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs; the mutation RPC the outbox uses).
// Made-up amounts only. The wallets and the test users are deleted at the end.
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
const tag = `mwb41loan${Date.now()}`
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
async function createPlan(u: U, o: { principal?: number; count?: number; rate?: number } = {}): Promise<Plan> {
  const rate = o.rate ?? 1200
  const r = await u.c.rpc('create_loan_schedule', {
    p_plan_id: crypto.randomUUID(), p_account_id: loan, p_principal_minor: o.principal ?? 10_000_000, p_payment_count: o.count ?? 12, p_first_payment_date: '2026-12-15',
    p_annual_rate_bp: rate, p_interest_category_id: rate > 0 ? interest : null, p_pay_from_account_id: cash, p_note: `${tag} plan`, p_interest_method: 'annuity',
  })
  if (r.error) throw r.error
  return r.data as Plan
}
const confirm = async (u: U, planId: string, n: number, amount = 1) => {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, account_id: cash, type: 'transfer', destination_account_id: loan, amount_minor: amount, date: '2026-12-15', installment_plan_id: planId, installment_number: n })
  if (r.error) throw r.error
  return id
}
const extraArgs = (planId: string, amount: number, o: { tx?: string; id?: string; mode?: string | null } = {}) => ({
  p_extra_id: o.id ?? crypto.randomUUID(), p_transaction_id: o.tx ?? crypto.randomUUID(), p_plan_id: planId, p_from_account_id: cash, p_amount_minor: amount, p_date: '2026-12-20', p_note: null,
  ...(o.mode === undefined ? {} : { p_term_mode: o.mode }),
})
const interestOf = async (u: U, paymentId: string) =>
  ((await u.c.from('transactions').select('id, amount_minor').eq('interest_for_transaction_id', paymentId)).data ?? []) as { id: string; amount_minor: number }[]
const del = (u: U, id: string) =>
  u.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'DELETE', p_transaction_id: id, p_expected_version: 1, p_payload: null, p_own_only: true })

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

describe('loan safety and term (hosted)', () => {
  for (const who of ['owner', 'member'] as const) {
    it(`shorten the term by the ${who}: stored, and the server interest follows the device schedule`, async () => {
      const u = who === 'owner' ? A : M
      const p = await createPlan(A)
      const pay1 = await confirm(A, p.id, 1, 888_488)
      const extra = await u.c.rpc('record_loan_extra_payment', extraArgs(p.id, 2_000_000, { mode: 'shorten' }))
      expect(extra.error).toBeNull()
      expect((extra.data as { term_mode: string; after_payment: number }).term_mode).toBe('shorten')
      expect((extra.data as { after_payment: number }).after_payment).toBe(1)
      expect((await A.c.from('loan_extra_payments').select('term_mode').eq('plan_id', p.id)).data).toEqual([{ term_mode: 'shorten' }])
      expect(pay1).toBeTruthy()

      // The server schedule and the device schedule agree row by row (payment, interest, principal, balance).
      const device = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 1, amount: 2_000_000, mode: 'shorten' }] }).rows
      const s = await u.c.rpc('loan_schedule', { p_principal: 10_000_000, p_rate_bp: 1200, p_count: 12, p_method: 'annuity', p_extra_after: [1], p_extra_amount: [2_000_000], p_extra_mode: ['shorten'] })
      expect(s.error).toBeNull()
      const server = (s.data as { payment_minor: number; interest_minor: number; principal_minor: number; balance_minor: number }[]).map((r) => [Number(r.payment_minor), Number(r.interest_minor), Number(r.principal_minor), Number(r.balance_minor)])
      expect(server).toEqual(device.map((r) => [r.payment, r.interest, r.principal, r.balance]))
      expect(device.some((r) => r.payment === 0)).toBe(true) // the term really got shorter

      // The next confirmations record the interest of the shortened schedule (row 3 differs from the 'lower' schedule).
      const pay2 = await confirm(u, p.id, 2)
      const pay3 = await confirm(u, p.id, 3)
      expect((await interestOf(A, pay2))[0]?.amount_minor).toBe(device[1]!.interest)
      expect((await interestOf(A, pay3))[0]?.amount_minor).toBe(device[2]!.interest)
    })
  }

  it('an unknown term choice is refused, null and the default mean lower, and an outsider is denied', async () => {
    const p = await createPlan(A)
    expect((await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000, { mode: 'stretch' }))).error?.code).toBe('22023')
    expect((await O.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000, { mode: 'shorten' }))).error?.code).toBe('42501')
    const dflt = await A.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000))
    expect(dflt.error).toBeNull()
    expect((dflt.data as { term_mode: string }).term_mode).toBe('lower')
    const nul = await M.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1000, { mode: null }))
    expect(nul.error).toBeNull()
    expect((nul.data as { term_mode: string }).term_mode).toBe('lower')
    expect((await O.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data ?? []).toHaveLength(0)
  })

  for (const who of ['owner', 'member'] as const) {
    it(`undo-payoff safety for the ${who}: the partial extra cannot be deleted while the loan is paid off (MWL03)`, async () => {
      const u = who === 'owner' ? A : M
      const p = await createPlan(A, { principal: 5_000_000, count: 6 })
      const partialTx = crypto.randomUUID()
      const payoffTx = crypto.randomUUID()
      expect((await u.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1_000_000, { tx: partialTx }))).error).toBeNull()
      const payoff = await u.c.rpc('record_loan_extra_payment', extraArgs(p.id, 4_000_000, { tx: payoffTx }))
      expect(payoff.error).toBeNull()
      expect((payoff.data as { after_payment: number }).after_payment).toBe(0)

      expect((await del(u, partialTx)).error?.code).toBe('MWL03')
      expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(2) // the record stays
      expect((await A.c.from('transactions').select('id').eq('id', partialTx)).data).toHaveLength(1)

      expect((await del(u, payoffTx)).error).toBeNull() // the payoff first
      expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(1)
      expect((await del(u, partialTx)).error).toBeNull() // then the partial
      expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(0)
    })
  }

  it('MWL02 still refuses deleting an extra while a later payment is recorded', async () => {
    const p = await createPlan(A)
    const tx = crypto.randomUUID()
    expect((await M.c.rpc('record_loan_extra_payment', extraArgs(p.id, 1_000_000, { tx, mode: 'shorten' }))).error).toBeNull()
    const later = await confirm(M, p.id, 1)
    expect((await del(M, tx)).error?.code).toBe('MWL02')
    expect((await del(M, later)).error).toBeNull()
    expect((await del(M, tx)).error).toBeNull()
    expect((await A.c.from('loan_extra_payments').select('id').eq('plan_id', p.id)).data).toHaveLength(0)
  })
})
