// Hosted verification for spec 9.3 / 9.5 / 9.6 split incomes and the split of a converted installment fee (migration 20261118000000_split_income).
// NOT part of `npm test` (touches the real dev project). DO NOT run against production. Written but not run with the migration; it needs it applied to DEV first.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/split_income
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users are removed at the end through delete_my_account, after their wallets are deleted.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { netBalances, pairBalances, type SplitData } from '../../src/domain/finance'
import { createInstallmentService } from '../../src/features/installments/installmentService'
import type { NewPlan } from '../../src/features/installments/installments'
import { createSplitService } from '../../src/features/split/splitService'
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
const tag = `mwsplitinc${Date.now()}`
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
let W: string, cash: string, cash2: string, card: string, food: string, fees: string, salary: string

const equal = (amount: number, users: string[]): SplitData => ({ method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: Math.floor(amount / users.length) + (i === 0 ? amount % users.length : 0) })) })
const income = (split?: SplitData, amount = 9_000, over: Partial<NewTransaction> = {}): NewTransaction => ({
  type: 'income', account_id: cash, destination_account_id: null, category_id: salary, amount_minor: amount, date: '2026-12-01', note: tag, ...(split ? { split } : {}), ...over,
})
const expense = (split?: SplitData, amount = 9_000): NewTransaction => ({ type: 'expense', account_id: cash, destination_account_id: null, category_id: food, amount_minor: amount, date: '2026-12-01', note: tag, ...(split ? { split } : {}) })
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string }) => e.code ?? e.message ?? 'ERR')
const shares = async (id: string | null | undefined) =>
  ((await A.c.from('transaction_split_shares').select('user_id, amount_minor').eq('transaction_id', id ?? '')).data ?? []) as { user_id: string; amount_minor: number }[]
const methodOf = async (id: string | null | undefined) => ((await A.c.from('transaction_splits').select('method').eq('transaction_id', id ?? '')).data as { method: string }[] | null)?.[0]?.method ?? null
const exists = async (table: string, id: string) => ((await A.c.from(table).select('id').eq('id', id)).data ?? []).length > 0
const sum = (s: { amount_minor: number }[]) => s.reduce((t, x) => t + x.amount_minor, 0)
const versionOf = async (id: string) => Number(((await A.c.from('transactions').select('version').eq('id', id).single()).data as { version: number }).version)
const mutate = async (id: string, payload: Record<string, unknown>) =>
  A.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: id, p_expected_version: await versionOf(id), p_payload: payload })
const asIncome = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: salary, type: 'income', amount_minor: 9_000, date: '2026-12-01', note: tag, ...o })
const asExpense = (o: Record<string, unknown> = {}) => ({ ...asIncome({ category_id: food, type: 'expense' }), ...o })

beforeAll(async () => {
  ;[A, B, C] = [await user('a'), await user('b'), await user('c')]
  W = await wallet(A, `${tag} A`)
  await join(A, W, B)
  await join(A, W, C)
  expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: W, p_mode: 'split' })).error).toBeNull()
  const mk = async (name: string, type: string) => {
    const id = crypto.randomUUID()
    const r = await A.c.from('accounts').insert({ id, wallet_id: W, name, type, opening_balance_minor: 0 })
    if (r.error) throw r.error
    return id
  }
  cash = await mk('Cash', 'cash')
  cash2 = await mk('Cash 2', 'cash')
  card = await mk('Card', 'credit_card')
  const cats = await A.c.from('categories').select('id, kind').eq('wallet_id', W)
  const list = cats.data as { id: string; kind: string }[]
  const expenseCats = list.filter((c) => c.kind === 'expense')
  food = expenseCats[0]!.id
  fees = expenseCats[1]?.id ?? food
  salary = list.find((c) => c.kind === 'income')!.id
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', W)
  for (const u of [A, B, C]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('split incomes on the hosted DEV project', () => {
  it('an income split equally: the receiver owes the others (nets and pairs from the service data)', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, income(equal(9_000, [A.id, B.id, C.id])))
    expect(await methodOf(id)).toBe('equal')
    const b = await createSplitService(B.c).baseline(W)
    const mine = b.expenses.filter((e) => e.id === id)
    expect(mine).toMatchObject([{ type: 'income', payer: A.id }])
    const nets = netBalances(mine, [])
    expect([nets.get(A.id), nets.get(B.id), nets.get(C.id)]).toEqual([-6_000, 3_000, 3_000]) // A received 9,000: owes B and C their 3,000
    expect(pairBalances(mine, [])).toEqual(expect.arrayContaining([{ a: expect.any(String), b: expect.any(String), amount: expect.any(Number) }]))
    expect(pairBalances(mine, []).reduce((t, p) => t + Math.abs(p.amount), 0)).toBe(6_000)
  })
  it('a split on a transfer is refused (MW013) and writes nothing', async () => {
    const id = crypto.randomUUID()
    const t: NewTransaction = { type: 'transfer', account_id: cash, destination_account_id: cash2, category_id: null, amount_minor: 1_000, date: '2026-12-01', note: tag, split: equal(1_000, [A.id, B.id]) }
    expect(await code(createTransactionService(A.c).send(id, A.id, t))).toMatch(/MW013|cannot be split/)
    expect(await exists('transactions', id)).toBe(false)
  })
  it('an edit to a transfer with a split is refused too (MW013)', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, income(equal(9_000, [A.id, B.id])))
    const r = await mutate(id, { account_id: cash, destination_account_id: cash2, category_id: null, type: 'transfer', amount_minor: 9_000, date: '2026-12-01', note: tag, split: equal(9_000, [A.id, B.id]) })
    expect(r.error?.code).toBe('MW013')
    expect(await methodOf(id)).toBe('equal')
  })
  it('expense to income without a split removes it; with a split it is stored and checked against current members', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, expense(equal(9_000, [A.id, B.id, C.id])))
    expect((await mutate(id, asIncome())).data).toMatchObject({ status: 'APPLIED' })
    expect(await methodOf(id)).toBeNull()
    expect(await shares(id)).toEqual([])
    const id2 = crypto.randomUUID()
    await createTransactionService(A.c).send(id2, A.id, expense())
    expect((await mutate(id2, asIncome({ split: equal(9_000, [A.id, B.id]) }))).data).toMatchObject({ status: 'APPLIED' })
    expect(sum(await shares(id2))).toBe(9_000)
    expect((await mutate(id2, asExpense({ split: equal(9_000, [A.id, B.id]) }))).data).toMatchObject({ status: 'APPLIED' }) // and back
    const stranger = await user('x')
    expect((await mutate(id2, asIncome({ split: equal(9_000, [A.id, stranger.id]) }))).error?.code).toBe('MW011')
    await stranger.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
  })
  it('a same-type income edit keeps the split when the key is absent, and a bad sum is refused (MW012)', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, income(equal(9_000, [A.id, B.id])))
    expect((await mutate(id, asIncome({ note: `${tag} edited` }))).data).toMatchObject({ status: 'APPLIED' })
    expect(await shares(id)).toHaveLength(2)
    expect((await mutate(id, asIncome({ split: equal(8_000, [A.id, B.id]) }))).error?.code).toBe('MW012')
  })
})

