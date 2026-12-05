// Events (spec section 12.2). Real migrations + RLS in PGlite with a stubbed `auth` schema.
// PGlite is one connection, so the concurrent-write guarantee (advisory lock in the overlap trigger) is checked on the DEV
// project by supabase/hosted/events.verify.ts, not here.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA and WB
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // outsider, owns WC
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WB: string // a second wallet of Alice
let WC: string
let cash: string
let food: string // WA top-level expense
let groceries: string // WA subcategory of food
let transport: string // WA top-level expense
let salary: string // WA income category
let foodB: string // WB top-level expense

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
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const err = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string; detail?: string }) => e)

type Lim = { category_id: string; limit_minor: number }
const create = (uid: string | null, w: string, start: string, end: string, o: { name?: string; limit?: number; limits?: Lim[] | null } = {}) =>
  as(uid, () =>
    db.query<{ id: string }>(`select public.create_event($1, $2, $3, $4, $5, $6::jsonb) as id`, [w, o.name ?? 'Trip', start, end, o.limit ?? 500000, o.limits === undefined ? null : JSON.stringify(o.limits)]),
  ).then((r) => r.rows[0]!.id)
const update = (uid: string | null, id: string, start: string, end: string, o: { name?: string; limit?: number; limits?: Lim[] | null } = {}) =>
  as(uid, () => db.query(`select public.update_event($1, $2, $3, $4, $5, $6::jsonb)`, [id, o.name ?? 'Trip', start, end, o.limit ?? 500000, o.limits === undefined ? null : JSON.stringify(o.limits)]))
const endNow = (uid: string | null, id: string, today: string) => as(uid, () => db.query(`select public.end_event_now($1, $2)`, [id, today]))
const remove = (uid: string | null, id: string) => as(uid, () => db.query(`select public.delete_event($1)`, [id]))
const row = (id: string) => db.query<{ name: string; start_date: string; end_date: string; limit_minor: string }>(`select name, start_date::text, end_date::text, limit_minor::text from public.events where id = $1`, [id]).then((r) => r.rows[0])
const limits = (id: string) => db.query<{ category_id: string; limit_minor: string }>(`select category_id, limit_minor::text from public.event_category_limits where event_id = $1 order by category_id`, [id]).then((r) => r.rows)
const visible = (uid: string | null, id: string) => q<{ id: string }>(uid, `select id from public.events where id = $1`, [id]).then((r) => r.length === 1, () => false)
const today = () => new Date().toISOString().slice(0, 10)
const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
const wipe = (w: string) => db.query(`delete from public.events where wallet_id = $1`, [w])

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
  for (const u of [A, B, C, L]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WB = await wallet(A, 'Trips')
  WC = await wallet(C, 'Other')
  for (const u of [B, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await as(A, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [WA])).then((r) => r.rows[0]!.id)
  food = await cat(WA, 'Food')
  groceries = await cat(WA, 'Groceries')
  transport = await cat(WA, 'Transportation')
  salary = await cat(WA, 'Salary')
  foodB = await cat(WB, 'Food')
})

