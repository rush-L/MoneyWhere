// Income plans (spec section 12.4). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const D = '66666666-6666-4666-8666-666666666666' // member of WA who deletes their account
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let cashX: string
let food: string
let sub: string
let salary: string
let archivedCat: string
let foodX: string
let fundA: string
let fundX: string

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
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query<{ r: unknown }>(`select ${call} as r`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const newCat = (w: string, name: string, parent: string | null = null) =>
  db.query<{ id: string }>(`insert into public.categories (wallet_id, name, parent_id, kind) values ($1, $2, $3, 'expense') returning id`, [w, name, parent]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')

type Line = { dest_kind: 'category' | 'fund' | 'other'; category_id?: string | null; fund_id?: string | null; other_label?: string | null; pct_bp?: number | null; fixed_minor?: number | null }
const cl = (id: string | null, o: Partial<Line> = {}): Line => ({ dest_kind: 'category', category_id: id, pct_bp: 1000, ...o })
const fl = (id: string | null, o: Partial<Line> = {}): Line => ({ dest_kind: 'fund', fund_id: id, pct_bp: 1000, ...o })
const ol = (label: string, o: Partial<Line> = {}): Line => ({ dest_kind: 'other', other_label: label, pct_bp: 1000, ...o })

const savePlan = (uid: string | null, w: string, name: string, lines: Line[], id: string | null = null) =>
  rpc(uid, 'public.save_income_plan($1, $2, $3, $4::jsonb)', [w, id, name, JSON.stringify(lines)]).then((r) => r.rows[0]!.r as string)
const planOf = (id: string) => db.query<{ id: string; wallet_id: string; name: string; created_by: string | null }>(`select * from public.income_plans where id = $1`, [id]).then((r) => r.rows[0])
type DbLine = { position: number; dest_kind: string; category_id: string | null; fund_id: string | null; other_label: string | null; pct_bp: number | null; fixed_minor: string | null }
const planLines = (id: string) => db.query<DbLine>(`select * from public.income_plan_lines where plan_id = $1 order by position`, [id]).then((r) => r.rows)
const asInput = (ls: DbLine[]): Line[] =>
  ls.map((l) => ({ dest_kind: l.dest_kind as Line['dest_kind'], category_id: l.category_id, fund_id: l.fund_id, other_label: l.other_label, pct_bp: l.pct_bp, fixed_minor: l.fixed_minor === null ? null : Number(l.fixed_minor) }))
const deletePlan = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.income_plans where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))

const income = (uid: string, amount = 100000, o: { account?: string; type?: string; date?: string } = {}) => {
  const id = crypto.randomUUID()
  const type = o.type ?? 'income'
  return as(uid, () => db.query(
    `insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, $4, $5, $6)`,
    [id, o.account ?? cash, type === 'income' ? salary : food, type, amount, o.date ?? '2026-11-05'])).then(() => id)
}
const apply = (uid: string | null, txId: string, planId: string | null, lines: Line[]) =>
  rpc(uid, 'public.apply_income_allocation($1, $2, $3::jsonb)', [txId, planId, JSON.stringify(lines)]).then((r) => r.rows[0]!.r as string)
const editAlloc = (uid: string | null, id: string, lines: Line[]) => rpc(uid, 'public.update_income_allocation($1, $2::jsonb)', [id, JSON.stringify(lines)])
const allocOf = (txId: string) => db.query<{ id: string; wallet_id: string; plan_id: string | null; plan_name: string | null; created_by: string | null }>(`select * from public.income_allocations where transaction_id = $1`, [txId]).then((r) => r.rows[0])
const allocLines = (id: string) => db.query<DbLine>(`select * from public.income_allocation_lines where allocation_id = $1 order by position`, [id]).then((r) => r.rows)
const deleteAlloc = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.income_allocations where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
const canSee = (uid: string | null, table: string, id: string) => q<{ id: string }>(uid, `select id from public.${table} where id = $1`, [id]).then((r) => r.length === 1, () => false)
const mutate = async (uid: string, id: string, p: Record<string, unknown>) => {
  const v = Number((await db.query<{ version: string }>(`select version from public.transactions where id = $1`, [id])).rows[0]!.version)
  return as(uid, () => db.query(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)]))
}
const payload = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: salary, type: 'income', amount_minor: 100000, date: '2026-11-05', note: null, ...o })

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
  for (const u of [A, B, C, X, L, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  cashX = await acc(X, WX, 'X cash')
  food = await newCat(WA, 'Meals')
  salary = await cat(WA, 'Salary')
  foodX = await newCat(WX, 'Meals')
  sub = await newCat(WA, 'Snacks', food)
  archivedCat = await newCat(WA, 'Old hobby')
  await db.query(`update public.categories set archived_at = now() where id = $1`, [archivedCat])
  fundA = (await db.query<{ id: string }>(`insert into public.reserved_funds (wallet_id, account_id, name, created_by) values ($1, $2, 'Emergency', $3) returning id`, [WA, cash, A])).rows[0]!.id
  fundX = (await db.query<{ id: string }>(`insert into public.reserved_funds (wallet_id, account_id, name, created_by) values ($1, $2, 'X fund', $3) returning id`, [WX, cashX, X])).rows[0]!.id
})

