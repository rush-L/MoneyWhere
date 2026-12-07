// Split income (spec sections 9.3, 9.5, 9.6 and 14). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: outsider
const L = '55555555-5555-4555-8555-555555555555' // member of WA who is removed later
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let cash: string
let cash2: string
let card: string
let food: string
let salary: string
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
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const count = (sql: string, args: unknown[] = []) => db.query<{ n: string }>(sql, args).then((r) => Number(r.rows[0]!.n))

type Share = { user_id: string | null; amount_minor: number; percentage_bp?: number | null }
type Split = { method: string; shares: Share[] }
const equal = (amount: number, users: string[]): Split => {
  const base = Math.floor(amount / users.length)
  const extra = amount - base * users.length
  return { method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: base + (i < extra ? 1 : 0) })) }
}

/** Direct client INSERT of a transaction, optionally carrying a split (the CREATE path). */
const add = (uid: string | null, o: { split?: Split | null; type?: string; amount?: number; id?: string; wallet?: string; account?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'income'
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? cash,
    destination_account_id: type === 'transfer' ? cash2 : null,
    category_id: type === 'expense' ? food : type === 'income' ? salary : null,
    type,
    amount_minor: o.amount ?? 10000,
    date: '2026-11-02',
    paid_by_user_id: type === 'transfer' ? null : uid,
    split_input: o.split ? JSON.stringify(o.split) : null,
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
const version = (id: string) => db.query<{ version: string }>(`select version from public.transactions where id = $1`, [id]).then((r) => Number(r.rows[0]!.version))
const shares = (id: string) =>
  db.query<{ user_id: string | null; amount_minor: string; percentage_bp: number | null }>(`select user_id, amount_minor, percentage_bp from public.transaction_split_shares where transaction_id = $1 order by amount_minor desc, user_id`, [id]).then((r) =>
    r.rows.map((x) => ({ user_id: x.user_id, amount_minor: Number(x.amount_minor), percentage_bp: x.percentage_bp })))
const method = (id: string | null) => db.query<{ method: string }>(`select method from public.transaction_splits where transaction_id = $1`, [id]).then((r) => r.rows[0]?.method ?? null)
const payload = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: salary, type: 'income', amount_minor: 10000, date: '2026-11-02', note: null, ...o })
const edit = async (uid: string | null, id: string, p: Record<string, unknown>, mid = crypto.randomUUID()) => {
  const v = await version(id)
  return as(uid, () => db.query<{ r: { status: string; version?: number } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [mid, id, v, JSON.stringify(p)])).then((r) => r.rows[0]!.r)
}
const toExpense = (o: Record<string, unknown> = {}) => payload({ type: 'expense', category_id: food, ...o })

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
  WA = await wallet(A, 'Household')
  for (const u of [B, C, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  cash2 = await acc(A, WA, 'Cash 2')
  card = await acc(A, WA, 'Visa', 'credit_card')
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
  fees = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Card fees') returning id`, [WA])).then((r) => r.rows[0]!.id)
})

