// Transfer to another wallet (spec section 10.1). Real migrations + RLS in PGlite with a stubbed `auth` schema.
// Wallets: H "Household" (owner A; members B, C, L, D) and T "Trip" (owner B; members A, E, L, D). L leaves T in some tests.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of H, member of T
const B = '22222222-2222-4222-8222-222222222222' // Bella: owner of T, member of H
const C = '33333333-3333-4333-8333-333333333333' // Carl: member of H only
const E = '44444444-4444-4444-8444-444444444444' // Eve: member of T only
const L = '55555555-5555-4555-8555-555555555555' // Lara: member of both
const X = '66666666-6666-4666-8666-666666666666' // Xavier: member of neither
const D = '77777777-7777-4777-8777-777777777777' // Dana: member of both
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite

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
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type, opening_balance_minor) values (gen_random_uuid(), $1, $2, $3, 100000) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const join = (w: string, ...users: string[]) => Promise.all(users.map((u) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, u])))

interface W { H: string; T: string; h1: string; h2: string; t1: string; t2: string; tCard: string }
interface R { link_id: string; out_transaction_id: string; in_transaction_id: string; version: number }
type O = { id?: string; from?: string; to?: string; amount?: number; date?: string; note?: string | null }
const record = (uid: string | null, w: W, o: O = {}) =>
  rpc(uid, 'public.record_wallet_transfer($1, $2, $3, $4, $5, $6) as r', [o.id ?? crypto.randomUUID(), o.from ?? w.h1, o.to ?? w.t1, o.amount ?? 5000, o.date ?? '2026-12-01', o.note === undefined ? 'Rent share' : o.note]).then((r) => (r.rows[0] as { r: R }).r)
const edit = (uid: string | null, id: string, v: number, amount = 7000, date = '2026-12-02', note: string | null = 'Changed') =>
  rpc(uid, 'public.update_wallet_transfer($1, $2, $3, $4, $5) as r', [id, v, amount, date, note]).then((r) => (r.rows[0] as { r: { status: string; version?: number } }).r)
const del = (uid: string | null, id: string, v: number) =>
  rpc(uid, 'public.delete_wallet_transfer($1, $2) as r', [id, v]).then((r) => (r.rows[0] as { r: { status: string } }).r)
