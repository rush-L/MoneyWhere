// Splits on a new installment purchase and its fee (spec sections 9.5, 9.6 and 14). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner
const B = '22222222-2222-4222-8222-222222222222' // Bella: member
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member
const X = '44444444-4444-4444-8444-444444444444' // Xavier: outsider
const L = '55555555-5555-4555-8555-555555555555' // member who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let W: string
let card: string
let loan: string
let food: string
let fees: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const count = (sql: string, args: unknown[] = []) => db.query<{ n: string }>(sql, args).then((r) => Number(r.rows[0]!.n))

type Share = { user_id: string | null; amount_minor: number; percentage_bp?: number | null }
type Split = { method: 'equal' | 'exact' | 'percentage'; shares: Share[] }
const equal = (amount: number, users: string[]): Split => {
  const base = Math.floor(amount / users.length)
  const extra = amount - base * users.length
  return { method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: base + (i < extra ? 1 : 0) })) }
}

type Opts = { id?: string; account?: string; fee?: number; newPurchase?: string | null; existing?: string | null; purchaseSplit?: unknown; feeSplit?: unknown; feeId?: string | null; feeCategory?: string | null }
/** The RPC with the two split parameters. Purchase 10000.00 on the card, 3 payments, fee as given. */
const createPlan = (uid: string | null, o: Opts = {}) => {
  const fee = o.fee ?? 0
  const id = o.id ?? crypto.randomUUID()
  const newPurchase = o.newPurchase === undefined ? (o.existing ? null : crypto.randomUUID()) : o.newPurchase
  const feeId = o.feeId === undefined ? (fee > 0 ? crypto.randomUUID() : null) : o.feeId
  const isLoan = o.account === loan
  return as(uid, () =>
    db.query<{ id: string }>(
      `select * from public.create_installment_plan(p_plan_id => $1, p_account_id => $2, p_principal_minor => $3, p_payment_count => 3, p_first_payment_date => '2026-11-15',
         p_fee_minor => $4, p_existing_purchase_id => $5, p_new_purchase_id => $6, p_purchase_category_id => $7, p_purchase_date => $8, p_purchase_paid_by => $9,
         p_fee_transaction_id => $10, p_fee_category_id => $11, p_purchase_split => $12::jsonb, p_fee_split => $13::jsonb)`,
      [
        id, o.account ?? card, o.existing ? null : isLoan ? 1000000 : 1000000, fee, o.existing ?? null, newPurchase, newPurchase ? food : null, newPurchase ? '2026-10-20' : null, newPurchase ? A : null,
        feeId, o.feeCategory === undefined ? (fee > 0 ? fees : null) : o.feeCategory,
        o.purchaseSplit === undefined || o.purchaseSplit === null ? null : JSON.stringify(o.purchaseSplit),
        o.feeSplit === undefined || o.feeSplit === null ? null : JSON.stringify(o.feeSplit),
      ],
    ),
  ).then(() => ({ id, newPurchase, feeId }))
}
const shares = (txId: string | null) =>
  db.query<{ user_id: string; amount_minor: string; percentage_bp: number | null }>(`select user_id, amount_minor, percentage_bp from public.transaction_split_shares where transaction_id = $1 order by amount_minor desc, user_id`, [txId]).then((r) => r.rows.map((s) => ({ ...s, amount_minor: Number(s.amount_minor) })))
const method = (txId: string | null) => db.query<{ method: string }>(`select method from public.transaction_splits where transaction_id = $1`, [txId]).then((r) => r.rows[0]?.method ?? null)
const totals = () => Promise.all([count(`select count(*) n from public.installment_plans where wallet_id = $1`, [W]), count(`select count(*) n from public.transactions where wallet_id = $1`, [W]), count(`select count(*) n from public.transaction_split_shares where wallet_id = $1`, [W])])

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
  for (const u of [A, B, C, X, L]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  W = await wallet(A, 'Household')
  for (const u of [B, C, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, u])
  card = await acc(A, W, 'Visa', 'credit_card')
  loan = await acc(A, W, 'Car loan', 'loan')
  food = await cat(W, 'Groceries')
  fees = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Card fees') returning id`, [W])).then((r) => r.rows[0]!.id)
})