describe('owner', () => {
  it('creates an event with category limits and reads it back', async () => {
    const id = await create(A, WA, '2026-12-20', '2026-12-26', { name: '  Christmas week  ', limit: 1000000, limits: [{ category_id: food, limit_minor: 300000 }, { category_id: transport, limit_minor: 50000 }] })
    expect(await row(id)).toEqual({ name: 'Christmas week', start_date: '2026-12-20', end_date: '2026-12-26', limit_minor: '1000000' })
    expect((await limits(id)).map((l) => l.limit_minor).sort()).toEqual(['300000', '50000'])
    expect(await visible(A, id)).toBe(true)
    await wipe(WA)
  })
  it('edits name, dates, budget and replaces the limits atomically', async () => {
    const id = await create(A, WA, '2026-12-20', '2026-12-26', { limits: [{ category_id: food, limit_minor: 300000 }, { category_id: transport, limit_minor: 50000 }] })
    await update(A, id, '2026-12-21', '2026-12-30', { name: 'Holiday', limit: 700000, limits: [{ category_id: food, limit_minor: 111 }] })
    expect(await row(id)).toEqual({ name: 'Holiday', start_date: '2026-12-21', end_date: '2026-12-30', limit_minor: '700000' })
    expect(await limits(id)).toEqual([{ category_id: food, limit_minor: '111' }])
    await update(A, id, '2026-12-21', '2026-12-30', { limits: null })
    expect(await limits(id)).toEqual([])
    await wipe(WA)
  })
  it('a failed edit changes nothing (limits roll back with the event)', async () => {
    const id = await create(A, WA, '2026-12-20', '2026-12-26', { limits: [{ category_id: food, limit_minor: 300000 }] })
    expect(await code(update(A, id, '2026-12-20', '2026-12-27', { name: 'Changed', limits: [{ category_id: salary, limit_minor: 5 }] }))).toBe('23514')
    expect(await row(id)).toMatchObject({ name: 'Trip', end_date: '2026-12-26' })
    expect(await limits(id)).toEqual([{ category_id: food, limit_minor: '300000' }])
    await wipe(WA)
  })
  it('ends an Active event now (end date becomes today); refuses Upcoming and Ended', async () => {
    const t = today()
    const active = await create(A, WA, shift(t, -3), shift(t, 4))
    await endNow(A, active, t)
    expect((await row(active))!.end_date).toBe(t)
    expect(await code(endNow(A, active, shift(t, 1)))).toBe('MWE03') // now Ended relative to tomorrow
    const upcoming = await create(A, WA, shift(t, 10), shift(t, 12))
    expect(await code(endNow(A, upcoming, t))).toBe('MWE03')
    expect(await code(endNow(A, active, shift(t, 30)))).toBe('23514') // not today
    await wipe(WA)
  })
  it('deletes an event with its limits and never touches a transaction', async () => {
    const id = await create(A, WA, '2026-12-01', '2026-12-05', { limits: [{ category_id: food, limit_minor: 5 }] })
    const tx = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 12345, '2026-12-02')`, [tx, cash, groceries]))
    const before = await db.query(`select * from public.transactions order by id`).then((r) => JSON.stringify(r.rows))
    await remove(A, id)
    expect(await row(id)).toBeUndefined()
    expect(await limits(id)).toEqual([])
    expect(await db.query(`select * from public.transactions order by id`).then((r) => JSON.stringify(r.rows))).toBe(before)
  })
})

describe('validation', () => {
  it('refuses a bad name, dates and budget', async () => {
    expect(await code(create(A, WA, '2027-01-01', '2027-01-02', { name: '   ' }))).toBe('23514')
    expect(await code(create(A, WA, '2027-01-01', '2027-01-02', { name: 'x'.repeat(61) }))).toBe('23514')
    expect(await code(create(A, WA, '2027-01-05', '2027-01-04'))).toBe('23514')
    expect(await code(create(A, WA, '2027-01-01', '2027-01-02', { limit: 0 }))).toBe('23514')
    expect(await code(create(A, WA, '2027-01-01', '2027-01-02', { limit: -5 }))).toBe('23514')
    expect(await code(create(A, WA, '2027-01-01', '2027-01-02', { limit: 9007199254740992 }))).toBe('23514')
    expect(await create(A, WA, '2027-01-03', '2027-01-03', { name: 'x'.repeat(60) })).toBeTruthy() // one-day event, 60 chars
    await wipe(WA)
  })
  it('category limits: top-level expense of the same wallet, > 0, unique', async () => {
    const d = ['2027-02-01', '2027-02-02'] as const
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: groceries, limit_minor: 5 }] }))).toBe('23514') // subcategory
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: salary, limit_minor: 5 }] }))).toBe('23514') // income
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: foodB, limit_minor: 5 }] }))).toBe('23514') // another wallet's
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: food, limit_minor: 0 }] }))).toBe('23514')
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: food, limit_minor: 5 }, { category_id: food, limit_minor: 6 }] }))).toBe('23514')
    expect(await code(create(A, WA, ...d, { limits: [{ category_id: crypto.randomUUID(), limit_minor: 5 }] }))).toBe('23514')
    expect(await db.query(`select count(*)::int n from public.events where wallet_id = $1`, [WA]).then((r) => (r.rows[0] as { n: number }).n)).toBe(0)
  })
  it('a NEW limit on an archived category is refused; an existing one is kept', async () => {
    const id = await create(A, WA, '2027-03-01', '2027-03-05', { limits: [{ category_id: transport, limit_minor: 70 }] })
    await db.query(`update public.categories set archived_at = now() where id = $1`, [transport])
    expect(await code(create(A, WA, '2027-04-01', '2027-04-05', { limits: [{ category_id: transport, limit_minor: 5 }] }))).toBe('MWE02')
    await update(A, id, '2027-03-01', '2027-03-06', { limits: [{ category_id: transport, limit_minor: 90 }] }) // keeps it, can change the amount
    expect(await limits(id)).toEqual([{ category_id: transport, limit_minor: '90' }])
    await update(A, id, '2027-03-01', '2027-03-06', { limits: [] }) // dropping it is fine...
    expect(await code(update(A, id, '2027-03-01', '2027-03-06', { limits: [{ category_id: transport, limit_minor: 90 }] }))).toBe('MWE02') // ...but it cannot come back
    await db.query(`update public.categories set archived_at = null where id = $1`, [transport])
    await wipe(WA)
  })
  it('a category with an event limit cannot be deleted (like a budget)', async () => {
    await create(A, WA, '2027-05-01', '2027-05-05', { limits: [{ category_id: transport, limit_minor: 70 }] })
    expect(await code(db.query(`delete from public.categories where id = $1`, [transport]))).toBe('23503')
    await wipe(WA)
  })
})

describe('no overlap', () => {
  it('refuses a create that shares any day, including end = other start and start = other end', async () => {
    const e = await create(A, WA, '2027-06-10', '2027-06-20', { name: 'Beach' })
    for (const [s, en] of [['2027-06-20', '2027-06-25'], ['2027-06-05', '2027-06-10'], ['2027-06-12', '2027-06-13'], ['2027-06-01', '2027-06-30'], ['2027-06-10', '2027-06-20']] as const) {
      const x = await err(create(A, WA, s, en))
      expect(x?.code, `${s}..${en}`).toBe('MWE01')
      expect(JSON.parse(x!.detail!)).toEqual({ name: 'Beach', start: '2027-06-10', end: '2027-06-20' }) // the error names the other event
    }
    expect(await create(A, WA, '2027-06-21', '2027-06-22')).toBeTruthy() // the day after
    expect(await create(A, WA, '2027-06-08', '2027-06-09')).toBeTruthy() // the day before
    expect(await visible(A, e)).toBe(true)
    await wipe(WA)
  })
  it('refuses an edit that overlaps another event, but not its own old dates', async () => {
    const one = await create(A, WA, '2027-07-01', '2027-07-05')
    const two = await create(A, WA, '2027-07-10', '2027-07-15', { name: 'Second' })
    expect(await code(update(A, two, '2027-07-05', '2027-07-15'))).toBe('MWE01') // end of one == start of two
    expect(await code(update(A, one, '2027-07-01', '2027-07-10'))).toBe('MWE01')
    await update(A, two, '2027-07-06', '2027-07-20') // grows without touching one
    await update(A, one, '2027-07-02', '2027-07-04') // shrinks
    expect(await row(two)).toMatchObject({ start_date: '2027-07-06', end_date: '2027-07-20' })
    await wipe(WA)
  })
  it('End now never overlaps, and an Ended event can have its dates edited', async () => {
    const t = today()
    const active = await create(A, WA, shift(t, -2), shift(t, 2))
    const next = await create(A, WA, shift(t, 3), shift(t, 5))
    await endNow(A, active, t)
    await update(A, next, shift(t, 1), shift(t, 5))
    await update(A, active, shift(t, -2), t) // Ended-or-Active dates stay editable
    await wipe(WA)
  })
  it('another wallet is independent', async () => {
    await create(A, WA, '2027-08-01', '2027-08-10')
    expect(await create(A, WB, '2027-08-01', '2027-08-10')).toBeTruthy()
    await wipe(WA)
    await wipe(WB)
  })
})

describe('who may do what', () => {
  let ev: string
  beforeAll(async () => {
    ev = await create(A, WA, '2027-09-01', '2027-09-05', { limits: [{ category_id: food, limit_minor: 10 }] })
  })
  it('a member reads the event and its limits but cannot write', async () => {
    expect(await visible(B, ev)).toBe(true)
    expect(await q(B, `select category_id from public.event_category_limits where event_id = $1`, [ev])).toHaveLength(1)
    expect(await code(create(B, WA, '2027-10-01', '2027-10-02'))).toBe('42501')
    expect(await code(update(B, ev, '2027-09-01', '2027-09-06'))).toBe('42501')
    expect(await code(endNow(B, ev, today()))).toBe('42501')
    expect(await code(remove(B, ev))).toBe('42501')
    expect((await row(ev))!.end_date).toBe('2027-09-05')
  })
  it('no direct writes for anyone, owner included', async () => {
    expect(await code(as(A, () => db.query(`insert into public.events (wallet_id, name, start_date, end_date, limit_minor) values ($1, 'X', '2028-01-01', '2028-01-02', 5)`, [WA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.events set name = 'X' where id = $1`, [ev])))).toBe('42501')
    expect(await code(as(A, () => db.query(`delete from public.events where id = $1`, [ev])))).toBe('42501')
    expect(await code(as(A, () => db.query(`insert into public.event_category_limits (event_id, wallet_id, category_id, limit_minor) values ($1, $2, $3, 5)`, [ev, WA, transport])))).toBe('42501')
    expect(await code(as(A, () => db.query(`delete from public.event_category_limits where event_id = $1`, [ev])))).toBe('42501')
    expect(await row(ev)).toBeDefined()
  })
  it('a non-member, another wallet owner and anon see and change nothing', async () => {
    expect(await visible(C, ev)).toBe(false)
    expect(await q(C, `select * from public.event_category_limits`)).toHaveLength(0)
    expect(await visible(null, ev)).toBe(false)
    expect(await code(update(C, ev, '2027-09-01', '2027-09-09'))).toBe('42501')
    expect(await code(remove(C, ev))).toBe('42501')
    expect(await code(endNow(C, ev, today()))).toBe('42501')
    expect(await code(create(C, WA, '2027-10-01', '2027-10-02'))).toBe('42501')
    expect(await code(create(A, WC, '2027-10-01', '2027-10-02'))).toBe('42501') // owner of another wallet
    expect(await code(create(null, WA, '2027-10-01', '2027-10-02'))).toBe('42501') // anon has no execute grant
    expect(await code(remove(null, ev))).toBe('42501')
    expect((await row(ev))!.name).toBe('Trip')
  })
  it('a former member sees nothing', async () => {
    expect(await visible(L, ev)).toBe(true)
    await as(L, () => db.query(`select public.leave_wallet($1)`, [WA]))
    expect(await visible(L, ev)).toBe(false)
    expect(await q(L, `select * from public.event_category_limits`)).toHaveLength(0)
    expect(await code(update(L, ev, '2027-09-01', '2027-09-09'))).toBe('42501')
    expect(await code(remove(L, ev))).toBe('42501')
  })
  it('an owner who was demoted can no longer write', async () => {
    const w = await wallet(B, 'Swap')
    const e = await create(B, w, '2027-11-01', '2027-11-03')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, A])
    await db.query(`update public.wallet_members set role = 'member' where wallet_id = $1 and user_id = $2`, [w, B])
    await db.query(`update public.wallet_members set role = 'owner' where wallet_id = $1 and user_id = $2`, [w, A])
    expect(await code(update(B, e, '2027-11-01', '2027-11-04'))).toBe('42501')
    expect(await visible(B, e)).toBe(true)
  })
})

