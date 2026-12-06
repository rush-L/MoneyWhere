// Event follow-ups (spec section 12.2): cover, adjustments, who may adjust, repeat / Create next.
// Real migrations + RLS in PGlite with a stubbed `auth` schema. PGlite is one connection, so true concurrency (the advisory lock and the
// unique indexes under racing requests) is checked on the DEV project by supabase/hosted/event_followups.verify.ts, not here.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA and WB
const B = '22222222-2222-4222-8222-222222222222' // member of WA (gets the permission)
const C = '33333333-3333-4333-8333-333333333333' // owner of WC; not a member of WA
const M = '44444444-4444-4444-8444-444444444444' // member of WA, never allowed
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA who is removed
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WB: string // a second wallet of Alice, archived in one test
let WC: string
let cashA: string
let bankA: string
let cashC: string
let food: string
let groceries: string
let transport: string
let salary: string
let foodC: string
let accB: string
let foodB: string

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
const today = () => new Date().toISOString().slice(0, 10)
const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
const uuid = () => crypto.randomUUID()

interface Opts { name?: string; limit?: number; limits?: { category_id: string; limit_minor: number }[] | null; accounts?: string[] | null; categories?: string[] | null; kind?: string | null; months?: number | null; previous?: string | null; today?: string | null }
const create = (uid: string | null, w: string, start: string, end: string, o: Opts = {}) =>
  as(uid, () =>
    db.query<{ id: string }>(`select public.create_event($1, $2, $3, $4, $5, $6::jsonb, $7::uuid[], $8::uuid[], $9, $10::int, $11::uuid, $12::date) as id`, [
      w, o.name ?? 'Trip', start, end, o.limit ?? 500000, o.limits ? JSON.stringify(o.limits) : null, o.accounts ?? null, o.categories ?? null, o.kind ?? null, o.months ?? null, o.previous ?? null, o.today ?? null,
    ]),
  ).then((r) => r.rows[0]!.id)
const update = (uid: string | null, id: string, start: string, end: string, o: Opts = {}) =>
  as(uid, () =>
    db.query(`select public.update_event($1, $2, $3, $4, $5, $6::jsonb, $7::uuid[], $8::uuid[], $9, $10::int)`, [
      id, o.name ?? 'Trip', start, end, o.limit ?? 500000, o.limits ? JSON.stringify(o.limits) : null, o.accounts ?? null, o.categories ?? null, o.kind ?? null, o.months ?? null,
    ]),
  )
const remove = (uid: string | null, id: string) => as(uid, () => db.query(`select public.delete_event($1)`, [id]))
const addExp = (uid: string | null, ev: string, tx: string) => as(uid, () => db.query(`select public.add_event_expense($1, $2)`, [ev, tx]))
const exclude = (uid: string | null, ev: string, tx: string) => as(uid, () => db.query(`select public.exclude_event_expense($1, $2)`, [ev, tx]))
const unadjust = (uid: string | null, ev: string, tx: string) => as(uid, () => db.query(`select public.remove_event_adjustment($1, $2)`, [ev, tx]))
const allow = (uid: string | null, w: string, user: string, on: boolean) => as(uid, () => db.query(`select public.set_event_adjuster($1, $2, $3)`, [w, user, on]))
const adjustments = (ev: string) => db.query<{ transaction_id: string; kind: string }>(`select transaction_id, kind from public.event_adjustments where event_id = $1 order by transaction_id`, [ev]).then((r) => r.rows)
const adjusters = (w: string) => db.query<{ user_id: string }>(`select user_id from public.event_adjusters where wallet_id = $1 order by user_id`, [w]).then((r) => r.rows.map((x) => x.user_id))
const coverOf = (ev: string) =>
  Promise.all([
    db.query<{ account_id: string }>(`select account_id from public.event_cover_accounts where event_id = $1 order by account_id`, [ev]),
    db.query<{ category_id: string }>(`select category_id from public.event_cover_categories where event_id = $1 order by category_id`, [ev]),
  ]).then(([a, c]) => ({ accounts: a.rows.map((r) => r.account_id).sort(), categories: c.rows.map((r) => r.category_id).sort() }))
const evRow = (id: string) => db.query<{ repeat_kind: string | null; repeat_months: number | null; previous_event_id: string | null }>(`select repeat_kind, repeat_months, previous_event_id from public.events where id = $1`, [id]).then((r) => r.rows[0])
const wipe = (w: string) => db.query(`delete from public.events where wallet_id = $1`, [w])

