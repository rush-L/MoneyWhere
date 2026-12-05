// Installments and loan schedules (spec section 9.5). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let bank: string
let card: string
let card2: string
let loan: string
let accX: string
let cardX: string
let food: string
let foodX: string
let fees: string
let salary: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const q = <T extends object>(uid: string | null, sql: string, args: unknown[] = []) => as(uid, () => db.query<T>(sql, args)).then((r) => r.rows)
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)

type PlanOpts = {
  id?: string
  account?: string
  principal?: number | null
  count?: number
  first?: string
  fee?: number
  payFrom?: string | null
  note?: string | null
  existing?: string | null
  newPurchase?: string | null
  purchaseCategory?: string | null
  purchaseDate?: string | null
  purchaseNote?: string | null
  paidBy?: string | null
  feeId?: string | null
  feeCategory?: string | null
}
type PlanRow = {
  id: string; wallet_id: string; account_id: string; pay_from_account_id: string | null; principal_minor: string; fee_minor: string; payment_count: number
  first_payment_date: string; note: string | null; purchase_transaction_id: string | null; fee_transaction_id: string | null; ended_at: string | null; created_by: string | null
}
/** The RPC, with a card purchase (a) by default: new purchase of 10000.00 on `card`, fee 300.00, 3 payments. */
const createPlan = (uid: string | null, o: PlanOpts = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const fee = o.fee ?? 0
  const v = {
    id, account: o.account ?? card, principal: o.principal === undefined ? 1000000 : o.principal, count: o.count ?? 3, first: o.first ?? '2026-11-15', fee,
    payFrom: o.payFrom ?? null, note: o.note ?? null, existing: o.existing ?? null,
    newPurchase: o.newPurchase === undefined ? (o.existing ? null : crypto.randomUUID()) : o.newPurchase,
    purchaseCategory: o.purchaseCategory === undefined ? (o.existing ? null : food) : o.purchaseCategory,
    purchaseDate: o.purchaseDate === undefined ? (o.existing ? null : '2026-10-20') : o.purchaseDate,
    purchaseNote: o.purchaseNote ?? 'Laptop', paidBy: o.paidBy ?? null,
    feeId: o.feeId === undefined ? (fee > 0 ? crypto.randomUUID() : null) : o.feeId,
    feeCategory: o.feeCategory === undefined ? (fee > 0 ? fees : null) : o.feeCategory,
  }
  return as(uid, () =>
    db.query<PlanRow>(
      `select * from public.create_installment_plan(p_plan_id => $1, p_account_id => $2, p_principal_minor => $3, p_payment_count => $4, p_first_payment_date => $5,
         p_fee_minor => $6, p_pay_from_account_id => $7, p_note => $8, p_existing_purchase_id => $9, p_new_purchase_id => $10, p_purchase_category_id => $11,
         p_purchase_date => $12, p_purchase_note => $13, p_purchase_paid_by => $14, p_fee_transaction_id => $15, p_fee_category_id => $16)`,
      [v.id, v.account, v.principal, v.count, v.first, v.fee, v.payFrom, v.note, v.existing, v.newPurchase, v.purchaseCategory, v.purchaseDate, v.purchaseNote, v.paidBy, v.feeId, v.feeCategory],
    ),
  ).then((r) => ({ plan: r.rows[0]!, ...v }))
}
/** A loan schedule (c). */
const createLoan = (uid: string | null, o: PlanOpts = {}) => createPlan(uid, { account: loan, newPurchase: null, purchaseCategory: null, purchaseDate: null, ...o })
const plan = (id: string) => db.query<PlanRow>(`select * from public.installment_plans where id = $1`, [id]).then((r) => r.rows[0])
const updatePlan = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.installment_plans set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)
const deletePlan = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.installment_plans where id = $1`, [id])).then((r) => r.affectedRows)

/** Direct client INSERT of a transaction (the expense and the confirm path). */
const addExpense = (uid: string | null, o: { id?: string; account?: string; amount?: number; date?: string; type?: string; category?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'expense'
  const cols: Record<string, unknown> = { id, account_id: o.account ?? card, type, amount_minor: o.amount ?? 500000, date: o.date ?? '2026-10-21' }
  if (type === 'expense') cols.category_id = o.category ?? food
  if (type === 'income') cols.category_id = salary
  if (type === 'transfer') cols.destination_account_id = bank
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
const confirm = (uid: string | null, planId: string | null, number: number | null, o: { id?: string; account?: string; dest?: string | null; type?: string; from?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'transfer'
  const cols: Record<string, unknown> = { id, account_id: o.from ?? cash, type, amount_minor: 333333, date: '2026-11-15' }
  if (type === 'transfer') cols.destination_account_id = o.dest === undefined ? card : o.dest
  if (type === 'expense') cols.category_id = o.category ?? food
  if (planId !== null || number !== null) {
    cols.installment_plan_id = planId
    cols.installment_number = number
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type TxRow = { id: string; installment_plan_id: string | null; installment_number: number | null; created_by: string | null; version: string; amount_minor: string; type: string; paid_by_user_id: string | null }
const tx = (id: string) => db.query<TxRow>(`select id, installment_plan_id, installment_number, created_by, version, amount_minor, type, paid_by_user_id from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])
const edit = async (uid: string | null, id: string, p: Record<string, unknown>) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)]),
  ).then((r) => r.rows[0]!.r)
}
const del = async (uid: string | null, id: string) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false) as r`, [crypto.randomUUID(), id, v]),
  ).then((r) => r.rows[0]!.r)
}
const count = (sql: string, args: unknown[] = []) => db.query<{ n: string }>(sql, args).then((r) => Number(r.rows[0]!.n))

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema realtime; create table realtime.messages (topic text, extension text); alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as $$ select 1 $$;
    grant usage on schema realtime to authenticated; grant select on realtime.messages to authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated, public;
  `)
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  for (const u of [A, B, C, X, L, R]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, R]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  bank = await acc(A, WA, 'Bank', 'bank')
  card = await acc(A, WA, 'Visa', 'credit_card')
  card2 = await acc(A, WA, 'Mastercard', 'credit_card')
  loan = await acc(A, WA, 'Car loan', 'loan')
  accX = await acc(X, WX, 'X cash')
  cardX = await acc(X, WX, 'X card', 'credit_card')
  food = await cat(WA, 'Groceries')
  foodX = await cat(WX, 'Groceries')
  salary = await cat(WA, 'Salary')
  fees = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Card fees') returning id`, [WA])).then((r) => r.rows[0]!.id)
})

