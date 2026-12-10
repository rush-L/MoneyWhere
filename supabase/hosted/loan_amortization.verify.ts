// Hosted verification for spec 9.5 "Loan interest and amortization". NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/loan_amortization
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// The wallets and the test users are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { amortizationSchedule } from '../../src/domain/finance/amortization'
import { createInstallmentService } from '../../src/features/installments/installmentService'
import { parseLoanForm } from '../../src/features/installments/installments'
import { PaymentTakenError } from '../../src/features/offline/sync/errors'
import { createTransactionService } from '../../src/features/transactions/transactionService'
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
const tag = `mwb32loan${Date.now()}`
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

let A: U, M: U, F: U, O: U
let WA: string, WO: string, cash: string, loan: string, loanO: string, interest: string, interestO: string

const loanForm = (o: Partial<Parameters<typeof parseLoanForm>[0]> = {}) => {
  const r = parseLoanForm({ accountId: loan, principal: '100000', count: '12', firstDate: '2026-12-15', payFromId: cash, note: `${tag} car`, rate: '12', interestCategoryId: interest, ...o }, crypto.randomUUID())
  if (!r.ok) throw new Error(r.error)
  return r.value
}
const payment = (plan: string, n: number, amount = 888_488) =>
  ({ type: 'transfer', account_id: cash, destination_account_id: loan, category_id: null, amount_minor: amount, date: '2026-12-15', note: null, paid_by_user_id: null, installment_plan_id: plan, installment_number: n }) as never
const interestOf = async (u: U, paymentId: string) =>
  ((await u.c.from('transactions').select('id, account_id, category_id, type, amount_minor, note, created_by, paid_by_user_id, version').eq('interest_for_transaction_id', paymentId)).data ?? []) as {
    id: string; account_id: string; category_id: string; type: string; amount_minor: number; note: string; created_by: string; paid_by_user_id: string; version: number
  }[]

beforeAll(async () => {
  ;[A, M, F, O] = [await user('a'), await user('m'), await user('f'), await user('o')]
  WA = await wallet(A, `${tag} A`)
  WO = await wallet(O, `${tag} O`)
  await join(A, WA, M)
  await join(A, WA, F)
  expect((await F.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull() // F is now a former member
  cash = await account(A, WA, 'Cash', 'cash')
  loan = await account(A, WA, 'Car loan', 'loan')
  loanO = await account(O, WO, 'O loan', 'loan')
  interest = await category(A, WA, 'Loan interest')
  interestO = await category(O, WO, 'Loan interest')
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (O) await O.c.from('wallets').delete().eq('id', WO)
  for (const u of [A, M, F, O]) {
    if (!u) continue
    const r = await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
    if (r.error || !(r.data as { ok?: boolean } | null)?.ok) console.error(`[${tag}] test user ${u.id} was not deleted`, r.error ?? r.data)
  }
})

describe('loan schedules with a rate (hosted)', () => {
  it('a member creates one; the server stores the rate and category; a retry returns the same plan', async () => {
    const v = loanForm()
    const svc = createInstallmentService(M.c)
    const p = await svc.create(v)
    expect([p.created_by, p.annual_rate_bp, p.interest_category_id, p.payment_count]).toEqual([M.id, 1200, interest, 12])
    expect((await svc.create(v)).id).toBe(p.id)
    const sched = await M.c.rpc('loan_amortization_schedule', { p_principal: 10_000_000, p_rate_bp: 1200, p_count: 12 })
    expect((sched.data as { payment_minor: number }[]).map((r) => Number(r.payment_minor))).toEqual(amortizationSchedule(10_000_000, 1200, 12).rows.map((r) => r.payment))
  })

  it('confirming a payment records the scheduled interest once; deleting the payment deletes it', async () => {
    const p = await createInstallmentService(A.c).create(loanForm())
    const tx = createTransactionService(M.c)
    const pay = crypto.randomUUID()
    await tx.send(pay, M.id, payment(p.id, 1))
    await tx.send(pay, M.id, payment(p.id, 1)) // replay after a lost response: already there, nothing doubled
    await expect(createTransactionService(A.c).send(crypto.randomUUID(), A.id, payment(p.id, 1))).rejects.toBeInstanceOf(PaymentTakenError)
    const rows = await interestOf(A, pay)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ account_id: loan, category_id: interest, type: 'expense', amount_minor: 100_000, note: 'Interest · payment 1 of 12', created_by: M.id, paid_by_user_id: M.id })
    const version = ((await M.c.from('transactions').select('version').eq('id', pay).single()).data as { version: number }).version
    const del = await tx.mutate({ mutationId: crypto.randomUUID(), op: 'DELETE', id: pay, expectedVersion: version, payload: null, ownOnly: true })
    expect(del.status).toBe('APPLIED')
    expect(await interestOf(A, pay)).toHaveLength(0)
    expect((await A.c.from('transactions').select('id').eq('id', rows[0]!.id)).data).toEqual([])
  })

  it('the rate cannot change; another member cannot change the interest category; the creator can', async () => {
    const p = await createInstallmentService(M.c).create(loanForm())
    expect((await M.c.from('installment_plans').update({ annual_rate_bp: 100 }).eq('id', p.id)).error).toBeTruthy()
    const other = await category(A, WA, `${tag} other interest`)
    const byOwner = await A.c.from('installment_plans').update({ interest_category_id: other }).eq('id', p.id).select('id')
    expect(byOwner.data).toHaveLength(1)
    await expect(createInstallmentService(M.c).update(p.id, { note: p.note, pay_from_account_id: cash, interest_category_id: interest })).resolves.toBeUndefined()
    const byF = await F.c.from('installment_plans').update({ interest_category_id: other }).eq('id', p.id).select('id')
    expect(byF.data ?? []).toHaveLength(0)
  })

  it('a former member, an outsider and another wallet\'s category are refused', async () => {
    await expect(createInstallmentService(F.c).create(loanForm())).rejects.toThrow(/members of the wallet/)
    await expect(createInstallmentService(O.c).create(loanForm())).rejects.toThrow(/members of the wallet/)
    await expect(createInstallmentService(A.c).create(loanForm({ interestCategoryId: interestO }))).rejects.toThrow(/expense category of this wallet/)
    await expect(createInstallmentService(A.c).create(loanForm({ accountId: loanO }))).rejects.toThrow(/members of the wallet/)
    const p = await createInstallmentService(A.c).create(loanForm())
    await expect(createTransactionService(O.c).send(crypto.randomUUID(), O.id, payment(p.id, 2))).rejects.toBeTruthy()
    expect(await interestOf(A, crypto.randomUUID())).toHaveLength(0)
  })
})
