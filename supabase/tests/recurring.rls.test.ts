// Recurring transactions (spec section 9.3). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const D = '77777777-7777-4777-8777-777777777777' // member of WA who deletes their account
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let accA: string
let accA2: string
let accX: string
let food: string
let foodX: string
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
const acc = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)

type RuleOpts = { type?: string; account?: string; dest?: string | null; category?: string | null; paid?: string | null; frequency?: string; interval?: number; start?: string; end?: string | null; amount?: number; paused?: boolean; id?: string }
/** Direct client INSERT of a rule. */
const addRule = (uid: string | null, o: RuleOpts = {}) => {
  const type = o.type ?? 'expense'
  const id = o.id ?? crypto.randomUUID()
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? accA,
    destination_account_id: type === 'transfer' ? (o.dest === undefined ? accA2 : o.dest) : null,
    category_id: o.category === undefined ? (type === 'expense' ? food : null) : o.category,
    type,
    amount_minor: o.amount ?? 150000,
    frequency: o.frequency ?? 'monthly',
    interval_count: o.interval ?? 1,
    start_date: o.start ?? '2026-10-01',
    end_date: o.end ?? null,
  }
  if (o.paid !== undefined) cols.paid_by_user_id = o.paid
  if (o.paused) cols.paused_at = '2020-01-01T00:00:00Z'
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.recurring_rules (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type RuleRow = { id: string; wallet_id: string; created_by: string | null; paid_by_user_id: string | null; paused_at: string | null; note: string | null; type: string }
const rule = (id: string) => db.query<RuleRow>(`select * from public.recurring_rules where id = $1`, [id]).then((r) => r.rows[0])
const updateRule = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.recurring_rules set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows)
const deleteRule = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.recurring_rules where id = $1`, [id])).then((r) => r.affectedRows)

/** Direct client INSERT of a transaction (the confirm path). */
const confirm = (uid: string | null, ruleId: string | null, date: string | null, o: { id?: string; account?: string; category?: string | null; type?: string; paid?: string | null } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'expense'
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? accA,
    category_id: o.category === undefined ? (type === 'expense' ? food : null) : o.category,
    type,
    amount_minor: 150000,
    date: date ?? '2026-10-01',
  }
  if (ruleId !== null || date !== null) {
    cols.recurring_rule_id = ruleId
    cols.occurrence_date = date
  }
  if (o.paid !== undefined) cols.paid_by_user_id = o.paid
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type TxRow = { id: string; recurring_rule_id: string | null; occurrence_date: string | null; created_by: string | null; version: string }
const tx = (id: string) => db.query<TxRow>(`select id, recurring_rule_id, occurrence_date::text occurrence_date, created_by, version from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const skip = (uid: string | null, ruleId: string, date: string) =>
  as(uid, () => db.query(`insert into public.recurring_skips (rule_id, occurrence_date) values ($1, $2)`, [ruleId, date]))
const skips = (ruleId: string) => db.query<{ occurrence_date: string }>(`select occurrence_date::text from public.recurring_skips where rule_id = $1 order by 1`, [ruleId]).then((r) => r.rows.map((x) => x.occurrence_date))
const unskip = (uid: string | null, ruleId: string, date: string) =>
  as(uid, () => db.query(`delete from public.recurring_skips where rule_id = $1 and occurrence_date = $2`, [ruleId, date])).then((r) => r.affectedRows)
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
  for (const u of [A, B, C, X, L, R, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, R, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  accA = await acc(A, WA, 'Cash')
  accA2 = await acc(A, WA, 'Bank')
  accX = await acc(X, WX, 'X cash')
  const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
  food = await cat(WA, 'Groceries')
  foodX = await cat(WX, 'Groceries')
  salary = await cat(WA, 'Salary')
})