async function tx(uid: string, o: { type?: 'expense' | 'income' | 'transfer'; account?: string; category?: string; date?: string } = {}): Promise<string> {
  const type = o.type ?? 'expense'
  const id = uuid()
  const account = o.account ?? cashA
  const cols = ['id', 'account_id', 'category_id', 'type', 'amount_minor', 'date']
  const vals: unknown[] = [id, account, type === 'expense' ? (o.category ?? food) : null, type, 1000, o.date ?? '2027-03-02']
  if (type === 'transfer') { cols.push('destination_account_id'); vals.push(bankA) }
  await as(uid, () => db.query(`insert into public.transactions (${cols.join(',')}) values (${vals.map((_, i) => `$${i + 1}`).join(',')})`, vals))
  return id
}
const deleteTx = (uid: string, id: string) =>
  as(uid, () => db.query(`select public.apply_transaction_mutation($1, 'DELETE', $2, (select version from public.transactions where id = $2), null, false)`, [uuid(), id]))
const toIncome = (uid: string, id: string, account: string) =>
  as(uid, () =>
    db.query(`select public.apply_transaction_mutation($1, 'UPDATE', $2, (select version from public.transactions where id = $2), $3::jsonb, false)`, [
      uuid(), id, JSON.stringify({ type: 'income', account_id: account, destination_account_id: null, category_id: null, amount_minor: 1000, date: '2027-03-02', note: null }),
    ]),
  )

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
  for (const u of [A, B, C, M, L, R]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WB = await wallet(A, 'Trips')
  WC = await wallet(C, 'Other')
  for (const u of [B, M, L, R]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  const acc = (uid: string, w: string, name: string) => as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, name])).then((r) => r.rows[0]!.id)
  cashA = await acc(A, WA, 'Cash')
  bankA = await acc(A, WA, 'Bank')
  accB = await acc(A, WB, 'Cash')
  cashC = await acc(C, WC, 'Cash')
  food = await cat(WA, 'Food')
  groceries = await cat(WA, 'Groceries')
  transport = await cat(WA, 'Transportation')
  salary = await cat(WA, 'Salary')
  foodC = await cat(WC, 'Food')
  foodB = await cat(WB, 'Food')
})

