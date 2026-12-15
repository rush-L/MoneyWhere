// Income plan actions (spec sections 9.3, 12.3, 12.4): Reserve now on apply and automatic plans on recurring income rules.
// Real migrations + RLS in PGlite with a stubbed `auth` schema. All amounts are made up.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // member of WA
const X = '44444444-4444-4444-8444-444444444444' // owner of WX only
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let gcash: string
let cashX: string
let food: string
let salary: string
let fundA: string
let fundB: string
let fundX: string
let planX: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query<{ r: unknown }>(`select ${call} as r`, args))
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)
const fund = (w: string, account: string, name: string, by: string) =>
  db.query<{ id: string }>(`insert into public.reserved_funds (wallet_id, account_id, name, created_by) values ($1, $2, $3, $4) returning id`, [w, account, name, by]).then((r) => r.rows[0]!.id)

type Line = { dest_kind: 'category' | 'fund' | 'other'; category_id?: string | null; fund_id?: string | null; other_label?: string | null; pct_bp?: number | null; fixed_minor?: number | null }
const fl = (id: string, o: Partial<Line> = {}): Line => ({ dest_kind: 'fund', fund_id: id, pct_bp: 1000, ...o })
const cl = (id: string, o: Partial<Line> = {}): Line => ({ dest_kind: 'category', category_id: id, pct_bp: 2000, ...o })
const ol = (label: string, o: Partial<Line> = {}): Line => ({ dest_kind: 'other', other_label: label, pct_bp: 1000, ...o })
const savePlan = (uid: string, w: string, name: string, lines: Line[]) =>
  rpc(uid, 'public.save_income_plan($1, null, $2, $3::jsonb)', [w, name, JSON.stringify(lines)]).then((r) => r.rows[0]!.r as string)

const income = (uid: string, amount = 100000, o: { account?: string; date?: string; rule?: string; occurrence?: string; type?: string; category?: string | null } = {}) => {
  const id = crypto.randomUUID()
  const type = o.type ?? 'income'
  return as(uid, () => db.query(
    `insert into public.transactions (id, account_id, category_id, type, amount_minor, date, recurring_rule_id, occurrence_date) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, o.account ?? cash, o.category !== undefined ? o.category : type === 'income' ? salary : food, type, amount, o.date ?? '2026-11-05', o.rule ?? null, o.rule ? (o.occurrence ?? o.date ?? '2026-11-05') : null])).then(() => id)
}
const applyReserve = (uid: string | null, txId: string, planId: string | null, lines: Line[], funds: (string | null)[] | null) =>
  rpc(uid, 'public.apply_income_plan($1, $2, $3::jsonb, $4::uuid[])', [txId, planId, JSON.stringify(lines), funds]).then((r) => r.rows[0]!.r as string)
type Entry = { id: string; fund_id: string; wallet_id: string; kind: string; amount_minor: string; entry_date: string; note: string | null; created_by: string | null; allocation_id: string | null }
const entriesOf = (fundId: string) => db.query<Entry>(`select id, fund_id, wallet_id, kind, amount_minor::text, entry_date::text, note, created_by, allocation_id from public.reserved_fund_entries where fund_id = $1 order by created_at, id`, [fundId]).then((r) => r.rows)
const entryCount = () => db.query<{ n: number }>(`select count(*)::int n from public.reserved_fund_entries`).then((r) => r.rows[0]!.n)
type Alloc = { id: string; plan_id: string | null; plan_name: string | null; created_by: string | null; auto_applied: boolean }
const allocOf = (txId: string) => db.query<Alloc>(`select id, plan_id, plan_name, created_by, auto_applied from public.income_allocations where transaction_id = $1`, [txId]).then((r) => r.rows[0])
const allocLineCount = (id: string) => db.query<{ n: number }>(`select count(*)::int n from public.income_allocation_lines where allocation_id = $1`, [id]).then((r) => r.rows[0]!.n)

const addRule = (uid: string | null, o: { type?: string; plan?: string | null; account?: string; amount?: number } = {}) => {
  const id = crypto.randomUUID()
  const type = o.type ?? 'income'
  return as(uid, () => db.query(
    `insert into public.recurring_rules (id, account_id, category_id, type, amount_minor, frequency, start_date, income_plan_id) values ($1, $2, $3, $4, $5, 'monthly', '2026-10-01', $6)`,
    [id, o.account ?? cash, type === 'expense' ? food : null, type, o.amount ?? 100000, o.plan ?? null])).then(() => id)
}
const ruleOf = (id: string) => db.query<{ income_plan_id: string | null; type: string }>(`select income_plan_id, type from public.recurring_rules where id = $1`, [id]).then((r) => r.rows[0])
const updateRule = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.recurring_rules set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)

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
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  gcash = await acc(A, WA, 'GCash')
  cashX = await acc(X, WX, 'X cash')
  food = (await db.query<{ id: string }>(`insert into public.categories (wallet_id, name, kind) values ($1, 'Meals', 'expense') returning id`, [WA])).rows[0]!.id
  salary = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Salary'`, [WA])).rows[0]!.id
  fundA = await fund(WA, cash, 'Emergency', A)
  fundB = await fund(WA, gcash, 'Christmas', B)
  fundX = await fund(WX, cashX, 'X fund', X)
  planX = await savePlan(X, WX, 'X plan', [ol('Savings')])
})