describe('purchase and fee splits', () => {
  it('both splits are stored with their method and add up to each amount', async () => {
    const { newPurchase, feeId } = await createPlan(B, { fee: 100, purchaseSplit: equal(1000000, [A, B, C]), feeSplit: equal(100, [A, B, C]) })
    expect(await method(newPurchase)).toBe('equal')
    const p = await shares(newPurchase)
    expect(p.map((s) => s.amount_minor)).toEqual([333334, 333333, 333333])
    expect(p.reduce((a, s) => a + s.amount_minor, 0)).toBe(1000000)
    const f = await shares(feeId)
    expect(f.map((s) => s.amount_minor)).toEqual([34, 33, 33])
    expect(f.reduce((a, s) => a + s.amount_minor, 0)).toBe(100)
  })
  it('an exact purchase split with an equal fee split', async () => {
    const exact: Split = { method: 'exact', shares: [{ user_id: A, amount_minor: 700000 }, { user_id: B, amount_minor: 300000 }] }
    const { newPurchase, feeId } = await createPlan(A, { fee: 30001, purchaseSplit: exact, feeSplit: equal(30001, [A, B]) })
    expect(await method(newPurchase)).toBe('exact')
    expect(await method(feeId)).toBe('equal')
    expect((await shares(feeId)).map((s) => s.amount_minor)).toEqual([15001, 15000])
  })
  it('a percentage split keeps its basis points on both expenses', async () => {
    const pct = (amount: number): Split => ({ method: 'percentage', shares: [{ user_id: A, amount_minor: amount - Math.floor(amount / 2), percentage_bp: 5000 }, { user_id: B, amount_minor: Math.floor(amount / 2), percentage_bp: 5000 }] })
    const { newPurchase, feeId } = await createPlan(A, { fee: 101, purchaseSplit: pct(1000000), feeSplit: pct(101) })
    expect((await shares(newPurchase)).map((s) => s.percentage_bp)).toEqual([5000, 5000])
    expect((await shares(feeId)).map((s) => s.amount_minor)).toEqual([51, 50])
  })
  it('a purchase split only, with no fee', async () => {
    const { newPurchase } = await createPlan(A, { purchaseSplit: equal(1000000, [A, C]) })
    expect((await shares(newPurchase)).length).toBe(2)
  })
  it('a JSON null is the same as no split', async () => {
    const { newPurchase } = await createPlan(A, { fee: 100 })
    expect(await shares(newPurchase)).toEqual([])
    const id = crypto.randomUUID()
    const purchase = crypto.randomUUID()
    await as(A, () => db.query(`select * from public.create_installment_plan(p_plan_id => $1, p_account_id => $2, p_principal_minor => 1000, p_payment_count => 3, p_first_payment_date => '2026-11-15',
      p_new_purchase_id => $3, p_purchase_category_id => $4, p_purchase_date => '2026-10-20', p_purchase_paid_by => $5, p_purchase_split => 'null'::jsonb, p_fee_split => 'null'::jsonb)`, [id, card, purchase, food, A]))
    expect(await method(purchase)).toBeNull()
  })
  it('no splits is the unchanged behaviour', async () => {
    const { newPurchase, feeId } = await createPlan(B, { fee: 500 })
    expect([await method(newPurchase), await method(feeId)]).toEqual([null, null])
  })
  it('only the fee can be split', async () => {
    const { newPurchase, feeId } = await createPlan(A, { fee: 100, feeSplit: equal(100, [A, B]) })
    expect([await method(newPurchase), await method(feeId)]).toEqual([null, 'equal'])
  })
})

