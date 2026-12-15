// Wishlist links and price history (spec section 9.4). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA and WB
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA and WB
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WB: string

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
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const member = (w: string, u: string) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, u])
const newUser = async () => {
  const u = crypto.randomUUID()
  await db.query(`insert into auth.users (id) values ($1)`, [u])
  return u
}

const addItem = (uid: string, walletId: string | null, link: string | null = null) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.wishlist_items (wallet_id, name, target_minor, link) values ($1, 'Bike', 1500000, $2) returning id`, [walletId, link])).then((r) => r.rows[0]!.id)
const setLink = (uid: string, id: string, link: string | null) =>
  as(uid, () => db.query(`update public.wishlist_items set link = $2 where id = $1`, [id, link])).then((r) => r.affectedRows)
const linkOf = (id: string) => db.query<{ link: string | null }>(`select link from public.wishlist_items where id = $1`, [id]).then((r) => r.rows[0]?.link)

const logPrice = (uid: string | null, itemId: string, price = 1450000, seen = '2026-12-01', note: string | null = null) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.wishlist_price_checks (item_id, price_minor, seen_on, note) values ($1, $2, $3, $4) returning id`, [itemId, price, seen, note])).then((r) => r.rows[0]!.id)
type Check = { id: string; item_id: string; created_by: string | null; price_minor: number; seen_on: string; note: string | null }
const check = (id: string) => db.query<Check>(`select id, item_id, created_by, price_minor::int, seen_on::text, note from public.wishlist_price_checks where id = $1`, [id]).then((r) => r.rows[0])
const sees = (uid: string | null, id: string) => q<{ id: string }>(uid, `select id from public.wishlist_price_checks where id = $1`, [id]).then((r) => r.length === 1, () => false)
const del = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.wishlist_price_checks where id = $1`, [id])).then((r) => r.affectedRows, () => 0)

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
  for (const u of [A, B, C, X]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WB = await wallet(A, 'Trips')
  await wallet(X, 'Other')
  for (const u of [B, C]) await member(WA, u)
  await member(WB, B)
})

describe('link', () => {
  it('accepts https and http, is edited by any member and cleared with null', async () => {
    const id = await addItem(B, WA, 'https://shop.example.com/bike?id=1')
    expect(await linkOf(id)).toBe('https://shop.example.com/bike?id=1')
    expect(await setLink(C, id, 'HTTP://Shop.example.com/x')).toBe(1) // another member edits it, like any field
    expect(await setLink(C, id, null)).toBe(1)
    expect(await linkOf(id)).toBeNull()
  })
  it('refuses other schemes, spaces, an empty address and over 2,000 characters', async () => {
    const id = await addItem(B, WA)
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x.example', 'https://a b.example', 'https://', '', ' https://x.example', `https://x.example/${'a'.repeat(1990)}`]) {
      expect(await code(setLink(B, id, bad))).toBe('23514')
      expect(await code(addItem(B, WA, bad))).toBe('23514')
    }
    expect(await setLink(B, id, `https://x.example/${'a'.repeat(1982)}`)).toBe(1) // exactly 2,000
    expect(await linkOf(id)).toHaveLength(2000)
  })
  it('a private item link is its creator alone; another wallet and anon cannot change a link', async () => {
    const priv = await addItem(B, null, 'https://p.example')
    expect(await q(A, `select link from public.wishlist_items where id = $1`, [priv])).toEqual([])
    expect(await setLink(A, priv, 'https://evil.example')).toBe(0)
    const id = await addItem(B, WA, 'https://ok.example')
    expect(await setLink(X, id, 'https://evil.example')).toBe(0)
    expect(await code(setLink(null as unknown as string, id, 'https://evil.example'))).not.toBeNull()
    expect(await linkOf(id)).toBe('https://ok.example')
  })
})

