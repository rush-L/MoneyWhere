// Hosted verification for spec 9.5 (Installments and loan schedules). NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/installments
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createInstallmentService } from '../../src/features/installments/installmentService'
import type { NewPlan } from '../../src/features/installments/installments'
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
const tag = `mwinst${Date.now()}`
const PW = `Tx!${Math.random().toString(36).slice(2)}Aa1`
const anon = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
type U = { c: SupabaseClient; id: string }
async function user(n: string): Promise<U> {
  const c = anon()
  const { data, error } = await c.auth.signUp({ email: `reambillo.russel+${tag}${n}@gmail.com`, password: PW })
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

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, card: string, loan: string, food: string

const cardPlan = (over: Partial<NewPlan> = {}): NewPlan => ({
  planId: crypto.randomUUID(),
  accountId: card,
  payFromId: cash,
  principal: 1_000_000,
  fee: 30_000,
  count: 3,
  firstDate: '2026-12-15',
  note: `${tag} laptop`,
  existingPurchaseId: null,
  newPurchase: { id: crypto.randomUUID(), categoryId: food, date: '2026-11-20', note: null, paidBy: null },
  feeTransactionId: crypto.randomUUID(),
  feeCategoryId: food,
  ...over,
})
const payment = (plan: string, n: number, amount = 343_333) =>
  ({ type: 'transfer', account_id: cash, destination_account_id: card, category_id: null, amount_minor: amount, date: '2026-12-15', note: null, paid_by_user_id: null, installment_plan_id: plan, installment_number: n }) as never

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  cash = await account(A, WA, 'Cash', 'cash')
  card = await account(A, WA, 'Card', 'credit_card')
  loan = await account(A, WA, 'Loan', 'loan')
  food = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Food').single()).data!.id
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (D) await D.c.from('wallets').delete().eq('id', WD)
})