describe('rules: create and read', () => {
  it('the owner and a member can create a rule; created_by and wallet_id come from the database', async () => {
    const a = await rule(await addRule(A))
    expect([a!.created_by, a!.wallet_id]).toEqual([A, WA])
    const b = await rule(await addRule(B, { type: 'income', category: salary }))
    expect([b!.created_by, b!.wallet_id]).toEqual([B, WA])
  })
  it('a client cannot supply created_by or wallet_id', async () => {
    await expect(as(B, () => db.query(`insert into public.recurring_rules (id, created_by, account_id, type, amount_minor, category_id, frequency, start_date) values (gen_random_uuid(), $1, $2, 'expense', 100, $3, 'weekly', '2026-10-01')`, [A, accA, food]))).rejects.toThrow(/permission denied/)
    await expect(as(B, () => db.query(`insert into public.recurring_rules (id, wallet_id, account_id, type, amount_minor, category_id, frequency, start_date) values (gen_random_uuid(), $1, $2, 'expense', 100, $3, 'weekly', '2026-10-01')`, [WA, accA, food]))).rejects.toThrow(/permission denied/)
  })
  it('members read rules; a non-member and anon see nothing or are denied', async () => {
    const id = await addRule(A)
    for (const u of [A, B, C]) expect((await q<{ id: string }>(u, 'select id from public.recurring_rules where id = $1', [id])).length).toBe(1)
    expect(await q(X, 'select id from public.recurring_rules where id = $1', [id])).toEqual([])
    await expect(q(null, 'select id from public.recurring_rules')).rejects.toThrow(/permission denied/)
  })
  it('a non-member, anon, a member who left and a removed member cannot create a rule', async () => {
    await expect(addRule(X, { account: accA })).rejects.toThrow()
    await expect(addRule(null)).rejects.toThrow(/permission denied/)
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    await expect(addRule(L)).rejects.toThrow()
    await expect(addRule(R)).rejects.toThrow()
  })
  it('former members (left, removed) cannot read rules, skips or manage anything', async () => {
    const id = await addRule(A)
    await skip(A, id, '2026-10-01')
    for (const u of [L, R]) {
      expect(await q(u, 'select id from public.recurring_rules where id = $1', [id])).toEqual([])
      expect(await q(u, 'select rule_id from public.recurring_skips where rule_id = $1', [id])).toEqual([])
      expect(await updateRule(u, id, `note = 'x'`)).toBe(0)
      expect(await deleteRule(u, id)).toBe(0)
      await expect(skip(u, id, '2026-11-01')).rejects.toThrow()
      expect(await unskip(u, id, '2026-10-01')).toBe(0)
      await expect(confirm(u, id, '2026-11-01')).rejects.toThrow()
    }
  })
})