describe('create via the RPC: the three paths', () => {
  it('the owner creates a card plan with a new purchase and a fee; everything is recorded and linked', async () => {
    const { plan: p, newPurchase, feeId } = await createPlan(A, { fee: 30000, payFrom: cash, note: 'Laptop' })
    expect([p.created_by, p.wallet_id, p.account_id, p.pay_from_account_id]).toEqual([A, WA, card, cash])
    expect([p.principal_minor, p.fee_minor, p.payment_count, p.purchase_transaction_id, p.fee_transaction_id]).toEqual([1000000, 30000, 3, newPurchase, feeId])
    const purchase = (await tx(newPurchase!))!
    const fee = (await tx(feeId!))!
    expect([purchase.type, purchase.amount_minor, purchase.created_by, purchase.paid_by_user_id]).toEqual(['expense', 1000000, A, A])
    expect([fee.type, fee.amount_minor, fee.created_by]).toEqual(['expense', 30000, A])
    expect((await db.query<{ date: string }>(`select date::text from public.transactions where id = $1`, [feeId])).rows[0]!.date).toBe('2026-10-20')
    // the purchase and fee are linked from the plan, not by a link column
    expect([purchase.installment_plan_id, fee.installment_plan_id]).toEqual([null, null])
  })
  it('a member creates a card plan without a fee; created_by is the member and the payer is the one chosen', async () => {
    const { plan: p, newPurchase } = await createPlan(B, { paidBy: C })
    expect(p.created_by).toBe(B)
    expect(p.fee_transaction_id).toBeNull()
    const t = (await tx(newPurchase!))!
    expect([t.created_by, t.paid_by_user_id]).toEqual([B, C])
  })
  it('converting an existing card expense: principal and purchase date come from it', async () => {
    const e = await addExpense(B, { amount: 777700, date: '2026-10-25' })
    const { plan: p, feeId } = await createPlan(C, { existing: e, principal: null, fee: 7700, first: '2026-10-25' })
    expect([p.principal_minor, p.purchase_transaction_id, p.created_by]).toEqual([777700, e, C])
    const fee = (await db.query<{ date: string; paid_by_user_id: string; created_by: string }>(`select date::text, paid_by_user_id, created_by from public.transactions where id = $1`, [feeId])).rows[0]!
    expect(fee).toEqual({ date: '2026-10-25', paid_by_user_id: B, created_by: C }) // dated the purchase, payer follows the purchase
  })
  it('a loan schedule records no purchase and no fee', async () => {
    const before = await count(`select count(*) n from public.transactions where wallet_id = $1`, [WA])
    const { plan: p } = await createLoan(B, { principal: 5000000, count: 12, first: '2026-12-01', payFrom: bank })
    expect([p.account_id, p.purchase_transaction_id, p.fee_transaction_id, p.fee_minor]).toEqual([loan, null, null, 0])
    expect(await count(`select count(*) n from public.transactions where wallet_id = $1`, [WA])).toBe(before)
  })
  it('the first payment may equal the purchase date but not precede it', async () => {
    await createPlan(A, { purchaseDate: '2026-10-20', first: '2026-10-20' })
    await expect(createPlan(A, { purchaseDate: '2026-10-20', first: '2026-10-19' })).rejects.toMatchObject({ code: 'MW006' })
  })
})