describe('installments on the hosted DEV project', () => {
  it('a member creates a card plan: purchase, fee and plan in one call; a retry returns the same plan', async () => {
    const input = cardPlan()
    const svc = createInstallmentService(B.c)
    const p = await svc.create(input)
    expect([p.created_by, p.principal_minor, p.fee_minor, p.payment_count]).toEqual([B.id, 1_000_000, 30_000, 3])
    const rows = (await B.c.from('transactions').select('id, type, amount_minor').in('id', [input.newPurchase!.id, input.feeTransactionId!])).data!
    expect(rows.map((r) => r.amount_minor).sort((x, y) => x - y)).toEqual([30_000, 1_000_000])
    expect((await svc.create(input)).id).toBe(p.id) // idempotent
    expect((await B.c.from('transactions').select('id').in('id', [input.newPurchase!.id, input.feeTransactionId!])).data).toHaveLength(2)
  })

  it('a bad fee category leaves nothing behind', async () => {
    const salary = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('kind', 'income').limit(1).single()).data!.id
    const input = cardPlan({ feeCategoryId: salary })
    await expect(createInstallmentService(A.c).create(input)).rejects.toThrow()
    expect((await A.c.from('installment_plans').select('id').eq('id', input.planId)).data).toHaveLength(0)
    expect((await A.c.from('transactions').select('id').eq('id', input.newPurchase!.id)).data).toHaveLength(0)
  })

  it('converting an existing card expense, and a loan schedule with no purchase', async () => {
    const e = crypto.randomUUID()
    await createTransactionService(A.c).send(e, A.id, { type: 'expense', account_id: card, destination_account_id: null, category_id: food, amount_minor: 250_000, date: '2026-11-25', note: null, paid_by_user_id: null } as never)
    const p = await createInstallmentService(A.c).create(cardPlan({ principal: null, fee: 0, feeTransactionId: null, feeCategoryId: null, newPurchase: null, existingPurchaseId: e }))
    expect([p.principal_minor, p.purchase_transaction_id]).toEqual([250_000, e])
    const l = await createInstallmentService(B.c).create(cardPlan({ accountId: loan, principal: 5_000_000, fee: 0, count: 12, feeTransactionId: null, feeCategoryId: null, newPurchase: null }))
    expect([l.purchase_transaction_id, l.fee_transaction_id, l.fee_minor]).toEqual([null, null, 0])
  })

  it('outsiders, former members and anon can neither read, create nor change plans', async () => {
    const p = await createInstallmentService(A.c).create(cardPlan())
    for (const c of [C.c, D.c, anon()]) {
      expect((await c.from('installment_plans').select('id').eq('id', p.id)).data ?? []).toHaveLength(0)
      expect((await c.from('installment_plans').update({ note: 'x' }).eq('id', p.id).select('id')).data ?? []).toHaveLength(0)
    }
    await expect(createInstallmentService(D.c).create(cardPlan())).rejects.toThrow()
    await expect(createInstallmentService(C.c).create(cardPlan())).rejects.toThrow()
    expect((await anon().rpc('create_installment_plan', { p_plan_id: crypto.randomUUID(), p_account_id: card, p_principal_minor: 1, p_payment_count: 2, p_first_payment_date: '2026-12-01' })).error).not.toBeNull()
    expect((await A.c.from('installment_plans').insert({ id: crypto.randomUUID(), account_id: loan, principal_minor: 1, payment_count: 2, first_payment_date: '2026-12-01' })).error).not.toBeNull()
  })

  it('a member manages only their own plan; the owner manages all; fixed fields stay fixed', async () => {
    const own = await createInstallmentService(B.c).create(cardPlan())
    const owners = await createInstallmentService(A.c).create(cardPlan())
    await createInstallmentService(B.c).update(own.id, { note: `${tag} renamed`, pay_from_account_id: cash })
    await expect(createInstallmentService(B.c).setEnded(owners.id, true)).rejects.toThrow()
    await createInstallmentService(A.c).setEnded(own.id, true)
    await createInstallmentService(A.c).setEnded(own.id, false)
    expect((await B.c.from('installment_plans').update({ payment_count: 6 }).eq('id', own.id)).error).not.toBeNull()
  })

  it('confirming: any member records a linked payment once; a second is PaymentTakenError; the link is immutable; a deleted plan keeps the payment', async () => {
    const p = await createInstallmentService(A.c).create(cardPlan())
    const t1 = crypto.randomUUID()
    await createTransactionService(B.c).send(t1, B.id, payment(p.id, 1))
    await expect(createTransactionService(A.c).send(crypto.randomUUID(), A.id, payment(p.id, 1))).rejects.toBeInstanceOf(PaymentTakenError)
    expect((await D.c.from('transactions').insert({ id: crypto.randomUUID(), type: 'transfer', account_id: cash, destination_account_id: card, amount_minor: 1, date: '2026-12-15', installment_plan_id: p.id, installment_number: 2 })).error).not.toBeNull()
    expect((await B.c.from('transactions').insert({ id: crypto.randomUUID(), type: 'transfer', account_id: cash, destination_account_id: card, amount_minor: 1, date: '2026-12-15', installment_plan_id: p.id, installment_number: 4 })).error).not.toBeNull() // outside 1..3
    expect((await B.c.from('transactions').update({ installment_number: 2 }).eq('id', t1)).error).not.toBeNull()
    await createInstallmentService(A.c).remove(p.id)
    const kept = (await B.c.from('transactions').select('installment_plan_id, installment_number').eq('id', t1).single()).data!
    expect(kept).toEqual({ installment_plan_id: null, installment_number: 1 })
    const late = crypto.randomUUID()
    await createTransactionService(B.c).send(late, B.id, payment(p.id, 2)) // replay for a deleted plan: recorded without the link
    expect((await B.c.from('transactions').select('installment_plan_id').eq('id', late).single()).data!.installment_plan_id).toBeNull()
  })

  it('an account used by a plan cannot be deleted', async () => {
    const acc = await account(A, WA, 'Loan 2', 'loan')
    const p = await createInstallmentService(A.c).create(cardPlan({ accountId: acc, principal: 100_000, fee: 0, feeTransactionId: null, feeCategoryId: null, newPurchase: null }))
    expect((await A.c.from('accounts').delete().eq('id', acc)).error).not.toBeNull()
    await createInstallmentService(A.c).remove(p.id)
    expect((await A.c.from('accounts').delete().eq('id', acc)).error).toBeNull()
  })
})