describe('rules: validation mirrors a transaction', () => {
  it('rejects bad amounts, frequency, interval and dates', async () => {
    await expect(addRule(A, { amount: 0 })).rejects.toThrow()
    await expect(addRule(A, { amount: -5 })).rejects.toThrow()
    await expect(addRule(A, { amount: 9007199254740992 })).rejects.toThrow()
    await expect(addRule(A, { frequency: 'daily' })).rejects.toThrow()
    await expect(addRule(A, { interval: 0 })).rejects.toThrow()
    await expect(addRule(A, { interval: 13 })).rejects.toThrow()
    await expect(addRule(A, { end: '2026-09-30' })).rejects.toThrow()
    expect(await rule(await addRule(A, { end: '2026-10-01' }))).toBeTruthy()
    expect(await rule(await addRule(A, { amount: 9007199254740991, interval: 12 }))).toBeTruthy()
  })
  it('an expense needs a category; income does not; a transfer has none', async () => {
    await expect(addRule(A, { category: null })).rejects.toThrow()
    expect(await rule(await addRule(A, { type: 'income', category: null }))).toBeTruthy()
    await expect(addRule(A, { type: 'transfer', category: food })).rejects.toThrow()
  })
  it('a transfer needs a distinct destination in the same wallet', async () => {
    await expect(addRule(A, { type: 'transfer', dest: null })).rejects.toThrow()
    await expect(addRule(A, { type: 'transfer', dest: accA })).rejects.toThrow()
    await expect(addRule(A, { type: 'transfer', dest: accX })).rejects.toThrow() // cross-wallet destination
    expect(await rule(await addRule(A, { type: 'transfer' }))).toBeTruthy()
  })
  it('a transfer has no payer (forced to NULL)', async () => {
    const id = await addRule(A, { type: 'transfer', paid: B })
    expect((await rule(id))!.paid_by_user_id).toBeNull()
  })
  it('category kind must match the type', async () => {
    await expect(addRule(A, { type: 'expense', category: salary })).rejects.toMatchObject({ code: 'MW001' })
    await expect(addRule(A, { type: 'income', category: food })).rejects.toMatchObject({ code: 'MW001' })
    const id = await addRule(A)
    await expect(updateRule(A, id, `type = 'income'`)).rejects.toMatchObject({ code: 'MW001' })
  })
  it('rejects an account or category of another wallet', async () => {
    await expect(addRule(A, { account: accX })).rejects.toThrow()
    await expect(addRule(A, { category: foodX })).rejects.toThrow()
    const id = await addRule(A)
    await expect(updateRule(A, id, `account_id = $2`, [accX])).rejects.toThrow()
    await expect(updateRule(A, id, `category_id = $2`, [foodX])).rejects.toThrow()
  })
  it('a member of another wallet cannot create a rule on this wallet account', async () => {
    await expect(addRule(X, { account: accA, category: foodX })).rejects.toThrow()
  })
  it('the payer must be a current member when set or changed', async () => {
    expect((await rule(await addRule(A, { paid: B })))!.paid_by_user_id).toBe(B)
    await expect(addRule(A, { paid: X })).rejects.toThrow()
    await expect(addRule(A, { paid: L })).rejects.toThrow() // left
    await expect(addRule(A, { paid: R })).rejects.toThrow() // removed
    const id = await addRule(A)
    await expect(updateRule(A, id, `paid_by_user_id = $2`, [X])).rejects.toThrow()
    expect(await updateRule(A, id, `paid_by_user_id = $2`, [C])).toBe(1)
    expect(await updateRule(A, id, `paid_by_user_id = null`)).toBe(1) // clearing is allowed (= whoever confirms)
  })
  it('a payer who has since left is kept when the rule is edited otherwise', async () => {
    const id = await addRule(A, { paid: C })
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, C])
    expect(await updateRule(A, id, `note = 'edited'`)).toBe(1)
    expect((await rule(id))!.paid_by_user_id).toBe(C)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, C])
  })
  it('paused_at is stamped by the server and clears on resume', async () => {
    const id = await addRule(A, { paused: true })
    const p = (await rule(id))!.paused_at
    expect(p).not.toBeNull()
    expect(new Date(p!).getFullYear()).toBeGreaterThan(2020)
    expect(await updateRule(A, id, `paused_at = null`)).toBe(1)
    expect((await rule(id))!.paused_at).toBeNull()
  })
  it('wallet_id, created_by and id cannot be updated', async () => {
    const id = await addRule(A)
    await expect(updateRule(A, id, `wallet_id = $2`, [WX])).rejects.toThrow(/permission denied/)
    await expect(updateRule(A, id, `created_by = $2`, [B])).rejects.toThrow(/permission denied/)
  })
})

describe('rules: who can edit and delete', () => {
  it('a member edits and deletes their own rule', async () => {
    const id = await addRule(B)
    expect(await updateRule(B, id, `note = 'mine'`)).toBe(1)
    expect(await deleteRule(B, id)).toBe(1)
  })
  it('a member cannot edit, pause or delete another member or the owner rule', async () => {
    const own = await addRule(A)
    const bs = await addRule(B)
    expect(await updateRule(C, bs, `note = 'x'`)).toBe(0)
    expect(await updateRule(C, bs, `paused_at = now()`)).toBe(0)
    expect(await deleteRule(C, bs)).toBe(0)
    expect(await updateRule(B, own, `note = 'x'`)).toBe(0)
    expect(await deleteRule(B, own)).toBe(0)
    expect(await rule(bs)).toBeTruthy()
    expect(await rule(own)).toBeTruthy()
  })
  it('the owner can edit, pause and delete a member rule', async () => {
    const bs = await addRule(B)
    expect(await updateRule(A, bs, `note = 'owner edit'`)).toBe(1)
    expect(await updateRule(A, bs, `paused_at = now()`)).toBe(1)
    expect(await deleteRule(A, bs)).toBe(1)
  })
  it('a non-member and anon cannot edit or delete', async () => {
    const id = await addRule(A)
    expect(await updateRule(X, id, `note = 'x'`)).toBe(0)
    expect(await deleteRule(X, id)).toBe(0)
    await expect(updateRule(null, id, `note = 'x'`)).rejects.toThrow(/permission denied/)
    await expect(deleteRule(null, id)).rejects.toThrow(/permission denied/)
  })
  it('a creator who has left cannot manage their old rule; the owner still can', async () => {
    const id = await addRule(D)
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, D])
    expect(await updateRule(D, id, `note = 'x'`)).toBe(0)
    expect(await deleteRule(D, id)).toBe(0)
    expect(await updateRule(A, id, `note = 'x'`)).toBe(1)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, D])
  })
  it('rules can be managed while the wallet is archived (like budgets)', async () => {
    const id = await addRule(B)
    await archive(A, WA)
    try {
      expect(await updateRule(B, id, `note = 'archived edit'`)).toBe(1)
      expect(await rule(await addRule(A))).toBeTruthy()
      expect(await deleteRule(B, id)).toBe(1)
    } finally {
      await unarchive(A, WA)
    }
  })
})