describe('cover', () => {
  it('stores chosen accounts and categories and reads them back; none chosen means all', async () => {
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { accounts: [cashA], categories: [food, transport] })
    expect(await coverOf(e)).toEqual({ accounts: [cashA], categories: [food, transport].sort() })
    const all = await create(A, WA, '2030-02-01', '2030-02-05')
    expect(await coverOf(all)).toEqual({ accounts: [], categories: [] })
    await wipe(WA)
  })
  it('update: null leaves the cover, an empty list clears it, a new list replaces it', async () => {
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { accounts: [cashA], categories: [food] })
    await update(A, e, '2030-01-01', '2030-01-06') // an older client that sends no cover
    expect(await coverOf(e)).toEqual({ accounts: [cashA], categories: [food] })
    await update(A, e, '2030-01-01', '2030-01-06', { accounts: [bankA], categories: [] })
    expect(await coverOf(e)).toEqual({ accounts: [bankA], categories: [] })
    await wipe(WA)
  })
  it('refuses a limit outside the chosen categories and accepts one inside', async () => {
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { categories: [food], limits: [{ category_id: transport, limit_minor: 5 }] }))).toBe('23514')
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { categories: [food], limits: [{ category_id: food, limit_minor: 5 }] })
    expect(await code(update(A, e, '2030-01-01', '2030-01-05', { limits: [{ category_id: transport, limit_minor: 5 }] }))).toBe('23514')
    expect(await code(update(A, e, '2030-01-01', '2030-01-05', { categories: [transport], limits: [{ category_id: food, limit_minor: 5 }] }))).toBe('23514') // the cover being saved decides
    await update(A, e, '2030-01-01', '2030-01-05', { categories: [transport], limits: [{ category_id: transport, limit_minor: 9 }] })
    await wipe(WA)
  })
  it('refuses another wallet\'s account or category, a subcategory, an income category and unknown ids', async () => {
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { accounts: [cashC] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { accounts: [accB] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { categories: [foodC] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { categories: [foodB] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { categories: [groceries] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { categories: [salary] }))).toBe('23514')
    expect(await code(create(A, WA, '2030-01-01', '2030-01-05', { accounts: [uuid()] }))).toBe('23514')
    expect(await db.query(`select 1 from public.events where wallet_id = $1`, [WA]).then((r) => r.rows.length)).toBe(0) // a refused create leaves nothing behind
  })
  it('a NEW archived category is refused, an existing one is kept', async () => {
    const extra = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name, kind) values ($1, 'Hobby', 'expense') returning id`, [WA])).then((r) => r.rows[0]!.id)
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { categories: [extra] })
    await db.query(`update public.categories set archived_at = now() where id = $1`, [extra])
    await update(A, e, '2030-01-01', '2030-01-06', { categories: [extra] }) // kept
    expect(await code(create(A, WA, '2030-03-01', '2030-03-05', { categories: [extra] }))).toBe('MWE04')
    expect(await code(update(A, e, '2030-01-01', '2030-01-06', { categories: [extra, food] }))).toBeNull() // adding an active one beside it is fine
    const other = await create(A, WA, '2030-04-01', '2030-04-05')
    expect(await code(update(A, other, '2030-04-01', '2030-04-05', { categories: [extra] }))).toBe('MWE04')
    await wipe(WA)
    await db.query(`update public.categories set archived_at = null where id = $1`, [extra])
  })
  it('a covered account or category cannot be deleted; it can once it is out of the cover', async () => {
    const acc2 = await as(A, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Wallet2', 'cash') returning id`, [WA])).then((r) => r.rows[0]!.id)
    const cat2 = await as(A, () => db.query<{ id: string }>(`insert into public.categories (wallet_id, name, kind) values ($1, 'Pets', 'expense') returning id`, [WA])).then((r) => r.rows[0]!.id)
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { accounts: [acc2], categories: [cat2] })
    expect(await code(as(A, () => db.query(`delete from public.accounts where id = $1`, [acc2])))).toBe('23503')
    expect(await code(as(A, () => db.query(`delete from public.categories where id = $1`, [cat2])))).toBe('23503')
    await update(A, e, '2030-01-01', '2030-01-05', { accounts: [], categories: [] })
    expect(await code(as(A, () => db.query(`delete from public.accounts where id = $1`, [acc2])))).toBeNull()
    expect(await code(as(A, () => db.query(`delete from public.categories where id = $1`, [cat2])))).toBeNull()
    await wipe(WA)
  })
  it('deleting the event removes its cover', async () => {
    const e = await create(A, WA, '2030-01-01', '2030-01-05', { accounts: [cashA], categories: [food] })
    await remove(A, e)
    expect(await coverOf(e)).toEqual({ accounts: [], categories: [] })
  })
})

