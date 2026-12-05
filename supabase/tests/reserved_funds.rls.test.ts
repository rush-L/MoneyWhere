// Reserved funds (spec section 12.3). Real migrations + RLS in PGlite with a stubbed `auth` schema.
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
let bank: string
let card: string
let cashX: string
let food: string
let salary: string
let eventNo = 0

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
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')

type FundOpts = { wallet?: string; account?: string; name?: string; target?: number | null; item?: string | null; event?: string | null }
/** Direct client INSERT of a fund; the id is server-generated and read back. */
const addFund = (uid: string | null, o: FundOpts = {}) => {
  const cols: Record<string, unknown> = {
    wallet_id: o.wallet ?? WA,
    account_id: o.account ?? cash,
    name: o.name ?? 'Christmas',
    target_amount_minor: o.target === undefined ? null : o.target,
    wishlist_item_id: o.item === undefined ? null : o.item,
    event_id: o.event === undefined ? null : o.event,
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query<{ id: string }>(`insert into public.reserved_funds (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`, keys.map((k) => cols[k]))).then((r) => r.rows[0]!.id)
}
type FundRow = { id: string; wallet_id: string; account_id: string; created_by: string | null; name: string; wishlist_item_id: string | null; event_id: string | null }
const fund = (id: string) => db.query<FundRow>(`select * from public.reserved_funds where id = $1`, [id]).then((r) => r.rows[0])
const visible = (uid: string | null, id: string) => q<{ id: string }>(uid, `select id from public.reserved_funds where id = $1`, [id]).then((r) => r.length === 1, () => false)
const updateFund = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.reserved_funds set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
const deleteFund = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.reserved_funds where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))