describe('confirm: the link on transactions', () => {
  it('any member confirms any rule; the link, creator and payer are recorded', async () => {
    const r = await addRule(A, { paid: C })
    const t = await tx(await confirm(B, r, '2026-10-01', { paid: B }))
    expect([t!.recurring_rule_id, t!.occurrence_date, t!.created_by]).toEqual([r, '2026-10-01', B])
    const t2 = await tx(await confirm(A, r, '2026-11-01'))
    expect([t2!.recurring_rule_id, t2!.occurrence_date, t2!.created_by]).toEqual([r, '2026-11-01', A])
  })
  it('the transaction date may differ from the occurrence date', async () => {
    const r = await addRule(A)
    const id = crypto.randomUUID()
    await as(B, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, recurring_rule_id, occurrence_date) values ($1, $2, $3, 'expense', 1, '2026-10-05', $4, '2026-10-01')`, [id, accA, food, r]))
    expect((await tx(id))!.occurrence_date).toBe('2026-10-01')
  })
  it('a transaction without a link is unchanged', async () => {
    const t = await tx(await confirm(A, null, null))
    expect([t!.recurring_rule_id, t!.occurrence_date]).toEqual([null, null])
  })
  it('a second confirmation of the same occurrence is rejected by the unique key (other member, other id)', async () => {
    const r = await addRule(A)
    await confirm(B, r, '2026-10-01')
    await expect(confirm(C, r, '2026-10-01')).rejects.toMatchObject({ code: '23505', constraint: 'transactions_recurring_occurrence_key' })
    await expect(confirm(B, r, '2026-10-01')).rejects.toMatchObject({ code: '23505', constraint: 'transactions_recurring_occurrence_key' })
    expect((await db.query(`select 1 from public.transactions where recurring_rule_id = $1`, [r])).rows.length).toBe(1)
  })
  it('the same client id stays idempotent (primary-key violation, not the occurrence key)', async () => {
    const r = await addRule(A)
    const id = await confirm(B, r, '2026-10-01')
    await expect(confirm(B, r, '2026-10-01', { id })).rejects.toMatchObject({ code: '23505', constraint: 'transactions_pkey' })
  })
  it('a different occurrence of the same rule is fine', async () => {
    const r = await addRule(A)
    await confirm(B, r, '2026-10-01')
    await confirm(B, r, '2026-11-01')
  })
  it('a rule of another wallet is refused; non-members and anon cannot link', async () => {
    const rx = await addRule(X, { account: accX, category: foodX })
    await expect(confirm(A, rx, '2026-10-01')).rejects.toMatchObject({ code: '42501' })
    const r = await addRule(A)
    await expect(confirm(X, r, '2026-10-01')).rejects.toThrow()
    await expect(confirm(null, r, '2026-10-01')).rejects.toThrow(/permission denied/)
  })
  it('a rule id without an occurrence date is refused; a date without a rule is dropped', async () => {
    const r = await addRule(A)
    await expect(confirm(A, r, null)).rejects.toThrow()
    const id = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, occurrence_date) values ($1, $2, $3, 'expense', 1, '2026-10-05', '2026-10-01')`, [id, accA, food]))
    expect((await tx(id))!.occurrence_date).toBeNull()
  })
  it('an insert whose rule was deleted meanwhile is recorded without a link', async () => {
    const id = await confirm(B, crypto.randomUUID(), '2026-10-01')
    const t = await tx(id)
    expect(t).toBeTruthy()
    expect([t!.recurring_rule_id, t!.occurrence_date]).toEqual([null, null])
  })
  it('the same replay after the rule is deleted is still idempotent', async () => {
    const r = await addRule(B)
    const id = await confirm(B, r, '2026-10-01')
    await deleteRule(B, r)
    await expect(confirm(B, r, '2026-10-01', { id })).rejects.toMatchObject({ code: '23505', constraint: 'transactions_pkey' })
  })
})