describe('adjustments', () => {
  let e1: string
  let e2: string
  beforeAll(async () => {
    e1 = await create(A, WA, '2031-01-01', '2031-01-05', { name: 'One' })
    e2 = await create(A, WA, '2031-02-01', '2031-02-05', { name: 'Two' })
  })
  it('the owner adds an expense dated outside the event and it is stored with kind added', async () => {
    const t = await tx(A, { date: '2030-06-01' })
    await addExp(A, e1, t)
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'added' }])
    await unadjust(A, e1, t)
    expect(await adjustments(e1)).toEqual([])
  })
  it('Remove undoes an add, Include again undoes an exclusion, and both are quiet when there is nothing to undo', async () => {
    const t = await tx(A, { date: '2031-01-02' })
    await exclude(A, e1, t)
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'excluded' }])
    await exclude(A, e1, t) // idempotent
    expect(await adjustments(e1)).toHaveLength(1)
    await unadjust(A, e1, t)
    expect(await adjustments(e1)).toEqual([])
    await unadjust(A, e1, t)
  })
  it('refuses income, a transfer, another wallet\'s expense and an unknown id (MWE05)', async () => {
    const income = await tx(A, { type: 'income' })
    const transfer = await tx(A, { type: 'transfer' })
    const foreign = await tx(C, { account: cashC, category: foodC })
    for (const id of [income, transfer, foreign, uuid()]) {
      expect(await code(addExp(A, e1, id))).toBe('MWE05')
      expect(await code(exclude(A, e1, id))).toBe('MWE05')
    }
    expect(await adjustments(e1)).toEqual([])
  })
  it('a second add to the same event is refused (MWE06); an exclusion of an added expense is refused (MWE07)', async () => {
    const t = await tx(A, { date: '2030-07-01' })
    await addExp(A, e1, t)
    expect(await code(addExp(A, e1, t))).toBe('MWE06')
    expect(await code(exclude(A, e1, t))).toBe('MWE07')
    expect(await code(exclude(A, e2, t))).toBe('MWE07') // from any event
    await unadjust(A, e1, t)
  })
  it('adding an expense that is added to another event MOVES the add in one call', async () => {
    const t = await tx(A, { date: '2030-08-01' })
    await addExp(A, e1, t)
    await addExp(A, e2, t)
    expect(await adjustments(e1)).toEqual([])
    expect(await adjustments(e2)).toEqual([{ transaction_id: t, kind: 'added' }])
    await unadjust(A, e2, t)
  })
  it('a refused move changes nothing (atomic)', async () => {
    const t = await tx(A, { date: '2030-09-01' })
    await addExp(A, e1, t)
    expect(await code(addExp(M, e2, t))).toBe('42501') // not allowed: the add to e1 stays
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'added' }])
    expect(await adjustments(e2)).toEqual([])
    await toIncome(A, t, cashA) // now income: a move is refused (MWE05) and the add is kept
    expect(await code(addExp(A, e2, t))).toBe('MWE05')
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'added' }]) // kept though ignored
    await unadjust(A, e1, t)
  })
  it('adding an expense that this event excluded replaces the exclusion', async () => {
    const t = await tx(A, { date: '2031-01-03' })
    await exclude(A, e1, t)
    await addExp(A, e1, t)
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'added' }])
    await unadjust(A, e1, t)
  })
  it('an adjustment survives a change of the transaction (kept when it becomes income)', async () => {
    const t = await tx(A, { date: '2031-01-03' })
    await exclude(A, e1, t)
    await toIncome(A, t, cashA)
    expect(await adjustments(e1)).toEqual([{ transaction_id: t, kind: 'excluded' }])
    await unadjust(A, e1, t) // still undoable
    expect(await adjustments(e1)).toEqual([])
  })
  it('deleting the transaction removes its adjustments; deleting the event removes its adjustments', async () => {
    const t1 = await tx(A, { date: '2030-10-01' })
    const t2 = await tx(A, { date: '2031-01-03' })
    await addExp(A, e1, t1)
    await exclude(A, e2, t2)
    await deleteTx(A, t1)
    expect(await adjustments(e1)).toEqual([])
    const t3 = await tx(A, { date: '2031-02-02' })
    const gone = await create(A, WA, '2032-01-01', '2032-01-05')
    await exclude(A, gone, t3)
    await addExp(A, gone, t2) // wait: t2 is excluded from e2 only; adding to another event is fine
    await remove(A, gone)
    expect(await adjustments(gone)).toEqual([])
    expect(await db.query(`select id from public.transactions where id = any($1)`, [[t2, t3]]).then((r) => r.rows.length)).toBe(2) // transactions untouched
    await unadjust(A, e2, t2)
  })
  it('nothing is written to the transaction', async () => {
    const t = await tx(A, { date: '2030-11-01' })
    const before = await db.query(`select * from public.transactions where id = $1`, [t]).then((r) => JSON.stringify(r.rows))
    await addExp(A, e1, t)
    await unadjust(A, e1, t)
    expect(await db.query(`select * from public.transactions where id = $1`, [t]).then((r) => JSON.stringify(r.rows))).toBe(before)
  })
  it('adjustments work in an archived wallet for the owner and an allowed member', async () => {
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WB, B])
    const ev = await create(A, WB, '2031-05-01', '2031-05-05')
    const t = await tx(A, { account: accB, category: foodB, date: '2031-05-02' })
    await allow(A, WB, B, true)
    await as(A, () => db.query(`select public.archive_wallet($1)`, [WB]))
    await exclude(A, ev, t)
    await unadjust(B, ev, t)
    await addExp(B, ev, t)
    await unadjust(A, ev, t)
    expect(await adjustments(ev)).toEqual([])
    await allow(A, WB, B, false)
    await as(A, () => db.query(`select public.unarchive_wallet($1)`, [WB]))
  })
})

