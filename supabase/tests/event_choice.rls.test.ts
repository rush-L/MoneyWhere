// Queued event choice (spec 12.2, 14): set_event_choice, one declarative and replay-safe call.
// Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA, allowed to adjust
const C = '33333333-3333-4333-8333-333333333333' // owner of WC; not a member of WA
const M = '44444444-4444-4444-8444-444444444444' // member of WA, never allowed
const L = '55555555-5555-4555-8555-555555555555' // allowed member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WC: string
let cashA: string
let cashC: string
let food: string
let foodC: string
let trip: string // 2027-03-01..2027-03-10
let xmas: string // 2027-12-20..2027-12-26
let evC: string // an event of WC

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const uuid = () => crypto.randomUUID()
const create = (uid: string, w: string, name: string, start: string, end: string) =>
  as(uid, () => db.query<{ id: string }>(`select public.create_event($1, $2, $3, $4, 500000, null::jsonb, null::uuid[], null::uuid[], null, null::int, null::uuid, null::date) as id`, [w, name, start, end])).then((r) => r.rows[0]!.id)

interface Choice { wallet?: string; tx: string; choice: string; event?: string | null; dateEvent?: string | null; baseAdded?: string | null; baseExcluded?: boolean }
const setChoice = (uid: string | null, c: Choice) =>
  as(uid, () =>
    db.query<{ r: string }>(`select public.set_event_choice($1, $2, $3, $4, $5, $6, $7) as r`, [c.wallet ?? WA, c.tx, c.choice, c.event ?? null, c.dateEvent ?? null, c.baseAdded ?? null, c.baseExcluded ?? false]),
  ).then((r) => r.rows[0]!.r)
const state = (tx: string) => db.query<{ event_id: string; kind: string }>(`select event_id, kind from public.event_adjustments where transaction_id = $1 order by kind, event_id`, [tx]).then((r) => r.rows)

