// Offline reserve and release entries (spec sections 12.3, 14): add_fund_entry, the one idempotent write path for entries.
// Real migrations + RLS in PGlite with a stubbed `auth` schema. Two truly concurrent replays cannot be interleaved on PGlite's single
// connection; the advisory lock and the unique-violation fallback cover that case, and the sequential replay is tested below.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const X = '44444444-4444-4444-8444-444444444444' // owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let cashX: string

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
const acc = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const addFund = (uid: string, w: string, account: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.reserved_funds (wallet_id, account_id, name) values ($1, $2, 'Christmas') returning id`, [w, account])).then((r) => r.rows[0]!.id)

type E = { id?: string; wallet?: string; fund: string; kind?: string; amount?: number; date?: string; note?: string | null; occ?: string | null }
const add = (uid: string | null, e: E) => {
  const id = e.id ?? crypto.randomUUID()
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.add_fund_entry($1, $2, $3, $4, $5, $6, $7, $8) as r`, [id, e.wallet ?? WA, e.fund, e.kind ?? 'reserve', e.amount ?? 50000, e.date ?? '2026-12-01', e.note ?? null, e.occ ?? null]),
  ).then((r) => ({ id, status: r.rows[0]!.r.status }))
}
const entries = (fund: string) =>
  db.query<{ id: string; kind: string; amount_minor: number; created_by: string | null; wallet_id: string; occurrence_date: string | null }>(
    `select id, kind, amount_minor::int as amount_minor, created_by, wallet_id, to_char(occurrence_date, 'YYYY-MM-DD') as occurrence_date from public.reserved_fund_entries where fund_id = $1 order by created_at, id`, [fund]).then((r) => r.rows)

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
  for (const u of [A, B, X, L]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, L]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  cashX = await acc(X, WX, 'X cash')
})

describe('add_fund_entry: allowed', () => {
  it('owner and member reserve and release with the client id; creator and wallet come from the server', async () => {
    const fund = await addFund(A, WA, cash)
    const r1 = await add(A, { fund })
    const r2 = await add(B, { fund, kind: 'release', amount: 1000, note: 'oops' })
    expect([r1.status, r2.status]).toEqual(['APPLIED', 'APPLIED'])
    const rows = await entries(fund)
    expect(rows.map((r) => [r.id, r.kind, r.amount_minor, r.created_by, r.wallet_id])).toEqual([[r1.id, 'reserve', 50000, A, WA], [r2.id, 'release', 1000, B, WA]])
  })
  it('a replay of the same id (lost response, two tabs) writes one entry', async () => {
    const fund = await addFund(B, WA, cash)
    const id = crypto.randomUUID()
    expect((await add(B, { id, fund })).status).toBe('APPLIED')
    expect((await add(B, { id, fund })).status).toBe('ALREADY_APPLIED')
    expect((await add(A, { id, fund })).status).toBe('ALREADY_APPLIED') // any member sees it; still nothing written
    expect(await entries(fund)).toHaveLength(1)
    expect(await code(add(B, { id, fund: await addFund(B, WA, cash) }))).toBe('22023') // the same id for another fund
  })
  it('a scheduled reserve: one entry per occurrence, a second is OCCURRENCE_TAKEN, and the entry removes a skip', async () => {
    const fund = await addFund(A, WA, cash)
    await as(B, () => db.query(`insert into public.reserved_fund_skips (fund_id, occurrence_date) values ($1, '2026-12-01')`, [fund]))
    expect((await add(B, { fund, occ: '2026-12-01' })).status).toBe('APPLIED')
    expect((await db.query(`select 1 from public.reserved_fund_skips where fund_id = $1`, [fund])).rows).toHaveLength(0)
    expect((await add(A, { fund, occ: '2026-12-01' })).status).toBe('OCCURRENCE_TAKEN')
    expect((await entries(fund)).map((e) => e.occurrence_date)).toEqual(['2026-12-01'])
  })
  it('an archived wallet still takes entries (fund writes are allowed there)', async () => {
    const W = await wallet(A, 'Archive me')
    const c = await acc(A, W, 'Cash')
    const fund = await addFund(A, W, c)
    await rpc(A, 'public.archive_wallet($1)', [W])
    expect((await add(A, { wallet: W, fund })).status).toBe('APPLIED')
  })
})

describe('add_fund_entry: refused, nothing written', () => {
  it('fund deleted meanwhile is FUND_GONE', async () => {
    const fund = await addFund(A, WA, cash)
    await as(A, () => db.query(`delete from public.reserved_funds where id = $1`, [fund]))
    expect((await add(B, { fund })).status).toBe('FUND_GONE')
    expect(await entries(fund)).toHaveLength(0)
  })
  it('non-member, former member and cross-wallet', async () => {
    const fund = await addFund(A, WA, cash)
    const fundX = await addFund(X, WX, cashX)
    expect((await add(X, { fund })).status).toBe('FORBIDDEN') // outsider naming WA
    expect((await add(X, { fund, wallet: WX })).status).toBe('FUND_GONE') // own wallet, but the fund is WA's
    await rpc(L, 'public.leave_wallet($1)', [WA])
    expect((await add(L, { fund })).status).toBe('FORBIDDEN') // former member
    expect((await add(A, { fund: fundX })).status).toBe('FUND_GONE') // WA does not hold WX's fund
    expect((await add(A, { fund: fundX, wallet: WX })).status).toBe('FORBIDDEN') // naming another wallet
    expect(await entries(fund)).toHaveLength(0)
    expect(await entries(fundX)).toHaveLength(0)
  })
  it('an id taken by an entry the caller cannot see is FORBIDDEN, never ALREADY_APPLIED', async () => {
    const fundX = await addFund(X, WX, cashX)
    const { id } = await add(X, { wallet: WX, fund: fundX })
    const fund = await addFund(A, WA, cash)
    expect((await add(A, { id, fund })).status).toBe('FORBIDDEN')
    expect(await entries(fund)).toHaveLength(0)
  })
  it('anon cannot call it', async () => {
    const fund = await addFund(A, WA, cash)
    expect(await code(add(null, { fund }))).toBe('42501')
    expect(await entries(fund)).toHaveLength(0)
  })
  it('invalid entries are errors (BLOCKED on the client)', async () => {
    const fund = await addFund(A, WA, cash)
    expect(await code(add(A, { fund, amount: 0 }))).toBe('23514')
    expect(await code(add(A, { fund, kind: 'spend' }))).toBe('23514')
    expect(await code(add(A, { fund, kind: 'release', occ: '2026-12-01' }))).toBe('23514')
    expect(await code(add(A, { fund, note: 'x'.repeat(501) }))).toBe('23514')
    expect(await entries(fund)).toHaveLength(0)
  })
  it('direct inserts keep working and still go through RLS', async () => {
    const fund = await addFund(A, WA, cash)
    await as(B, () => db.query(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor) values ($1, 'reserve', 100)`, [fund]))
    expect(await code(as(X, () => db.query(`insert into public.reserved_fund_entries (id, fund_id, kind, amount_minor) values (gen_random_uuid(), $1, 'reserve', 100)`, [fund])))).not.toBeNull()
    expect(await entries(fund)).toHaveLength(1)
  })
})