describe('income split on create', () => {
  it('stores an equal income split with the leftover as sent', async () => {
    const id = await add(A, { amount: 10001, split: equal(10001, [A, B, C]) })
    expect(await method(id)).toBe('equal')
    expect((await shares(id)).map((s) => s.amount_minor)).toEqual([3334, 3334, 3333])
  })
  it('stores exact and percentage income splits', async () => {
    const exact = await add(B, { amount: 10000, split: { method: 'exact', shares: [{ user_id: A, amount_minor: 7000 }, { user_id: B, amount_minor: 3000 }] } })
    expect(await method(exact)).toBe('exact')
    const pct = await add(A, {
      amount: 10000,
      split: { method: 'percentage', shares: [{ user_id: A, amount_minor: 2500, percentage_bp: 2500 }, { user_id: C, amount_minor: 7500, percentage_bp: 7500 }] },
    })
    expect(await shares(pct)).toEqual([{ user_id: C, amount_minor: 7500, percentage_bp: 7500 }, { user_id: A, amount_minor: 2500, percentage_bp: 2500 }])
  })
  it('refuses a split on a transfer (MW013)', async () => {
    expect(await code(add(A, { type: 'transfer', split: equal(10000, [A, B]) }))).toBe('MW013')
  })
  it('participants must be current members (MW011) and shares must add up (MW012)', async () => {
    expect(await code(add(A, { split: equal(10000, [A, X]) }))).toBe('MW011')
    expect(await code(add(A, { split: equal(9999, [A, B]) }))).toBe('MW012')
    expect(await code(add(A, { split: { method: 'exact', shares: [{ user_id: A, amount_minor: 10001 }] } }))).toBe('MW012')
  })
  it('a replay of the same CREATE does not duplicate the shares', async () => {
    const id = crypto.randomUUID()
    await add(A, { id, split: equal(10000, [A, B]) })
    expect(await code(add(A, { id, split: equal(10000, [A, B]) }))).toBe('23505') // the existing duplicate-id path; the client treats it as applied
    expect(await shares(id)).toHaveLength(2)
  })
  it('a non-member, a former member and anon are denied', async () => {
    expect(await code(add(X, { split: equal(10000, [A, B]) }))).not.toBeNull()
    expect(await code(add(null, { split: equal(10000, [A, B]) }))).not.toBeNull()
    const W = await wallet(A, 'Former')
    const a = await acc(A, W, 'c')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await code(add(L, { wallet: W, account: a, split: equal(10000, [A, L]) }))).not.toBeNull()
  })
  it('an archived wallet refuses it', async () => {
    const W = await wallet(A, 'Archived')
    const a = await acc(A, W, 'c')
    const salaryW = await cat(W, 'Salary')
    await rpc(A, 'public.archive_wallet($1)', [W])
    const r = await code(as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, split_input) values (gen_random_uuid(), $1, $2, 'income', 10000, '2026-11-02', $3::jsonb)`, [a, salaryW, JSON.stringify(equal(10000, [A]))])))
    expect(r).toBe('MW002')
  })
})

describe('income split on edit and type change', () => {
  it('a same-type income edit keeps the split when the key is absent, removes it on null', async () => {
    const id = await add(A, { split: equal(10000, [A, B]) })
    expect((await edit(A, id, payload({ note: 'renamed' }))).status).toBe('APPLIED')
    expect(await shares(id)).toHaveLength(2)
    expect((await edit(A, id, payload({ split: null }))).status).toBe('APPLIED')
    expect(await method(id)).toBeNull()
  })
  it('expense to income without a split removes it; income to expense too', async () => {
    const e = await add(A, { type: 'expense', split: equal(10000, [A, B]) })
    expect((await edit(A, e, payload())).status).toBe('APPLIED')
    expect(await method(e)).toBeNull()
    const i = await add(A, { split: equal(10000, [A, B]) })
    expect((await edit(A, i, toExpense())).status).toBe('APPLIED')
    expect(await method(i)).toBeNull()
  })
  it('expense to income WITH a split stores it; the same split is checked against current members', async () => {
    const e = await add(A, { type: 'expense', split: equal(10000, [A, B]) })
    expect((await edit(A, e, payload({ split: equal(10000, [A, C]) }))).status).toBe('APPLIED')
    expect((await shares(e)).map((s) => s.user_id).sort()).toEqual([A, C].sort())
    // a former participant: the stored split names L, and carrying it across the type change is still refused (MW011)
    const W = await wallet(A, 'Type change')
    const a = await acc(A, W, 'c')
    const w = { food: await cat(W, 'Groceries'), salary: await cat(W, 'Salary') }
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    const id = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, split_input) values ($1, $2, $3, 'expense', 10000, '2026-11-02', $4::jsonb)`, [id, a, w.food, JSON.stringify(equal(10000, [A, L]))]))
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    const v = await version(id)
    const call = (p: object) => as(A, () => db.query(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false)`, [crypto.randomUUID(), id, v, JSON.stringify(p)]))
    const base = { account_id: a, destination_account_id: null, category_id: w.salary, type: 'income', amount_minor: 10000, date: '2026-11-02', note: null }
    expect(await code(call({ ...base, split: equal(10000, [A, L]) }))).toBe('MW011')
    expect(await method(id)).toBe('equal') // nothing changed
    expect(await shares(id)).toHaveLength(2)
    // while an unchanged same-type edit with the former participant is still accepted
    expect(await code(call({ ...base, type: 'expense', category_id: w.food, note: 'ok' }))).toBeNull()
  })
  it('a malformed or non-summing split with a type change is refused (MW012) and changes nothing', async () => {
    const e = await add(A, { type: 'expense', split: equal(10000, [A, B]) })
    expect(await code(edit(A, e, payload({ split: equal(9000, [A, B]) })))).toBe('MW012')
    expect(await code(edit(A, e, payload({ split: { method: 'equal' } })))).toBe('MW012')
    expect(await method(e)).toBe('equal')
  })
  it('to a transfer a split is refused (MW013); without one the split is removed', async () => {
    const i = await add(A, { split: equal(10000, [A, B]) })
    const t = { type: 'transfer', category_id: null, destination_account_id: cash2 }
    expect(await code(edit(A, i, payload({ ...t, split: equal(10000, [A, B]) })))).toBe('MW013')
    expect((await edit(A, i, payload(t))).status).toBe('APPLIED')
    expect(await method(i)).toBeNull()
  })
  it('a replayed mutation id is ALREADY_APPLIED and does not touch the split again', async () => {
    const e = await add(A, { type: 'expense' })
    const mid = crypto.randomUUID()
    const p = payload({ split: equal(10000, [A, B]) })
    expect((await edit(A, e, p, mid)).status).toBe('APPLIED')
    const again = await as(A, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, 1, $3::jsonb, false) as r`, [mid, e, JSON.stringify(p)]))
    expect(again.rows[0]!.r.status).toBe('ALREADY_APPLIED')
    expect(await shares(e)).toHaveLength(2)
  })
  it('a non-member and anon cannot edit; an archived wallet refuses it', async () => {
    const i = await add(A, { split: equal(10000, [A, B]) })
    expect((await edit(X, i, payload({ split: null }))).status).toBe('CONFLICT') // not a member: no row is visible
    expect(await method(i)).toBe('equal')
    expect(await code(edit(null, i, payload({ split: null })))).not.toBeNull()
    const W = await wallet(A, 'Archived edit')
    const a = await acc(A, W, 'c')
    const id = crypto.randomUUID()
    const sal = await cat(W, 'Salary')
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'income', 10000, '2026-11-02')`, [id, a, sal]))
    await rpc(A, 'public.archive_wallet($1)', [W])
    const v = await version(id)
    const body = JSON.stringify({ ...payload({ account_id: a, category_id: sal }), split: equal(10000, [A]) })
    expect(await code(as(A, () => db.query(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false)`, [crypto.randomUUID(), id, v, body])))).toBe('MW002')
  })
})

