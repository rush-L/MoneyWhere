// Archived categories and colours (spec section 11.2): real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // owner of WC only (outsider to WA)
const D = '44444444-4444-4444-8444-444444444444' // member of WA, removed by the owner
const E = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WC: string
let accA: string
let thisMonth: string // first day of the server's current month
let lastMonth: string
let nextMonth: string
let today: string
let yesterday: string

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const createWallet = (uid: string, name: string) =>
  as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const idOf = (wallet: string, name: string) =>
  db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [wallet, name]).then((r) => r.rows[0]!.id)
let n = 0
/** A new category the owner creates, so tests never share state. */
const addCat = (uid: string | null, wallet: string, o: { parent?: string | null; kind?: string; color?: string | null; name?: string } = {}) =>
  as(uid, () =>
    db.query<{ id: string }>(
      `insert into public.categories (wallet_id, parent_id, name, kind, color) values ($1, $2, $3, $4, $5) returning id`,
      [wallet, o.parent ?? null, o.name ?? `Cat ${++n}`, o.kind ?? 'expense', o.color ?? null],
    ),
  ).then((r) => r.rows[0]!.id)
const state = (id: string) =>
  db.query<{ archived_at: string | null; color: string | null }>(`select archived_at, color from public.categories where id = $1`, [id]).then((r) => r.rows[0]!)
const archive = (uid: string | null, id: string) => as(uid, () => db.query(`update public.categories set archived_at = now() where id = $1`, [id])).then((r) => r.affectedRows)
const unarchive = (uid: string | null, id: string) => as(uid, () => db.query(`update public.categories set archived_at = null where id = $1`, [id])).then((r) => r.affectedRows)
const paint = (uid: string | null, id: string, color: string | null) => as(uid, () => db.query(`update public.categories set color = $2 where id = $1`, [id, color])).then((r) => r.affectedRows)
const addBudget = (wallet: string, category: string, month: string) =>
  as(A, () => db.query<{ id: string }>(`insert into public.budgets (wallet_id, category_id, month, amount_minor) values ($1, $2, $3, 1000) returning id`, [wallet, category, month])).then((r) => r.rows[0]!.id)
const addRule = (category: string, o: { end?: string | null; paused?: boolean; note?: string } = {}) => {
  const id = crypto.randomUUID()
  return as(A, () =>
    db.query(
      `insert into public.recurring_rules (id, account_id, category_id, type, amount_minor, frequency, interval_count, start_date, end_date, paused_at, note)
       values ($1, $2, $3, 'expense', 1000, 'monthly', 1, '2020-01-01', $4, $5, $6)`,
      [id, accA, category, o.end ?? null, o.paused ? '2020-01-01T00:00:00Z' : null, o.note ?? null],
    ),
  ).then(() => id)
}
const mw004 = (p: Promise<unknown>, detail: RegExp) =>
  p.then(
    () => { throw new Error('expected MW004') },
    (e: { code?: string; detail?: string }) => {
      expect(e.code).toBe('MW004')
      expect(e.detail ?? '').toMatch(detail)
    },
  )
const addTx = (uid: string, category: string) =>
  as(uid, () =>
    db.query<{ id: string; version: string }>(
      `insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values (gen_random_uuid(), $1, $2, 'expense', 5000, '2026-10-10') returning id, version`,
      [accA, category],
    ),
  ).then((r) => r.rows[0]!)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema realtime; create table realtime.messages (topic text, extension text); alter table realtime.messages enable row level security;
    create table realtime.sent (topic text, event text, payload jsonb, private boolean);
    create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true), '') $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language sql as $$ insert into realtime.sent values (topic, event, payload, private) $$;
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
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  }
  for (const u of [A, B, C, D, E]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await createWallet(A, 'Household')
  WC = await createWallet(C, 'Private')
  for (const u of [B, D, E]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  accA = await as(A, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [WA])).then((r) => r.rows[0]!.id)
  const d = (
    await db.query<{ cur: string; prev: string; nxt: string; today: string; yest: string }>(
      `select date_trunc('month', current_date)::date::text cur, (date_trunc('month', current_date) - interval '1 month')::date::text prev,
              (date_trunc('month', current_date) + interval '1 month')::date::text nxt, current_date::text today, (current_date - 1)::text yest`,
    )
  ).rows[0]!
  ;[thisMonth, lastMonth, nextMonth, today, yesterday] = [d.cur, d.prev, d.nxt, d.today, d.yest]
})