describe('who may adjust', () => {
  let ev: string
  let t: string
  beforeAll(async () => {
    ev = await create(A, WA, '2033-01-01', '2033-01-05')
    t = await tx(A, { date: '2033-01-02' })
  })
  it('an ungranted member cannot add, exclude or remove; the owner can', async () => {
    expect(await code(addExp(M, ev, t))).toBe('42501')
    expect(await code(exclude(M, ev, t))).toBe('42501')
    expect(await code(unadjust(M, ev, t))).toBe('42501')
    await exclude(A, ev, t)
    expect(await code(unadjust(M, ev, t))).toBe('42501')
    expect(await adjustments(ev)).toHaveLength(1)
    await unadjust(A, ev, t)
  })
  it('only the owner sets the permission; a member cannot grant themselves or anyone', async () => {
    expect(await code(allow(M, WA, M, true))).toBe('42501')
    expect(await code(allow(B, WA, B, true))).toBe('42501')
    expect(await code(allow(null, WA, B, true))).toBe('42501')
    expect(await code(allow(C, WA, B, true))).toBe('42501')
    expect(await adjusters(WA)).toEqual([])
  })
  it('the target must be a current plain member of that wallet (P0002)', async () => {
    expect(await code(allow(A, WA, C, true))).toBe('P0002') // not a member
    expect(await code(allow(A, WA, A, true))).toBe('P0002') // the owner needs no permission
    expect(await code(allow(A, WA, uuid(), true))).toBe('P0002')
    expect(await code(allow(A, WA, B, null as unknown as boolean))).toBe('23514')
  })
  it('an allowed member adds, excludes, removes and includes again for any event; stopping ends it at once', async () => {
    await allow(A, WA, B, true)
    expect(await adjusters(WA)).toEqual([B])
    await allow(A, WA, B, true) // idempotent
    const mine = await tx(B, { date: '2033-01-03' })
    const others = await tx(A, { date: '2033-01-03' })
    await exclude(B, ev, others)
    await unadjust(B, ev, others)
    await exclude(B, ev, mine)
    await unadjust(B, ev, mine)
    await addExp(B, ev, others)
    await unadjust(B, ev, others)
    await allow(A, WA, B, false)
    expect(await adjusters(WA)).toEqual([])
    expect(await code(addExp(B, ev, others))).toBe('42501')
    expect(await code(exclude(B, ev, others))).toBe('42501')
  })
  it('an allowed member still cannot change events or the permission', async () => {
    await allow(A, WA, B, true)
    expect(await code(create(B, WA, '2034-01-01', '2034-01-05'))).toBe('42501')
    expect(await code(update(B, ev, '2033-01-01', '2033-01-06'))).toBe('42501')
    expect(await code(remove(B, ev))).toBe('42501')
    expect(await code(allow(B, WA, M, true))).toBe('42501')
    expect(await code(allow(B, WA, B, false))).toBe('42501')
    await allow(A, WA, B, false)
  })
  it('a non-member, another wallet\'s owner and anon cannot adjust', async () => {
    for (const u of [C, null]) {
      expect(await code(addExp(u, ev, t))).toBe('42501')
      expect(await code(exclude(u, ev, t))).toBe('42501')
      expect(await code(unadjust(u, ev, t))).toBe('42501')
    }
    expect(await adjustments(ev)).toEqual([])
  })
  it('a member who is allowed in one wallet is not allowed in another', async () => {
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member') on conflict do nothing`, [WB, B])
    await allow(A, WA, B, true)
    const evB = await create(A, WB, '2035-01-01', '2035-01-05')
    const tB = await tx(A, { account: accB, category: foodB, date: '2035-01-02' })
    expect(await code(exclude(B, evB, tB))).toBe('42501')
    expect(await code(addExp(B, ev, tB))).toBe('MWE05') // a transaction of the other wallet, even where B is allowed
    await allow(A, WA, B, false)
  })
  it('removing a member ends the permission; rejoining starts with it off', async () => {
    await allow(A, WA, R, true)
    expect(await adjusters(WA)).toEqual([R])
    await as(A, () => db.query(`select public.remove_wallet_member($1, $2)`, [WA, R]))
    expect(await adjusters(WA)).toEqual([])
    expect(await code(addExp(R, ev, t))).toBe('42501')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, R])
    expect(await adjusters(WA)).toEqual([])
    expect(await code(exclude(R, ev, t))).toBe('42501')
  })
  it('leaving ends the permission; the former member sees and changes nothing', async () => {
    await allow(A, WA, L, true)
    await as(L, () => db.query(`select public.leave_wallet($1)`, [WA]))
    expect(await adjusters(WA)).toEqual([])
    expect(await code(addExp(L, ev, t))).toBe('42501')
    expect(await q(L, `select * from public.event_adjusters`)).toHaveLength(0)
    expect(await q(L, `select * from public.event_adjustments`)).toHaveLength(0)
    expect(await q(L, `select * from public.event_cover_accounts`)).toHaveLength(0)
    expect(await q(L, `select * from public.event_cover_categories`)).toHaveLength(0)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, L])
    expect(await adjusters(WA)).toEqual([])
  })
  it('an ownership transfer leaves the former owner without the permission and the new owner needs none', async () => {
    const w = await wallet(A, 'Swap')
    const acc = await as(A, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [w])).then((r) => r.rows[0]!.id)
    const c = await cat(w, 'Food')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, B])
    const e = await create(A, w, '2036-01-01', '2036-01-05')
    const x = uuid()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 5, '2036-01-02')`, [x, acc, c]))
    await allow(A, w, B, true)
    await as(A, () => db.query(`select public.transfer_wallet_ownership($1, $2)`, [w, B]))
    expect(await adjusters(w)).toEqual([]) // B became the owner: the row is gone
    expect(await code(exclude(A, e, x))).toBe('42501') // A is a plain member now, without the permission
    await exclude(B, e, x) // the owner always can
    await unadjust(B, e, x)
    expect(await code(allow(A, w, B, true))).toBe('42501')
    await allow(B, w, A, true)
    expect(await adjusters(w)).toEqual([A])
    await as(B, () => db.query(`select public.transfer_wallet_ownership($1, $2)`, [w, A])) // back: A is the owner again, B a member
    expect(await adjusters(w)).toEqual([]) // A's grant row is dropped with the role change; B never had one back
    expect(await code(exclude(B, e, x))).toBe('42501')
    await exclude(A, e, x)
  })
  it('a demoted owner who had been allowed earlier stays without it after getting the wallet back', async () => {
    const w = await wallet(C, 'Back and forth')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, M])
    await as(C, () => db.query(`select public.transfer_wallet_ownership($1, $2)`, [w, M]))
    await as(M, () => db.query(`select public.transfer_wallet_ownership($1, $2)`, [w, C]))
    expect(await adjusters(w)).toEqual([])
  })
})

describe('reading', () => {
  let ev: string
  let t: string
  beforeAll(async () => {
    ev = await create(A, WA, '2037-01-01', '2037-01-05', { accounts: [cashA], categories: [food] })
    t = await tx(A, { date: '2037-01-02' })
    await exclude(A, ev, t)
    await allow(A, WA, B, true)
  })
  const tables = ['event_cover_accounts', 'event_cover_categories', 'event_adjustments', 'event_adjusters']
  it('every current member reads the cover, the adjustments and who may adjust', async () => {
    for (const u of [A, B, M]) {
      for (const tbl of tables) expect((await q(u, `select * from public.${tbl} where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    }
  })
  it('a non-member, another wallet\'s owner, a former member and anon read nothing', async () => {
    for (const u of [C, null]) {
      for (const tbl of tables) {
        if (u === null) expect(await code(q(u, `select * from public.${tbl}`))).toBe('42501')
        else expect(await q(u, `select * from public.${tbl}`)).toHaveLength(0)
      }
    }
    expect(await q(C, `select * from public.events where id = $1`, [ev])).toHaveLength(0)
  })
  it('no direct writes for anyone, owner included', async () => {
    expect(await code(as(A, () => db.query(`insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values ($1, $2, $3, 'excluded')`, [ev, WA, uuid()])))).toBe('42501')
    expect(await code(as(A, () => db.query(`delete from public.event_adjustments where event_id = $1`, [ev])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.event_adjustments set kind = 'added' where event_id = $1`, [ev])))).toBe('42501')
    expect(await code(as(A, () => db.query(`insert into public.event_adjusters (wallet_id, user_id) values ($1, $2)`, [WA, M])))).toBe('42501')
    expect(await code(as(B, () => db.query(`delete from public.event_adjusters where wallet_id = $1`, [WA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`insert into public.event_cover_accounts (event_id, wallet_id, account_id) values ($1, $2, $3)`, [ev, WA, bankA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`delete from public.event_cover_categories where event_id = $1`, [ev])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.events set repeat_kind = 'yearly' where id = $1`, [ev])))).toBe('42501')
    expect(await adjustments(ev)).toHaveLength(1)
  })
  it('the internal helpers cannot be called by clients', async () => {
    expect(await code(as(A, () => db.query(`select public.can_adjust_events($1)`, [WA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`select public.event_adjust_check($1, $2)`, [ev, t])))).toBe('42501')
    expect(await code(as(A, () => db.query(`select public.event_replace_cover($1, $2, null, null)`, [ev, WA])))).toBe('42501')
  })
  it('anon cannot call any new function', async () => {
    expect(await code(allow(null, WA, B, true))).toBe('42501')
    expect(await code(addExp(null, ev, t))).toBe('42501')
    expect(await code(exclude(null, ev, t))).toBe('42501')
    expect(await code(unadjust(null, ev, t))).toBe('42501')
    expect(await code(create(null, WA, '2038-01-01', '2038-01-05'))).toBe('42501')
    expect(await code(update(null, ev, '2037-01-01', '2037-01-05'))).toBe('42501')
  })
})

