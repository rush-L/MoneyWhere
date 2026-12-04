// Credit limit and due day (spec 7.1): owner-only writes, type rules, bounds, history lock exemption.
// Real migrations + RLS in in-process Postgres (PGlite) with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // outsider, owns WC
const D = '44444444-4444-4444-8444-444444444444' // member who is removed
const E = '55555555-5555-4555-8555-555555555555' // member who leaves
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
const addAccount = (uid: string, wallet: string, over: Record<string, unknown> = {}) => {
  const v = { id: randomUUID(), wallet_id: wallet, name: 'GCash', type: 'e_wallet', opening_balance_minor: 1000000, holder: 'Russel', ...over }
  const keys = Object.keys(v)
  return as(uid, () =>
    db.query<{ id: string; updated_at: string }>(
      `insert into public.accounts (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`,
      Object.values(v),
    ),
  )
}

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
  await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, B])
  await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [WA, D, E])
})

const card = (over: Record<string, unknown> = {}) => addAccount(A, WA, { name: 'Visa', type: 'credit_card', opening_balance_minor: 0, ...over })
const setHasHistory = (v: boolean) =>
  db.exec(`create or replace function public.account_has_transactions(p_account_id uuid) returns boolean
    language sql stable security definer set search_path = '' as $$ select ${v} $$`)