describe('price history: read and log', () => {
  it('any member logs a price on another member item; the creator is the caller and the target is unchanged', async () => {
    const id = await addItem(B, WA)
    const p = await logPrice(C, id, 1399900, '2026-12-01', '  Shop A  ')
    expect(await check(p)).toMatchObject({ item_id: id, created_by: C, price_minor: 1399900, seen_on: '2026-12-01', note: 'Shop A' })
    expect((await db.query<{ t: number }>(`select target_minor::int t from public.wishlist_items where id = $1`, [id])).rows[0]!.t).toBe(1500000)
    for (const u of [A, B, C]) expect(await sees(u, p)).toBe(true)
    expect(await sees(X, p)).toBe(false)
    expect(await sees(null, p)).toBe(false)
  })
  it('created_by cannot be supplied and the id is server-generated', async () => {
    const id = await addItem(B, WA)
    expect(await code(as(C, () => db.query(`insert into public.wishlist_price_checks (item_id, price_minor, seen_on, created_by) values ($1, 1, '2026-12-01', $2)`, [id, B])))).toBe('42501')
    expect(await code(as(C, () => db.query(`insert into public.wishlist_price_checks (id, item_id, price_minor, seen_on) values (gen_random_uuid(), $1, 1, '2026-12-01')`, [id])))).toBe('42501')
  })
  it('validates amount, note and a date not in the future; an empty note is none', async () => {
    const id = await addItem(B, WA)
    expect(await code(logPrice(B, id, 0))).toBe('23514')
    expect(await code(logPrice(B, id, -5))).toBe('23514')
    expect(await code(logPrice(B, id, 100, '2026-12-01', 'x'.repeat(81)))).toBe('23514')
    const future = (await db.query<{ d: string }>(`select (current_date + 2)::text d`)).rows[0]!.d
    expect(await code(logPrice(B, id, 100, future))).toBe('23514')
    const p = await logPrice(B, id, 100, '2026-12-01', '   ')
    expect((await check(p))!.note).toBeNull()
  })
  it('another wallet, anon and a private item of someone else are refused', async () => {
    const id = await addItem(B, WA)
    expect(await code(logPrice(X, id))).toBe('42501')
    expect(await code(logPrice(null, id))).not.toBeNull()
    const priv = await addItem(B, null)
    expect(await code(logPrice(A, priv))).toBe('42501')
    const own = await logPrice(B, priv)
    expect(await sees(B, own)).toBe(true)
    expect(await sees(A, own)).toBe(false)
  })
  it('there is no update', async () => {
    const id = await addItem(B, WA)
    const p = await logPrice(B, id, 500)
    expect(await code(as(B, () => db.query(`update public.wishlist_price_checks set price_minor = 1 where id = $1`, [p])))).toBe('42501')
    expect((await check(p))!.price_minor).toBe(500)
  })
  it('works in an archived wallet, like item edits', async () => {
    const w = await wallet(A, 'Archived')
    await member(w, C)
    const id = await addItem(C, w)
    await rpc(A, 'public.archive_wallet($1)', [w])
    const p = await logPrice(C, id)
    expect(await del(C, p)).toBe(1)
  })
})

describe('price history: delete', () => {
  it('the logger deletes their own; another plain member cannot', async () => {
    const id = await addItem(A, WA) // Alice's item: Bella and Charlie are plain members
    const p = await logPrice(B, id)
    expect(await del(C, p)).toBe(0)
    expect(await del(X, p)).toBe(0)
    expect(await del(null, p)).toBe(0)
    expect(await del(B, p)).toBe(1)
  })
  it('the item creator and the wallet owner delete anyone entry', async () => {
    const id = await addItem(B, WA)
    const p1 = await logPrice(C, id)
    const p2 = await logPrice(C, id)
    expect(await del(B, p1)).toBe(1) // creator of the item
    expect(await del(A, p2)).toBe(1) // owner
  })
  it('a former member can no longer read, log or delete; their entries stay and the owner deletes them', async () => {
    const l = await newUser()
    await member(WA, l)
    const id = await addItem(B, WA)
    const p = await logPrice(l, id)
    await rpc(l, 'public.leave_wallet($1)', [WA])
    expect(await sees(l, p)).toBe(false)
    expect(await del(l, p)).toBe(0)
    expect(await code(logPrice(l, id))).toBe('42501')
    expect((await check(p))!.created_by).toBe(l)
    expect(await del(C, p)).toBe(0)
    expect(await del(A, p)).toBe(1)
  })
})

describe('entries belong to the item', () => {
  it('follow a move to another wallet and to private', async () => {
    const id = await addItem(B, WA)
    const pc = await logPrice(C, id)
    await as(B, () => db.query(`update public.wishlist_items set wallet_id = $2 where id = $1`, [id, WB]))
    expect(await sees(C, pc)).toBe(false) // Charlie is not in WB
    expect(await sees(B, pc)).toBe(true)
    expect(await del(C, pc)).toBe(0)
    await rpc(B, 'public.unassign_wishlist_item($1)', [id])
    expect(await sees(A, pc)).toBe(false)
    expect(await sees(B, pc)).toBe(true) // private: the creator alone, with every entry
    expect(await del(B, pc)).toBe(1)
  })
  it('go with a deleted item and a deleted wallet', async () => {
    const id = await addItem(B, WA)
    const p = await logPrice(B, id)
    await as(B, () => db.query(`delete from public.wishlist_items where id = $1`, [id]))
    expect(await check(p)).toBeUndefined()
    const w = await wallet(X, 'Gone')
    const wi = await addItem(X, w)
    const wp = await logPrice(X, wi)
    await db.query(`delete from public.wallets where id = $1`, [w]) // the wallet's own deletion path cascades the same way
    expect(await check(wp)).toBeUndefined()
  })
})

describe('account deletion', () => {
  it('keeps entries on wallet items anonymized and deletes a private item with its entries', async () => {
    const u = await newUser()
    await member(WA, u)
    const shared = await addItem(B, WA)
    const onShared = await logPrice(u, shared)
    const priv = await addItem(u, null)
    const onPriv = await logPrice(u, priv)
    const res = await rpc(u, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await check(onShared))!.created_by).toBeNull()
    expect(await check(onPriv)).toBeUndefined()
    expect(await sees(C, onShared)).toBe(true)
    expect(await del(C, onShared)).toBe(0) // anonymized: only the item creator or the owner
    expect(await del(B, onShared)).toBe(1)
  })
})