describe('archived wallet', () => {
  it('the owner can still create, edit, end and delete events; a member still cannot; reads work', async () => {
    const t = today()
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WB, B])
    const id = await create(A, WB, shift(t, -1), shift(t, 2))
    await as(A, () => db.query(`select public.archive_wallet($1)`, [WB]))
    const made = await create(A, WB, '2028-03-01', '2028-03-05')
    await update(A, made, '2028-03-01', '2028-03-06')
    await endNow(A, id, t)
    expect((await row(id))!.end_date).toBe(t)
    expect(await code(create(A, WB, '2028-03-06', '2028-03-07'))).toBe('MWE01') // other rules still apply
    expect(await code(create(B, WB, '2028-04-01', '2028-04-05'))).toBe('42501')
    expect(await code(update(B, made, '2028-03-01', '2028-03-09'))).toBe('42501')
    expect(await code(remove(B, made))).toBe('42501')
    expect(await visible(B, made)).toBe(true)
    await remove(A, made)
    await remove(A, id)
    expect(await row(id)).toBeUndefined()
    await as(A, () => db.query(`select public.unarchive_wallet($1)`, [WB]))
  })
})

describe('wallet and member removal', () => {
  it('deleting the wallet removes its events and limits', async () => {
    const w = await wallet(C, 'Gone')
    const catW = await cat(w, 'Food')
    const e = await create(C, w, '2028-05-01', '2028-05-02', { limits: [{ category_id: catW, limit_minor: 5 }] })
    await as(C, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await row(e)).toBeUndefined()
    expect(await limits(e)).toEqual([])
  })
})