async function tx(uid: string, o: { type?: 'expense' | 'income'; account?: string; category?: string | null; date?: string } = {}): Promise<string> {
  const type = o.type ?? 'expense'
  const id = uuid()
  await as(uid, () =>
    db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, $4, 1000, $5)`, [id, o.account ?? cashA, type === 'expense' ? (o.category ?? food) : null, type, o.date ?? '2027-03-02']),
  )
  return id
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
  for (const u of [A, B, C, M, L]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WC = await wallet(C, 'Other')
  for (const u of [B, M, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  const acc = (uid: string, w: string) => as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [w])).then((r) => r.rows[0]!.id)
  cashA = await acc(A, WA)
  cashC = await acc(C, WC)
  food = await cat(WA, 'Food')
  foodC = await cat(WC, 'Food')
  trip = await create(A, WA, 'Trip', '2027-03-01', '2027-03-10')
  xmas = await create(A, WA, 'Christmas', '2027-12-20', '2027-12-26')
  evC = await create(C, WC, 'Theirs', '2027-03-01', '2027-03-10')
  await as(A, () => db.query(`select public.set_event_adjuster($1, $2, true)`, [WA, B]))
  await as(A, () => db.query(`select public.set_event_adjuster($1, $2, true)`, [WA, L]))
})

describe('set_event_choice: applying', () => {
  let t: string
  beforeEach(async () => {
    t = await tx(A)
  })

  it('Add to: adds, and a replay (lost response) is UNCHANGED and writes nothing twice', async () => {
    expect(await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })).toBe('APPLIED')
    expect(await state(t)).toEqual([{ event_id: xmas, kind: 'added' }])
    expect(await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })).toBe('UNCHANGED')
    expect(await state(t)).toEqual([{ event_id: xmas, kind: 'added' }])
  })
  it('Add to moves an add from another event and replaces an exclusion from the target', async () => {
    await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })
    expect(await setChoice(A, { tx: t, choice: 'add', event: trip, dateEvent: trip, baseAdded: xmas })).toBe('APPLIED')
    expect(await state(t)).toEqual([{ event_id: trip, kind: 'added' }])
    const u = await tx(A)
    await setChoice(A, { tx: u, choice: 'none', dateEvent: trip })
    expect(await setChoice(A, { tx: u, choice: 'add', event: trip, dateEvent: trip, baseExcluded: true })).toBe('APPLIED')
    expect(await state(u)).toEqual([{ event_id: trip, kind: 'added' }])
  })
  it('No event: removes an add and excludes from the date event; By date undoes both', async () => {
    await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip })
    expect(await setChoice(A, { tx: t, choice: 'none', dateEvent: trip, baseAdded: xmas })).toBe('APPLIED')
    expect(await state(t)).toEqual([{ event_id: trip, kind: 'excluded' }])
    expect(await setChoice(A, { tx: t, choice: 'none', dateEvent: trip, baseAdded: xmas })).toBe('UNCHANGED')
    expect(await setChoice(A, { tx: t, choice: 'date', dateEvent: trip, baseExcluded: true })).toBe('APPLIED')
    expect(await state(t)).toEqual([])
    expect(await setChoice(A, { tx: t, choice: 'date', dateEvent: trip, baseExcluded: true })).toBe('UNCHANGED')
  })
  it('By date with no date event removes an add', async () => {
    await setChoice(A, { tx: t, choice: 'add', event: xmas })
    expect(await setChoice(A, { tx: t, choice: 'date', baseAdded: xmas })).toBe('APPLIED')
    expect(await state(t)).toEqual([])
  })
  it('a base that no longer matches is a CONFLICT and changes nothing (the server wins)', async () => {
    await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: trip }) // someone else's change
    expect(await setChoice(B, { tx: t, choice: 'none', dateEvent: trip })).toBe('CONFLICT') // started from "by date"
    expect(await state(t)).toEqual([{ event_id: xmas, kind: 'added' }])
  })
  it('a deleted (or unknown) chosen or date event is a CONFLICT', async () => {
    const gone = await create(A, WA, 'Gone', '2027-06-01', '2027-06-02')
    await as(A, () => db.query(`select public.delete_event($1)`, [gone]))
    expect(await setChoice(A, { tx: t, choice: 'add', event: gone })).toBe('CONFLICT')
    expect(await setChoice(A, { tx: t, choice: 'none', dateEvent: gone })).toBe('CONFLICT')
    expect(await setChoice(A, { tx: t, choice: 'add', event: xmas, dateEvent: gone })).toBe('CONFLICT')
    expect(await state(t)).toEqual([])
  })
  it('a transaction that is gone (deleted meanwhile, or not in this wallet) is GONE and writes nothing', async () => {
    expect(await setChoice(A, { tx: uuid(), choice: 'add', event: xmas })).toBe('GONE')
    const theirs = await tx(C, { account: cashC, category: foodC })
    expect(await setChoice(A, { tx: theirs, choice: 'add', event: xmas })).toBe('GONE')
    expect(await state(theirs)).toEqual([])
  })
  it('income is refused (MWE05); a bad choice is refused (22023)', async () => {
    const inc = await tx(A, { type: 'income' })
    expect(await code(setChoice(A, { tx: inc, choice: 'add', event: xmas }))).toBe('MWE05')
    expect(await code(setChoice(A, { tx: t, choice: 'move', event: xmas }))).toBe('22023')
    expect(await code(setChoice(A, { tx: t, choice: 'add' }))).toBe('22023')
    expect(await code(setChoice(A, { tx: t, choice: 'none' }))).toBe('22023')
  })
  it('another wallet\'s event cannot be used, even by its owner through this wallet', async () => {
    expect(await setChoice(A, { tx: t, choice: 'add', event: evC })).toBe('CONFLICT')
    expect(await state(t)).toEqual([])
    expect(await code(setChoice(C, { wallet: WC, tx: t, choice: 'add', event: evC }))).toBe(null) // C's own wallet: t is not there
    expect(await setChoice(C, { wallet: WC, tx: t, choice: 'add', event: evC })).toBe('GONE')
    expect(await state(t)).toEqual([])
  })
})

describe('set_event_choice: who may call it', () => {
  it('owner and allowed member succeed; plain member, non-member and anon are refused', async () => {
    const t = await tx(A)
    expect(await setChoice(B, { tx: t, choice: 'add', event: xmas })).toBe('APPLIED')
    expect(await code(setChoice(M, { tx: t, choice: 'date', baseAdded: xmas }))).toBe('42501')
    expect(await code(setChoice(C, { tx: t, choice: 'date', baseAdded: xmas }))).toBe('42501')
    expect(await code(setChoice(null, { tx: t, choice: 'date', baseAdded: xmas }))).toMatch(/42501|28000/)
    expect(await state(t)).toEqual([{ event_id: xmas, kind: 'added' }])
  })
  it('a former member is refused, also after the permission had been granted', async () => {
    const t = await tx(A)
    await as(L, () => db.query(`select public.leave_wallet($1)`, [WA]))
    expect(await code(setChoice(L, { tx: t, choice: 'add', event: xmas }))).toBe('42501')
    expect(await state(t)).toEqual([])
  })
  it('a member whose permission was stopped is refused', async () => {
    const t = await tx(A)
    await as(A, () => db.query(`select public.set_event_adjuster($1, $2, false)`, [WA, B]))
    expect(await code(setChoice(B, { tx: t, choice: 'add', event: xmas }))).toBe('42501')
    await as(A, () => db.query(`select public.set_event_adjuster($1, $2, true)`, [WA, B]))
  })
  it('anon has no execute grant', async () => {
    const r = await db.query<{ ok: boolean }>(`select has_function_privilege('anon', 'public.set_event_choice(uuid, uuid, text, uuid, uuid, uuid, boolean)', 'execute') as ok`)
    expect(r.rows[0]!.ok).toBe(false)
  })
})