describe('refusals leave nothing', () => {
  it('an invalid fee split refuses the whole call (shares that do not add up: MW012)', async () => {
    const before = await totals()
    const purchase = crypto.randomUUID()
    const fee = crypto.randomUUID()
    const id = crypto.randomUUID()
    await expect(createPlan(A, { id, newPurchase: purchase, feeId: fee, fee: 100, purchaseSplit: equal(1000000, [A, B]), feeSplit: equal(99, [A, B]) })).rejects.toMatchObject({ code: 'MW012' })
    expect(await totals()).toEqual(before)
    expect(await count(`select count(*) n from public.transactions where id in ($1, $2)`, [purchase, fee])).toBe(0)
    expect(await count(`select count(*) n from public.installment_plans where id = $1`, [id])).toBe(0)
  })
  it('an invalid purchase split refuses the whole call', async () => {
    const before = await totals()
    await expect(createPlan(A, { fee: 100, purchaseSplit: equal(999999, [A, B]), feeSplit: equal(100, [A, B]) })).rejects.toMatchObject({ code: 'MW012' })
    expect(await totals()).toEqual(before)
  })
  it('a participant who is not a current member refuses everything (MW011), fee or purchase', async () => {
    const before = await totals()
    await expect(createPlan(A, { fee: 100, purchaseSplit: equal(1000000, [A, B]), feeSplit: equal(100, [A, X]) })).rejects.toMatchObject({ code: 'MW011' })
    await rpc(L, 'public.leave_wallet($1)', [W])
    await expect(createPlan(A, { fee: 100, purchaseSplit: equal(1000000, [A, B]), feeSplit: equal(100, [A, L]) })).rejects.toMatchObject({ code: 'MW011' })
    await expect(createPlan(A, { purchaseSplit: equal(1000000, [A, L]) })).rejects.toMatchObject({ code: 'MW011' })
    expect(await totals()).toEqual(before)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
  })
  it('a purchase split with an existing purchase, or on a loan, is refused (MW006)', async () => {
    const e = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 5000, '2026-10-21')`, [e, card, food]))
    const before = await totals()
    await expect(createPlan(A, { existing: e, purchaseSplit: equal(5000, [A, B]) })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { account: loan, newPurchase: null, purchaseSplit: equal(1000000, [A, B]) })).rejects.toMatchObject({ code: 'MW006' })
    expect(await totals()).toEqual(before)
    // an existing purchase with a fee split is fine: the fee is a new expense (the app sends none, spec 9.5)
    const ok = await createPlan(A, { existing: e, fee: 100, feeSplit: equal(100, [A, B]) })
    expect(await method(ok.feeId)).toBe('equal')
  })
  it('a fee split without a fee is refused (MW006)', async () => {
    const before = await totals()
    await expect(createPlan(A, { feeSplit: equal(100, [A, B]) })).rejects.toMatchObject({ code: 'MW006' })
    await expect(createPlan(A, { account: loan, newPurchase: null, feeSplit: equal(100, [A, B]) })).rejects.toMatchObject({ code: 'MW006' })
    expect(await totals()).toEqual(before)
  })
  it('non-member and anon are denied, and nothing is recorded', async () => {
    const before = await totals()
    await expect(createPlan(X, { fee: 100, purchaseSplit: equal(1000000, [A, B]), feeSplit: equal(100, [A, B]) })).rejects.toMatchObject({ code: '42501' })
    await expect(createPlan(null, { fee: 100, purchaseSplit: equal(1000000, [A, B]) })).rejects.toThrow(/permission denied/)
    expect(await totals()).toEqual(before)
  })
  it('an archived wallet refuses it', async () => {
    const before = await totals()
    await rpc(A, 'public.archive_wallet($1)', [W])
    try {
      await expect(createPlan(B, { fee: 100, purchaseSplit: equal(1000000, [A, B]), feeSplit: equal(100, [A, B]) })).rejects.toMatchObject({ code: 'MW002' })
    } finally {
      await rpc(A, 'public.unarchive_wallet($1)', [W])
    }
    expect(await totals()).toEqual(before)
  })
})

describe('retry', () => {
  it('the same ids return the plan and never duplicate shares, whatever split the retry carries', async () => {
    const first = await createPlan(B, { fee: 100, purchaseSplit: equal(1000000, [A, B, C]), feeSplit: equal(100, [A, B, C]) })
    const before = await totals()
    const again = await createPlan(B, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 100, purchaseSplit: equal(1000000, [A, B, C]), feeSplit: equal(100, [A, B, C]) })
    expect(again.id).toBe(first.id)
    const other = await createPlan(B, { id: first.id, newPurchase: first.newPurchase, feeId: first.feeId, fee: 100, purchaseSplit: equal(999, [A, X]) })
    expect(other.id).toBe(first.id)
    expect(await totals()).toEqual(before)
  })
})

describe('direct inserts with split_input still work (Mark bought, Spend from fund, voice add)', () => {
  it('an expense insert carrying split_input stores the split', async () => {
    const id = crypto.randomUUID()
    await as(B, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, split_input) values ($1, $2, $3, 'expense', 1001, '2026-10-21', $4::jsonb)`, [id, card, food, JSON.stringify(equal(1001, [A, B, C]))]))
    expect((await shares(id)).map((s) => s.amount_minor)).toEqual([334, 334, 333])
  })
})