describe('repeat and Create next', () => {
  const t0 = today()
  const ended = [shift(t0, -20), shift(t0, -15)] as const
  it('stores repeat kinds; refuses a bad one', async () => {
    const y = await create(A, WA, '2040-01-01', '2040-01-05', { kind: 'yearly', months: 7 })
    expect(await evRow(y)).toEqual({ repeat_kind: 'yearly', repeat_months: null, previous_event_id: null }) // months only belong to 'months'
    const m = await create(A, WA, '2040-02-01', '2040-02-05', { kind: 'months', months: 3 })
    expect(await evRow(m)).toMatchObject({ repeat_kind: 'months', repeat_months: 3 })
    for (const bad of [{ kind: 'months', months: 0 }, { kind: 'months', months: 13 }, { kind: 'months', months: null }, { kind: 'weekly', months: 1 }]) {
      expect(await code(create(A, WA, '2040-03-01', '2040-03-05', bad))).toBe('23514')
    }
    await update(A, m, '2040-02-01', '2040-02-05', { kind: 'yearly' })
    expect(await evRow(m)).toMatchObject({ repeat_kind: 'yearly', repeat_months: null })
    await update(A, m, '2040-02-01', '2040-02-05') // null: unchanged
    expect(await evRow(m)).toMatchObject({ repeat_kind: 'yearly' })
    await update(A, m, '2040-02-01', '2040-02-05', { kind: 'none' })
    expect(await evRow(m)).toMatchObject({ repeat_kind: null, repeat_months: null })
    expect(await code(update(A, m, '2040-02-01', '2040-02-05', { kind: 'months', months: 13 }))).toBe('23514')
    expect(await code(update(A, m, '2040-02-01', '2040-02-05', { kind: 'weekly' }))).toBe('23514')
    await wipe(WA)
  })
  it('Create next works once the event has ended and links the new one to it', async () => {
    const prev = await create(A, WA, ended[0], ended[1], { kind: 'yearly' })
    const next = await create(A, WA, '2041-01-01', '2041-01-05', { previous: prev, today: t0 })
    expect(await evRow(next)).toMatchObject({ previous_event_id: prev })
    await wipe(WA)
  })
  it('refuses an event that has not ended (MWE09), that does not repeat (MWE08) and a date that is not today', async () => {
    const active = await create(A, WA, shift(t0, -2), shift(t0, 2), { kind: 'yearly' })
    expect(await code(create(A, WA, '2041-01-01', '2041-01-05', { previous: active, today: t0 }))).toBe('MWE09')
    await wipe(WA)
    const lastDay = await create(A, WA, shift(t0, -9), t0, { kind: 'yearly' })
    expect(await code(create(A, WA, '2041-02-01', '2041-02-05', { previous: lastDay, today: t0 }))).toBe('MWE09') // the end date itself is still Active
    await wipe(WA)
    const none = await create(A, WA, '2020-01-01', '2020-01-05')
    expect(await code(create(A, WA, '2041-03-01', '2041-03-05', { previous: none, today: t0 }))).toBe('MWE08')
    const old = await create(A, WA, '2020-02-01', '2020-02-05', { kind: 'yearly' })
    expect(await code(create(A, WA, '2041-04-01', '2041-04-05', { previous: old, today: shift(t0, 40) }))).toBe('23514')
    expect(await code(create(A, WA, '2041-04-01', '2041-04-05', { previous: old }))).toBe('23514') // no date
    expect(await code(create(A, WA, '2041-04-01', '2041-04-05', { previous: uuid(), today: t0 }))).toBe('42501')
    await wipe(WA)
  })
  it('a second next event is refused (MWE10), until the first is deleted; deleting either end only removes the link', async () => {
    const prev = await create(A, WA, ended[0], ended[1], { kind: 'months', months: 2 })
    const next = await create(A, WA, '2042-01-01', '2042-01-05', { previous: prev, today: t0 })
    expect(await code(create(A, WA, '2042-02-01', '2042-02-05', { previous: prev, today: t0 }))).toBe('MWE10')
    expect(await db.query(`select count(*)::int as n from public.events where wallet_id = $1`, [WA]).then((r) => r.rows[0]!.n)).toBe(2)
    await remove(A, prev) // the previous goes: the next stays, link cleared
    expect(await evRow(next)).toMatchObject({ previous_event_id: null })
    const prev2 = await create(A, WA, ended[0], ended[1], { kind: 'yearly' })
    const next2 = await create(A, WA, '2042-03-01', '2042-03-05', { previous: prev2, today: t0 })
    await remove(A, next2) // the next goes: another can be created
    expect(await create(A, WA, '2042-04-01', '2042-04-05', { previous: prev2, today: t0 })).toBeTruthy()
    await wipe(WA)
  })
  it('refuses a previous event of another wallet, and a member, a non-member and anon', async () => {
    const prev = await create(A, WA, ended[0], ended[1], { kind: 'yearly' })
    expect(await code(create(C, WC, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501') // C owns WC; the previous is WA's
    expect(await code(create(A, WB, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501') // same owner, other wallet
    expect(await code(create(B, WA, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501')
    expect(await code(create(M, WA, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501')
    expect(await code(create(C, WA, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501')
    expect(await code(create(null, WA, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501')
    expect(await db.query(`select count(*)::int as n from public.events where previous_event_id = $1`, [prev]).then((r) => r.rows[0]!.n)).toBe(0)
    await wipe(WA)
  })
  it('a former member cannot create the next event either', async () => {
    const prev = await create(A, WA, ended[0], ended[1], { kind: 'yearly' })
    expect(await code(create(L, WA, '2043-01-01', '2043-01-05', { previous: prev, today: t0 }))).toBe('42501')
    await wipe(WA)
  })
  it('Create next carries a cover and category limits like any create, and an archived wallet still allows it', async () => {
    const prev = await create(A, WB, ended[0], ended[1], { kind: 'yearly', categories: [foodB] })
    await as(A, () => db.query(`select public.archive_wallet($1)`, [WB]))
    const next = await create(A, WB, '2044-01-01', '2044-01-05', { previous: prev, today: t0, kind: 'yearly', categories: [foodB], limits: [{ category_id: foodB, limit_minor: 50 }] })
    expect(await coverOf(next)).toEqual({ accounts: [], categories: [foodB] })
    await as(A, () => db.query(`select public.unarchive_wallet($1)`, [WB]))
    await wipe(WB)
  })
  it('the old create_event / update_event signatures are gone (no ambiguous overloads)', async () => {
    const n = await db.query<{ n: number }>(`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname in ('create_event', 'update_event')`)
    expect(n.rows[0]!.n).toBe(2)
    const e = await as(A, () => db.query<{ id: string }>(`select public.create_event($1, 'Old', '2045-01-01', '2045-01-05', 100) as id`, [WA])).then((r) => r.rows[0]!.id) // the five-argument call still resolves
    expect(await evRow(e)).toEqual({ repeat_kind: null, repeat_months: null, previous_event_id: null })
    await wipe(WA)
  })
})

describe('account deletion and wallet removal', () => {
  it('deleting the wallet removes events, cover, adjustments and adjusters', async () => {
    const w = await wallet(C, 'Gone')
    const acc = await as(C, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [w])).then((r) => r.rows[0]!.id)
    const c = await cat(w, 'Food')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, M])
    const e = await create(C, w, '2046-01-01', '2046-01-05', { accounts: [acc], categories: [c] })
    const x = uuid()
    await as(C, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 5, '2046-01-02')`, [x, acc, c]))
    await exclude(C, e, x)
    await allow(C, w, M, true)
    await as(C, () => db.query(`delete from public.wallets where id = $1`, [w]))
    for (const t of ['events', 'event_cover_accounts', 'event_cover_categories', 'event_adjustments', 'event_adjusters']) {
      expect(await db.query(`select 1 from public.${t} where wallet_id = $1`, [w]).then((r) => r.rows.length)).toBe(0)
    }
  })
  it('delete_my_account drops the member\'s permission and needs no change (no user reference is stored)', async () => {
    const w = await wallet(C, 'Shared')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, R])
    await allow(C, w, R, true)
    const r = await as(R, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}'::uuid[]) as r`))
    expect(r.rows[0]!.r.ok).toBe(true)
    expect(await adjusters(w)).toEqual([])
    await db.query(`insert into auth.users (id) values ($1)`, [R]).catch(() => undefined)
  })
})
