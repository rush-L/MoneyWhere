// Scheduled reserving for reserved funds (spec section 12.3). Real migrations + RLS in PGlite with a stubbed `auth` schema.
// Not covered here: a truly concurrent skip vs reserve. PGlite runs one connection, so two overlapping transactions cannot be
// interleaved; the ordering that the shared advisory lock enforces is covered in both directions below (skip first, entry first)
// and the lock itself is the recurring_skips design (see recurring.rls.test.ts).
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const D = '66666666-6666-4666-8666-666666666666' // member of WA who deletes their account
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
const q = <T extends object>(uid: string | null, sql: string, args: unknown[] = []) => as(uid, () => db.query<T>(sql, args)).then((r) => r.rows)
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')

const SCHED = { schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null as string | null }
type Cols = Record<string, unknown>
/** Direct client INSERT of a fund; the id is server-generated and read back. */
const addFund = (uid: string | null, extra: Cols = {}, o: { wallet?: string; account?: string } = {}) => {
  const cols: Cols = { wallet_id: o.wallet ?? WA, account_id: o.account ?? cash, name: 'Christmas', ...extra }
  const keys = Object.keys(cols)
  return as(uid, () => db.query<{ id: string }>(`insert into public.reserved_funds (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`, keys.map((k) => cols[k]))).then((r) => r.rows[0]!.id)
}
type Sched = { schedule_amount_minor: number | null; schedule_frequency: string | null; schedule_interval: number | null; schedule_start_date: string | null; schedule_end_date: string | null }
const sched = (id: string) =>
  db.query<Sched>(`select schedule_amount_minor, schedule_frequency, schedule_interval, to_char(schedule_start_date, 'YYYY-MM-DD') as schedule_start_date, to_char(schedule_end_date, 'YYYY-MM-DD') as schedule_end_date from public.reserved_funds where id = $1`, [id]).then((r) => r.rows[0]!)
const setSchedule = (uid: string | null, id: string, s: Cols) => {
  const keys = Object.keys(s)
  return as(uid, () => db.query(`update public.reserved_funds set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`, [id, ...keys.map((k) => s[k])])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
}
const NO_SCHEDULE = { schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null }
const deleteFund = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.reserved_funds where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))