describe('Reserve now: apply_income_plan', () => {
  it('writes the allocation and one reserve entry per ticked fund, server-computed, dated the income, linked, by the applier', async () => {
    const t = await income(B, 123457, { date: '2026-11-07' })
    const lines = [fl(fundA, { pct_bp: 1000 }), fl(fundB, { pct_bp: null, fixed_minor: 30000 }), cl(food)]
    const id = await applyReserve(B, t, null, lines, [fundA, fundB])
    expect((await allocOf(t))!.id).toBe(id)
    const [ea] = (await entriesOf(fundA)).filter((e) => e.allocation_id === id)
    const [eb] = (await entriesOf(fundB)).filter((e) => e.allocation_id === id)
    // 10% of 123457 rounds down to 12345 (exact integer arithmetic).
    expect(ea).toMatchObject({ kind: 'reserve', amount_minor: '12345', entry_date: '2026-11-07', note: null, created_by: B, wallet_id: WA })
    expect(eb).toMatchObject({ kind: 'reserve', amount_minor: '30000', entry_date: '2026-11-07', created_by: B })
  })

  it('reserves only the ticked funds; none ticked (empty or null) is a plain apply', async () => {
    const before = await entryCount()
    const t1 = await income(A)
    await applyReserve(A, t1, null, [fl(fundA), fl(fundB)], [fundB])
    expect(await entryCount()).toBe(before + 1)
    const t2 = await income(A)
    await applyReserve(A, t2, null, [fl(fundA)], [])
    const t3 = await income(A)
    await applyReserve(A, t3, null, [fl(fundA)], null)
    expect(await entryCount()).toBe(before + 1)
    expect(await allocOf(t2)).toBeTruthy()
    expect(await allocOf(t3)).toBeTruthy()
  })

  it('applies from a saved plan and keeps its name', async () => {
    const p = await savePlan(C, WA, 'Normal Salary', [fl(fundA, { pct_bp: 500 })])
    const t = await income(C, 200000)
    const id = await applyReserve(C, t, p, [fl(fundA, { pct_bp: 500 })], [fundA])
    expect(await allocOf(t)).toMatchObject({ plan_id: p, plan_name: 'Normal Salary', auto_applied: false })
    expect((await entriesOf(fundA)).find((e) => e.allocation_id === id)!.amount_minor).toBe('10000')
  })

  it('refuses a fund that is not a line, the same fund twice, a null fund and a 0 line; nothing is written', async () => {
    const before = await entryCount()
    const t = await income(A, 5)
    expect(await code(applyReserve(A, t, null, [fl(fundA)], [fundB]))).toBe('MW014')
    expect(await code(applyReserve(A, t, null, [fl(fundA, { pct_bp: 5000 })], [fundA, fundA]))).toBe('MW014')
    expect(await code(applyReserve(A, t, null, [fl(fundA, { pct_bp: 5000 })], [null]))).toBe('MW014')
    // 10% of 0.05 is 0: no reserve of zero.
    expect(await code(applyReserve(A, t, null, [fl(fundA)], [fundA]))).toBe('MW014')
    expect(await allocOf(t)).toBeUndefined()
    expect(await entryCount()).toBe(before)
  })

  it('a refused allocation reserves nothing: over the income, already planned, not an income', async () => {
    const before = await entryCount()
    const t = await income(A, 10000)
    expect(await code(applyReserve(A, t, null, [fl(fundA, { pct_bp: null, fixed_minor: 10001 })], [fundA]))).toBe('MW015')
    await applyReserve(A, t, null, [fl(fundA)], [])
    expect(await code(applyReserve(A, t, null, [fl(fundA)], [fundA]))).toBe('MW016')
    const e = await income(A, 10000, { type: 'expense' })
    expect(await code(applyReserve(A, e, null, [fl(fundA)], [fundA]))).toBe('MW017')
    expect(await entryCount()).toBe(before)
  })

  it('denied: non-member, another wallet, former member and anon; nothing is written', async () => {
    const before = await entryCount()
    const t = await income(A)
    expect(await code(applyReserve(X, t, null, [fl(fundA)], [fundA]))).toBe('42501')
    expect(await code(applyReserve(null, t, null, [fl(fundA)], [fundA]))).not.toBeNull()
    // A fund of another wallet cannot be a line of this wallet's allocation.
    expect(await code(applyReserve(A, t, null, [fl(fundX)], [fundX]))).toBe('MW014')
    const tx2 = await income(X, 100000, { account: cashX, category: null })
    expect(await code(applyReserve(A, tx2, null, [fl(fundX)], [fundX]))).toBe('42501')
    const tl = await income(L)
    await rpc(L, 'public.leave_wallet($1)', [WA])
    expect(await code(applyReserve(L, tl, null, [fl(fundA)], [fundA]))).toBe('42501')
    expect(await allocOf(t)).toBeUndefined()
    expect(await allocOf(tl)).toBeUndefined()
    expect(await entryCount()).toBe(before)
  })

  it('the allocation link cannot be set or changed directly', async () => {
    const t = await income(A)
    const id = await applyReserve(A, t, null, [fl(fundA)], [])
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor, allocation_id) values ($1, 'reserve', 100, $2)`, [fundA, id])))).toBe('42501')
    const t2 = await income(A)
    const id2 = await applyReserve(A, t2, null, [fl(fundA)], [fundA])
    const e = (await entriesOf(fundA)).find((x) => x.allocation_id === id2)!
    expect(await code(as(A, () => db.query(`update public.reserved_fund_entries set allocation_id = null where id = $1`, [e.id])))).toBe('42501')
  })

  it('editing the allocation or the income amount changes no entry; removing the allocation or deleting the income keeps it unlinked', async () => {
    const t = await income(B, 100000)
    const id = await applyReserve(B, t, null, [fl(fundA)], [fundA])
    const entry = (await entriesOf(fundA)).find((x) => x.allocation_id === id)!
    await rpc(B, 'public.update_income_allocation($1, $2::jsonb)', [id, JSON.stringify([fl(fundA, { pct_bp: 3000 })])])
    await db.query(`update public.transactions set amount_minor = 500000 where id = $1`, [t])
    expect((await entriesOf(fundA)).find((x) => x.id === entry.id)).toMatchObject({ amount_minor: '10000', allocation_id: id })
    expect(await as(B, () => db.query(`delete from public.income_allocations where id = $1`, [id])).then((r) => r.affectedRows)).toBe(1)
    expect((await entriesOf(fundA)).find((x) => x.id === entry.id)).toMatchObject({ amount_minor: '10000', allocation_id: null })

    const t2 = await income(B, 100000)
    const id2 = await applyReserve(B, t2, null, [fl(fundA)], [fundA])
    const entry2 = (await entriesOf(fundA)).find((x) => x.allocation_id === id2)!
    await db.query(`delete from public.transactions where id = $1`, [t2])
    expect((await entriesOf(fundA)).find((x) => x.id === entry2.id)).toMatchObject({ amount_minor: '10000', allocation_id: null })
  })

  it('allowed in an archived wallet', async () => {
    const t = await income(A)
    await rpc(A, 'public.archive_wallet($1)', [WA])
    try {
      const id = await applyReserve(B, t, null, [fl(fundA)], [fundA])
      expect((await entriesOf(fundA)).some((x) => x.allocation_id === id)).toBe(true)
    } finally {
      await rpc(A, 'public.unarchive_wallet($1)', [WA])
    }
  })

  it('members read the link like any entry; another wallet does not see it', async () => {
    const t = await income(A)
    const id = await applyReserve(A, t, null, [fl(fundA)], [fundA])
    const seen = (uid: string) => as(uid, () => db.query<{ id: string }>(`select id from public.reserved_fund_entries where allocation_id = $1`, [id])).then((r) => r.rows.length)
    expect(await seen(C)).toBe(1)
    expect(await seen(X)).toBe(0)
  })
})

describe('automatic plans on recurring income rules', () => {
  it('an income rule names a plan of its wallet; a confirmed occurrence gets the plan, automatic, by who confirmed, never reserving', async () => {
    const before = await entryCount()
    const p = await savePlan(A, WA, 'Salary plan', [fl(fundA, { pct_bp: 2000 }), cl(food, { pct_bp: null, fixed_minor: 30000 })])
    const r = await addRule(B, { plan: p })
    expect((await ruleOf(r))!.income_plan_id).toBe(p)
    const t = await income(C, 150000, { rule: r, occurrence: '2026-11-01' })
    const a = (await allocOf(t))!
    expect(a).toMatchObject({ plan_id: p, plan_name: 'Salary plan', created_by: C, auto_applied: true })
    expect(await allocLineCount(a.id)).toBe(2)
    expect(await entryCount()).toBe(before)
  })

  it('also through a replayed confirmation sent as another member (the trigger runs on the insert)', async () => {
    const p = await savePlan(A, WA, 'Replay plan', [ol('Savings')])
    const r = await addRule(A, { plan: p })
    const t = await income(B, 100000, { rule: r, occurrence: '2026-12-01' })
    expect(await allocOf(t)).toMatchObject({ created_by: B, auto_applied: true })
  })

  it('skipped without refusing the income: plan over the amount, rule without a plan, plan deleted, not an income rule link', async () => {
    const big = await savePlan(A, WA, 'Big', [ol('Rent', { pct_bp: null, fixed_minor: 200000 })])
    const r = await addRule(A, { plan: big })
    const t = await income(A, 100000, { rule: r, occurrence: '2026-10-01' })
    expect(await allocOf(t)).toBeUndefined()
    // ... and Plan this income still works afterwards.
    expect(await applyReserve(A, t, null, [ol('Savings')], [])).toBeTruthy()

    const r2 = await addRule(A)
    expect(await allocOf(await income(A, 100000, { rule: r2, occurrence: '2026-10-01' }))).toBeUndefined()

    const gone = await savePlan(A, WA, 'Gone', [ol('Savings')])
    const r3 = await addRule(A, { plan: gone })
    await as(A, () => db.query(`delete from public.income_plans where id = $1`, [gone]))
    expect((await ruleOf(r3))!.income_plan_id).toBeNull()
    expect(await allocOf(await income(A, 100000, { rule: r3, occurrence: '2026-10-01' }))).toBeUndefined()

    // An income without a rule, and edits, apply nothing.
    const plain = await income(A)
    expect(await allocOf(plain)).toBeUndefined()
  })

  it('a plan of another wallet, and a plan on an expense or transfer rule, are refused', async () => {
    expect(await code(addRule(A, { plan: planX }))).toBe('23503')
    const p = await savePlan(A, WA, 'Exp', [ol('Savings')])
    expect(await code(addRule(A, { type: 'expense', plan: p }))).toBe('MW014')
    const r = await addRule(A)
    expect(await code(updateRule(A, r, 'income_plan_id = $2', [planX]))).toBe('23503')
  })

  it('a type change away from income clears the plan', async () => {
    const p = await savePlan(A, WA, 'Type', [ol('Savings')])
    const r = await addRule(A, { plan: p })
    expect(await updateRule(A, r, `type = 'expense', category_id = $2`, [food])).toBe(1)
    expect(await ruleOf(r)).toMatchObject({ type: 'expense', income_plan_id: null })
  })

  it('who may edit the rule sets the plan: owner any, member own only; outsider, former member and anon cannot', async () => {
    const p = await savePlan(A, WA, 'Perm', [ol('Savings')])
    const mine = await addRule(B)
    const theirs = await addRule(C)
    expect(await updateRule(B, mine, 'income_plan_id = $2', [p])).toBe(1)
    expect(await updateRule(B, theirs, 'income_plan_id = $2', [p])).toBe(0)
    expect(await updateRule(A, theirs, 'income_plan_id = $2', [p])).toBe(1)
    expect(await updateRule(X, mine, 'income_plan_id = null')).toBe(0)
    expect(await code(updateRule(null, mine, 'income_plan_id = null'))).not.toBeNull()
    expect((await ruleOf(mine))!.income_plan_id).toBe(p)
    // A former member writes no rule.
    const M = '77777777-7777-4777-8777-777777777777'
    await db.query(`insert into auth.users (id) values ($1)`, [M])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, M])
    const own = await addRule(M)
    await rpc(M, 'public.leave_wallet($1)', [WA])
    expect(await code(addRule(M, { plan: p }))).not.toBeNull()
    expect(await updateRule(M, own, 'income_plan_id = $2', [p])).toBe(0)
  })

  it('an automatic allocation is managed like any other (creator while member, or owner) and the rule changing later does not touch it', async () => {
    const p = await savePlan(A, WA, 'Later', [ol('Savings')])
    const r = await addRule(A, { plan: p })
    const t = await income(B, 100000, { rule: r, occurrence: '2027-01-01' })
    const a = (await allocOf(t))!
    await updateRule(A, r, 'income_plan_id = null')
    expect(await allocOf(t)).toMatchObject({ id: a.id, plan_id: p })
    expect(await as(C, () => db.query(`delete from public.income_allocations where id = $1`, [a.id])).then((x) => x.affectedRows)).toBe(0)
    expect(await as(B, () => db.query(`delete from public.income_allocations where id = $1`, [a.id])).then((x) => x.affectedRows)).toBe(1)
  })

  it('account deletion still works with automatic allocations and linked entries', async () => {
    const D = '66666666-6666-4666-8666-666666666666'
    await db.query(`insert into auth.users (id) values ($1)`, [D])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, D])
    const p = await savePlan(A, WA, 'Anon', [fl(fundA)])
    const r = await addRule(A, { plan: p })
    const t = await income(D, 100000, { rule: r, occurrence: '2027-02-01' })
    const t2 = await income(D)
    const id2 = await applyReserve(D, t2, null, [fl(fundA)], [fundA])
    const res = await rpc(D, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0]!.r as { ok: boolean }).ok).toBe(true)
    expect(await allocOf(t)).toMatchObject({ created_by: null, auto_applied: true })
    expect((await entriesOf(fundA)).find((e) => e.allocation_id === id2)).toMatchObject({ created_by: null })
  })
})