const entry = (uid: string | null, fundId: string, kind = 'reserve', amount = 50000) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor, entry_date) values ($1, $2, $3, '2026-11-01') returning id`, [fundId, kind, amount])).then((r) => r.rows[0]!.id)
const entries = (uid: string | null, fundId: string) => q<{ id: string; wallet_id: string; created_by: string | null }>(uid, `select id, wallet_id, created_by from public.reserved_fund_entries where fund_id = $1`, [fundId]).then((r) => r, () => [])

/** Direct client INSERT of an expense (or other type) that carries the fund link. */
const spend = (uid: string | null, fundId: string | null, o: { type?: string; account?: string; dest?: string | null; category?: string | null; id?: string; amount?: number } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'expense'
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? cash,
    destination_account_id: type === 'transfer' ? (o.dest === undefined ? bank : o.dest) : null,
    category_id: o.category === undefined ? (type === 'expense' ? food : type === 'income' ? salary : null) : o.category,
    type,
    amount_minor: o.amount ?? 10000,
    date: '2026-11-02',
    reserved_fund_id: fundId,
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type TxRow = { id: string; reserved_fund_id: string | null; version: string; account_id: string; type: string }
const tx = (id: string) => db.query<TxRow>(`select id, reserved_fund_id, version, account_id, type from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const edit = async (uid: string | null, id: string, p: Record<string, unknown>) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)])).then((r) => r.rows[0]!.r)
}
const payload = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 20000, date: '2026-11-02', note: null, ...o })
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])
const item = (uid: string, w: string | null, name = 'Laptop') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.wishlist_items (wallet_id, name, target_minor, decision) values ($1, $2, 5000000, 'planned') returning id`, [w, name])).then((r) => r.rows[0]!.id)
/** Events of one wallet cannot share a day, so each call gets its own ten days. */
const event = (uid: string, w: string, name = 'Trip') => {
  const n = ++eventNo
  const start = new Date(Date.UTC(2027, 0, 1 + n * 10)).toISOString().slice(0, 10)
  const end = new Date(Date.UTC(2027, 0, 3 + n * 10)).toISOString().slice(0, 10)
  return rpc(uid, 'public.create_event($1, $2, $3, $4, $5)', [w, name, start, end, 100000]).then((r) => (r.rows[0] as { create_event: string }).create_event)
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
  for (const u of [A, B, C, X, L, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  bank = await acc(A, WA, 'Bank', 'bank')
  card = await acc(A, WA, 'Card', 'credit_card')
  cashX = await acc(X, WX, 'X cash')
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
})

describe('funds: read and write', () => {
  it('owner and every member create, edit, reserve and release; the creator is recorded', async () => {
    const id = await addFund(B, { target: 1000000 })
    expect((await fund(id))!.created_by).toBe(B)
    for (const u of [A, B, C]) expect(await visible(u, id)).toBe(true)
    expect(await updateFund(A, id, `name = 'Owner edit'`)).toBe(1)
    expect(await updateFund(C, id, `name = 'Member edit', target_amount_minor = 2000000, note = 'x'`)).toBe(1)
    expect((await fund(id))!.name).toBe('Member edit')
    expect(await entry(A, id, 'reserve')).toBeTruthy()
    expect(await entry(C, id, 'reserve', 100)).toBeTruthy()
    expect(await entry(B, id, 'release', 100)).toBeTruthy()
    const rows = await entries(A, id)
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.wallet_id === WA)).toBe(true)
    expect(new Set(rows.map((r) => r.created_by))).toEqual(new Set([A, B, C]))
  })
  it('trims the name and enforces its length, the target and the note', async () => {
    const id = await addFund(A, { name: '  Laptop  ' })
    expect((await fund(id))!.name).toBe('Laptop')
    expect(await code(addFund(A, { name: '   ' }))).toBe('23514')
    expect(await code(addFund(A, { name: 'x'.repeat(61) }))).toBe('23514')
    expect(await code(addFund(A, { target: 0 }))).toBe('23514')
    expect(await code(addFund(A, { target: 9007199254740992 }))).toBe('23514')
    expect(await code(as(A, () => db.query(`insert into public.reserved_funds (wallet_id, account_id, name, note) values ($1, $2, 'n', $3)`, [WA, cash, 'x'.repeat(501)])))).toBe('23514')
  })
  it('the creator comes from the session, never from the client', async () => {
    expect(await code(as(B, () => db.query(`insert into public.reserved_funds (wallet_id, account_id, name, created_by) values ($1, $2, 'x', $3)`, [WA, cash, A])))).toBe('42501')
  })
  it('is denied to non-members, other wallets and anon', async () => {
    const id = await addFund(A, { name: 'Sofa' })
    await entry(A, id)
    expect(await visible(X, id)).toBe(false)
    expect(await visible(null, id)).toBe(false)
    expect(await entries(X, id)).toEqual([])
    expect(await code(addFund(X, { wallet: WA }))).toBe('42501') // not a member of WA
    expect(await code(addFund(null))).not.toBeNull()
    expect(await code(entry(X, id))).toBe('42501')
    expect(await code(entry(null, id))).not.toBeNull()
    expect(await updateFund(X, id, `name = 'Hacked'`)).toBe(0)
    expect(await deleteFund(X, id)).toBe(0)
    expect((await fund(id))!.name).toBe('Sofa')
  })
  it('cross-wallet ids are refused: another wallet\'s account, item, event and fund', async () => {
    expect(await code(addFund(A, { account: cashX }))).toBe('23503') // composite FK pins the account to the wallet
    expect(await code(addFund(X, { wallet: WX, account: cash }))).toBe('23503')
    const itemX = await item(X, WX)
    const eventX = await event(X, WX)
    expect(await code(addFund(A, { item: itemX }))).toBe('42501')
    expect(await code(addFund(A, { event: eventX }))).toBe('42501')
    const own = await addFund(A, { name: 'Own' })
    const fundX = await addFund(X, { wallet: WX, account: cashX })
    expect(await code(updateFund(A, own, 'account_id = $2', [cashX]))).toBe('23503')
    expect(await code(entry(A, fundX))).toBe('42501') // cannot reserve into another wallet's fund
    expect(await code(spend(A, fundX))).toBe('42501')
    expect(await code(updateFund(A, own, 'wallet_id = $2', [WX]))).toBe('42501') // the wallet is not updatable
  })
  it('a former member sees nothing and writes nothing, and the fund stays', async () => {
    const id = await addFund(L, { name: 'Leaver fund' })
    await entry(L, id)
    await rpc(L, 'public.leave_wallet($1)', [WA])
    expect(await visible(L, id)).toBe(false)
    expect(await entries(L, id)).toEqual([])
    expect(await code(entry(L, id))).toBe('42501')
    expect(await code(addFund(L))).toBe('42501')
    expect(await updateFund(L, id, `name = 'x'`)).toBe(0)
    expect(await deleteFund(L, id)).toBe(0)
    expect(await visible(A, id)).toBe(true)
    expect((await fund(id))!.created_by).toBe(L) // shown as Former member by the app: no longer in the member list
    expect(await deleteFund(A, id)).toBe(1) // the owner deletes it
  })
})

describe('entries', () => {
  it('cannot be updated or deleted by anyone, and are bounded', async () => {
    const id = await addFund(A)
    const e = await entry(A, id)
    for (const u of [A, B]) {
      expect(await code(as(u, () => db.query(`update public.reserved_fund_entries set amount_minor = 1 where id = $1`, [e])))).toBe('42501')
      expect(await code(as(u, () => db.query(`delete from public.reserved_fund_entries where id = $1`, [e])))).toBe('42501')
    }
    expect(await code(entry(A, id, 'reserve', 0))).toBe('23514')
    expect(await code(entry(A, id, 'reserve', -5))).toBe('23514')
    expect(await code(entry(A, id, 'reserve', 9007199254740992))).toBe('23514')
    expect(await code(entry(A, id, 'move'))).toBe('23514')
  })
  it('the wallet and the creator come from the fund and the session, not the client', async () => {
    const id = await addFund(A)
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_entries (fund_id, wallet_id, kind, amount_minor) values ($1, $2, 'reserve', 5)`, [id, WX])))).toBe('42501')
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor, created_by) values ($1, 'reserve', 5, $2)`, [id, A])))).toBe('42501')
    expect(await code(as(B, () => db.query(`insert into public.reserved_fund_entries (fund_id, kind, amount_minor) values (gen_random_uuid(), 'reserve', 5)`)))).not.toBeNull()
  })
  it('reserving and releasing are not transactions: balances do not move', async () => {
    const id = await addFund(A, { account: bank })
    const bal = () => q<{ balance: string }>(A, `select current_balance_minor as balance from public.account_summaries($1) where account_id = $2`, [WA, bank])
    const before = await bal()
    const txCount = () => db.query<{ n: string }>(`select count(*) as n from public.transactions`).then((r) => r.rows[0]!.n)
    const n0 = await txCount()
    await entry(A, id, 'reserve', 777)
    await entry(A, id, 'release', 77)
    expect(await bal()).toEqual(before)
    expect(await txCount()).toBe(n0)
  })
})

describe('fund fields: account, links', () => {
  it('refuses a credit account, also when its type later becomes a credit type', async () => {
    expect(await code(addFund(A, { account: card }))).toBe('MW008')
    const id = await addFund(A, { account: bank })
    expect(await code(updateFund(A, id, 'account_id = $2', [card]))).toBe('MW008')
    const spare = await acc(A, WA, 'Spare', 'cash')
    await addFund(A, { account: spare })
    expect(await code(as(A, () => db.query(`update public.accounts set type = 'credit_card' where id = $1`, [spare])))).toBe('MW008')
    expect(await code(as(A, () => db.query(`update public.accounts set type = 'bank' where id = $1`, [spare])))).toBeNull() // another asset type is fine
  })
  it('moves a fund to another asset account while it has no linked expenses; refuses it with them', async () => {
    const id = await addFund(A, { account: cash })
    expect(await updateFund(B, id, 'account_id = $2', [bank])).toBe(1)
    await updateFund(B, id, 'account_id = $2', [cash])
    await spend(B, id)
    expect(await code(updateFund(A, id, 'account_id = $2', [bank]))).toBe('MW008')
    expect((await fund(id))!.account_id).toBe(cash)
  })
  it('a wishlist item or an event links to at most one fund, and only one of the two', async () => {
    const it1 = await item(A, WA, 'Phone')
    const ev1 = await event(A, WA, 'Christmas trip')
    const f1 = await addFund(A, { item: it1 })
    expect((await fund(f1))!.wishlist_item_id).toBe(it1)
    expect(await code(addFund(B, { item: it1 }))).toBe('23505')
    const f2 = await addFund(A, { event: ev1 })
    expect(await code(addFund(B, { event: ev1 }))).toBe('23505')
    expect(await code(addFund(A, { item: await item(A, WA, 'Bag'), event: await event(A, WA, 'Other trip') }))).toBe('23514') // not both
    expect(await code(updateFund(A, f2, 'wishlist_item_id = $2', [await item(A, WA, 'Tablet')]))).toBe('23514') // already has an event
    expect(await code(addFund(A, { item: await item(A, null, 'Private thing') }))).toBe('42501') // a private item is nobody's wallet item
  })
  it('deleting the item or the event clears the link and keeps the fund', async () => {
    const it1 = await item(A, WA, 'Camera')
    const f = await addFund(A, { item: it1 })
    await as(A, () => db.query(`delete from public.wishlist_items where id = $1`, [it1]))
    expect((await fund(f))!.wishlist_item_id).toBeNull()
    const ev = await event(A, WA, 'Short trip')
    const g = await addFund(A, { event: ev })
    await rpc(A, 'public.delete_event($1)', [ev])
    expect((await fund(g))!.event_id).toBeNull()
    expect(await fund(g)).toBeTruthy()
  })
  it('unassigning the item clears its fund link', async () => {
    const it1 = await item(A, WA, 'Bike')
    const f = await addFund(A, { item: it1 })
    await rpc(A, 'public.unassign_wishlist_item($1)', [it1])
    expect((await fund(f))!.wishlist_item_id).toBeNull()
  })
})

describe('delete', () => {
  it('a member deletes their own fund only; the owner deletes any, anonymized ones included', async () => {
    const mine = await addFund(B)
    const theirs = await addFund(C)
    const anon = await addFund(C, { name: 'anon' })
    expect(await deleteFund(B, theirs)).toBe(0)
    expect(await deleteFund(B, mine)).toBe(1)
    expect(await deleteFund(X, theirs)).toBe(0)
    expect(await deleteFund(null, theirs)).toBe(0)
    await db.query(`update public.reserved_funds set created_by = null where id = $1`, [anon])
    expect(await deleteFund(C, anon)).toBe(0)
    expect(await deleteFund(A, anon)).toBe(1)
    expect(await deleteFund(A, theirs)).toBe(1)
  })
  it('removes its entries and changes no transaction: linked expenses keep the link', async () => {
    const f = await addFund(A)
    await entry(A, f)
    const t = await spend(A, f)
    expect(await deleteFund(A, f)).toBe(1)
    expect(await entries(A, f)).toEqual([])
    expect((await tx(t))!.reserved_fund_id).toBe(f) // "From a deleted fund"
  })
  it('an account holding a fund cannot be deleted; after the fund goes it can', async () => {
    const spare = await acc(A, WA, 'Temp')
    const f = await addFund(A, { account: spare })
    expect(await code(as(A, () => db.query(`delete from public.accounts where id = $1`, [spare])))).toBe('23503')
    await deleteFund(A, f)
    expect(await code(as(A, () => db.query(`delete from public.accounts where id = $1`, [spare])))).toBeNull()
  })
  it('deleting the wallet deletes its funds and entries', async () => {
    const w = await wallet(B, 'Temp wallet')
    const a = await acc(B, w, 'Cash')
    const f = await addFund(B, { wallet: w, account: a })
    await entry(B, f)
    const it1 = await item(B, w, 'Thing')
    const g = await addFund(B, { wallet: w, account: a, item: it1 })
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect((await db.query(`select 1 from public.reserved_funds where id in ($1, $2)`, [f, g])).rows).toHaveLength(0)
    expect((await db.query(`select 1 from public.reserved_fund_entries where fund_id = $1`, [f])).rows).toHaveLength(0)
  })
})

describe('linked expenses', () => {
  it('owner and member insert an expense from the fund\'s account; it is a normal expense', async () => {
    const f = await addFund(A, { account: cash })
    const t1 = await spend(A, f)
    const t2 = await spend(B, f, { amount: 5 })
    expect((await tx(t1))!.reserved_fund_id).toBe(f)
    expect((await tx(t2))!.type).toBe('expense')
    expect(await code(spend(null, f))).not.toBeNull()
    expect(await code(spend(X, f))).toBe('42501')
  })
  it('refuses income, a transfer, another account and another wallet\'s fund', async () => {
    const f = await addFund(A, { account: cash })
    expect(await code(spend(A, f, { type: 'income', category: salary }))).toBe('MW008')
    expect(await code(spend(A, f, { type: 'transfer', category: null }))).toBe('MW008')
    expect(await code(spend(A, f, { account: bank }))).toBe('MW008')
    const fundX = await addFund(X, { wallet: WX, account: cashX })
    expect(await code(spend(A, fundX))).toBe('42501')
  })
  it('a former member cannot link an expense to a fund of the wallet', async () => {
    const f = await addFund(A)
    expect(await code(spend(L, f))).not.toBeNull() // L left WA earlier
  })
  it('an insert after the fund was deleted is recorded without the link', async () => {
    const f = await addFund(A)
    await deleteFund(A, f)
    const id = await spend(A, f)
    expect((await tx(id))!.reserved_fund_id).toBeNull()
  })
  it('can carry the wishlist link too (a purchase from a fund)', async () => {
    const it1 = await item(A, WA, 'Laptop purchase')
    const f = await addFund(A, { item: it1 })
    const id = crypto.randomUUID()
    await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, wishlist_item_id, reserved_fund_id) values ($1, $2, $3, 'expense', 5000, '2026-11-03', $4, $5)`, [id, cash, food, it1, f]))
    const r = await db.query<{ w: string | null; f: string | null }>(`select wishlist_item_id as w, reserved_fund_id as f from public.transactions where id = $1`, [id])
    expect(r.rows[0]).toEqual({ w: it1, f })
  })
  it('amount edits are allowed; type, account and the link are not', async () => {
    const f = await addFund(A, { account: cash })
    const id = await spend(B, f)
    expect((await edit(B, id, payload({ amount_minor: 99 }))).status).toBe('APPLIED')
    expect(await code(edit(B, id, payload({ type: 'income', category_id: salary })))).toBe('MW009')
    expect(await code(edit(B, id, payload({ account_id: bank })))).toBe('MW009')
    expect(await code(edit(A, id, payload({ account_id: bank })))).toBe('MW009') // the owner too
    expect(await code(as(A, () => db.query(`update public.transactions set reserved_fund_id = null where id = $1`, [id])))).toBe('42501') // no UPDATE grant
    expect(await code(db.query(`update public.transactions set reserved_fund_id = gen_random_uuid() where id = $1`, [id]))).toBe('42501') // even a privileged change is refused by the trigger
    const row = (await tx(id))!
    expect(row.reserved_fund_id).toBe(f)
    expect(row.account_id).toBe(cash)
    expect(row.type).toBe('expense')
  })
  it('the lock outlives the fund; an unlinked expense changes freely', async () => {
    const f = await addFund(A, { account: cash })
    const id = await spend(A, f)
    await deleteFund(A, f)
    expect(await code(edit(A, id, payload({ account_id: bank })))).toBe('MW009')
    const plain = await spend(A, null)
    expect((await edit(A, plain, payload({ account_id: bank }))).status).toBe('APPLIED')
  })
  it('deleting a linked expense is allowed', async () => {
    const f = await addFund(A)
    const id = await spend(B, f)
    const v = Number((await tx(id))!.version)
    const r = await as(B, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false) as r`, [crypto.randomUUID(), id, v]))
    expect(r.rows[0]!.r.status).toBe('APPLIED')
  })
})

describe('archived wallet', () => {
  it('allows fund writes but refuses a linked expense', async () => {
    const f = await addFund(A)
    await archive(A, WA)
    try {
      const g = await addFund(B, { name: 'Archived fund' })
      expect(await updateFund(C, g, `name = 'Renamed'`)).toBe(1)
      expect(await entry(B, g)).toBeTruthy()
      expect(await entry(C, g, 'release', 5)).toBeTruthy()
      expect(await code(spend(A, f))).toBe('MW002')
      expect(await deleteFund(B, g)).toBe(1)
    } finally {
      await unarchive(A, WA)
    }
    expect(await spend(A, f)).toBeTruthy()
  })
})

describe('account deletion', () => {
  it('anonymizes funds and entries in a surviving wallet, and keeps them', async () => {
    const f = await addFund(D, { name: 'Dee fund' })
    const e = await entry(D, f)
    const t = await spend(D, f)
    const res = await rpc(D, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await fund(f))!.created_by).toBeNull()
    const en = await db.query<{ created_by: string | null }>(`select created_by from public.reserved_fund_entries where id = $1`, [e])
    expect(en.rows[0]!.created_by).toBeNull()
    expect((await tx(t))!.reserved_fund_id).toBe(f)
    expect(await deleteFund(B, f)).toBe(0) // a member cannot delete an anonymized fund
    expect(await deleteFund(A, f)).toBe(1) // the owner can
  })
  it('funds of a wallet deleted with a sole owner go with it', async () => {
    const solo = '77777777-7777-4777-8777-777777777777'
    await db.query(`insert into auth.users (id) values ($1)`, [solo])
    const w = await wallet(solo, 'Solo')
    const a = await acc(solo, w, 'Cash')
    const f = await addFund(solo, { wallet: w, account: a })
    await entry(solo, f)
    const res = await rpc(solo, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect((await db.query(`select 1 from public.reserved_funds where id = $1`, [f])).rows).toHaveLength(0)
  })
})

describe('export reads', () => {
  it('a member reads the funds, entries and the link field of the wallet; an outsider reads nothing', async () => {
    const f = await addFund(A, { name: 'Export fund' })
    await entry(A, f)
    await spend(A, f)
    const funds = await q<{ id: string }>(B, `select id, wallet_id, account_id, name, target_amount_minor, target_date, wishlist_item_id, event_id, note, created_by, created_at from public.reserved_funds where wallet_id = $1`, [WA])
    expect(funds.map((r) => r.id)).toContain(f)
    expect((await q(B, `select id, fund_id, kind, amount_minor, entry_date, note, created_by from public.reserved_fund_entries where wallet_id = $1`, [WA])).length).toBeGreaterThan(0)
    expect((await q(B, `select reserved_fund_id from public.transactions where wallet_id = $1 and reserved_fund_id is not null`, [WA])).length).toBeGreaterThan(0)
    expect(await q(X, `select id from public.reserved_funds where wallet_id = $1`, [WA])).toEqual([])
    expect(await q(X, `select id from public.reserved_fund_entries where wallet_id = $1`, [WA])).toEqual([])
    expect(await q(X, `select reserved_fund_id from public.transactions where wallet_id = $1 and reserved_fund_id is not null`, [WA])).toEqual([])
    await expect(q(null, `select id from public.reserved_funds`)).rejects.toThrow(/permission denied/)
    await expect(q(null, `select id from public.reserved_fund_entries`)).rejects.toThrow(/permission denied/)
  })
})