describe('credit limit and due day', () => {
  it('existing rows default to null', async () => {
    const r = (await addAccount(A, WA)).rows[0] as Record<string, unknown>
    expect(r).toMatchObject({ credit_limit_minor: null, due_day: null })
  })
  it('owner sets both on insert and changes them on update', async () => {
    const c = (await card({ credit_limit_minor: 5000000, due_day: 15 })).rows[0] as Record<string, unknown>
    expect(c).toMatchObject({ credit_limit_minor: 5000000, due_day: 15 })
    const u = await as(A, () =>
      db.query(`update public.accounts set credit_limit_minor = 7500000, due_day = 31 where id = $1 returning *`, [c.id]))
    expect(u.rows[0]).toMatchObject({ credit_limit_minor: 7500000, due_day: 31 })
    const cleared = await as(A, () =>
      db.query(`update public.accounts set credit_limit_minor = null, due_day = null where id = $1 returning *`, [c.id]))
    expect(cleared.rows[0]).toMatchObject({ credit_limit_minor: null, due_day: null })
  })
  it('a loan can have a due day but not a limit', async () => {
    expect((await addAccount(A, WA, { type: 'loan', opening_balance_minor: -100, due_day: 5 })).rows[0]).toMatchObject({ due_day: 5 })
    await expect(addAccount(A, WA, { type: 'loan', credit_limit_minor: 1000 })).rejects.toThrow(/check/)
    const l = (await addAccount(A, WA, { type: 'loan' })).rows[0]!
    await expect(as(A, () => db.query(`update public.accounts set credit_limit_minor = 1000 where id = $1`, [l.id]))).rejects.toThrow(/check/)
  })
  it('asset accounts reject both', async () => {
    for (const type of ['cash', 'e_wallet', 'bank']) {
      await expect(addAccount(A, WA, { type, credit_limit_minor: 1000 })).rejects.toThrow(/check/)
      await expect(addAccount(A, WA, { type, due_day: 10 })).rejects.toThrow(/check/)
    }
    const b = (await addAccount(A, WA, { type: 'bank' })).rows[0]!
    await expect(as(A, () => db.query(`update public.accounts set due_day = 10 where id = $1`, [b.id]))).rejects.toThrow(/check/)
    await expect(as(A, () => db.query(`update public.accounts set credit_limit_minor = 10 where id = $1`, [b.id]))).rejects.toThrow(/check/)
  })
  it('limit must be greater than zero and a safe integer; due day 1 to 31', async () => {
    for (const v of [0, -1, '9007199254740992']) await expect(card({ credit_limit_minor: v })).rejects.toThrow(/check/)
    expect((await card({ credit_limit_minor: '9007199254740991' })).rows).toHaveLength(1)
    expect((await card({ credit_limit_minor: 1 })).rows).toHaveLength(1)
    for (const d of [0, 32, -3]) await expect(card({ due_day: d })).rejects.toThrow(/check/)
    for (const d of [1, 31]) expect((await card({ due_day: d })).rows).toHaveLength(1)
    const c = (await card()).rows[0]!
    await expect(as(A, () => db.query(`update public.accounts set due_day = 0 where id = $1`, [c.id]))).rejects.toThrow(/check/)
    await expect(as(A, () => db.query(`update public.accounts set credit_limit_minor = 0 where id = $1`, [c.id]))).rejects.toThrow(/check/)
  })
  it('a type change to an asset type clears both; card to loan clears only the limit', async () => {
    const c = (await card({ credit_limit_minor: 100000, due_day: 9 })).rows[0]!
    const loan = await as(A, () => db.query(`update public.accounts set type = 'loan' where id = $1 returning *`, [c.id]))
    expect(loan.rows[0]).toMatchObject({ type: 'loan', credit_limit_minor: null, due_day: 9 })
    const bank = await as(A, () => db.query(`update public.accounts set type = 'bank', opening_balance_minor = 0 where id = $1 returning *`, [c.id]))
    expect(bank.rows[0]).toMatchObject({ type: 'bank', credit_limit_minor: null, due_day: null })
    const c2 = (await card({ credit_limit_minor: 100000, due_day: 9 })).rows[0]!
    const cash = await as(A, () => db.query(`update public.accounts set type = 'cash' where id = $1 returning *`, [c2.id]))
    expect(cash.rows[0]).toMatchObject({ type: 'cash', credit_limit_minor: null, due_day: null })
  })
  it('both stay editable after the account has transactions, while type and opening balance are locked', async () => {
    const c = (await card({ credit_limit_minor: 100000, due_day: 9 })).rows[0]!
    await setHasHistory(true)
    try {
      const u = await as(A, () =>
        db.query(`update public.accounts set credit_limit_minor = 250000, due_day = 20 where id = $1 returning *`, [c.id]))
      expect(u.rows[0]).toMatchObject({ credit_limit_minor: 250000, due_day: 20 })
      await expect(as(A, () => db.query(`update public.accounts set type = 'bank' where id = $1`, [c.id]))).rejects.toThrow(/has transactions/)
      const same = await as(A, () => db.query(`update public.accounts set type = type where id = $1 returning *`, [c.id]))
      expect(same.rows[0]).toMatchObject({ credit_limit_minor: 250000, due_day: 20 })
    } finally {
      await setHasHistory(false)
    }
  })
  it('a member, an outsider, a removed member, a member who left and anon cannot set or change them', async () => {
    const c = (await card({ credit_limit_minor: 100000, due_day: 9 })).rows[0]!
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, D]) // removed by the owner
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, E]) // left
    for (const uid of [B, C, D, E]) {
      await expect(addAccount(uid, WA, { type: 'credit_card', opening_balance_minor: 0, credit_limit_minor: 1000, due_day: 3 })).rejects.toThrow(/row-level security/)
      const u = await as(uid, () => db.query(`update public.accounts set credit_limit_minor = 1, due_day = 1 where id = $1`, [c.id]))
      expect(u.affectedRows).toBe(0)
    }
    await expect(as(null, () => db.query(`update public.accounts set due_day = 1 where id = $1`, [c.id]))).rejects.toThrow(/permission denied/)
    const still = await db.query(`select credit_limit_minor, due_day from public.accounts where id = $1`, [c.id])
    expect(still.rows[0]).toMatchObject({ credit_limit_minor: 100000, due_day: 9 })
  })
  it('account_summaries returns both, keeps its grants and still runs as the caller', async () => {
    const w = await createWallet(A, 'Cards')
    const c = (await addAccount(A, w, { type: 'credit_card', opening_balance_minor: -2500, credit_limit_minor: 90000, due_day: 12 })).rows[0]!
    const rows = await as(A, () => db.query(`select * from public.account_summaries($1)`, [w]))
    expect(rows.rows[0]).toMatchObject({ account_id: c.id, current_balance_minor: -2500, credit_limit_minor: 90000, due_day: 12 })
    expect((await as(C, () => db.query(`select * from public.account_summaries($1)`, [w]))).rows).toEqual([])
    await expect(as(null, () => db.query(`select * from public.account_summaries($1)`, [w]))).rejects.toThrow(/permission denied/)
    const p = await db.query<{ definer: boolean }>(`select prosecdef as definer from pg_proc where proname = 'account_summaries'`)
    expect(p.rows[0]!.definer).toBe(false)
  })
})