describe('plans: read and write', () => {
  it('owner and members create and edit any plan; the creator is recorded; lines keep their order', async () => {
    const id = await savePlan(B, WA, '  Normal Salary  ', [cl(food, { pct_bp: 2500 }), ol('Investments', { pct_bp: 1000 }), fl(fundA, { pct_bp: null, fixed_minor: 300000 })])
    const plan = await planOf(id)
    expect(plan!.name).toBe('Normal Salary')
    expect(plan!.created_by).toBe(B)
    expect((await planLines(id)).map((l) => l.dest_kind)).toEqual(['category', 'other', 'fund'])
    for (const u of [A, B, C]) expect(await canSee(u, 'income_plans', id)).toBe(true)
    await savePlan(C, WA, 'Renamed', [ol('Savings', { pct_bp: 5000 })], id) // another member edits
    await savePlan(A, WA, 'Owner edit', [ol('Savings', { pct_bp: 4000 }), ol('Fun')], id) // the owner edits
    expect((await planOf(id))!.created_by).toBe(B) // the creator never changes
    expect((await planOf(id))!.name).toBe('Owner edit')
    expect((await planLines(id)).map((l) => l.other_label)).toEqual(['Savings', 'Fun'])
  })
  it('refuses a bad name or line count', async () => {
    expect(await code(savePlan(A, WA, '   ', [ol('a')]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'x'.repeat(61), [ol('a')]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'Empty', []))).toBe('MW014')
    const many = Array.from({ length: 21 }, (_, i) => ol(`L${i}`, { pct_bp: 100 }))
    expect(await code(savePlan(A, WA, 'Many', many))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'Twenty', many.slice(0, 20)))).toBeNull()
  })
  it('percentages over 100% are refused, exactly 100% is fine', async () => {
    expect(await code(savePlan(A, WA, 'Over', [ol('a', { pct_bp: 6000 }), ol('b', { pct_bp: 4001 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'Full', [ol('a', { pct_bp: 6000 }), ol('b', { pct_bp: 4000 })]))).toBeNull()
    expect(await code(savePlan(A, WA, 'Fixed ok', [ol('a', { pct_bp: 10000 }), ol('b', { pct_bp: null, fixed_minor: 99999999 })]))).toBeNull() // fixed amounts are not limited by the plan
  })
  it('refuses invalid amounts', async () => {
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: 0 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: 10001 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: null, fixed_minor: 0 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: null, fixed_minor: 9007199254740992 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: null, fixed_minor: null })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: 100, fixed_minor: 100 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: 12.5 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('a', { pct_bp: null, fixed_minor: 9007199254740991 })]))).toBeNull()
  })
  it('refuses duplicates and bad Other labels', async () => {
    expect(await code(savePlan(A, WA, 'p', [cl(food), cl(food, { pct_bp: 500 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [fl(fundA), fl(fundA, { pct_bp: 500 })]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('Savings'), ol('  savings  ')]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('   ')]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('x'.repeat(41))]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [ol('x'.repeat(40))]))).toBeNull()
  })
  it("refuses a subcategory, an income category, an archived category (new line) and another wallet's category or fund", async () => {
    expect(await code(savePlan(A, WA, 'p', [cl(sub)]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [cl(salary)]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [cl(archivedCat)]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [cl(foodX)]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [fl(fundX)]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [cl(crypto.randomUUID())]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'p', [{ dest_kind: 'other', other_label: 'a', category_id: food, pct_bp: 100 }]))).toBe('MW014')
  })
  it('an existing archived category line is kept on edit, but cannot be added by an edit', async () => {
    const id = await savePlan(A, WA, 'Archive keep', [cl(food)])
    await db.query(`update public.income_plan_lines set category_id = $2 where plan_id = $1`, [id, archivedCat]) // as if archived after the plan was saved
    expect(await code(savePlan(B, WA, 'Archive keep', [cl(archivedCat), ol('More')], id))).toBeNull()
    expect(await code(savePlan(B, WA, 'Archive keep', [cl(food)], id))).toBeNull() // dropped
    expect(await code(savePlan(B, WA, 'Archive keep', [cl(archivedCat)], id))).toBe('MW014') // no longer an existing line
  })
  it('is denied to non-members, other wallets, former members and anon; the wallet of a plan never changes', async () => {
    const id = await savePlan(A, WA, 'Private', [ol('Savings')])
    expect(await code(savePlan(X, WA, 'Hack', [ol('a')]))).toBe('42501')
    expect(await code(savePlan(X, WA, 'Hack', [ol('a')], id))).toBe('42501')
    expect(await code(savePlan(null, WA, 'Hack', [ol('a')]))).not.toBeNull()
    expect(await canSee(X, 'income_plans', id)).toBe(false)
    expect(await canSee(null, 'income_plans', id)).toBe(false)
    expect(await q(X, `select 1 from public.income_plan_lines where plan_id = $1`, [id])).toEqual([])
    expect(await q(null, `select 1 from public.income_plan_lines where plan_id = $1`, [id]).catch(() => [])).toEqual([])
    expect(await deletePlan(X, id)).toBe(0)
    // direct writes are granted to nobody
    expect(await code(as(A, () => db.query(`insert into public.income_plans (wallet_id, name) values ($1, 'x')`, [WA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.income_plans set name = 'x' where id = $1`, [id])))).toBe('42501')
    expect(await code(as(A, () => db.query(`insert into public.income_plan_lines (plan_id, wallet_id, position, dest_kind, other_label, pct_bp) values ($1, $2, 5, 'other', 'z', 100)`, [id, WA])))).toBe('42501')
    // another wallet's plan cannot be written into, and the wallet argument is ignored for an existing plan
    const idX = await savePlan(X, WX, 'X plan', [ol('a')])
    expect(await code(savePlan(A, WA, 'Hack', [ol('a')], idX))).toBe('42501')
    await savePlan(A, WX, 'Moved?', [ol('a')], id)
    expect((await planOf(id))!.wallet_id).toBe(WA)
    // a former member
    const own = await savePlan(L, WA, 'Leaver plan', [ol('Savings')])
    await rpc(L, 'public.leave_wallet($1)', [WA])
    expect(await canSee(L, 'income_plans', own)).toBe(false)
    expect(await code(savePlan(L, WA, 'More', [ol('a')]))).toBe('42501')
    expect(await code(savePlan(L, WA, 'Edit', [ol('a')], own))).toBe('42501')
    expect(await deletePlan(L, own)).toBe(0)
    expect(await canSee(A, 'income_plans', own)).toBe(true) // stays in the wallet
    expect(await deletePlan(B, own)).toBe(0) // a member cannot delete a former member's plan
    expect(await deletePlan(A, own)).toBe(1)
  })
  it('delete: creator while a member or the owner only', async () => {
    const id = await savePlan(B, WA, 'B plan', [ol('Savings')])
    expect(await deletePlan(C, id)).toBe(0)
    expect(await deletePlan(B, id)).toBe(1)
    const id2 = await savePlan(B, WA, 'B plan 2', [ol('Savings')])
    expect(await deletePlan(A, id2)).toBe(1)
    expect(await planLines(id2)).toEqual([]) // lines go with the plan
  })
})

describe('allocations', () => {
  it('any member applies a plan to any income of the wallet; the lines are copied with the plan name', async () => {
    const plan = await savePlan(A, WA, 'Salary plan', [cl(food, { pct_bp: 2500 }), ol('Savings', { pct_bp: 2000 }), fl(fundA, { pct_bp: null, fixed_minor: 10000 })])
    const t = await income(A, 100000)
    const id = await apply(C, t, plan, asInput(await planLines(plan)))
    const a = await allocOf(t)
    expect(a!.id).toBe(id)
    expect(a!.created_by).toBe(C)
    expect(a!.plan_name).toBe('Salary plan')
    expect((await allocLines(id)).map((l) => l.dest_kind)).toEqual(['category', 'other', 'fund'])
    for (const u of [A, B, C]) expect(await canSee(u, 'income_allocations', id)).toBe(true)
    await savePlan(A, WA, 'Plan renamed', [ol('Zzz')], plan) // editing the plan never changes an allocation
    expect((await allocOf(t))!.plan_name).toBe('Salary plan')
    expect(await allocLines(id)).toHaveLength(3)
  })
  it('can start blank', async () => {
    const t = await income(B)
    const id = await apply(B, t, null, [ol('Savings', { pct_bp: 1000 })])
    const a = await allocOf(t)
    expect(a!.plan_id).toBeNull()
    expect(a!.plan_name).toBeNull()
    expect(await allocLines(id)).toHaveLength(1)
  })
  it('one allocation per income', async () => {
    const t = await income(A)
    await apply(A, t, null, [ol('a')])
    const err = await apply(B, t, null, [ol('b')]).then(() => null, (e: { code?: string; message?: string }) => e)
    expect(err!.code).toBe('MW016')
    expect(err!.message).toBe('This income already has a plan.')
  })
  it('only an income can be allocated', async () => {
    const e = await income(A, 5000, { type: 'expense' })
    expect(await code(apply(A, e, null, [ol('a')]))).toBe('MW017')
    expect(await code(apply(A, crypto.randomUUID(), null, [ol('a')]))).toBe('42501')
  })
  it('refuses lines that add up to more than the income, accepts exactly the income; edit has the same rule', async () => {
    const t = await income(A, 100000)
    const err = await apply(A, t, null, [ol('a', { pct_bp: null, fixed_minor: 100001 })]).then(() => null, (e: { code?: string; message?: string }) => e)
    expect(err!.code).toBe('MW015')
    expect(err!.message).toBe('The plan adds up to more than this income.')
    expect(await code(apply(A, t, null, [ol('a', { pct_bp: 5000 }), ol('b', { pct_bp: null, fixed_minor: 50001 })]))).toBe('MW015')
    const id = await apply(A, t, null, [ol('a', { pct_bp: 5000 }), ol('b', { pct_bp: null, fixed_minor: 50000 })]) // exactly equal
    expect(await code(editAlloc(A, id, [ol('a', { pct_bp: null, fixed_minor: 100001 })]))).toBe('MW015')
    expect(await code(editAlloc(A, id, [ol('a', { pct_bp: null, fixed_minor: 100000 })]))).toBeNull()
    expect(await code(apply(A, await income(A, 100), null, [ol('a', { pct_bp: 6000 }), ol('b', { pct_bp: 6000 })]))).toBe('MW014') // over 100%
  })
  it('computes percentages exactly with floor, also at the largest amount', async () => {
    const t1 = await income(A, 1)
    expect(await code(apply(A, t1, null, [ol('a', { pct_bp: 1 })]))).toBeNull() // floor(1 x 1 / 10000) = 0
    const big = 9007199254740991
    const t2 = await income(A, big)
    expect(await code(apply(A, t2, null, [ol('a', { pct_bp: 10000 })]))).toBeNull()
    const t3 = await income(A, big)
    expect(await code(apply(A, t3, null, [ol('a', { pct_bp: 10000 }), ol('b', { pct_bp: null, fixed_minor: 1 })]))).toBe('MW015')
    const t4 = await income(A, big)
    expect(await code(apply(A, t4, null, [ol('a', { pct_bp: 9999 }), ol('b', { pct_bp: null, fixed_minor: 900719925474 })]))).toBeNull()
  })
  it('validates destinations like plans do, and the plan must be of the same wallet', async () => {
    const t = await income(A)
    expect(await code(apply(A, t, null, [cl(sub)]))).toBe('MW014')
    expect(await code(apply(A, t, null, [cl(archivedCat)]))).toBe('MW014')
    expect(await code(apply(A, t, null, [cl(foodX)]))).toBe('MW014')
    expect(await code(apply(A, t, null, [fl(fundX)]))).toBe('MW014')
    expect(await code(apply(A, t, null, [ol('a'), ol('A ')]))).toBe('MW014')
    const planX = await savePlan(X, WX, 'X', [ol('a')])
    expect(await code(apply(A, t, planX, [ol('a')]))).toBe('MW014')
    expect(await allocOf(t)).toBeUndefined()
  })
  it('an archived category line of the source plan is accepted on apply and kept on edit', async () => {
    const plan = await savePlan(A, WA, 'Old', [cl(food)])
    await db.query(`update public.income_plan_lines set category_id = $2 where plan_id = $1`, [plan, archivedCat])
    const t = await income(A)
    const id = await apply(B, t, plan, [cl(archivedCat), ol('Savings')])
    expect(await code(editAlloc(B, id, [cl(archivedCat, { pct_bp: 500 })]))).toBeNull()
    await editAlloc(B, id, [ol('Only')])
    expect(await code(editAlloc(B, id, [cl(archivedCat)]))).toBe('MW014') // dropped, so no longer an existing line
  })
  it('edit and remove: creator while a member, or the owner', async () => {
    const t = await income(A)
    const id = await apply(B, t, null, [ol('a')])
    expect(await code(editAlloc(C, id, [ol('b')]))).toBe('42501')
    expect(await code(editAlloc(B, id, [ol('b')]))).toBeNull()
    expect(await code(editAlloc(A, id, [ol('c')]))).toBeNull()
    expect((await allocLines(id))[0]!.other_label).toBe('c')
    expect(await code(editAlloc(X, id, [ol('x')]))).toBe('42501')
    expect(await code(editAlloc(null, id, [ol('x')]))).not.toBeNull()
    expect(await deleteAlloc(C, id)).toBe(0)
    expect(await deleteAlloc(X, id)).toBe(0)
    expect(await deleteAlloc(null, id)).toBe(0)
    expect(await deleteAlloc(B, id)).toBe(1)
    expect(await allocLines(id)).toEqual([])
    const id2 = await apply(C, t, null, [ol('a')])
    expect(await deleteAlloc(A, id2)).toBe(1)
  })
  it('non-members, other wallets, former members and anon cannot read or write', async () => {
    const t = await income(A)
    const id = await apply(A, t, null, [ol('a')])
    expect(await canSee(X, 'income_allocations', id)).toBe(false)
    expect(await canSee(null, 'income_allocations', id)).toBe(false)
    expect(await q(X, `select 1 from public.income_allocation_lines where allocation_id = $1`, [id])).toEqual([])
    expect(await q(null, `select 1 from public.income_allocation_lines where allocation_id = $1`, [id]).catch(() => [])).toEqual([])
    const t2 = await income(A)
    expect(await code(apply(X, t2, null, [ol('a')]))).toBe('42501')
    expect(await code(apply(null, t2, null, [ol('a')]))).not.toBeNull()
    expect(await code(as(A, () => db.query(`insert into public.income_allocations (wallet_id, transaction_id) values ($1, $2)`, [WA, t2])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.income_allocation_lines set pct_bp = 1 where allocation_id = $1`, [id])))).toBe('42501')
    // a former member
    const gone = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [gone])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, gone])
    const t3 = await income(A)
    const id3 = await apply(gone, t3, null, [ol('a')])
    await rpc(gone, 'public.leave_wallet($1)', [WA])
    expect(await canSee(gone, 'income_allocations', id3)).toBe(false)
    expect(await code(editAlloc(gone, id3, [ol('b')]))).toBe('42501')
    expect(await deleteAlloc(gone, id3)).toBe(0)
    expect(await code(apply(gone, await income(A), null, [ol('a')]))).toBe('42501')
    expect(await deleteAlloc(B, id3)).toBe(0)
    expect(await deleteAlloc(A, id3)).toBe(1)
  })
})