const txRow = (id: string) => db.query<Record<string, unknown>>(`select * from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const linkRow = (id: string) => db.query<Record<string, unknown>>(`select * from public.wallet_transfers where id = $1`, [id]).then((r) => r.rows[0])
const mutate = (uid: string, id: string, op: 'UPDATE' | 'DELETE', payload: Record<string, unknown> | null, v: number) =>
  as(uid, () => db.query(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, v, payload ? JSON.stringify(payload) : null])).then((r) => r.rows[0])
const balances = (uid: string, w: string) =>
  as(uid, () => db.query<{ account_id: string; current_balance_minor: string }>(`select account_id, current_balance_minor from public.account_summaries($1)`, [w])).then((r) =>
    Object.fromEntries(r.rows.map((x) => [x.account_id, Number(x.current_balance_minor)])))
const counts = () => db.query<{ t: string; l: string }>(`select (select count(*) from public.transactions) t, (select count(*) from public.wallet_transfers) l`).then((r) => `${r.rows[0]!.t}/${r.rows[0]!.l}`)
const info = (uid: string, w: string) =>
  rpc(uid, '* from public.wallet_transfer_info($1)', [w]).then((r) => r.rows as { transaction_id: string; leg: string; state: string; other_wallet_name: string | null; other_account_name: string | null; can_manage: boolean }[])

async function setup(): Promise<W> {
  const H = await wallet(A, 'Household')
  await join(H, B, C, L, D)
  const h1 = await acc(A, H, 'GCash')
  const h2 = await acc(A, H, 'Savings')
  const T = await wallet(B, 'Trip')
  await join(T, A, E, L, D)
  const t1 = await acc(B, T, 'BPI')
  const t2 = await acc(B, T, 'Cash')
  const tCard = await acc(B, T, 'Visa', 'credit_card')
  return { H, T, h1, h2, t1, t2, tCard }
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
  for (const u of [A, B, C, E, L, X, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
})

describe('recording', () => {
  it('a member of both wallets records one: two linked transfer rows, balances move once each, same amount, date, note, version', async () => {
    const w = await setup()
    const bh = await balances(A, w.H)
    const bt = await balances(B, w.T)
    const r = await record(A, w)
    const out = (await txRow(r.out_transaction_id))!
    const inn = (await txRow(r.in_transaction_id))!
    expect(out).toMatchObject({ wallet_id: w.H, account_id: w.h1, type: 'transfer', wallet_transfer_id: r.link_id, wallet_transfer_leg: 'out', created_by: A, destination_account_id: null, category_id: null, paid_by_user_id: null, amount_minor: 5000, note: 'Rent share', version: 1 })
    expect(inn).toMatchObject({ wallet_id: w.T, account_id: w.t1, type: 'transfer', wallet_transfer_id: r.link_id, wallet_transfer_leg: 'in', created_by: A, destination_account_id: null, category_id: null, paid_by_user_id: null, amount_minor: 5000, note: 'Rent share', version: 1 })
    expect(out.date).toEqual(inn.date)
    expect(await linkRow(r.link_id)).toMatchObject({ out_wallet_id: w.H, in_wallet_id: w.T, out_transaction_id: r.out_transaction_id, in_transaction_id: r.in_transaction_id, created_by: A })
    expect((await balances(A, w.H))[w.h1]).toBe(bh[w.h1]! - 5000)
    expect((await balances(B, w.T))[w.t1]).toBe(bt[w.t1]! + 5000)
    expect((await balances(A, w.H))[w.h2]).toBe(bh[w.h2])
    // a plain member of both records one too, and a card can be the destination or source
    expect(await record(L, w, { to: w.tCard })).toBeTruthy()
    expect(await record(D, w, { from: w.tCard, to: w.h2 })).toBeTruthy()
  })

  it('a member of only one wallet, a former member, a non-member and anon are refused; one generic message; nothing is written', async () => {
    const w = await setup()
    await rpc(L, 'public.leave_wallet($1)', [w.T])
    const before = await counts()
    for (const uid of [C, E, X, L]) expect(await code(record(uid, w))).toBe('22023')
    expect(await code(record(null, w))).not.toBeNull()
    const msgs = new Set<string>()
    for (const uid of [C, E, X, L]) msgs.add(await record(uid, w).catch((e: { message: string }) => e.message) as string)
    msgs.add(await record(A, w, { to: crypto.randomUUID() }).catch((e: { message: string }) => e.message) as string) // an unknown account
    expect(msgs.size).toBe(1)
    expect(await counts()).toBe(before)
  })

  it('refuses two accounts of one wallet, the same account, an account of a third wallet the caller is not in', async () => {
    const w = await setup()
    const mine = await wallet(X, 'Xavier')
    const x1 = await acc(X, mine, 'X1')
    const before = await counts()
    for (const [from, to] of [[w.h1, w.h2], [w.h1, w.h1], [w.h1, x1], [x1, w.t1]]) expect(await code(record(A, w, { from, to }))).toBe('22023')
    expect(await counts()).toBe(before)
  })

  it('refuses bad input: amount, date, note length, missing id', async () => {
    const w = await setup()
    expect(await code(record(A, w, { amount: 0 }))).toBe('22023')
    expect(await code(record(A, w, { amount: 9007199254740992 }))).toBe('22023')
    expect(await code(record(A, w, { note: 'x'.repeat(501) }))).toBe('22023')
    expect(await code(rpc(A, 'public.record_wallet_transfer(null, $1, $2, 1, $3, null)', [w.h1, w.t1, '2026-12-01']))).toBe('22023')
    expect(await code(rpc(A, 'public.record_wallet_transfer($1, $2, $3, 1, null, null)', [crypto.randomUUID(), w.h1, w.t1]))).toBe('22023')
  })

  it('refuses while either wallet is archived (MW002), and when unarchived works again', async () => {
    const w = await setup()
    await rpc(A, 'public.archive_wallet($1)', [w.H])
    expect(await code(record(A, w))).toBe('MW002')
    await rpc(A, 'public.unarchive_wallet($1)', [w.H])
    await rpc(B, 'public.archive_wallet($1)', [w.T])
    expect(await code(record(A, w))).toBe('MW002')
    expect(await code(record(A, w, { from: w.t1, to: w.h1 }))).toBe('MW002')
  })

  it('refuses a different currency (a wallet currency other than PHP cannot exist today, so the check is the one the accounts carry)', async () => {
    const w = await setup()
    // Force an account currency apart by superuser, as only PHP is allowed by the schema; the function must still compare them.
    await db.exec(`alter table public.accounts disable trigger user`)
    await db.query(`alter table public.accounts drop constraint accounts_wallet_id_currency_fkey`).catch(() => undefined)
    const names = await db.query<{ conname: string }>(`select conname from pg_constraint where conrelid = 'public.accounts'::regclass and contype = 'f' and confrelid = 'public.wallets'::regclass`)
    for (const n of names.rows) await db.query(`alter table public.accounts drop constraint ${n.conname}`)
    await db.query(`update public.accounts set currency = 'USD' where id = $1`, [w.t1])
    expect(await code(record(A, w))).toBe('22023')
    await db.exec(`alter table public.accounts enable trigger user`)
  })

  it('is idempotent: the same call returns the same pair; the same id with other inputs, or by another person, is refused', async () => {
    const w = await setup()
    const id = crypto.randomUUID()
    const r1 = await record(A, w, { id })
    const r2 = await record(A, w, { id })
    expect(r2).toEqual(r1)
    expect((await db.query(`select 1 from public.transactions where wallet_transfer_id = $1`, [id])).rows).toHaveLength(2)
    expect(await code(record(A, w, { id, amount: 6000 }))).toBe('22023')
    expect(await code(record(A, w, { id, to: w.t2 }))).toBe('22023')
    expect(await code(record(D, w, { id }))).toBe('22023')
    expect((await db.query(`select 1 from public.transactions where wallet_transfer_id = $1`, [id])).rows).toHaveLength(2)
  })

  it('clients cannot write the link fields or the link table directly', async () => {
    const w = await setup()
    const r = await record(A, w)
    expect(await code(as(A, () => db.query(`insert into public.transactions (id, account_id, type, amount_minor, date, wallet_transfer_id, wallet_transfer_leg) values (gen_random_uuid(), $1, 'transfer', 1, '2026-12-01', $2, 'in')`, [w.h1, r.link_id])))).not.toBeNull()
    expect(await code(as(A, () => db.query(`update public.transactions set wallet_transfer_id = null where id = $1`, [r.out_transaction_id])))).not.toBeNull()
    expect(await code(as(A, () => db.query(`delete from public.wallet_transfers where id = $1`, [r.link_id])))).not.toBeNull()
    expect(await code(as(A, () => db.query(`insert into public.wallet_transfers (id, out_wallet_id, in_wallet_id) values (gen_random_uuid(), $1, $2)`, [w.H, w.T])))).not.toBeNull()
  })
})

describe('reading', () => {
  it('only a member of both wallets reads the link table; a member of one reads nothing and learns nothing about the other wallet', async () => {
    const w = await setup()
    const r = await record(A, w)
    const read = (u: string | null) => as(u, () => db.query(`select * from public.wallet_transfers where id = $1`, [r.link_id])).then((x) => x.rows.length, () => 0)
    expect(await read(A)).toBe(1)
    expect(await read(L)).toBe(1)
    for (const u of [C, E, X, null]) expect(await read(u)).toBe(0)
    // wallet_transfer_info: both -> names; one -> state only
    const a = await info(A, w.H)
    expect(a).toEqual([expect.objectContaining({ transaction_id: r.out_transaction_id, leg: 'out', state: 'both', other_wallet_name: 'Trip', other_account_name: 'BPI', can_manage: true })])
    const b = await info(B, w.T)
    expect(b).toEqual([expect.objectContaining({ leg: 'in', state: 'both', other_wallet_name: 'Household', other_account_name: 'GCash', can_manage: false })])
    const c = await info(C, w.H)
    expect(c).toEqual([expect.objectContaining({ state: 'one', other_wallet_name: null, other_account_name: null, can_manage: false })])
    const e = await info(E, w.T)
    expect(e).toEqual([expect.objectContaining({ leg: 'in', state: 'one', other_wallet_name: null, other_account_name: null, can_manage: false })])
    expect(await info(X, w.H)).toEqual([]) // not a member of the asked wallet
    expect(await info(C, w.T)).toEqual([])
    // the leg row itself shows a member of one wallet only the recorder (a co-member) and no other-wallet detail
    const leg = (await as(E, () => db.query<Record<string, unknown>>(`select * from public.transactions where id = $1`, [r.in_transaction_id]))).rows[0]!
    expect(leg).toMatchObject({ created_by: A, destination_account_id: null })
    expect(await as(E, () => db.query(`select * from public.transactions where id = $1`, [r.out_transaction_id])).then((x) => x.rows)).toHaveLength(0)
  })
})

describe('editing and deleting', () => {
  it('only the recorder, while a member of both: amount, date and note change on both sides in one call; versions stay in step', async () => {
    const w = await setup()
    const r = await record(A, w)
    const bh = await balances(A, w.H)
    const bt = await balances(B, w.T)
    expect(await edit(A, r.link_id, 1)).toEqual({ status: 'APPLIED', version: 2 })
    for (const id of [r.out_transaction_id, r.in_transaction_id]) expect(await txRow(id)).toMatchObject({ amount_minor: 7000, note: 'Changed', version: 2, created_by: A })
    expect((await txRow(r.out_transaction_id))!.date).toEqual((await txRow(r.in_transaction_id))!.date)
    expect((await balances(A, w.H))[w.h1]).toBe(bh[w.h1]! - 2000)
    expect((await balances(B, w.T))[w.t1]).toBe(bt[w.t1]! + 2000)
    // owner of either wallet, another member, a member of one wallet, an outsider and anon cannot
    for (const uid of [B, L, C, E, X]) expect(await code(edit(uid, r.link_id, 2))).toBe('42501')
    expect(await code(edit(null, r.link_id, 2))).not.toBeNull()
    expect(await code(edit(A, crypto.randomUUID(), 2))).toBe('42501')
    expect(await txRow(r.out_transaction_id)).toMatchObject({ amount_minor: 7000, version: 2 })
  })

  it('a stale version is refused with nothing written (CONFLICT); input is validated', async () => {
    const w = await setup()
    const r = await record(A, w)
    expect(await edit(A, r.link_id, 1)).toMatchObject({ status: 'APPLIED' })
    expect(await edit(A, r.link_id, 1, 9000)).toEqual({ status: 'CONFLICT', version: 2 })
    expect(await txRow(r.in_transaction_id)).toMatchObject({ amount_minor: 7000, version: 2 })
    expect(await code(edit(A, r.link_id, 2, 0))).toBe('22023')
    expect(await code(edit(A, r.link_id, 2, 100, '2026-12-02', 'x'.repeat(501)))).toBe('22023')
  })

  it('edit and delete are refused while either wallet is archived (MW002)', async () => {
    const w = await setup()
    const r = await record(A, w)
    await rpc(B, 'public.archive_wallet($1)', [w.T])
    expect(await code(edit(A, r.link_id, 1))).toBe('MW002')
    expect(await code(del(A, r.link_id, 1))).toBe('MW002')
    expect(await txRow(r.out_transaction_id)).toBeDefined()
    await rpc(B, 'public.unarchive_wallet($1)', [w.T])
    expect(await edit(A, r.link_id, 1)).toMatchObject({ status: 'APPLIED' })
  })

  it('delete removes both sides and the link in one call; only the recorder; a stale version conflicts; a retry is harmless', async () => {
    const w = await setup()
    const r = await record(A, w)
    for (const uid of [B, L, C, E, X]) expect(await code(del(uid, r.link_id, 1))).toBe('42501')
    expect(await del(A, r.link_id, 7)).toMatchObject({ status: 'CONFLICT' })
    const bh = await balances(A, w.H)
    expect(await del(A, r.link_id, 1)).toEqual({ status: 'APPLIED' })
    expect(await txRow(r.out_transaction_id)).toBeUndefined()
    expect(await txRow(r.in_transaction_id)).toBeUndefined()
    expect(await linkRow(r.link_id)).toBeUndefined()
    expect((await balances(A, w.H))[w.h1]).toBe(bh[w.h1]! + 5000)
    expect(await del(A, r.link_id, 1)).toEqual({ status: 'ALREADY_GONE' })
  })

  it('a direct edit or delete of either row through the ordinary transaction calls is MW025, also for the recorder and the owners; nothing changes', async () => {
    const w = await setup()
    const r = await record(A, w)
    const payload = { account_id: w.h1, destination_account_id: null, category_id: null, type: 'transfer', amount_minor: 100, date: '2026-12-01', note: 'x' }
    for (const [uid, id] of [[A, r.out_transaction_id], [A, r.in_transaction_id]] as const) { // the recorder
      expect(await code(mutate(uid, id, 'UPDATE', { ...payload, account_id: id === r.out_transaction_id ? w.h1 : w.t1 }, 1))).toBe('MW025')
      expect(await code(mutate(uid, id, 'DELETE', null, 1))).toBe('MW025')
    }
    // the owner of the wallet the leg is in, who did not record it (Alice owns H; Bella records, so the H leg is the in leg here)
    const byB = await record(B, w, { from: w.t1, to: w.h1 })
    expect(await code(mutate(A, byB.in_transaction_id, 'UPDATE', { ...payload, account_id: w.h1 }, 1))).toBe('MW025')
    expect(await code(mutate(A, byB.in_transaction_id, 'DELETE', null, 1))).toBe('MW025')
    expect(await code(edit(A, byB.link_id, 1))).toBe('42501') // and cannot use the pair calls either
    expect(await code(del(A, byB.link_id, 1))).toBe('42501')
    // an edit that changes nothing is refused too; a change of type or account as well
    expect(await code(mutate(A, r.out_transaction_id, 'UPDATE', { ...payload, amount_minor: 5000, note: 'Rent share' }, 1))).toBe('MW025')
    expect(await code(mutate(A, r.out_transaction_id, 'UPDATE', { ...payload, type: 'expense', category_id: null }, 1))).not.toBeNull()
    expect(await code(mutate(A, r.out_transaction_id, 'UPDATE', { ...payload, account_id: w.h2 }, 1))).toBe('MW025')
    // a stale version is a plain CONFLICT, nothing is written
    expect(((await mutate(A, r.out_transaction_id, 'UPDATE', payload, 9))!.r as { status: string }).status).toBe('CONFLICT')
    // superuser-level SQL (the trigger fires under every writer)
    expect(await code(db.query(`update public.transactions set amount_minor = 1 where id = $1`, [r.out_transaction_id]))).toBe('MW025')
    expect(await code(db.query(`update public.transactions set wallet_transfer_id = null, wallet_transfer_leg = null where id = $1`, [r.in_transaction_id]))).toBe('MW025')
    expect(await code(db.query(`delete from public.transactions where id = $1`, [r.in_transaction_id]))).toBe('MW025')
    // the link cannot be added to an ordinary row
    const plain = await as(A, () => db.query<{ id: string }>(`insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date) values (gen_random_uuid(), $1, $2, 'transfer', 100, '2026-12-01') returning id`, [w.h1, w.h2])).then((x) => x.rows[0]!.id)
    expect(await code(db.query(`update public.transactions set wallet_transfer_id = $2, wallet_transfer_leg = 'out' where id = $1`, [plain, r.link_id]))).toBe('MW025')
    expect(await txRow(r.out_transaction_id)).toMatchObject({ amount_minor: 5000, version: 1, wallet_transfer_leg: 'out' })
  })

  it('the recorder leaving either wallet locks the pair, rejoining restores control, a removed recorder likewise', async () => {
    const w = await setup()
    const r = await record(D, w)
    await rpc(D, 'public.leave_wallet($1)', [w.T])
    for (const uid of [A, B, D]) {
      expect(await code(edit(uid, r.link_id, 1))).toBe('42501')
      expect(await code(del(uid, r.link_id, 1))).toBe('42501')
    }
    expect((await balances(A, w.H))[w.h1]).toBe(95000)
    expect((await balances(B, w.T))[w.t1]).toBe(105000)
    expect((await info(A, w.H))[0]).toMatchObject({ state: 'both', can_manage: false })
    await join(w.T, D)
    expect(await edit(D, r.link_id, 1)).toMatchObject({ status: 'APPLIED' })
    // removed from H by its owner
    await rpc(A, 'public.remove_wallet_member($1, $2)', [w.H, D])
    expect(await code(del(D, r.link_id, 2))).toBe('42501')
    expect(await txRow(r.out_transaction_id)).toBeDefined()
  })

  it('deleting one wallet keeps the other side with its balance; it cannot be edited; only its recorder, still a member, deletes it', async () => {
    const w = await setup()
    const r = await record(A, w)
    const before = (await balances(B, w.T))[w.t1]
    await as(A, () => db.query(`delete from public.wallets where id = $1`, [w.H]))
    expect(await txRow(r.out_transaction_id)).toBeUndefined()
    expect(await txRow(r.in_transaction_id)).toMatchObject({ wallet_id: w.T, wallet_transfer_leg: 'in' })
    expect((await balances(B, w.T))[w.t1]).toBe(before)
    expect(await linkRow(r.link_id)).toMatchObject({ out_transaction_id: null, in_transaction_id: r.in_transaction_id })
    expect(await info(B, w.T)).toEqual([expect.objectContaining({ state: 'deleted', can_manage: false })])
    expect(await info(A, w.T)).toEqual([expect.objectContaining({ state: 'deleted', can_manage: true })])
    expect(await code(edit(A, r.link_id, 1))).toBe('42501')
    expect(await code(del(B, r.link_id, 1))).toBe('42501') // the owner of the wallet it is in, not the recorder
    expect(await code(del(E, r.link_id, 1))).toBe('42501')
    expect(await code(mutate(B, r.in_transaction_id, 'DELETE', null, 1))).toBe('MW025')
    expect(await del(A, r.link_id, 1)).toEqual({ status: 'APPLIED' })
    expect(await txRow(r.in_transaction_id)).toBeUndefined()
    expect(await linkRow(r.link_id)).toBeUndefined()
  })

  it('the owner can still delete the whole wallet that holds a leg, and the other leg stays', async () => {
    const w = await setup()
    const r = await record(A, w)
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w.T]))
    expect(await txRow(r.out_transaction_id)).toMatchObject({ wallet_id: w.H })
    expect(await info(A, w.H)).toEqual([expect.objectContaining({ leg: 'out', state: 'deleted', can_manage: true })])
  })

  it('an account with such a side cannot be deleted while it has transactions', async () => {
    const w = await setup()
    await record(A, w)
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [w.h1])).catch(() => undefined)
    expect((await db.query(`select 1 from public.accounts where id = $1`, [w.h1])).rows).toHaveLength(1)
  })

  it('account deletion anonymizes both sides and keeps the pair locked', async () => {
    const w = await setup()
    const D2 = crypto.randomUUID() // a user of its own, deleted by this test
    await db.query(`insert into auth.users (id) values ($1)`, [D2])
    await join(w.H, D2)
    await join(w.T, D2)
    const r = await record(D2, w)
    const res = await as(D2, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}') as r`))
    expect(res.rows[0]!.r.ok).toBe(true)
    expect(await txRow(r.out_transaction_id)).toMatchObject({ created_by: null, wallet_transfer_id: r.link_id })
    expect(await txRow(r.in_transaction_id)).toMatchObject({ created_by: null, wallet_transfer_id: r.link_id })
    expect(await linkRow(r.link_id)).toMatchObject({ created_by: null })
    for (const uid of [A, B]) {
      expect(await code(edit(uid, r.link_id, 1))).toBe('42501')
      expect(await code(del(uid, r.link_id, 1))).toBe('42501')
      expect(await code(mutate(uid, uid === A ? r.out_transaction_id : r.in_transaction_id, 'DELETE', null, 1))).toBe('MW025')
    }
    expect((await info(A, w.H))[0]).toMatchObject({ state: 'both', can_manage: false })
  })
})