/** A reserve (or release) entry, optionally for an occurrence. */
const entry = (uid: string | null, fundId: string, date: string | null, kind = 'reserve', amount = 50000) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor, entry_date, occurrence_date) values ($1, $2, $3, '2026-12-01', $4) returning id`, [fundId, kind, amount, date])).then((r) => r.rows[0]!.id)
const entriesOf = (fundId: string) => db.query<{ id: string; occurrence_date: string | null }>(`select id, to_char(occurrence_date, 'YYYY-MM-DD') as occurrence_date from public.reserved_fund_entries where fund_id = $1 order by created_at, id`, [fundId]).then((r) => r.rows)

const skip = (uid: string | null, fundId: string, date: string) =>
  as(uid, () => db.query(`insert into public.reserved_fund_skips (fund_id, occurrence_date) values ($1, $2)`, [fundId, date])).then((r) => r.affectedRows)
const unskip = (uid: string | null, fundId: string, date: string) =>
  as(uid, () => db.query(`delete from public.reserved_fund_skips where fund_id = $1 and occurrence_date = $2`, [fundId, date])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
const skipsOf = (fundId: string) => db.query<{ occurrence_date: string; wallet_id: string; created_by: string | null }>(`select to_char(occurrence_date, 'YYYY-MM-DD') as occurrence_date, wallet_id, created_by from public.reserved_fund_skips where fund_id = $1 order by occurrence_date`, [fundId]).then((r) => r.rows)
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])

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
  await rpc(L, 'public.leave_wallet($1)', [WA]) // L is a former member from here on
})

describe('the schedule on a fund', () => {
  it('owner and member set it on create, and any member changes and removes it (not only the creator)', async () => {
    const id = await addFund(B, SCHED)
    expect(await sched(id)).toEqual({ ...SCHED })
    expect(await setSchedule(C, id, { schedule_amount_minor: 75000, schedule_frequency: 'weekly', schedule_interval: 2, schedule_end_date: '2027-06-30' })).toBe(1)
    expect(await sched(id)).toEqual({ schedule_amount_minor: 75000, schedule_frequency: 'weekly', schedule_interval: 2, schedule_start_date: '2026-12-01', schedule_end_date: '2027-06-30' })
    expect(await setSchedule(A, id, NO_SCHEDULE)).toBe(1)
    expect(await sched(id)).toEqual({ schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null })
    expect(await setSchedule(C, id, { ...SCHED })).toBe(1) // set again on an existing fund
    expect(await sched(id)).toMatchObject({ schedule_amount_minor: 50000 })
    const plain = await addFund(A)
    expect((await sched(plain)).schedule_amount_minor).toBeNull() // optional
  })
  it('is all-or-nothing and bounded', async () => {
    const id = await addFund(A)
    expect(await code(setSchedule(A, id, { schedule_amount_minor: 100 }))).toBe('23514') // only the amount
    expect(await code(setSchedule(A, id, { schedule_frequency: 'monthly' }))).toBe('23514')
    expect(await code(setSchedule(A, id, { schedule_end_date: '2027-01-01' }))).toBe('23514') // an end date without a schedule
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_start_date: null }))).toBe('23514') // a missing field
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_interval: null }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_amount_minor: 0 }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_amount_minor: 9007199254740992 }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_frequency: 'yearly' }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_interval: 0 }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_interval: 13 }))).toBe('23514')
    expect(await code(setSchedule(A, id, { ...SCHED, schedule_end_date: '2026-11-30' }))).toBe('23514') // end before start
    expect(await setSchedule(A, id, { ...SCHED, schedule_end_date: '2026-12-01' })).toBe(1) // end on the start date is fine
    expect(await code(addFund(A, { schedule_amount_minor: 100 }))).toBe('23514') // a partial schedule on create
    expect(await code(addFund(A, { ...SCHED, schedule_interval: 99 }))).toBe('23514')
  })
  it('is denied to non-members, former members, anon and across wallets, and changes nothing', async () => {
    const id = await addFund(A, SCHED)
    expect(await setSchedule(X, id, NO_SCHEDULE)).toBe(0) // not a member of WA: the row is invisible
    expect(await setSchedule(L, id, NO_SCHEDULE)).toBe(0) // former member
    expect(await setSchedule(null, id, NO_SCHEDULE)).toBe(0) // anon
    expect(await code(addFund(X, SCHED))).toBe('42501') // creating into WA
    expect(await code(addFund(L, SCHED))).toBe('42501')
    expect(await code(addFund(null, SCHED))).not.toBeNull()
    const own = await addFund(A, {}, {})
    expect(await code(addFund(A, SCHED, { account: cashX }))).toBe('23503') // another wallet's account
    const fundX = await addFund(X, {}, { wallet: WX, account: cashX })
    expect(await setSchedule(A, fundX, SCHED)).toBe(0) // another wallet's fund is invisible to A
    expect((await sched(fundX)).schedule_amount_minor).toBeNull()
    expect(await sched(id)).toMatchObject({ schedule_amount_minor: 50000 })
    expect((await sched(own)).schedule_amount_minor).toBeNull()
  })
})

describe('occurrence entries', () => {
  it('owner and member reserve an occurrence; a second entry for the same occurrence is refused, whoever sends it', async () => {
    const id = await addFund(A, SCHED)
    expect(await entry(A, id, '2026-12-01')).toBeTruthy()
    expect(await code(entry(A, id, '2026-12-01'))).toBe('23505')
    expect(await code(entry(B, id, '2026-12-01', 'reserve', 1))).toBe('23505') // another member or device
    expect(await entry(B, id, '2027-01-01')).toBeTruthy()
    expect(await entry(C, id, null)).toBeTruthy() // ordinary entries have no date and never collide
    expect(await entry(C, id, null)).toBeTruthy()
    expect((await entriesOf(id)).map((e) => e.occurrence_date)).toEqual(['2026-12-01', '2027-01-01', null, null])
    const other = await addFund(A, SCHED)
    expect(await entry(A, other, '2026-12-01')).toBeTruthy() // the key is per fund
  })
  it('only a reserve entry can carry an occurrence date', async () => {
    const id = await addFund(A, SCHED)
    expect(await code(entry(A, id, '2026-12-01', 'release', 100))).toBe('23514')
    expect(await entry(A, id, null, 'release', 100)).toBeTruthy()
  })
  it('the occurrence date is set on insert and never changed', async () => {
    const id = await addFund(A, SCHED)
    const e = await entry(A, id, '2026-12-01')
    for (const u of [A, B]) {
      expect(await code(as(u, () => db.query(`update public.reserved_fund_entries set occurrence_date = '2026-12-08' where id = $1`, [e])))).toBe('42501')
      expect(await code(as(u, () => db.query(`delete from public.reserved_fund_entries where id = $1`, [e])))).toBe('42501')
    }
    expect((await entriesOf(id))[0]!.occurrence_date).toBe('2026-12-01')
  })
  it('removing the schedule or changing it never touches an entry', async () => {
    const id = await addFund(A, SCHED)
    await entry(A, id, '2026-12-01')
    await setSchedule(B, id, NO_SCHEDULE)
    await setSchedule(B, id, { ...SCHED, schedule_frequency: 'weekly' })
    expect(await entriesOf(id)).toHaveLength(1)
    expect((await entriesOf(id))[0]!.occurrence_date).toBe('2026-12-01')
  })
  it('is denied to non-members, former members, anon and other wallets\' funds', async () => {
    const id = await addFund(A, SCHED)
    await skip(A, id, '2026-12-08')
    expect(await code(entry(X, id, '2026-12-01'))).toBe('42501')
    expect(await code(entry(L, id, '2026-12-01'))).toBe('42501')
    expect(await code(entry(null, id, '2026-12-01'))).not.toBeNull()
    expect(await code(entry(X, id, '2026-12-08'))).toBe('42501') // also where a skip exists: the outsider's attempt must not remove it
    const fundX = await addFund(X, SCHED, { wallet: WX, account: cashX })
    expect(await code(entry(A, fundX, '2026-12-01'))).toBe('42501')
    expect(await entriesOf(id)).toEqual([])
    expect((await skipsOf(id)).map((s) => s.occurrence_date)).toEqual(['2026-12-08'])
  })
})

describe('skips', () => {
  it('owner and member skip and unskip; wallet and creator come from the fund and the session', async () => {
    const id = await addFund(B, SCHED)
    expect(await skip(A, id, '2026-12-01')).toBe(1)
    expect(await skip(C, id, '2027-01-01')).toBe(1)
    expect(await skipsOf(id)).toEqual([
      { occurrence_date: '2026-12-01', wallet_id: WA, created_by: A },
      { occurrence_date: '2027-01-01', wallet_id: WA, created_by: C },
    ])
    expect(await code(skip(B, id, '2026-12-01'))).toBe('23505') // already skipped
    expect(await unskip(B, id, '2026-12-01')).toBe(1) // any member, not only who skipped
    expect(await unskip(A, id, '2027-01-01')).toBe(1)
    expect(await skipsOf(id)).toEqual([])
    expect(await skip(B, id, '2026-12-01')).toBe(1) // can be skipped again
    for (const u of [A, B, C]) expect((await q(u, `select 1 from public.reserved_fund_skips where fund_id = $1`, [id])).length).toBe(1)
  })
  it('wallet_id and created_by cannot be spoofed', async () => {
    const id = await addFund(A, SCHED)
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_skips (fund_id, occurrence_date, wallet_id) values ($1, '2026-12-01', $2)`, [id, WX])))).toBe('42501')
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_skips (fund_id, occurrence_date, created_by) values ($1, '2026-12-01', $2)`, [id, A])))).toBe('42501')
    expect(await code(as(B, () => db.query(`update public.reserved_fund_skips set created_by = $2 where fund_id = $1`, [id, A])))).toBe('42501') // no UPDATE grant
    expect(await skipsOf(id)).toEqual([])
  })
  it('is refused when an entry is linked to the occurrence (MW010); an entry for a skipped occurrence removes the skip', async () => {
    const id = await addFund(A, SCHED)
    await entry(A, id, '2026-12-01')
    expect(await code(skip(B, id, '2026-12-01'))).toBe('MW010') // reserve first, then skip: refused
    expect(await skipsOf(id)).toEqual([])
    expect(await skip(B, id, '2027-01-01')).toBe(1)
    await entry(C, id, '2027-01-01') // skip first, then reserve: the entry wins and the skip is gone
    expect(await skipsOf(id)).toEqual([])
    expect(await code(skip(B, id, '2027-01-01'))).toBe('MW010')
    expect(await skip(B, id, '2027-02-01')).toBe(1)
    await entry(C, id, null) // an undated entry does not touch skips
    expect(await entry(C, id, '2027-03-01')).toBeTruthy() // another occurrence: the skip of 2027-02-01 stays
    expect((await skipsOf(id)).map((s) => s.occurrence_date)).toEqual(['2027-02-01'])
  })
  it('a refused duplicate entry leaves a skip alone', async () => {
    const id = await addFund(A, SCHED)
    await entry(A, id, '2026-12-01')
    expect(await code(entry(B, id, '2026-12-01'))).toBe('23505')
    expect(await skipsOf(id)).toEqual([])
  })
  it('is denied to non-members, former members, anon and other wallets\' funds, and gives them no state-dependent error', async () => {
    const id = await addFund(A, SCHED)
    await entry(A, id, '2026-12-01') // an entry exists: a member's skip would be MW010
    await skip(A, id, '2026-12-08')
    for (const u of [X, L]) {
      expect(await code(skip(u, id, '2026-12-01'))).toBe('42501') // plain RLS refusal, not MW010
      expect(await code(skip(u, id, '2026-12-15'))).toBe('42501')
      expect(await unskip(u, id, '2026-12-08')).toBe(0)
      expect(await q(u, `select 1 from public.reserved_fund_skips where fund_id = $1`, [id])).toEqual([])
    }
    expect(await code(skip(null, id, '2026-12-15'))).not.toBeNull()
    expect(await unskip(null, id, '2026-12-08')).toBe(0)
    await expect(q(null, `select 1 from public.reserved_fund_skips`)).rejects.toThrow(/permission denied/)
    const fundX = await addFund(X, SCHED, { wallet: WX, account: cashX })
    expect(await code(skip(A, fundX, '2026-12-01'))).toBe('42501') // A is no member of WX
    expect(await code(skip(A, crypto.randomUUID(), '2026-12-01'))).not.toBeNull() // unknown fund
    expect((await skipsOf(id)).map((s) => s.occurrence_date)).toEqual(['2026-12-08']) // untouched
  })
})

describe('lifecycle', () => {
  it('deleting the fund deletes its skips and entries; deleting a wallet does too', async () => {
    const id = await addFund(A, SCHED)
    await skip(A, id, '2026-12-01')
    await entry(A, id, '2026-12-08')
    expect(await deleteFund(A, id)).toBe(1)
    expect(await skipsOf(id)).toEqual([])
    expect(await entriesOf(id)).toEqual([])
    const w = await wallet(B, 'Temp wallet')
    const a = await acc(B, w, 'Cash')
    const f = await addFund(B, SCHED, { wallet: w, account: a })
    await skip(B, f, '2026-12-01')
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await skipsOf(f)).toEqual([])
  })
  it('works in an archived wallet like every fund write', async () => {
    const id = await addFund(A, SCHED)
    await archive(A, WA)
    try {
      expect(await setSchedule(B, id, { ...SCHED, schedule_interval: 2 })).toBe(1)
      expect(await skip(B, id, '2026-12-01')).toBe(1)
      expect(await entry(C, id, '2026-12-08')).toBeTruthy()
      expect(await unskip(B, id, '2026-12-01')).toBe(1)
      expect(await skip(B, id, '2026-12-15')).toBe(1)
      expect(await entry(C, id, '2026-12-15')).toBeTruthy() // the entry still removes the skip
      expect(await skipsOf(id)).toEqual([])
    } finally {
      await unarchive(A, WA)
    }
  })
})

describe('account deletion', () => {
  it('anonymizes skips in a surviving wallet and keeps them; a sole-owner wallet\'s go with it', async () => {
    const id = await addFund(A, SCHED)
    await skip(D, id, '2026-12-01')
    const e = await entry(D, id, '2026-12-08')
    const res = await rpc(D, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await skipsOf(id)).toEqual([{ occurrence_date: '2026-12-01', wallet_id: WA, created_by: null }])
    const en = await db.query<{ created_by: string | null; occurrence_date: string | null }>(`select created_by, to_char(occurrence_date, 'YYYY-MM-DD') as occurrence_date from public.reserved_fund_entries where id = $1`, [e])
    expect(en.rows[0]).toEqual({ created_by: null, occurrence_date: '2026-12-08' })
    expect(await unskip(B, id, '2026-12-01')).toBe(1) // any member can still unskip it

    const solo = '77777777-7777-4777-8777-777777777777'
    await db.query(`insert into auth.users (id) values ($1)`, [solo])
    const w = await wallet(solo, 'Solo')
    const a = await acc(solo, w, 'Cash')
    const f = await addFund(solo, SCHED, { wallet: w, account: a })
    await skip(solo, f, '2026-12-01')
    const r2 = await rpc(solo, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((r2.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await skipsOf(f)).toEqual([])
  })
})

describe('export reads', () => {
  it('a member reads the schedule, the occurrence dates and the skips of the wallet; an outsider reads nothing', async () => {
    const id = await addFund(A, SCHED)
    await entry(A, id, '2026-12-01')
    await skip(A, id, '2026-12-08')
    const funds = await q<{ id: string }>(B, `select id, schedule_amount_minor, schedule_frequency, schedule_interval, schedule_start_date, schedule_end_date from public.reserved_funds where wallet_id = $1`, [WA])
    expect(funds.map((r) => r.id)).toContain(id)
    expect((await q(B, `select id, fund_id, kind, occurrence_date from public.reserved_fund_entries where wallet_id = $1 and occurrence_date is not null`, [WA])).length).toBeGreaterThan(0)
    expect((await q(B, `select fund_id, occurrence_date from public.reserved_fund_skips where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    expect(await q(X, `select fund_id from public.reserved_fund_skips where wallet_id = $1`, [WA])).toEqual([])
    expect(await q(L, `select fund_id from public.reserved_fund_skips where wallet_id = $1`, [WA])).toEqual([])
    expect(await q(X, `select id from public.reserved_fund_entries where wallet_id = $1 and occurrence_date is not null`, [WA])).toEqual([])
  })
})