describe('archive, unarchive and colour: who may', () => {
  it('a new category is active and uncoloured', async () => {
    expect(await state(await addCat(A, WA))).toEqual({ archived_at: null, color: null })
  })
  it('the owner archives, unarchives and sets a colour, on expense and income categories', async () => {
    const id = await addCat(A, WA)
    expect(await archive(A, id)).toBe(1)
    expect((await state(id)).archived_at).not.toBeNull()
    expect(await unarchive(A, id)).toBe(1)
    expect((await state(id)).archived_at).toBeNull()
    expect(await paint(A, id, 'purple')).toBe(1)
    expect((await state(id)).color).toBe('purple')
    expect(await paint(A, id, null)).toBe(1)
    expect((await state(id)).color).toBeNull()
    const income = await addCat(A, WA, { kind: 'income', color: 'green' })
    expect((await state(income)).color).toBe('green')
    expect(await archive(A, income)).toBe(1)
  })
  it('a member sees the state and the colour but cannot change them', async () => {
    const id = await addCat(A, WA, { color: 'blue' })
    expect((await as(B, () => db.query<{ color: string }>(`select color from public.categories where id = $1`, [id]))).rows[0]!.color).toBe('blue')
    expect(await archive(B, id)).toBe(0)
    expect(await paint(B, id, 'pink')).toBe(0)
    expect(await state(id)).toMatchObject({ archived_at: null, color: 'blue' })
    await archive(A, id)
    expect(await unarchive(B, id)).toBe(0)
    expect((await state(id)).archived_at).not.toBeNull()
  })
  it('a member cannot create a coloured category', async () => {
    await expect(addCat(B, WA, { color: 'blue' })).rejects.toThrow(/row-level security/)
  })
  it('a non-member cannot archive, unarchive or colour, and cannot see the row', async () => {
    const id = await addCat(A, WA, { color: 'teal' })
    expect(await archive(C, id)).toBe(0)
    expect(await paint(C, id, 'pink')).toBe(0)
    expect((await as(C, () => db.query(`select 1 from public.categories where id = $1`, [id]))).rows).toHaveLength(0)
    await archive(A, id)
    expect(await unarchive(C, id)).toBe(0)
    expect(await state(id)).toMatchObject({ color: 'teal' })
    expect((await state(id)).archived_at).not.toBeNull()
  })
  it('the owner of another wallet cannot touch this wallet, and this owner cannot touch theirs', async () => {
    const mine = await addCat(A, WA)
    const theirs = await addCat(C, WC)
    expect(await archive(C, mine)).toBe(0)
    expect(await archive(A, theirs)).toBe(0)
    expect(await paint(A, theirs, 'blue')).toBe(0)
    await expect(addCat(A, WC, { color: 'blue' })).rejects.toThrow(/row-level security/)
    expect(await state(theirs)).toEqual({ archived_at: null, color: null })
  })
  it('a removed member and a member who left can no longer change anything', async () => {
    await as(A, () => db.query('select public.remove_wallet_member($1, $2)', [WA, D]))
    await as(E, () => db.query('select public.leave_wallet($1)', [WA]))
    const id = await addCat(A, WA)
    for (const u of [D, E]) {
      expect(await archive(u, id)).toBe(0)
      expect(await paint(u, id, 'pink')).toBe(0)
      expect((await as(u, () => db.query(`select 1 from public.categories where id = $1`, [id]))).rows).toHaveLength(0)
    }
    expect(await state(id)).toEqual({ archived_at: null, color: null })
  })
  it('anon is denied', async () => {
    const id = await addCat(A, WA)
    await expect(archive(null, id)).rejects.toThrow(/permission denied/)
    await expect(paint(null, id, 'blue')).rejects.toThrow(/permission denied/)
    await expect(addCat(null, WA, { color: 'blue' })).rejects.toThrow(/permission denied/)
  })
  it('a category cannot be created archived, and the other columns stay locked', async () => {
    await expect(as(A, () => db.query(`insert into public.categories (wallet_id, name, archived_at) values ($1, 'Born archived', now())`, [WA]))).rejects.toThrow(/permission denied/)
    const id = await addCat(A, WA)
    for (const col of ['wallet_id', 'parent_id', 'kind']) {
      await expect(as(A, () => db.query(`update public.categories set ${col} = ${col} where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    }
  })
  it('the guard function cannot be called by clients', async () => {
    await expect(as(A, () => db.query(`select public.categories_guard_archive()`))).rejects.toThrow(/permission denied/)
  })
  it('the archive time is set by the database and never rewritten', async () => {
    const id = await addCat(A, WA)
    await as(A, () => db.query(`update public.categories set archived_at = '2001-01-01' where id = $1`, [id]))
    const first = (await state(id)).archived_at!
    expect(new Date(first).getFullYear()).toBeGreaterThan(2001)
    await as(A, () => db.query(`update public.categories set archived_at = '2002-02-02' where id = $1`, [id]))
    expect(new Date((await state(id)).archived_at!).getTime()).toBe(new Date(first).getTime())
  })
})

describe('colour constraints', () => {
  it('accepts exactly the eight palette names', async () => {
    const id = await addCat(A, WA)
    for (const c of ['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'grey']) expect(await paint(A, id, c)).toBe(1)
  })
  it('refuses any other colour, on insert and on update', async () => {
    const id = await addCat(A, WA)
    for (const bad of ['red', 'Blue', '#2563eb', '', 'blue ']) {
      await expect(paint(A, id, bad)).rejects.toThrow(/check constraint/)
      await expect(addCat(A, WA, { color: bad })).rejects.toThrow(/check constraint/)
    }
    expect((await state(id)).color).toBeNull()
  })
  it('refuses a colour on a subcategory, on insert and on update', async () => {
    const parent = await addCat(A, WA, { color: 'blue' })
    await expect(addCat(A, WA, { parent, color: 'pink' })).rejects.toThrow(/check constraint/)
    const child = await addCat(A, WA, { parent })
    await expect(paint(A, child, 'pink')).rejects.toThrow(/check constraint/)
    expect((await state(child)).color).toBeNull()
    expect(await paint(A, child, null)).toBe(1)
  })
})

describe('archive is refused while a budget or a recurring rule uses the category (MW004)', () => {
  it('refuses for a budget this month, naming the month', async () => {
    const id = await addCat(A, WA)
    await addBudget(WA, id, thisMonth)
    await mw004(archive(A, id), new RegExp(`^budget:${thisMonth}$`))
    expect((await state(id)).archived_at).toBeNull()
  })
  it('refuses for a budget in a later month', async () => {
    const id = await addCat(A, WA)
    await addBudget(WA, id, nextMonth)
    await mw004(archive(A, id), new RegExp(`^budget:${nextMonth}$`))
  })
  it('names the earliest blocking month', async () => {
    const id = await addCat(A, WA)
    await addBudget(WA, id, nextMonth)
    await addBudget(WA, id, thisMonth)
    await mw004(archive(A, id), new RegExp(`^budget:${thisMonth}$`))
  })
  it('allows it with only past budgets', async () => {
    const id = await addCat(A, WA)
    await addBudget(WA, id, lastMonth)
    await addBudget(WA, id, '2020-01-01')
    expect(await archive(A, id)).toBe(1)
    expect((await state(id)).archived_at).not.toBeNull()
  })
  it('refuses for an un-ended rule, with and without a future end date, naming the rule', async () => {
    const open = await addCat(A, WA)
    const r1 = await addRule(open)
    await mw004(archive(A, open), new RegExp(`^rule:${r1}$`))
    const future = await addCat(A, WA)
    const r2 = await addRule(future, { end: nextMonth })
    await mw004(archive(A, future), new RegExp(`^rule:${r2}$`))
    const lastDay = await addCat(A, WA)
    const r3 = await addRule(lastDay, { end: today }) // ends today: not yet passed
    await mw004(archive(A, lastDay), new RegExp(`^rule:${r3}$`))
  })
  it('refuses for a paused rule', async () => {
    const id = await addCat(A, WA)
    const r = await addRule(id, { paused: true })
    await mw004(archive(A, id), new RegExp(`^rule:${r}$`))
  })
  it('allows it when the only rule has ended', async () => {
    const id = await addCat(A, WA)
    await addRule(id, { end: yesterday })
    expect(await archive(A, id)).toBe(1)
  })
  it('refuses a top-level category through its subcategory rule', async () => {
    const parent = await addCat(A, WA)
    const child = await addCat(A, WA, { parent })
    const r = await addRule(child)
    await mw004(archive(A, parent), new RegExp(`^rule:${r}$`))
    expect((await state(parent)).archived_at).toBeNull()
  })
  it('allows a top-level category whose subcategory has only an ended rule', async () => {
    const parent = await addCat(A, WA)
    const child = await addCat(A, WA, { parent })
    await addRule(child, { end: yesterday })
    expect(await archive(A, parent)).toBe(1)
  })
  it('refuses a subcategory for its own rule, and is not blocked by its parent budget', async () => {
    const parent = await addCat(A, WA)
    const child = await addCat(A, WA, { parent })
    await addBudget(WA, parent, thisMonth)
    expect(await archive(A, child)).toBe(1) // the budget is the parent's, not the child's
    const other = await addCat(A, WA, { parent })
    const r = await addRule(other)
    await mw004(archive(A, other), new RegExp(`^rule:${r}$`))
  })
  it('does not look at another wallet or another category', async () => {
    const id = await addCat(A, WA)
    const busy = await addCat(A, WA)
    await addBudget(WA, busy, thisMonth)
    await addRule(busy)
    expect(await archive(A, id)).toBe(1)
  })
  it('unarchiving is never refused, even when a budget or rule now uses the category', async () => {
    const id = await addCat(A, WA)
    expect(await archive(A, id)).toBe(1)
    await addBudget(WA, id, thisMonth) // a client that missed the archive can still add one
    await addRule(id)
    expect(await unarchive(A, id)).toBe(1)
    expect((await state(id)).archived_at).toBeNull()
  })
  it('colour changes and renames are not blocked by a current budget', async () => {
    const id = await addCat(A, WA)
    await addBudget(WA, id, thisMonth)
    expect(await paint(A, id, 'amber')).toBe(1)
    expect((await as(A, () => db.query(`update public.categories set name = 'Renamed busy' where id = $1`, [id]))).affectedRows).toBe(1)
  })
})

describe('the server never refuses a transaction because its category is archived', () => {
  it('accepts an insert, a versioned RPC update, an update to an archived category and a delete', async () => {
    const live = await addCat(A, WA)
    const old = await addCat(A, WA)
    await archive(A, old)
    const t = await addTx(B, old) // a member's direct insert
    expect(await addTx(A, old)).toBeTruthy()
    const payload = { type: 'expense', account_id: accA, destination_account_id: null, category_id: old, amount_minor: 7000, date: '2026-10-10', note: null }
    const mutate = (uid: string, op: string, id: string, expected: number, p: object | null) =>
      as(uid, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, expected, p && JSON.stringify(p)])).then((r) => r.rows[0]!.r)
    expect((await mutate(B, 'UPDATE', t.id, 1, payload)).status).toBe('APPLIED')
    expect((await mutate(B, 'UPDATE', t.id, 2, { ...payload, category_id: live })).status).toBe('APPLIED')
    expect((await mutate(B, 'UPDATE', t.id, 3, { ...payload, category_id: old })).status).toBe('APPLIED') // even back to the archived one
    expect((await mutate(B, 'DELETE', t.id, 4, null)).status).toBe('APPLIED')
  })
  it('accepts a transaction whose parent category is archived', async () => {
    const parent = await addCat(A, WA)
    const child = await addCat(A, WA, { parent })
    await archive(A, parent)
    expect(await addTx(B, child)).toBeTruthy()
  })
})

describe('names and deletes are unchanged', () => {
  it('an archived category still owns its name: a duplicate is refused with 23505', async () => {
    const id = await addCat(A, WA, { name: 'Gym stuff' })
    await archive(A, id)
    await expect(addCat(A, WA, { name: ' gym STUFF ' })).rejects.toMatchObject({ code: '23505' })
    await expect(addCat(A, WA, { name: 'Gym stuff', kind: 'income' })).resolves.toBeTruthy() // another kind may share it
  })
  it('an unused category can be deleted whether active or archived; a used one cannot', async () => {
    const a = await addCat(A, WA)
    const b = await addCat(A, WA)
    await archive(A, b)
    expect((await as(A, () => db.query(`delete from public.categories where id = $1`, [a]))).affectedRows).toBe(1)
    expect((await as(A, () => db.query(`delete from public.categories where id = $1`, [b]))).affectedRows).toBe(1)
    const used = await addCat(A, WA)
    await addTx(A, used)
    await archive(A, used)
    await expect(as(A, () => db.query(`delete from public.categories where id = $1`, [used]))).rejects.toThrow(/foreign key/)
  })
  it('seeded categories exist and start active and uncoloured', async () => {
    expect(await state(await idOf(WA, 'Food'))).toEqual({ archived_at: null, color: null })
  })
})