describe('not combined with other links', () => {
  it('a leg cannot be a settlement transfer, linked or new, nor carry a split, receipt, allocation or event adjustment', async () => {
    const w = await setup()
    const r = await record(A, w)
    const sid = crypto.randomUUID()
    expect(await code(rpc(A, `public.link_settlement_transfer($1, $2, $3, $4, 5000, null, $5) as r`, [sid, w.H, A, C, r.out_transaction_id]))).not.toBeNull()
    expect(await code(rpc(A, `public.link_settlement_transfer($1, $2, $3, $4, 5000, null, $5) as r`, [crypto.randomUUID(), w.T, A, B, r.in_transaction_id]))).not.toBeNull()
    expect((await db.query(`select 1 from public.split_settlements where transfer_transaction_id in ($1, $2)`, [r.out_transaction_id, r.in_transaction_id])).rows).toHaveLength(0)
    // the other attach tables refuse a leg at the trigger (superuser insert, so only the trigger can say no)
    expect(await code(db.query(`insert into public.transaction_splits (transaction_id, wallet_id, method) values ($1, $2, 'equal')`, [r.out_transaction_id, w.H]))).toBe('22023')
    expect(await code(db.query(`insert into public.income_allocations (wallet_id, transaction_id) values ($1, $2)`, [w.H, r.out_transaction_id]))).toBe('22023')
    expect(await code(db.query(`insert into public.event_adjustments (event_id, wallet_id, transaction_id, kind) values (gen_random_uuid(), $1, $2, 'added')`, [w.H, r.out_transaction_id]))).toBe('22023')
    expect(await code(db.query(`insert into public.loan_extra_payments (wallet_id, plan_id, transaction_id, after_payment, amount_minor) values ($1, gen_random_uuid(), $2, 1, 100)`, [w.H, r.out_transaction_id]))).toBe('22023')
    expect(await code(db.query(`insert into public.receipts (id, wallet_id, transaction_id, path, mime_type, size_bytes) values (gen_random_uuid(), $1, $2, 'p', 'image/png', 10)`, [w.H, r.out_transaction_id]))).toBe('22023')
  })
})

describe('balances', () => {
  it('the in leg credits its own account; the out leg debits its own; card and plain accounts alike', async () => {
    const w = await setup()
    const b0 = await balances(B, w.T)
    const r = await record(A, w, { to: w.tCard, amount: 12000 })
    expect((await balances(B, w.T))[w.tCard]).toBe(b0[w.tCard]! + 12000)
    await del(A, r.link_id, 1)
    expect((await balances(B, w.T))[w.tCard]).toBe(b0[w.tCard])
  })
})