describe('create: refusals and atomicity', () => {
  it('a bad fee category leaves no purchase, no fee and no plan', async () => {
    const id = crypto.randomUUID()
    const purchase = crypto.randomUUID()
    const feeId = crypto.randomUUID()
    await expect(createPlan(A, { id, newPurchase: purchase, feeId, fee: 100, feeCategory: salary })).rejects.toMatchObject({ code: 'MW001' }) // an income category
    expect(await plan(id)).toBeUndefined()
    expect(await tx(purchase)).toBeUndefined()
    expect(await tx(feeId)).toBeUndefined()
  })
  it('a fee category from another wallet leaves nothing', async () => {
    const id = crypto.randomUUID()
    const purchase = crypto.randomUUID()
    await expect(createPlan(A, { id, newPurchase: purchase, fee: 100, feeCategory: foodX })).rejects.toThrow()
    expect(await plan(id)).toBeUndefined()
    expect(await tx(purchase)).toBeUndefined()
  })
  it('a failing plan insert (principal + fee over the safe range) rolls back the purchase', async () => {
    const id = crypto.randomUUID()
    const purchase = crypto.randomUUID()
    await expect(createPlan(A, { id, newPurchase: purchase, principal: 9007199254740991, fee: 1, feeId: crypto.randomUUID(), feeCategory: fees })).rejects.toThrow()
    expect(await tx(purchase)).toBeUndefined()
    expect(await plan(id)).toBeUndefined()
  })
  it('refuses bad counts, amounts and note length', async () => {
    await expect(createPlan(A, { count: 1 })).rejects.toThrow()
    await expect(createPlan(A, { count: 61 })).rejects.toThrow()
    await expect(createPlan(A, { principal: 0 })).rejects.toThrow()
    await expect(createPlan(A, { note: 'x'.repeat(501) })).rejects.toThrow()
    await expect(createPlan(A, { fee: -1, feeId: null, feeCategory: null })).rejects.toThrow()
    expect((await createPlan(A, { count: 60 })).plan.payment_count).toBe(60)
    expect((await createPlan(A, { count: 2, principal: 9007199254740991 })).plan.principal_minor).toBe(9007199254740991)
  })
  it('a fee needs its expense id and category, and no fee takes none', async () => {
    await expect(createPlan(A, { fee: 100, feeId: null, feeCategory: fees })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { fee: 100, feeId: crypto.randomUUID(), feeCategory: null })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { fee: 0, feeId: crypto.randomUUID(), feeCategory: fees })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('a loan schedule with a fee, or with a purchase, is refused', async () => {
    await expect(createLoan(A, { fee: 100, feeId: crypto.randomUUID(), feeCategory: fees })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createLoan(A, { newPurchase: crypto.randomUUID(), purchaseCategory: food, purchaseDate: '2026-10-20' })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('other account types are refused (cash, bank)', async () => {
    await expect(createPlan(A, { account: cash })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { account: bank })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('a card plan needs a purchase; both a new and an existing one is refused', async () => {
    await expect(createPlan(A, { newPurchase: null, purchaseCategory: null, purchaseDate: null })).rejects.toMatchObject({ code: 'MW006' })
    const e = await addExpense(A)
    await expect(createPlan(A, { existing: e, newPurchase: crypto.randomUUID(), principal: null })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('converting an income, a transfer, an expense on another account type, another wallet, or one already in a plan is refused', async () => {
    const income = await addExpense(A, { type: 'income', account: cash })
    const transfer = await addExpense(A, { type: 'transfer', account: cash })
    const onCash = await addExpense(A, { account: cash })
    const onOtherCard = await addExpense(A, { account: card2 })
    const inX = await addExpense(X, { account: cardX, category: foodX })
    for (const e of [income, transfer, onCash, onOtherCard, inX]) await expect(createPlan(A, { existing: e, principal: null })).rejects.toMatchObject({ code: 'MW006' })
    // an income / transfer cannot even sit on the card; the card expense of another card is refused for this card
    const ok = await addExpense(A)
    await createPlan(A, { existing: ok, principal: null })
    await expect(createPlan(B, { existing: ok, principal: null })).rejects.toMatchObject({ code: 'MW006' }) // already in a plan
    await expect(createPlan(A, { existing: crypto.randomUUID(), principal: null })).rejects.toMatchObject({ code: 'MW006' }) // unknown
    // another plan's fee expense cannot start a plan of its own
    const { feeId } = await createPlan(A, { fee: 500 })
    await expect(createPlan(A, { existing: feeId!, principal: null })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('a wrong principal for an existing expense is refused', async () => {
    const e = await addExpense(A, { amount: 12300 })
    await expect(createPlan(A, { existing: e, principal: 999 })).rejects.toMatchObject({ code: 'MW006' })
    expect((await createPlan(A, { existing: e, principal: 12300 })).plan.principal_minor).toBe(12300)
  })
  it('Pay from must be an asset account of the same wallet', async () => {
    await expect(createPlan(A, { payFrom: card2 })).rejects.toThrow()
    await expect(createPlan(A, { payFrom: loan })).rejects.toThrow()
    await expect(createPlan(A, { payFrom: accX })).rejects.toThrow()
    expect((await createPlan(A, { payFrom: bank })).plan.pay_from_account_id).toBe(bank)
  })
  it('a payer who is not a member is refused and leaves nothing', async () => {
    const id = crypto.randomUUID()
    const purchase = crypto.randomUUID()
    await expect(createPlan(A, { id, newPurchase: purchase, paidBy: X })).rejects.toMatchObject({ code: '42501' })
    expect(await plan(id)).toBeUndefined()
    expect(await tx(purchase)).toBeUndefined()
  })
  it('non-member, anon, a former member and a removed member cannot call it; another wallet\'s account is refused', async () => {
    const purchase = crypto.randomUUID()
    await expect(createPlan(X, { newPurchase: purchase })).rejects.toMatchObject({ code: '42501' })
    await expect(createPlan(null, { newPurchase: purchase })).rejects.toThrow(/permission denied/)
    await expect(createPlan(A, { account: cardX, newPurchase: purchase, purchaseCategory: foodX })).rejects.toMatchObject({ code: '42501' })
    expect(await tx(purchase)).toBeUndefined()
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    await expect(createPlan(L, { newPurchase: purchase })).rejects.toMatchObject({ code: '42501' })
    await expect(createPlan(R, { newPurchase: purchase })).rejects.toMatchObject({ code: '42501' })
    await expect(createPlan(X, { account: loan, newPurchase: null, purchaseCategory: null, purchaseDate: null })).rejects.toMatchObject({ code: '42501' })
    expect(await tx(purchase)).toBeUndefined()
  })
  it('an unknown account is refused like a non-member', async () => {
    await expect(createPlan(A, { account: crypto.randomUUID() })).rejects.toMatchObject({ code: '42501' })
  })
})

describe('create: idempotent retry', () => {
  it('the same call again returns the plan and writes nothing', async () => {
    const first = await createPlan(B, { fee: 300, note: 'Phone', payFrom: cash })
    const before = await count(`select count(*) n from public.transactions where wallet_id = $1`, [WA])
    const again = await createPlan(B, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 300, note: 'Phone', payFrom: cash })
    expect(again.plan.id).toBe(first.plan.id)
    expect(await count(`select count(*) n from public.transactions where wallet_id = $1`, [WA])).toBe(before)
    expect(await count(`select count(*) n from public.installment_plans where id = $1`, [first.id])).toBe(1)
  })
  it('the same plan id with other inputs, or from another member, is refused', async () => {
    const first = await createPlan(B, { fee: 300 })
    await expect(createPlan(B, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 300, count: 4 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(B, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 300, principal: 1 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(C, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 300 })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 300 })).rejects.toMatchObject({ code: 'MW006' })
  })
  it('a retry for a plan in a wallet the caller is not in is refused', async () => {
    const first = await createPlan(B)
    await expect(createPlan(X, { id: first.id, newPurchase: first.newPurchase })).rejects.toMatchObject({ code: '42501' })
  })
  it('a retry after the purchase was deleted still finds the plan', async () => {
    const first = await createPlan(B)
    await del(B, first.newPurchase!)
    const again = await createPlan(B, { id: first.id, newPurchase: first.newPurchase })
    expect(again.plan.id).toBe(first.id)
    expect(await tx(first.newPurchase!)).toBeUndefined()
  })
})

describe('plans: read, update, delete', () => {
  it('members read plans; non-member, anon, former members see nothing or are denied', async () => {
    const { plan: p } = await createPlan(A)
    for (const u of [A, B, C]) expect((await q(u, 'select id from public.installment_plans where id = $1', [p.id])).length).toBe(1)
    expect(await q(X, 'select id from public.installment_plans where id = $1', [p.id])).toEqual([])
    await expect(q(null, 'select id from public.installment_plans')).rejects.toThrow(/permission denied/)
    for (const u of [L, R]) {
      expect(await q(u, 'select id from public.installment_plans where id = $1', [p.id])).toEqual([])
      expect(await updatePlan(u, p.id, `note = 'x'`)).toBe(0)
      expect(await deletePlan(u, p.id)).toBe(0)
    }
  })
  it('no client can insert a plan directly', async () => {
    await expect(as(A, () => db.query(`insert into public.installment_plans (id, account_id, principal_minor, payment_count, first_payment_date) values (gen_random_uuid(), $1, 100, 3, '2026-11-01')`, [loan]))).rejects.toThrow(/permission denied/)
    await expect(as(null, () => db.query(`insert into public.installment_plans (id, account_id, principal_minor, payment_count, first_payment_date) values (gen_random_uuid(), $1, 100, 3, '2026-11-01')`, [loan]))).rejects.toThrow(/permission denied/)
  })
  it('the creator changes note, Pay from and ends/resumes their own plan', async () => {
    const { plan: p } = await createPlan(B)
    expect(await updatePlan(B, p.id, `note = 'Renamed', pay_from_account_id = $2`, [bank])).toBe(1)
    expect([(await plan(p.id))!.note, (await plan(p.id))!.pay_from_account_id]).toEqual(['Renamed', bank])
    expect(await updatePlan(B, p.id, `ended_at = '2020-01-01T00:00:00Z'`)).toBe(1)
    const ended = (await plan(p.id))!.ended_at
    expect(ended).not.toBeNull()
    expect(new Date(ended!).getFullYear()).toBeGreaterThan(2020) // server time, not the client's value
    expect(await updatePlan(B, p.id, `ended_at = null`)).toBe(1)
    expect((await plan(p.id))!.ended_at).toBeNull()
    expect(await updatePlan(B, p.id, `pay_from_account_id = null`)).toBe(1)
  })
  it('Pay from on update must be an asset account', async () => {
    const { plan: p } = await createPlan(B)
    await expect(updatePlan(B, p.id, `pay_from_account_id = $2`, [card2])).rejects.toThrow()
  })
  it('a member cannot change, end or delete another member\'s plan; any other member gets 0 rows', async () => {
    const { plan: p } = await createPlan(B)
    expect(await updatePlan(C, p.id, `note = 'hijack'`)).toBe(0)
    expect(await updatePlan(C, p.id, `ended_at = now()`)).toBe(0)
    expect(await deletePlan(C, p.id)).toBe(0)
    expect(await updatePlan(X, p.id, `note = 'hijack'`)).toBe(0)
    expect(await deletePlan(X, p.id)).toBe(0)
    await expect(updatePlan(null, p.id, `note = 'x'`)).rejects.toThrow(/permission denied/)
    await expect(deletePlan(null, p.id)).rejects.toThrow(/permission denied/)
    expect((await plan(p.id))!.note).toBeNull()
  })
  it('the owner manages every plan', async () => {
    const { plan: p } = await createPlan(B)
    expect(await updatePlan(A, p.id, `note = 'owner'`)).toBe(1)
    expect(await updatePlan(A, p.id, `ended_at = now()`)).toBe(1)
    expect(await deletePlan(A, p.id)).toBe(1)
  })
  it('the fixed fields cannot be updated, by grant', async () => {
    const { plan: p } = await createPlan(A, { fee: 100 })
    for (const set of [`account_id = '${card2}'`, `principal_minor = 5`, `fee_minor = 5`, `payment_count = 4`, `first_payment_date = '2027-01-01'`, `wallet_id = '${WX}'`, `created_by = '${B}'`, `purchase_transaction_id = null`, `fee_transaction_id = null`]) {
      await expect(updatePlan(A, p.id, set)).rejects.toThrow(/permission denied/)
    }
  })
  it('the fixed fields are also guarded by a trigger (even for the table owner path)', async () => {
    const { plan: p } = await createPlan(A, { fee: 100 })
    await expect(db.query(`update public.installment_plans set payment_count = 4 where id = $1`, [p.id])).rejects.toMatchObject({ code: '42501' })
    await expect(db.query(`update public.installment_plans set principal_minor = 4 where id = $1`, [p.id])).rejects.toMatchObject({ code: '42501' })
    await expect(db.query(`update public.installment_plans set account_id = $2 where id = $1`, [p.id, card2])).rejects.toMatchObject({ code: '42501' })
    await expect(db.query(`update public.installment_plans set purchase_transaction_id = $2 where id = $1`, [p.id, await addExpense(A)])).rejects.toMatchObject({ code: '42501' })
  })
  it('deleting a plan never deletes or changes a transaction; links keep their number and lose the plan id', async () => {
    const { plan: p, newPurchase } = await createPlan(B)
    const pay = await confirm(C, p.id, 1)
    const version = (await tx(pay))!.version
    expect(await deletePlan(B, p.id)).toBe(1)
    const t = (await tx(pay))!
    expect([t.installment_plan_id, t.installment_number, t.version, t.amount_minor]).toEqual([null, 1, version, 333333])
    expect(await tx(newPurchase!)).toBeTruthy()
  })
  it('deleting the purchase or fee expense keeps the plan, with the id cleared', async () => {
    const { plan: p, newPurchase, feeId } = await createPlan(B, { fee: 500 })
    await del(B, newPurchase!)
    expect((await plan(p.id))!.purchase_transaction_id).toBeNull()
    expect((await plan(p.id))!.fee_transaction_id).toBe(feeId)
    await del(B, feeId!)
    const after = (await plan(p.id))!
    expect([after.purchase_transaction_id, after.fee_transaction_id, after.principal_minor, after.fee_minor, after.payment_count]).toEqual([null, null, 1000000, 500, 3])
  })
  it('plans can be changed and deleted in an archived wallet, and deleting one there still clears the links', async () => {
    const { plan: p } = await createPlan(B)
    const pay = await confirm(C, p.id, 2)
    await archive(A, WA)
    try {
      expect(await updatePlan(B, p.id, `note = 'archived edit'`)).toBe(1)
      expect(await deletePlan(B, p.id)).toBe(1)
      expect((await tx(pay))!.installment_plan_id).toBeNull()
    } finally {
      await unarchive(A, WA)
    }
  })
})

describe('archived wallet', () => {
  it('refuses creating a plan by every path, and a confirmation; reads still work', async () => {
    const { plan: p } = await createPlan(A)
    const e = await addExpense(A)
    await archive(A, WA)
    try {
      await expect(createPlan(B)).rejects.toMatchObject({ code: 'MW002' })
      await expect(createPlan(B, { existing: e, principal: null })).rejects.toMatchObject({ code: 'MW002' })
      await expect(createLoan(A)).rejects.toMatchObject({ code: 'MW002' })
      await expect(confirm(B, p.id, 1)).rejects.toMatchObject({ code: 'MW002' })
      expect((await q(B, 'select id from public.installment_plans where id = $1', [p.id])).length).toBe(1)
    } finally {
      await unarchive(A, WA)
    }
    await confirm(B, p.id, 1)
  })
  it('a retry of a creation that already succeeded still answers while archived', async () => {
    const first = await createPlan(B)
    await archive(A, WA)
    try {
      expect((await createPlan(B, { id: first.id, newPurchase: first.newPurchase })).plan.id).toBe(first.id)
    } finally {
      await unarchive(A, WA)
    }
  })
  it('a whole archived wallet with plans and linked transactions can still be deleted', async () => {
    const w = await wallet(X, 'Doomed')
    const c1 = await acc(X, w, 'Card', 'credit_card')
    const a1 = await acc(X, w, 'Cash')
    const cg = await cat(w, 'Groceries')
    const { plan: p } = await createPlan(X, { account: c1, purchaseCategory: cg })
    await as(X, () => db.query(`insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, installment_plan_id, installment_number) values (gen_random_uuid(), $1, $2, 'transfer', 100, '2026-11-15', $3, 1)`, [a1, c1, p.id]))
    await archive(X, w)
    await as(X, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect((await db.query(`select 1 from public.installment_plans where wallet_id = $1`, [w])).rows).toEqual([])
    expect((await db.query(`select 1 from public.transactions where wallet_id = $1`, [w])).rows).toEqual([])
  })
})

describe('confirm: linked transfers', () => {
  it('any member confirms any plan\'s payment; created_by is whoever confirms; the transfer is normal', async () => {
    const { plan: p } = await createPlan(B, { count: 3 })
    for (const [u, n] of [[A, 1], [B, 2], [C, 3]] as const) {
      const id = await confirm(u, p.id, n)
      const t = (await tx(id))!
      expect([t.installment_plan_id, t.installment_number, t.created_by, t.type, t.paid_by_user_id]).toEqual([p.id, n, u, 'transfer', null])
    }
  })
  it('a non-member, anon, a former member and a removed member cannot record a linked transfer', async () => {
    const { plan: p } = await createPlan(A)
    await expect(confirm(X, p.id, 1)).rejects.toThrow()
    await expect(confirm(null, p.id, 1)).rejects.toThrow(/permission denied/)
    await expect(confirm(L, p.id, 1)).rejects.toThrow()
    await expect(confirm(R, p.id, 1)).rejects.toThrow()
    expect(await count(`select count(*) n from public.transactions where installment_plan_id = $1`, [p.id])).toBe(0)
  })
  it('a second confirmation of the same payment hits the unique key', async () => {
    const { plan: p } = await createPlan(A)
    await confirm(B, p.id, 1)
    await expect(confirm(C, p.id, 1)).rejects.toMatchObject({ code: '23505', constraint: 'transactions_installment_payment_key' })
    await confirm(C, p.id, 2)
  })
  it('a replay with the same transaction id is the primary key violation, not the payment key', async () => {
    const { plan: p } = await createPlan(A)
    const id = await confirm(B, p.id, 1)
    await expect(confirm(B, p.id, 1, { id })).rejects.toMatchObject({ code: '23505', constraint: 'transactions_pkey' })
  })
  it('deleting a payment frees its number again', async () => {
    const { plan: p } = await createPlan(A)
    const id = await confirm(B, p.id, 1)
    await del(B, id)
    await confirm(C, p.id, 1)
  })
  it('refuses another wallet\'s plan, a wrong destination, a number outside 1..N, a non-transfer and a missing number', async () => {
    const { plan: p } = await createPlan(A, { count: 3 })
    const { plan: px } = await createPlan(X, { account: cardX, purchaseCategory: foodX })
    await expect(confirm(A, px.id, 1)).rejects.toMatchObject({ code: '42501' }) // another wallet's plan
    await expect(confirm(X, p.id, 1, { from: accX, dest: cardX })).rejects.toMatchObject({ code: '42501' })
    await expect(confirm(A, p.id, 1, { dest: card2 })).rejects.toMatchObject({ code: '23514' }) // wrong destination
    await expect(confirm(A, p.id, 1, { dest: loan })).rejects.toMatchObject({ code: '23514' })
    await expect(confirm(A, p.id, 0)).rejects.toThrow()
    await expect(confirm(A, p.id, 4)).rejects.toMatchObject({ code: '23514' })
    await expect(confirm(A, p.id, 61)).rejects.toThrow()
    await expect(confirm(A, p.id, 1, { type: 'expense' })).rejects.toMatchObject({ code: '23514' })
    await expect(confirm(A, p.id, 1, { type: 'income', from: cash })).rejects.toMatchObject({ code: '23514' })
    await expect(confirm(A, p.id, null)).rejects.toMatchObject({ code: '23514' }) // plan id with no number
    expect(await count(`select count(*) n from public.transactions where installment_plan_id in ($1, $2)`, [p.id, px.id])).toBe(0)
    await confirm(A, p.id, 3)
  })
  it('a number alone is dropped; a transfer into the card from any asset account is fine', async () => {
    const id = await confirm(A, null, 2)
    expect(await tx(id)).toMatchObject({ installment_plan_id: null, installment_number: null })
    const { plan: p } = await createPlan(A)
    expect(await tx(await confirm(A, p.id, 1, { from: bank }))).toMatchObject({ installment_plan_id: p.id })
  })
  it('a confirmation for a plan deleted meanwhile is recorded without the link', async () => {
    const { plan: p } = await createPlan(A)
    await deletePlan(A, p.id)
    const id = await confirm(B, p.id, 2)
    expect(await tx(id)).toMatchObject({ installment_plan_id: null, installment_number: null })
    expect(await confirm(C, p.id, 2)).toBeTruthy() // no unique clash either: neither carries a link
  })
  it('an ended plan still accepts a link', async () => {
    const { plan: p } = await createPlan(A)
    await updatePlan(A, p.id, `ended_at = now()`)
    expect(await tx(await confirm(B, p.id, 1))).toMatchObject({ installment_plan_id: p.id })
  })
  it('a loan schedule payment links to the loan', async () => {
    const { plan: p } = await createLoan(A, { count: 12, principal: 1200000 })
    expect(await tx(await confirm(B, p.id, 12, { dest: loan }))).toMatchObject({ installment_plan_id: p.id, installment_number: 12 })
    await expect(confirm(B, p.id, 1, { dest: card })).rejects.toMatchObject({ code: '23514' })
  })
})

describe('the link is immutable', () => {
  it('apply_transaction_mutation ignores a link in the payload and the columns have no update grant', async () => {
    const { plan: p } = await createPlan(A)
    const { plan: p2 } = await createPlan(A)
    const id = await confirm(B, p.id, 1)
    expect((await edit(B, id, { type: 'transfer', account_id: cash, destination_account_id: card, amount_minor: 111, date: '2026-11-16', installment_plan_id: p2.id, installment_number: 2 })).status).toBe('APPLIED')
    expect(await tx(id)).toMatchObject({ installment_plan_id: p.id, installment_number: 1, amount_minor: 111 })
    for (const set of [`installment_plan_id = '${p2.id}'`, `installment_number = 3`, `installment_plan_id = null`]) {
      await expect(as(B, () => db.query(`update public.transactions set ${set} where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    }
  })
  it('a trigger also refuses a change (or a link added to an unlinked row) outside the grants', async () => {
    const { plan: p } = await createPlan(A)
    const { plan: p2 } = await createPlan(A)
    const id = await confirm(B, p.id, 1)
    await expect(db.query(`update public.transactions set installment_number = 2 where id = $1`, [id])).rejects.toMatchObject({ code: '42501' })
    await expect(db.query(`update public.transactions set installment_plan_id = $2 where id = $1`, [id, p2.id])).rejects.toMatchObject({ code: '42501' })
    const plain = await addExpense(A)
    await expect(db.query(`update public.transactions set installment_plan_id = $2, installment_number = 1 where id = $1`, [plain, p.id])).rejects.toMatchObject({ code: '42501' })
  })
  it('editing a payment (amount, accounts, delete) leaves its link; a member cannot edit another\'s payment', async () => {
    const { plan: p } = await createPlan(A)
    const id = await confirm(B, p.id, 1)
    expect((await edit(C, id, { type: 'transfer', account_id: cash, destination_account_id: card, amount_minor: 5, date: '2026-11-16' })).status).toBe('FORBIDDEN')
    expect((await edit(A, id, { type: 'transfer', account_id: bank, destination_account_id: card, amount_minor: 5, date: '2026-11-16' })).status).toBe('APPLIED')
    expect(await tx(id)).toMatchObject({ installment_plan_id: p.id, installment_number: 1 })
  })
})

describe('accounts in use', () => {
  it('an account or Pay from used by a plan cannot be deleted; it can after the plan is gone', async () => {
    const loan2 = await acc(A, WA, 'Loan two', 'loan')
    const src = await acc(A, WA, 'Temp source')
    const { plan: p } = await createLoan(A, { account: loan2, payFrom: src })
    await expect(as(A, () => db.query(`delete from public.accounts where id = $1`, [loan2]))).rejects.toMatchObject({ code: '23503' })
    await expect(as(A, () => db.query(`delete from public.accounts where id = $1`, [src]))).rejects.toMatchObject({ code: '23503' })
    await deletePlan(A, p.id)
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [loan2]))
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [src]))
  })
  it('the type of an account a plan uses cannot change', async () => {
    const loan3 = await acc(A, WA, 'Loan three', 'loan')
    const { plan: p } = await createLoan(A, { account: loan3 })
    await expect(as(A, () => db.query(`update public.accounts set type = 'cash' where id = $1`, [loan3]))).rejects.toMatchObject({ code: 'MW007' })
    await expect(as(A, () => db.query(`update public.accounts set name = 'Renamed' where id = $1`, [loan3]))).resolves.toBeTruthy()
    await deletePlan(A, p.id)
    await as(A, () => db.query(`update public.accounts set type = 'cash' where id = $1`, [loan3]))
  })
})

describe('account deletion and export', () => {
  it('anonymizes the plans the user created; the owner then manages them, a member cannot', async () => {
    const u = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [u])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
    const mine = (await createPlan(u, { fee: 100 })).plan
    const others = (await createPlan(A)).plan
    const pay = await confirm(u, mine.id, 1)
    const res = await rpc(u, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await plan(mine.id))!.created_by).toBeNull()
    expect((await plan(others.id))!.created_by).toBe(A)
    expect((await tx(pay))!.installment_plan_id).toBe(mine.id)
    expect(await updatePlan(B, mine.id, `note = 'x'`)).toBe(0)
    expect(await deletePlan(B, mine.id)).toBe(0)
    expect(await updatePlan(A, mine.id, `note = 'owner edited'`)).toBe(1)
    expect(await deletePlan(A, mine.id)).toBe(1)
  })
  it('plans of a sole-owner wallet go with the wallet', async () => {
    const o = '99999999-9999-4999-8999-999999999999'
    await db.query(`insert into auth.users (id) values ($1)`, [o])
    const w = await wallet(o, 'Solo')
    const c1 = await acc(o, w, 'Card', 'credit_card')
    const { plan: p } = await createPlan(o, { account: c1, purchaseCategory: await cat(w, 'Groceries') })
    const res = await rpc(o, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await db.query(`select 1 from public.installment_plans where id = $1`, [p.id])).rows).toEqual([])
  })
  it('the export reads (plans and the transactions\' link fields) return only what members may see', async () => {
    const { plan: p, newPurchase } = await createPlan(A, { fee: 100 })
    const pay = await confirm(B, p.id, 1)
    const cols = 'id, wallet_id, account_id, pay_from_account_id, principal_minor, fee_minor, payment_count, first_payment_date, note, purchase_transaction_id, fee_transaction_id, ended_at, created_by'
    expect((await q<{ id: string }>(B, `select ${cols} from public.installment_plans where wallet_id = $1`, [WA])).some((r) => r.id === p.id)).toBe(true)
    expect(await q(X, `select ${cols} from public.installment_plans where wallet_id = $1`, [WA])).toEqual([])
    const rows = await q<{ id: string; installment_plan_id: string | null; installment_number: number | null }>(B, `select id, installment_plan_id, installment_number from public.transactions where id in ($1, $2)`, [pay, newPurchase])
    expect(rows.find((r) => r.id === pay)).toMatchObject({ installment_plan_id: p.id, installment_number: 1 })
    expect(await q(X, `select id from public.transactions where id = $1`, [pay])).toEqual([])
  })
})

describe('money figures', () => {
  it('the purchase and fee are spending on the card; a payment is a transfer, never spending', async () => {
    const w = await wallet(X, 'Figures')
    const c1 = await acc(X, w, 'Card', 'credit_card')
    const a1 = await acc(X, w, 'Cash')
    const cg = await cat(w, 'Groceries')
    const fc = await as(X, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Fees') returning id`, [w])).then((r) => r.rows[0]!.id)
    const { plan: p } = await createPlan(X, { account: c1, purchaseCategory: cg, feeCategory: fc, fee: 30000 })
    await as(X, () => db.query(`insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, installment_plan_id, installment_number) values (gen_random_uuid(), $1, $2, 'transfer', 343333, '2026-11-15', $3, 1)`, [a1, c1, p.id]))
    const spent = await db.query<{ n: string }>(`select coalesce(sum(amount_minor), 0) n from public.transactions where wallet_id = $1 and type = 'expense'`, [w])
    expect(spent.rows[0]!.n).toBe('1030000')
    const owed = await as(X, () => db.query<{ account_name: string; current_balance_minor: string }>(`select account_name, current_balance_minor from public.account_summaries($1) order by account_name`, [w]))
    expect(owed.rows.map((r) => [r.account_name, r.current_balance_minor])).toEqual([['Card', -686667], ['Cash', -343333]])
  })
})