describe('recurring income template on the hosted DEV project', () => {
  const rule = (over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(), type: 'income', amount_minor: 9_000, account_id: cash, destination_account_id: null, category_id: salary, paid_by_user_id: null,
    note: tag, frequency: 'monthly', interval_count: 1, start_date: '2026-12-01', end_date: null, ...over,
  })
  const insertRule = async (r: Record<string, unknown>) => (await A.c.from('recurring_rules').insert(r)).error?.code ?? null
  it('an income rule stores its template; a transfer rule with one is refused', async () => {
    const r = rule({ split_template: equal(9_000, [A.id, B.id, C.id]) })
    expect(await insertRule(r)).toBeNull()
    expect(((await A.c.from('recurring_rules').select('split_template').eq('id', r.id).single()).data as { split_template: SplitData }).split_template.shares).toHaveLength(3)
    expect(await insertRule(rule({ type: 'transfer', category_id: null, destination_account_id: cash2, split_template: equal(9_000, [A.id]) }))).toBe('MW013')
  })
  it('an expense-to-income change clears the template when the client clears it', async () => {
    const r = rule({ type: 'expense', category_id: food, split_template: equal(9_000, [A.id, B.id]) })
    expect(await insertRule(r)).toBeNull()
    expect((await A.c.from('recurring_rules').update({ type: 'income', category_id: salary, split_template: null }).eq('id', r.id)).error).toBeNull()
    expect(((await A.c.from('recurring_rules').select('split_template').eq('id', r.id).single()).data as { split_template: unknown }).split_template).toBeNull()
  })
})

describe('the fee of a converted expense on the hosted DEV project', () => {
  const convertPlan = (existing: string, feeSplit: SplitData | null, fee = 1_000): NewPlan => ({
    planId: crypto.randomUUID(), accountId: card, payFromId: null, principal: null, fee, count: 3, firstDate: '2026-12-31', note: tag, existingPurchaseId: existing, newPurchase: null,
    feeTransactionId: crypto.randomUUID(), feeCategoryId: fees, purchaseSplit: null, feeSplit,
  })
  const onCard = async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, { ...expense(equal(9_000, [A.id, B.id])), account_id: card })
    return id
  }
  it('stores the fee split with the plan and leaves the expense split as it is', async () => {
    const e = await onCard()
    const p = convertPlan(e, equal(1_000, [A.id, B.id, C.id]))
    await createInstallmentService(A.c).create(p)
    expect(sum(await shares(p.feeTransactionId))).toBe(1_000)
    expect(await shares(e)).toHaveLength(2)
  })
  it('an invalid fee split rolls back everything: no plan, no fee, no shares', async () => {
    const e = await onCard()
    const p = convertPlan(e, equal(999, [A.id, B.id]))
    await expect(createInstallmentService(A.c).create(p)).rejects.toThrow()
    expect(await exists('installment_plans', p.planId)).toBe(false)
    expect(await exists('transactions', p.feeTransactionId!)).toBe(false)
    expect(await shares(p.feeTransactionId)).toEqual([])
  })
})