describe('what happens to an allocation when things change', () => {
  it('deleting the income removes the allocation', async () => {
    const t = await income(A)
    const id = await apply(A, t, null, [ol('a')])
    const v = Number((await db.query<{ version: string }>(`select version from public.transactions where id = $1`, [t])).rows[0]!.version)
    await as(A, () => db.query(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false)`, [crypto.randomUUID(), t, v]))
    expect(await allocOf(t)).toBeUndefined()
    expect(await allocLines(id)).toEqual([])
  })
  it('changing the type to expense or transfer removes it; changing amount and date keeps it', async () => {
    const t = await income(A, 100000)
    const id = await apply(A, t, null, [ol('a', { pct_bp: 5000 })])
    await mutate(A, t, payload({ amount_minor: 200000, date: '2026-12-01' }))
    expect((await allocOf(t))!.id).toBe(id)
    expect(await allocLines(id)).toHaveLength(1)
    await mutate(A, t, payload({ type: 'expense', category_id: food }))
    expect(await allocOf(t)).toBeUndefined()
    const t2 = await income(A)
    await apply(A, t2, null, [ol('a')])
    const bank = await acc(A, WA, 'Bank', 'bank')
    await mutate(A, t2, payload({ type: 'transfer', category_id: null, destination_account_id: bank }))
    expect(await allocOf(t2)).toBeUndefined()
  })
  it('an income lowered below its lines is not refused: the allocation stays', async () => {
    const t = await income(A, 100000)
    await apply(A, t, null, [ol('a', { pct_bp: null, fixed_minor: 90000 })])
    await mutate(A, t, payload({ amount_minor: 1000 }))
    expect(await allocOf(t)).toBeDefined()
  })
  it('deleting the plan keeps the allocation as "from a deleted plan"', async () => {
    const plan = await savePlan(A, WA, 'Doomed', [ol('a')])
    const t = await income(A)
    const id = await apply(A, t, plan, [ol('a')])
    expect(await deletePlan(A, plan)).toBe(1)
    const a = await allocOf(t)
    expect(a!.plan_id).toBeNull()
    expect(a!.plan_name).toBe('Doomed')
    expect(await allocLines(id)).toHaveLength(1)
  })
  it('deleting a category or a fund keeps the lines with an empty destination; category deletion still works', async () => {
    const c = await newCat(WA, 'Temp cat')
    const f = (await db.query<{ id: string }>(`insert into public.reserved_funds (wallet_id, account_id, name, created_by) values ($1, $2, 'Temp fund', $3) returning id`, [WA, cash, A])).rows[0]!.id
    const plan = await savePlan(A, WA, 'Temp', [cl(c), fl(f), ol('x')])
    const t = await income(A)
    const id = await apply(A, t, plan, [cl(c), fl(f), ol('x')])
    await as(A, () => db.query(`delete from public.categories where id = $1`, [c]))
    await as(A, () => db.query(`delete from public.reserved_funds where id = $1`, [f]))
    const lines = await allocLines(id)
    expect(lines.map((l) => [l.dest_kind, l.category_id, l.fund_id])).toEqual([['category', null, null], ['fund', null, null], ['other', null, null]])
    const pl = await planLines(plan)
    expect(pl.map((l) => l.dest_kind)).toEqual(['category', 'fund', 'other'])
    expect(pl[0]!.category_id).toBeNull()
    // the deleted-destination lines can be kept on edit, never added
    expect(await code(editAlloc(A, id, [{ dest_kind: 'category', pct_bp: 100 }, { dest_kind: 'fund', pct_bp: 100 }, ol('x')]))).toBeNull()
    expect(await code(editAlloc(A, id, [{ dest_kind: 'category', pct_bp: 100 }, { dest_kind: 'category', pct_bp: 100 }]))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'Temp', [{ dest_kind: 'fund', pct_bp: 100 }, { dest_kind: 'fund', pct_bp: 100 }], plan))).toBe('MW014')
    expect(await code(savePlan(A, WA, 'Temp', [{ dest_kind: 'fund', pct_bp: 100 }], plan))).toBeNull()
  })
  it('archiving a category changes nothing', async () => {
    const c = await newCat(WA, 'Soon archived')
    const plan = await savePlan(A, WA, 'p', [cl(c)])
    await db.query(`update public.categories set archived_at = now() where id = $1`, [c])
    expect((await planLines(plan))[0]!.category_id).toBe(c)
  })
  it('plans and allocations change no transaction, budget or reserve entry', async () => {
    const count = (sql: string) => db.query<{ n: string }>(sql, [WA]).then((r) => r.rows[0]!.n)
    const tx = () => count(`select count(*)::text as n from public.transactions where wallet_id = $1`)
    const budgets = () => count(`select count(*)::text as n from public.budgets where wallet_id = $1`)
    const entries = () => count(`select count(*)::text as n from public.reserved_fund_entries where wallet_id = $1`)
    const t = await income(A, 5000)
    const [tx0, b0, e0] = [await tx(), await budgets(), await entries()]
    const plan = await savePlan(A, WA, 'Neutral', [cl(food), fl(fundA)])
    await apply(A, t, plan, [cl(food, { pct_bp: 5000 }), fl(fundA, { pct_bp: 5000 })])
    expect([await tx(), await budgets(), await entries()]).toEqual([tx0, b0, e0])
  })
})

describe('archived wallet', () => {
  it('allows plans and allocations to be created, edited and deleted', async () => {
    const W = await wallet(A, 'Archived soon')
    const a = await acc(A, W, 'Cash')
    const sal = await cat(W, 'Salary')
    const t = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'income', 10000, '2026-11-05')`, [t, a, sal]))
    await rpc(A, 'public.archive_wallet($1)', [W])
    const plan = await savePlan(A, W, 'Archived plan', [ol('Savings')])
    expect(await code(savePlan(A, W, 'Edited', [ol('Savings', { pct_bp: 500 })], plan))).toBeNull()
    const id = await apply(A, t, plan, [ol('Savings')])
    expect(await code(editAlloc(A, id, [ol('Savings', { pct_bp: 100 })]))).toBeNull()
    expect(await deleteAlloc(A, id)).toBe(1)
    expect(await deletePlan(A, plan)).toBe(1)
  })
})