describe('link immutability', () => {
  it('apply_transaction_mutation UPDATE ignores the link even when the payload carries it', async () => {
    const r = await addRule(A)
    const r2 = await addRule(A)
    const id = await confirm(B, r, '2026-10-01')
    const res = await edit(B, id, { type: 'expense', account_id: accA, destination_account_id: null, category_id: food, amount_minor: 99, date: '2026-10-02', note: 'n', recurring_rule_id: r2, occurrence_date: '2027-01-01' })
    expect(res.status).toBe('APPLIED')
    const t = await tx(id)
    expect([t!.recurring_rule_id, t!.occurrence_date]).toEqual([r, '2026-10-01'])
  })
  it('a direct update is refused: no grant for clients, and the trigger for anyone else', async () => {
    const r = await addRule(A)
    const id = await confirm(B, r, '2026-10-01')
    await expect(as(B, () => db.query(`update public.transactions set occurrence_date = '2027-01-01' where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    await expect(as(B, () => db.query(`update public.transactions set recurring_rule_id = null where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    await expect(db.query(`update public.transactions set occurrence_date = '2027-01-01' where id = $1`, [id])).rejects.toMatchObject({ code: '42501' })
    const other = await addRule(A)
    await expect(db.query(`update public.transactions set recurring_rule_id = $2 where id = $1`, [id, other])).rejects.toMatchObject({ code: '42501' })
    expect((await tx(id))!.recurring_rule_id).toBe(r)
  })
  it('an unlinked transaction cannot be given a link afterwards', async () => {
    const r = await addRule(A)
    const id = await confirm(B, null, null)
    await expect(db.query(`update public.transactions set recurring_rule_id = $2, occurrence_date = '2026-10-01' where id = $1`, [id, r])).rejects.toMatchObject({ code: '42501' })
  })
})

describe('deleting a confirmed transaction and a rule', () => {
  it('deleting a linked transaction frees the occurrence to be confirmed again', async () => {
    const r = await addRule(A)
    const id = await confirm(B, r, '2026-10-01')
    expect((await del(B, id)).status).toBe('APPLIED')
    expect(await tx(id)).toBeUndefined()
    expect(await tx(await confirm(C, r, '2026-10-01'))).toBeTruthy()
  })
  it('deleting a rule keeps its transactions, with the date and no rule id', async () => {
    const r = await addRule(B)
    const id = await confirm(B, r, '2026-10-01')
    expect(await deleteRule(B, r)).toBe(1)
    const t = await tx(id)
    expect([t!.recurring_rule_id, t!.occurrence_date]).toEqual([null, '2026-10-01'])
    expect((await edit(B, id, { type: 'expense', account_id: accA, destination_account_id: null, category_id: food, amount_minor: 5, date: '2026-10-03', note: null })).status).toBe('APPLIED')
  })
  it('deleting a rule in an archived wallet works and keeps its transactions', async () => {
    const r = await addRule(B)
    const id = await confirm(B, r, '2026-10-01')
    await skip(B, r, '2026-11-01')
    await archive(A, WA)
    try {
      expect(await deleteRule(B, r)).toBe(1)
    } finally {
      await unarchive(A, WA)
    }
    expect((await tx(id))!.recurring_rule_id).toBeNull()
    expect(await skips(r)).toEqual([])
  })
})

describe('skips', () => {
  it('any member skips and unskips; created_by and wallet come from the database', async () => {
    const r = await addRule(A)
    await skip(B, r, '2026-10-01')
    await skip(C, r, '2026-11-01')
    expect(await skips(r)).toEqual(['2026-10-01', '2026-11-01'])
    const row = (await db.query<{ created_by: string; wallet_id: string }>(`select created_by, wallet_id from public.recurring_skips where rule_id = $1 and occurrence_date = '2026-10-01'`, [r])).rows[0]!
    expect([row.created_by, row.wallet_id]).toEqual([B, WA])
    expect(await unskip(C, r, '2026-10-01')).toBe(1)
    expect(await skips(r)).toEqual(['2026-11-01'])
  })
  it('a skip twice is a unique violation', async () => {
    const r = await addRule(A)
    await skip(B, r, '2026-10-01')
    await expect(skip(C, r, '2026-10-01')).rejects.toMatchObject({ code: '23505' })
  })
  it('a skip is refused when a linked transaction exists, and allowed again after it is deleted', async () => {
    const r = await addRule(A)
    const id = await confirm(B, r, '2026-10-01')
    await expect(skip(C, r, '2026-10-01')).rejects.toMatchObject({ code: 'MW003' })
    await del(B, id)
    await skip(C, r, '2026-10-01')
    expect(await skips(r)).toEqual(['2026-10-01'])
  })
  it('a confirmation removes a skip of the same occurrence (never both)', async () => {
    const r = await addRule(A)
    await skip(B, r, '2026-10-01')
    await confirm(C, r, '2026-10-01')
    expect(await skips(r)).toEqual([])
  })
  it('a non-member and anon cannot skip, read or unskip; client cannot set wallet or creator', async () => {
    const r = await addRule(A)
    await skip(A, r, '2026-10-01')
    await expect(skip(X, r, '2026-11-01')).rejects.toThrow()
    await expect(skip(null, r, '2026-11-01')).rejects.toThrow(/permission denied/)
    expect(await q(X, 'select rule_id from public.recurring_skips where rule_id = $1', [r])).toEqual([])
    expect(await unskip(X, r, '2026-10-01')).toBe(0)
    await expect(as(B, () => db.query(`insert into public.recurring_skips (rule_id, occurrence_date, created_by) values ($1, '2026-12-01', $2)`, [r, A]))).rejects.toThrow(/permission denied/)
    await expect(as(B, () => db.query(`insert into public.recurring_skips (rule_id, occurrence_date, wallet_id) values ($1, '2026-12-01', $2)`, [r, WX]))).rejects.toThrow(/permission denied/)
  })
  it('a skip for an unknown rule is refused', async () => {
    await expect(skip(A, crypto.randomUUID(), '2026-10-01')).rejects.toThrow()
  })
  it('a skip cannot be edited', async () => {
    const r = await addRule(A)
    await skip(A, r, '2026-10-01')
    await expect(as(A, () => db.query(`update public.recurring_skips set occurrence_date = '2026-10-02' where rule_id = $1`, [r]))).rejects.toThrow(/permission denied/)
  })
  it('deleting a rule deletes its skips', async () => {
    const r = await addRule(A)
    await skip(A, r, '2026-10-01')
    await deleteRule(A, r)
    expect(await skips(r)).toEqual([])
  })
})

describe('archived wallet', () => {
  it('refuses a confirmation and a skip, and an unskip; reads still work', async () => {
    const r = await addRule(A)
    await skip(B, r, '2026-10-01')
    await archive(A, WA)
    try {
      await expect(confirm(B, r, '2026-11-01')).rejects.toMatchObject({ code: 'MW002' })
      await expect(confirm(A, r, '2026-11-01')).rejects.toMatchObject({ code: 'MW002' })
      await expect(skip(B, r, '2026-11-01')).rejects.toMatchObject({ code: 'MW002' })
      await expect(as(B, () => db.query(`delete from public.recurring_skips where rule_id = $1`, [r]))).rejects.toMatchObject({ code: 'MW002' })
      expect((await q(B, 'select id from public.recurring_rules where id = $1', [r])).length).toBe(1)
      expect(await skips(r)).toEqual(['2026-10-01'])
    } finally {
      await unarchive(A, WA)
    }
    await confirm(B, r, '2026-11-01')
  })
  it('a whole archived wallet with rules, skips and linked transactions can still be deleted', async () => {
    const w = await wallet(X, 'Doomed')
    const a1 = await acc(X, w, 'One')
    const a2 = await acc(X, w, 'Two')
    const cat = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Groceries'`, [w])).rows[0]!.id
    const r = await addRule(X, { account: a1, dest: a2, category: cat })
    await confirm(X, r, '2026-10-01', { account: a1, category: cat })
    await skip(X, r, '2026-11-01')
    await archive(X, w)
    await as(X, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect((await db.query(`select 1 from public.recurring_rules where wallet_id = $1`, [w])).rows).toEqual([])
    expect((await db.query(`select 1 from public.transactions where wallet_id = $1`, [w])).rows).toEqual([])
    expect((await db.query(`select 1 from public.recurring_skips where wallet_id = $1`, [w])).rows).toEqual([])
  })
})

describe('accounts and categories in use', () => {
  it('an account or category used by a rule cannot be deleted; it can after the rule is gone', async () => {
    const a1 = await acc(A, WA, 'Temp1')
    const a2 = await acc(A, WA, 'Temp2')
    const r = await addRule(A, { type: 'transfer', account: a1, dest: a2 })
    await expect(as(A, () => db.query(`delete from public.accounts where id = $1`, [a1]))).rejects.toMatchObject({ code: '23503' })
    await expect(as(A, () => db.query(`delete from public.accounts where id = $1`, [a2]))).rejects.toMatchObject({ code: '23503' })
    const cat = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name) values ($1, 'Temp cat') returning id`, [WA])).then((x) => x.rows[0]!.id)
    const r2 = await addRule(A, { category: cat })
    await expect(as(A, () => db.query(`delete from public.categories where id = $1`, [cat]))).rejects.toMatchObject({ code: '23503' })
    await deleteRule(A, r)
    await deleteRule(A, r2)
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [a1]))
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [a2]))
    await as(A, () => db.query(`delete from public.categories where id = $1`, [cat]))
  })
})

describe('account deletion', () => {
  it('anonymizes rules and skips the user created, and the rules they were payer of; owner then manages them', async () => {
    const u = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [u])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
    const mine = await addRule(u, { paid: u })
    const payerOnly = await addRule(A, { paid: u })
    const others = await addRule(A, { paid: B })
    await skip(u, others, '2026-10-01')
    const linked = await confirm(u, mine, '2026-10-01')
    const res = await rpc(u, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    const m = (await rule(mine))!
    expect([m.created_by, m.paid_by_user_id]).toEqual([null, null])
    const p = (await rule(payerOnly))!
    expect([p.created_by, p.paid_by_user_id]).toEqual([A, null])
    expect((await rule(others))!.paid_by_user_id).toBe(B)
    expect((await db.query<{ created_by: string | null }>(`select created_by from public.recurring_skips where rule_id = $1`, [others])).rows[0]!.created_by).toBeNull()
    expect((await tx(linked))!.recurring_rule_id).toBe(mine)
    expect((await tx(linked))!.created_by).toBeNull()
    // owner manages the anonymized rule; a plain member cannot
    expect(await updateRule(B, mine, `note = 'x'`)).toBe(0)
    expect(await deleteRule(B, mine)).toBe(0)
    expect(await updateRule(A, mine, `note = 'owner edited'`)).toBe(1)
    expect(await deleteRule(A, mine)).toBe(1)
  })
  it('rules of a sole-owner wallet go with the wallet', async () => {
    const o = '99999999-9999-4999-8999-999999999999'
    await db.query(`insert into auth.users (id) values ($1)`, [o])
    const w = await wallet(o, 'Solo')
    const a1 = await acc(o, w, 'One')
    const cat = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Groceries'`, [w])).rows[0]!.id
    const r = await addRule(o, { account: a1, category: cat })
    await skip(o, r, '2026-10-01')
    const res = await rpc(o, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await db.query(`select 1 from public.recurring_rules where id = $1`, [r])).rows).toEqual([])
    expect((await db.query(`select 1 from public.recurring_skips where rule_id = $1`, [r])).rows).toEqual([])
  })
})