describe('recurring income template', () => {
  const addRule = (o: { type?: string; template?: unknown; id?: string } = {}) => {
    const id = o.id ?? crypto.randomUUID()
    const type = o.type ?? 'income'
    return as(A, () => db.query(
      `insert into public.recurring_rules (id, account_id, category_id, type, amount_minor, frequency, interval_count, start_date, destination_account_id, split_template)
       values ($1, $2, $3, $4, 100001, 'monthly', 1, '2026-10-01', $5, $6::jsonb)`,
      [id, cash, type === 'expense' ? food : type === 'income' ? salary : null, type, type === 'transfer' ? cash2 : null, o.template === undefined ? null : JSON.stringify(o.template)],
    )).then(() => id)
  }
  const template = (id: string) => db.query<{ split_template: Split | null }>(`select split_template from public.recurring_rules where id = $1`, [id]).then((r) => r.rows[0]!.split_template)
  const update = (id: string, set: string, args: unknown[] = []) => as(A, () => db.query(`update public.recurring_rules set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)

  it('an income rule stores its template; a transfer rule with one is refused (MW013)', async () => {
    const t = equal(100001, [A, B])
    expect(await template(await addRule({ template: t }))).toEqual(t)
    expect(await code(addRule({ type: 'transfer', template: t }))).toBe('MW013')
  })
  it('the participants of an income template must be current members (MW011)', async () => {
    expect(await code(addRule({ template: equal(100001, [A, X]) }))).toBe('MW011')
  })
  it('changing the type to a transfer clears the template; expense <-> income with a kept template needs current members', async () => {
    const id = await addRule({ template: equal(100001, [A, B]) })
    expect(await update(id, `type = 'transfer', category_id = null, destination_account_id = $2`, [cash2])).toBe(1)
    expect(await template(id)).toBeNull()
    // expense -> income, template cleared by the client
    const e = await addRule({ type: 'expense', template: equal(100001, [A, B]) })
    expect(await update(e, `type = 'income', category_id = $2, split_template = null`, [salary])).toBe(1)
    expect(await template(e)).toBeNull()
    // expense -> income carrying a template with a former member is refused
    const W2 = await wallet(A, 'Rules')
    const a2 = await acc(A, W2, 'c')
    const s2 = await cat(W2, 'Salary')
    const f2 = await cat(W2, 'Groceries')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W2, L])
    const rid = crypto.randomUUID()
    await as(A, () => db.query(
      `insert into public.recurring_rules (id, account_id, category_id, type, amount_minor, frequency, interval_count, start_date, split_template) values ($1, $2, $3, 'expense', 100001, 'monthly', 1, '2026-10-01', $4::jsonb)`,
      [rid, a2, f2, JSON.stringify(equal(100001, [A, L]))]))
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W2, L])
    expect(await code(as(A, () => db.query(`update public.recurring_rules set type = 'income', category_id = $2 where id = $1`, [rid, s2])))).toBe('MW011')
    expect((await template(rid))?.method).toBe('equal')
    // the same-type edit that leaves the template alone is still accepted
    expect(await code(as(A, () => db.query(`update public.recurring_rules set note = 'x' where id = $1`, [rid])))).toBeNull()
  })
})

describe('converted existing expense with a fee split', () => {
  const totals = () => Promise.all([count(`select count(*) n from public.installment_plans where wallet_id = $1`, [WA]), count(`select count(*) n from public.transactions where wallet_id = $1`, [WA]), count(`select count(*) n from public.transaction_split_shares where wallet_id = $1`, [WA])])
  const convert = (existing: string, feeSplit: unknown, feeId = crypto.randomUUID()) =>
    as(A, () => db.query(
      `select * from public.create_installment_plan(p_plan_id => $1, p_account_id => $2, p_principal_minor => null, p_payment_count => 3, p_first_payment_date => '2026-11-15',
         p_fee_minor => 100, p_existing_purchase_id => $3, p_fee_transaction_id => $4, p_fee_category_id => $5, p_fee_split => $6::jsonb)`,
      [crypto.randomUUID(), card, existing, feeId, fees, feeSplit === null ? null : JSON.stringify(feeSplit)],
    )).then(() => feeId)
  const expenseOnCard = async () => {
    const e = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, paid_by_user_id, split_input) values ($1, $2, $3, 'expense', 5000, '2026-10-21', $4, $5::jsonb)`, [e, card, food, A, JSON.stringify(equal(5000, [A, B]))]))
    return e
  }
  it('stores the fee split with the plan and leaves the expense split alone', async () => {
    const e = await expenseOnCard()
    const feeId = await convert(e, equal(100, [A, B, C]))
    expect(await method(feeId)).toBe('equal')
    expect((await shares(feeId)).reduce((s, x) => s + x.amount_minor, 0)).toBe(100)
    expect(await shares(e)).toHaveLength(2)
  })
  it('an invalid fee split rolls back everything: no plan, no fee', async () => {
    const e = await expenseOnCard()
    const before = await totals()
    expect(await code(convert(e, equal(99, [A, B])))).toBe('MW012')
    expect(await code(convert(e, equal(100, [A, X])))).toBe('MW011')
    expect(await totals()).toEqual(before)
  })
})