describe('account deletion', () => {
  it('anonymizes plans and allocations in a surviving wallet; only the owner then manages them', async () => {
    const plan = await savePlan(D, WA, 'Dee plan', [ol('Savings')])
    const t = await income(A)
    const alloc = await apply(D, t, plan, [ol('Savings')])
    const res = await rpc(D, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0]!.r as { ok: boolean }).ok).toBe(true)
    expect((await planOf(plan))!.created_by).toBeNull()
    expect((await allocOf(t))!.created_by).toBeNull()
    expect(await deletePlan(B, plan)).toBe(0)
    expect(await code(editAlloc(B, alloc, [ol('x')]))).toBe('42501')
    expect(await deleteAlloc(B, alloc)).toBe(0)
    expect(await code(editAlloc(A, alloc, [ol('x')]))).toBeNull()
    expect(await deleteAlloc(A, alloc)).toBe(1)
    expect(await deletePlan(A, plan)).toBe(1)
  })
  it('those of a wallet deleted with a sole owner go with it', async () => {
    const solo = '77777777-7777-4777-8777-777777777777'
    await db.query(`insert into auth.users (id) values ($1)`, [solo])
    const w = await wallet(solo, 'Solo')
    const a = await acc(solo, w, 'Cash')
    const sal = await cat(w, 'Salary')
    const t = crypto.randomUUID()
    await as(solo, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'income', 10000, '2026-11-05')`, [t, a, sal]))
    const plan = await savePlan(solo, w, 'Solo plan', [ol('Savings')])
    await apply(solo, t, plan, [ol('Savings')])
    const res = await rpc(solo, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((res.rows[0]!.r as { ok: boolean }).ok).toBe(true)
    for (const tbl of ['income_plans', 'income_plan_lines', 'income_allocations', 'income_allocation_lines']) {
      expect((await db.query(`select 1 from public.${tbl} where wallet_id = $1`, [w])).rows).toHaveLength(0)
    }
  })
})

describe('export reads', () => {
  it('a member reads plans, lines, allocations and their lines of the wallet; an outsider reads nothing', async () => {
    const plan = await savePlan(A, WA, 'Export plan', [ol('Savings')])
    const t = await income(A)
    await apply(A, t, plan, [ol('Savings')])
    expect((await q(B, `select id, wallet_id, name, created_by, created_at from public.income_plans where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    expect((await q(B, `select id, plan_id, position, dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor from public.income_plan_lines where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    expect((await q(B, `select id, transaction_id, plan_id, plan_name, created_by from public.income_allocations where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    expect((await q(B, `select id, allocation_id, position, dest_kind from public.income_allocation_lines where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    for (const tbl of ['income_plans', 'income_plan_lines', 'income_allocations', 'income_allocation_lines']) {
      expect(await q(X, `select 1 from public.${tbl} where wallet_id = $1`, [WA])).toEqual([])
    }
  })
})
