// Budget rollover setting (spec 12.1): real migrations + RLS in in-process Postgres (PGlite) with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // outsider, owns WC
const D = '44444444-4444-4444-8444-444444444444' // member of WA, removed by the owner
const E = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WC: string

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
const addBudget = (uid: string | null, wallet: string, category: string, month: string, rollover?: boolean) =>
  as(uid, () =>
    rollover === undefined
      ? db.query<{ id: string }>(`insert into public.budgets (wallet_id, category_id, month, amount_minor) values ($1, $2, $3, 1000) returning id`, [wallet, category, month])
      : db.query<{ id: string }>(`insert into public.budgets (wallet_id, category_id, month, amount_minor, rollover) values ($1, $2, $3, 1000, $4) returning id`, [wallet, category, month, rollover]),
  ).then((r) => r.rows[0]!.id)
const rolloverOf = (id: string) => db.query<{ rollover: boolean }>(`select rollover from public.budgets where id = $1`, [id]).then((r) => r.rows[0]!.rollover)
const setRollover = (uid: string | null, id: string, value: boolean) =>
  as(uid, () => db.query(`update public.budgets set rollover = $2 where id = $1`, [id, value])).then((r) => r.affectedRows)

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
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(f, dir), 'utf8'))
  }
  for (const u of [A, B, C, D, E]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await createWallet(A, 'Household')
  WC = await createWallet(C, 'Private')
  for (const u of [B, D, E]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
})

describe('budget rollover setting', () => {
  it('is false by default for a new row and for rows that existed before the column', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Food'), '2026-01-01')
    expect(await rolloverOf(id)).toBe(false)
    // the migration's own default: a row written without the column (as every pre-existing row was) reads false
    const col = await db.query<{ column_default: string; is_nullable: string }>(
      `select column_default, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'budgets' and column_name = 'rollover'`,
    )
    expect(col.rows[0]).toEqual({ column_default: 'false', is_nullable: 'NO' })
  })
  it('the owner can set it on insert and toggle it on update', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Food'), '2026-02-01', true)
    expect(await rolloverOf(id)).toBe(true)
    expect(await setRollover(A, id, false)).toBe(1)
    expect(await rolloverOf(id)).toBe(false)
    expect(await setRollover(A, id, true)).toBe(1)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('the owner can still update the amount and the setting together', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Bills'), '2026-02-01')
    expect((await as(A, () => db.query(`update public.budgets set amount_minor = 5, rollover = true where id = $1`, [id]))).affectedRows).toBe(1)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('a member can read the setting but cannot insert with it or update it', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Lifestyle'), '2026-03-01', true)
    expect((await as(B, () => db.query<{ rollover: boolean }>(`select rollover from public.budgets where id = $1`, [id]))).rows[0]!.rollover).toBe(true)
    await expect(addBudget(B, WA, await idOf(WA, 'Transportation'), '2026-03-01', true)).rejects.toThrow(/row-level security/)
    await expect(addBudget(B, WA, await idOf(WA, 'Transportation'), '2026-03-01')).rejects.toThrow(/row-level security/)
    expect(await setRollover(B, id, false)).toBe(0)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('a non-member cannot read, insert with it or update it', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Transportation'), '2026-04-01', true)
    expect((await as(C, () => db.query(`select rollover from public.budgets where id = $1`, [id]))).rows).toHaveLength(0)
    await expect(addBudget(C, WA, await idOf(WA, 'Food'), '2026-04-01', true)).rejects.toThrow(/row-level security/)
    expect(await setRollover(C, id, false)).toBe(0)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('a removed member can no longer read, insert with it or update it', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Food'), '2026-05-01', true)
    await as(A, () => db.query('select public.remove_wallet_member($1, $2)', [WA, D]))
    expect((await as(D, () => db.query(`select rollover from public.budgets where id = $1`, [id]))).rows).toHaveLength(0)
    await expect(addBudget(D, WA, await idOf(WA, 'Bills'), '2026-05-01', true)).rejects.toThrow(/row-level security/)
    expect(await setRollover(D, id, false)).toBe(0)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('a member who left can no longer read, insert with it or update it', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Bills'), '2026-06-01', true)
    await as(E, () => db.query('select public.leave_wallet($1)', [WA]))
    expect((await as(E, () => db.query(`select rollover from public.budgets where id = $1`, [id]))).rows).toHaveLength(0)
    await expect(addBudget(E, WA, await idOf(WA, 'Lifestyle'), '2026-06-01', true)).rejects.toThrow(/row-level security/)
    expect(await setRollover(E, id, false)).toBe(0)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('anon can neither insert with it nor update it', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Lifestyle'), '2026-07-01', true)
    await expect(addBudget(null, WA, await idOf(WA, 'Food'), '2026-07-01', true)).rejects.toThrow(/permission denied/)
    await expect(setRollover(null, id, false)).rejects.toThrow(/permission denied/)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('the owner of another wallet cannot touch this wallet', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Food'), '2026-08-01', true)
    expect(await setRollover(C, id, false)).toBe(0)
    expect(await rolloverOf(id)).toBe(true)
  })
  it('wallet, category and month are still not updatable', async () => {
    const id = await addBudget(A, WA, await idOf(WA, 'Food'), '2026-09-01')
    for (const col of ['wallet_id', 'category_id', 'month']) {
      await expect(as(A, () => db.query(`update public.budgets set ${col} = ${col} where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    }
    await expect(as(A, () => db.query(`update public.budgets set rollover = true, month = month where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    expect(await rolloverOf(id)).toBe(false)
  })
})
