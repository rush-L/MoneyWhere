// Wishlist (spec section 9.4). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only
const L = '55555555-5555-4555-8555-555555555555' // member of WA who leaves
const R = '66666666-6666-4666-8666-666666666666' // member of WA removed by the owner
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WB: string // a second wallet of Alice and Bella
let WX: string
let cash: string // WA cash account (funding)
let bank: string // WA bank account
let card: string // WA credit card
let cashB: string // WB cash account
let cashX: string
let food: string
let salary: string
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
const rpc = (uid: string | null, call: string, args: unknown[] = []) => as(uid, () => db.query(`select ${call}`, args))
const wallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const acc = (uid: string, w: string, n: string, type = 'cash') =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, $3) returning id`, [w, n, type])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)

type ItemOpts = { wallet?: string | null; funding?: string | null; category?: string | null; target?: number; name?: string; decision?: string; waitUntil?: string | null }
/** Direct client INSERT of an item; the id is server-generated and read back. */
const addItem = (uid: string | null, o: ItemOpts = {}) => {
  const cols: Record<string, unknown> = {
    wallet_id: o.wallet === undefined ? WA : o.wallet,
    name: o.name ?? 'Laptop',
    target_minor: o.target ?? 5000000,
    funding_account_id: o.funding === undefined ? null : o.funding,
    category_id: o.category === undefined ? null : o.category,
    decision: o.decision ?? 'planned',
    wait_until: o.waitUntil ?? null,
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query<{ id: string }>(`insert into public.wishlist_items (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`, keys.map((k) => cols[k]))).then((r) => r.rows[0]!.id)
}
type ItemRow = { id: string; wallet_id: string | null; created_by: string | null; name: string; funding_account_id: string | null; category_id: string | null; decision: string }
const item = (id: string) => db.query<ItemRow>(`select * from public.wishlist_items where id = $1`, [id]).then((r) => r.rows[0])
const visible = (uid: string | null, id: string) => q<{ id: string }>(uid, `select id from public.wishlist_items where id = $1`, [id]).then((r) => r.length === 1, () => false) // anon has no grant at all
const updateItem = (uid: string | null, id: string, set: string, args: unknown[] = []) =>
  as(uid, () => db.query(`update public.wishlist_items set ${set} where id = $1`, [id, ...args])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
const deleteItem = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.wishlist_items where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))

/** Direct client INSERT of a transaction that carries the link. */
const linked = (uid: string | null, itemId: string | null, o: { type?: string; account?: string; dest?: string | null; category?: string | null; id?: string; amount?: number } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const type = o.type ?? 'transfer'
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? bank,
    destination_account_id: type === 'transfer' ? (o.dest === undefined ? cash : o.dest) : null,
    category_id: o.category === undefined ? (type === 'expense' ? food : null) : o.category,
    type,
    amount_minor: o.amount ?? 100000,
    date: '2026-11-01',
    wishlist_item_id: itemId,
  }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type TxRow = { id: string; wishlist_item_id: string | null; created_by: string | null; version: string }
const tx = (id: string) => db.query<TxRow>(`select id, wishlist_item_id, created_by, version from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const edit = async (uid: string | null, id: string, p: Record<string, unknown>) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () =>
    db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p)]),
  ).then((r) => r.rows[0]!.r)
}
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')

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
  for (const u of [A, B, C, X, L, R]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WB = await wallet(A, 'Trips')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, R]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WB, B])
  cash = await acc(A, WA, 'Cash')
  bank = await acc(A, WA, 'Bank', 'bank')
  card = await acc(A, WA, 'Card', 'credit_card')
  cashB = await acc(A, WB, 'Trip cash')
  cashX = await acc(X, WX, 'X cash')
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
  foodB = await cat(WB, 'Groceries')
})

describe('private items', () => {
  it('are visible and writable only by their creator', async () => {
    const id = await addItem(B, { wallet: null })
    expect((await item(id))!.created_by).toBe(B)
    expect(await visible(B, id)).toBe(true)
    for (const other of [A, C, X, null]) expect(await visible(other, id)).toBe(false) // owner of a shared wallet, co-member, outsider, anon
    expect(await updateItem(B, id, `name = 'Phone'`)).toBe(1)
    expect(await updateItem(A, id, `name = 'Hacked'`)).toBe(0)
    expect(await updateItem(C, id, `name = 'Hacked'`)).toBe(0)
    expect(await deleteItem(A, id)).toBe(0)
    expect(await deleteItem(C, id)).toBe(0)
    expect((await item(id))!.name).toBe('Phone')
    expect(await deleteItem(B, id)).toBe(1)
  })
  it('anon cannot insert, and nobody can insert for someone else', async () => {
    expect(await code(addItem(null, { wallet: null }))).not.toBeNull()
    const id = await addItem(B, { wallet: null })
    expect((await item(id))!.created_by).toBe(B) // created_by comes from the session, never from the client
    expect(await code(as(B, () => db.query(`insert into public.wishlist_items (wallet_id, name, target_minor, decision, created_by) values (null, 'x', 100, 'planned', $1)`, [A])))).toBe('42501')
  })
  it('cannot be created in a wallet the user does not belong to', async () => {
    expect(await code(addItem(X, { wallet: WA }))).toBe('42501')
    expect(await code(addItem(null, { wallet: WA }))).not.toBeNull()
  })
  it('cannot carry a funding account or category without a wallet', async () => {
    expect(await code(addItem(B, { wallet: null, funding: cash }))).not.toBeNull()
    expect(await code(addItem(B, { wallet: null, category: food }))).not.toBeNull()
  })
  it('can never be linked to a transaction', async () => {
    const id = await addItem(A, { wallet: null })
    expect(await code(linked(A, id, { type: 'expense' }))).toBe('42501')
  })
})

describe('wallet items: read and write', () => {
  it('owner and every member can read, create and edit; the creator is recorded', async () => {
    const id = await addItem(B)
    expect((await item(id))!.created_by).toBe(B)
    for (const u of [A, B, C]) expect(await visible(u, id)).toBe(true)
    expect(await updateItem(A, id, `name = 'Owner edit'`)).toBe(1)
    expect(await updateItem(C, id, `name = 'Member edit', decision = 'cancelled'`)).toBe(1)
    expect(await updateItem(B, id, `decision = 'waiting', wait_until = '2026-12-01'`)).toBe(1)
    expect((await item(id))!.name).toBe('Member edit')
    expect(await addItem(A)).toBeTruthy()
    expect(await addItem(C)).toBeTruthy()
  })
  it('is denied to non-members, other wallets, former members and anon', async () => {
    const id = await addItem(A, { name: 'Sofa' })
    expect(await visible(X, id)).toBe(false)
    expect(await visible(null, id)).toBe(false)
    expect(await updateItem(X, id, `name = 'no'`)).toBe(0)
    expect(await deleteItem(X, id)).toBe(0)
    expect(await updateItem(null, id, `name = 'no'`)).toBe(0)
    await rpc(L, 'public.leave_wallet($1)', [WA])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA, R])
    for (const u of [L, R]) {
      expect(await visible(u, id)).toBe(false)
      expect(await updateItem(u, id, `name = 'no'`)).toBe(0)
      expect(await deleteItem(u, id)).toBe(0)
      expect(await code(addItem(u))).toBe('42501')
    }
  })
  it('the owner of another wallet sees nothing', async () => {
    const id = await addItem(A)
    expect(await visible(X, id)).toBe(false)
    expect((await q(X, `select 1 from public.wishlist_items where wallet_id = $1`, [WA])).length).toBe(0)
  })
  it('validates the fields', async () => {
    expect(await code(addItem(A, { target: 0 }))).not.toBeNull()
    expect(await code(addItem(A, { target: 9007199254740992 }))).not.toBeNull()
    expect(await code(addItem(A, { name: '   ' }))).not.toBeNull()
    expect(await code(addItem(A, { name: 'x'.repeat(81) }))).not.toBeNull()
    expect(await code(addItem(A, { decision: 'bought' }))).not.toBeNull()
    expect(await code(as(A, () => db.query(`insert into public.wishlist_items (wallet_id, name, target_minor, note) values ($1, 'x', 100, $2)`, [WA, 'n'.repeat(501)])))).not.toBeNull()
    const id = await addItem(A, { name: '  Padded  ', target: 9007199254740991 })
    expect((await item(id))!.name).toBe('Padded')
  })
  it('the id is server-generated: a client-supplied id is refused', async () => {
    const mine = crypto.randomUUID()
    expect(await code(as(A, () => db.query(`insert into public.wishlist_items (id, wallet_id, name, target_minor) values ($1, $2, 'x', 100)`, [mine, WA])))).toBe('42501')
    expect(await item(mine)).toBeUndefined()
    expect(await code(updateItem(A, await addItem(A), `id = $2`, [mine]))).toBe('42501')
  })
})

describe('funding account and category', () => {
  it('must belong to the item wallet, be an asset account and an expense category', async () => {
    expect(await addItem(A, { funding: cash, category: food })).toBeTruthy()
    expect(await addItem(A, { funding: bank })).toBeTruthy()
    expect(await code(addItem(A, { funding: cashX }))).not.toBeNull() // another wallet's account
    expect(await code(addItem(A, { funding: cashB }))).not.toBeNull() // another wallet of the same user
    expect(await code(addItem(A, { funding: card }))).toBe('23514') // credit account
    expect(await code(addItem(A, { category: foodB }))).not.toBeNull()
    expect(await code(addItem(A, { category: salary }))).toBe('MW001') // income category
  })
  it('deleting the category clears it from the item; the item stays', async () => {
    const w = await wallet(A, 'Cat wallet')
    const c = await cat(w, 'Groceries')
    const id = await addItem(A, { wallet: w, category: c })
    await as(A, () => db.query(`delete from public.categories where id = $1`, [c]))
    const row = (await item(id))!
    expect(row.category_id).toBeNull()
    expect(row.wallet_id).toBe(w)
  })
  it('deleting an unlinked funding account clears it; with linked transfers the account cannot be deleted', async () => {
    const w = await wallet(A, 'Acc wallet')
    const a1 = await acc(A, w, 'Savings')
    const a2 = await acc(A, w, 'Other')
    const id = await addItem(A, { wallet: w, funding: a1 })
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [a1]))
    expect((await item(id))!.funding_account_id).toBeNull()
    const id2 = await addItem(A, { wallet: w, funding: a2 })
    const a3 = await acc(A, w, 'Source')
    await linked(A, id2, { account: a3, dest: a2 })
    expect(await as(A, () => db.query(`delete from public.accounts where id = $1`, [a2])).then((r) => r.affectedRows)).toBe(0)
    expect((await item(id2))!.funding_account_id).toBe(a2)
  })
  it('deleting a wallet works with linked items and transactions', async () => {
    const w = await wallet(A, 'Doomed')
    const a1 = await acc(A, w, 'Savings')
    const a2 = await acc(A, w, 'Source')
    const id = await addItem(A, { wallet: w, funding: a1 })
    const t = await linked(A, id, { account: a2, dest: a1 })
    await as(A, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await item(id)).toBeUndefined()
    expect(await tx(t)).toBeUndefined()
  })
})

describe('moving and deleting rules', () => {
  it('a plain member cannot delete, unassign or move another member item', async () => {
    const id = await addItem(B)
    expect(await deleteItem(C, id)).toBe(0)
    expect(await code(updateItem(C, id, `wallet_id = null`))).toBe('42501')
    expect(await code(updateItem(C, id, `wallet_id = $2`, [WB]))).toBe('42501')
    expect((await item(id))!.wallet_id).toBe(WA)
  })
  it('the creator moves an item to another wallet they belong to, unassigns it and deletes it', async () => {
    const id = await addItem(B)
    expect(await updateItem(B, id, `wallet_id = $2`, [WB])).toBe(1)
    expect((await item(id))!.wallet_id).toBe(WB)
    expect(await updateItem(B, id, `wallet_id = null`)).toBe(1) // private to Bella again
    expect(await visible(A, id)).toBe(false)
    expect(await visible(B, id)).toBe(true)
    expect(await updateItem(B, id, `wallet_id = $2`, [WA])).toBe(1) // private -> wallet by the creator
    expect(await deleteItem(B, id)).toBe(1)
  })
  it('the owner moves, unassigns and deletes any member item', async () => {
    const a = await addItem(B)
    expect(await updateItem(A, a, `wallet_id = $2`, [WB])).toBe(1)
    expect((await item(a))!.wallet_id).toBe(WB)
    expect(await updateItem(A, a, `wallet_id = null`).then(() => 'ok', (e: { code?: string }) => e.code)).toBe('42501') // a plain UPDATE cannot hand the row to someone else (select policy on the new row)
    await rpc(A, 'public.unassign_wishlist_item($1)', [a]) // the owner's way: back to its creator, private
    expect((await item(a))!.wallet_id).toBeNull()
    expect(await visible(A, a)).toBe(false)
    expect(await visible(B, a)).toBe(true)
    const b = await addItem(B)
    expect(await deleteItem(A, b)).toBe(1)
  })
  it('unassign: only the creator or the owner, never while linked, and never for an outsider', async () => {
    const id = await addItem(B, { funding: cash, category: food })
    expect(await code(rpc(C, 'public.unassign_wishlist_item($1)', [id]))).toBe('42501')
    expect(await code(rpc(X, 'public.unassign_wishlist_item($1)', [id]))).toBe('42501')
    expect(await code(rpc(null, 'public.unassign_wishlist_item($1)', [id]))).not.toBeNull()
    const linkedItem = await addItem(B, { funding: cash })
    await linked(B, linkedItem, { account: bank, dest: cash })
    expect(await code(rpc(A, 'public.unassign_wishlist_item($1)', [linkedItem]))).toBe('MW005')
    await rpc(B, 'public.unassign_wishlist_item($1)', [id])
    const row = (await item(id))!
    expect([row.wallet_id, row.funding_account_id, row.category_id, row.created_by]).toEqual([null, null, null, B])
  })
  it('an item without a creator cannot be unassigned (it would become an orphan)', async () => {
    const id = await addItem(B)
    await db.query(`update public.wishlist_items set created_by = null where id = $1`, [id])
    expect(await code(rpc(A, 'public.unassign_wishlist_item($1)', [id]))).toBe('42501')
  })
  it('moving requires membership of the new wallet', async () => {
    const id = await addItem(B)
    expect(await code(updateItem(B, id, `wallet_id = $2`, [WX]))).not.toBeNull() // Bella is not in WX
    expect((await item(id))!.wallet_id).toBe(WA)
    const own = await addItem(A)
    expect(await code(updateItem(A, own, `wallet_id = $2`, [WX]))).not.toBeNull()
  })
  it('only the creator can move a private item into a wallet', async () => {
    const id = await addItem(B, { wallet: null })
    expect(await updateItem(A, id, `wallet_id = $2`, [WA])).toBe(0)
    expect(await updateItem(B, id, `wallet_id = $2`, [WA])).toBe(1)
  })
  it('a former member creator: the item stays in the wallet and only the owner manages it', async () => {
    const e = '77777777-7777-4777-8777-777777777777'
    await db.query(`insert into auth.users (id) values ($1)`, [e])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, e])
    const id = await addItem(e)
    await rpc(e, 'public.leave_wallet($1)', [WA])
    expect(await visible(e, id)).toBe(false)
    expect(await visible(B, id)).toBe(true)
    expect(await deleteItem(B, id)).toBe(0)
    expect(await deleteItem(e, id)).toBe(0)
    expect(await deleteItem(A, id)).toBe(1)
  })
})

describe('linked transactions', () => {
  it('a fund and a withdraw transfer are accepted; the link is stored', async () => {
    const id = await addItem(A, { funding: cash })
    const fund = await linked(B, id, { account: bank, dest: cash })
    const withdraw = await linked(C, id, { account: cash, dest: bank })
    expect((await tx(fund))!.wishlist_item_id).toBe(id)
    expect((await tx(withdraw))!.wishlist_item_id).toBe(id)
    expect((await tx(fund))!.created_by).toBe(B)
  })
  it('refuses a transfer that touches neither side of the funding account, and an item with no funding account', async () => {
    const id = await addItem(A, { funding: cash })
    expect(await code(linked(A, id, { account: bank, dest: card }))).toBe('23514')
    const noFunding = await addItem(A)
    expect(await code(linked(A, noFunding, { account: bank, dest: cash }))).toBe('23514')
  })
  it('refuses an item of another wallet and an income', async () => {
    const other = await addItem(A, { wallet: WB, funding: cashB })
    expect(await code(linked(A, other, { account: bank, dest: cash }))).toBe('42501')
    const id = await addItem(A, { funding: cash })
    expect(await code(linked(A, id, { type: 'income', account: cash, category: salary }))).toBe('23514')
  })
  it('a non-member cannot link, and an anon cannot insert', async () => {
    const id = await addItem(A, { funding: cash })
    expect(await code(linked(X, id, { account: bank, dest: cash }))).not.toBeNull()
    expect(await code(linked(null, id, { account: bank, dest: cash }))).not.toBeNull()
  })
  it('the purchase is a normal expense; a second purchase is rejected by the unique key, never recorded', async () => {
    const id = await addItem(A, { funding: cash, category: food })
    const first = await linked(B, id, { type: 'expense', account: cash })
    expect((await tx(first))!.wishlist_item_id).toBe(id)
    const err = await as(C, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, wishlist_item_id) values ($1, $2, $3, 'expense', 100, '2026-11-01', $4)`, [crypto.randomUUID(), cash, food, id])).then(() => null, (e: { code?: string; message?: string }) => e)
    expect(err?.code).toBe('23505')
    expect(err?.message).toContain('transactions_wishlist_purchase_key')
    expect((await db.query(`select 1 from public.transactions where wishlist_item_id = $1 and type = 'expense'`, [id])).rows.length).toBe(1)
  })
  it('replaying the same id is the id\'s own unique violation (idempotent), not the purchase key', async () => {
    const id = await addItem(A, { funding: cash, category: food })
    const t = await linked(A, id, { type: 'expense', account: cash })
    const err = await code(linked(A, id, { type: 'expense', account: cash, id: t }).then(() => null))
    expect(err).toBe('23505')
    const e2 = await as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, wishlist_item_id) values ($1, $2, $3, 'expense', 100, '2026-11-01', $4)`, [t, cash, food, id])).then(() => null, (e: { message?: string }) => e)
    expect(e2?.message).not.toContain('transactions_wishlist_purchase_key')
  })
  it('deleting the purchase allows another one', async () => {
    const id = await addItem(A, { funding: cash, category: food })
    const t = await linked(A, id, { type: 'expense', account: cash })
    const v = Number((await tx(t))!.version)
    await as(A, () => db.query(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false)`, [crypto.randomUUID(), t, v]))
    expect(await linked(A, id, { type: 'expense', account: cash })).toBeTruthy()
  })
  it('the link is immutable: no direct update, and apply_transaction_mutation cannot set or change it', async () => {
    const id = await addItem(A, { funding: cash })
    const other = await addItem(A, { funding: cash })
    const t = await linked(A, id, { account: bank, dest: cash })
    expect(await code(as(A, () => db.query(`update public.transactions set wishlist_item_id = $2 where id = $1`, [t, other])))).toBe('42501') // no UPDATE grant
    expect(await code(as(A, () => db.query(`update public.transactions set wishlist_item_id = null where id = $1`, [t])))).toBe('42501')
    expect(await code(db.query(`update public.transactions set wishlist_item_id = $2 where id = $1`, [t, other]))).toBe('42501') // trigger, even for a privileged writer
    // a payload that names the link is ignored; the editable fields still apply
    const r = await edit(A, t, { type: 'transfer', account_id: bank, destination_account_id: cash, category_id: null, amount_minor: 250000, date: '2026-11-02', note: 'edited', wishlist_item_id: other })
    expect(r.status).toBe('APPLIED')
    expect((await tx(t))!.wishlist_item_id).toBe(id)
    // an unlinked transaction cannot be linked later either
    const plain = await linked(A, null, { type: 'expense', account: cash })
    await edit(A, plain, { type: 'expense', account_id: cash, destination_account_id: null, category_id: food, amount_minor: 100, date: '2026-11-02', note: null, wishlist_item_id: id })
    expect((await tx(plain))!.wishlist_item_id).toBeNull()
  })
  it('a linked transaction can still be edited and deleted like any other, with the same permissions', async () => {
    const id = await addItem(A, { funding: cash })
    const t = await linked(B, id, { account: bank, dest: cash })
    expect((await edit(B, t, { type: 'transfer', account_id: bank, destination_account_id: cash, category_id: null, amount_minor: 1, date: '2026-11-02', note: null })).status).toBe('APPLIED')
    expect((await edit(C, t, { type: 'transfer', account_id: bank, destination_account_id: cash, category_id: null, amount_minor: 2, date: '2026-11-02', note: null })).status).toBe('FORBIDDEN')
    expect((await edit(A, t, { type: 'transfer', account_id: bank, destination_account_id: cash, category_id: null, amount_minor: 3, date: '2026-11-02', note: null })).status).toBe('APPLIED')
  })
  it('a second purchase through an edit (a linked transfer turned into an expense) is refused by the unique key', async () => {
    const id = await addItem(A, { funding: cash, category: food })
    await linked(A, id, { type: 'expense', account: cash })
    const t = await linked(A, id, { account: bank, dest: cash })
    const v = Number((await tx(t))!.version)
    const err = await code(as(A, () => db.query(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, false)`, [crypto.randomUUID(), t, v, JSON.stringify({ type: 'expense', account_id: cash, destination_account_id: null, category_id: food, amount_minor: 1, date: '2026-11-02', note: null })])))
    expect(err).toBe('23505')
  })
  it('an item deleted meanwhile: the insert is recorded without the link', async () => {
    const id = await addItem(A, { funding: cash })
    await deleteItem(A, id)
    const t = await linked(B, id, { account: bank, dest: cash })
    expect((await tx(t))!.wishlist_item_id).toBeNull()
    const p = await linked(B, id, { type: 'expense', account: cash })
    expect((await tx(p))!.wishlist_item_id).toBeNull()
  })
  it('deleting an item leaves its linked transactions unchanged (the link id is kept)', async () => {
    const id = await addItem(A, { funding: cash, category: food })
    const t = await linked(A, id, { account: bank, dest: cash })
    const p = await linked(A, id, { type: 'expense', account: cash })
    const before = (await db.query(`select * from public.transactions where id = any($1::uuid[]) order by id`, [[t, p]])).rows
    expect(await deleteItem(A, id)).toBe(1)
    const after = (await db.query(`select * from public.transactions where id = any($1::uuid[]) order by id`, [[t, p]])).rows
    expect(after).toEqual(before) // same version, same updated_at, same link
    expect((await tx(t))!.wishlist_item_id).toBe(id)
    expect((await tx(p))!.wishlist_item_id).toBe(id)
    expect(await item(id)).toBeUndefined()
  })
  it('a deleted item\'s id cannot be adopted: it is server-generated and a client id is refused', async () => {
    const id = await addItem(A, { funding: cash })
    const t = await linked(A, id, { account: bank, dest: cash })
    await deleteItem(A, id)
    expect(await code(as(A, () => db.query(`insert into public.wishlist_items (id, wallet_id, name, target_minor) values ($1, $2, 'adopt', 100)`, [id, WA])))).toBe('42501')
    expect(await item(id)).toBeUndefined()
    expect((await tx(t))!.wishlist_item_id).toBe(id)
  })
  it('wallet and funding account cannot change once linked transactions exist (clear error code)', async () => {
    const id = await addItem(A, { funding: cash })
    expect(await updateItem(A, id, `funding_account_id = $2`, [bank])).toBe(1) // still unlinked: fine
    await updateItem(A, id, `funding_account_id = $2`, [cash])
    await linked(A, id, { account: bank, dest: cash })
    expect(await code(updateItem(A, id, `funding_account_id = $2`, [bank]))).toBe('MW005')
    expect(await code(updateItem(A, id, `funding_account_id = null`))).toBe('MW005')
    expect(await code(updateItem(A, id, `wallet_id = $2, funding_account_id = null`, [WB]))).toBe('MW005')
    expect(await code(updateItem(A, id, `wallet_id = null, funding_account_id = null`))).toBe('MW005')
    expect(await updateItem(A, id, `name = 'Renamed', target_minor = 123, decision = 'cancelled'`)).toBe(1) // other fields stay editable
    expect((await item(id))!.wallet_id).toBe(WA)
    expect((await item(id))!.funding_account_id).toBe(cash)
  })
  it('an archived wallet refuses linked inserts but allows item edits', async () => {
    const w = await wallet(A, 'Archivable')
    const a1 = await acc(A, w, 'Savings')
    const a2 = await acc(A, w, 'Source')
    const id = await addItem(A, { wallet: w, funding: a1 })
    await archive(A, w)
    expect(await code(linked(A, id, { account: a2, dest: a1 }))).toBe('MW002')
    expect(await updateItem(A, id, `name = 'Edited while archived', decision = 'cancelled'`)).toBe(1)
    expect(await addItem(A, { wallet: w })).toBeTruthy()
    expect(await deleteItem(A, id)).toBe(1)
    await unarchive(A, w)
  })
})

describe('income declaration (profiles)', () => {
  it('is writable and readable by its owner only, and validated', async () => {
    expect(await as(B, () => db.query(`update public.profiles set net_monthly_income_minor = 3000000, work_hours_per_week = 40 where id = $1`, [B])).then((r) => r.affectedRows)).toBe(1)
    expect((await q<{ net_monthly_income_minor: string; work_hours_per_week: number }>(B, `select net_monthly_income_minor, work_hours_per_week from public.profiles where id = $1`, [B]))[0]).toEqual({ net_monthly_income_minor: 3000000, work_hours_per_week: 40 })
    expect(await as(A, () => db.query(`update public.profiles set net_monthly_income_minor = 1 where id = $1`, [B])).then((r) => r.affectedRows)).toBe(0)
    expect((await q(A, `select * from public.profiles where id = $1`, [B])).length).toBe(0)
    expect((await q(null as unknown as string, `select * from public.profiles where id = $1`, [B]).catch(() => [])).length).toBe(0)
    expect(await code(as(B, () => db.query(`update public.profiles set net_monthly_income_minor = 0 where id = $1`, [B])))).not.toBeNull()
    expect(await code(as(B, () => db.query(`update public.profiles set work_hours_per_week = 81 where id = $1`, [B])))).not.toBeNull()
    expect(await code(as(B, () => db.query(`update public.profiles set work_hours_per_week = 0 where id = $1`, [B])))).not.toBeNull()
    expect(await as(B, () => db.query(`update public.profiles set net_monthly_income_minor = null, work_hours_per_week = null where id = $1`, [B])).then((r) => r.affectedRows)).toBe(1) // clearable
  })
  it('is never returned by the co-member function', async () => {
    await as(B, () => db.query(`update public.profiles set net_monthly_income_minor = 3000000 where id = $1`, [B]))
    const rows = await q<Record<string, unknown>>(A, 'select * from public.list_wallet_members($1)', [WA])
    expect(rows.length).toBeGreaterThan(1)
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(['avatar_url', 'display_name', 'joined_at', 'role', 'user_id'])
    expect(JSON.stringify(rows)).not.toContain('3000000')
    // no other function exposes the profile table's new columns to a co-member
    const fns = await db.query<{ proname: string; def: string }>(`select proname, pg_get_function_result(oid) as def from pg_proc where pronamespace = 'public'::regnamespace and pg_get_functiondef(oid) ilike '%net_monthly_income_minor%' and proname not in ('delete_my_account')`)
    expect(fns.rows.map((r) => r.proname)).toEqual([])
  })
})

describe('account deletion', () => {
  it('deletes private items, anonymizes wallet items and removes the declaration; linked transactions keep their link', async () => {
    const u = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [u])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
    await as(u, () => db.query(`update public.profiles set net_monthly_income_minor = 100 where id = $1`, [u]))
    const priv = await addItem(u, { wallet: null })
    const shared = await addItem(u, { funding: cash })
    const t = await linked(u, shared, { account: bank, dest: cash })
    const res = await rpc(u, 'public.delete_my_account($1::uuid[])', [[]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await item(priv)).toBeUndefined()
    expect((await item(shared))!.created_by).toBeNull()
    expect((await tx(t))!.wishlist_item_id).toBe(shared)
    expect((await db.query(`select 1 from public.profiles where id = $1`, [u])).rows).toEqual([])
    // the owner manages the anonymized item; a member cannot delete it but can edit it
    expect(await updateItem(B, shared, `name = 'member edit'`)).toBe(1)
    expect(await deleteItem(B, shared)).toBe(0)
    expect(await code(updateItem(A, shared, `wallet_id = null`, []))).toBe('42501') // an item without a creator cannot become private (and is already linked)
    expect(await deleteItem(A, shared)).toBe(1)
  })
  it('items of a sole-owner wallet go with the wallet', async () => {
    const o = '99999999-9999-4999-8999-999999999999'
    await db.query(`insert into auth.users (id) values ($1)`, [o])
    const w = await wallet(o, 'Solo')
    const id = await addItem(o, { wallet: w })
    const res = await rpc(o, 'public.delete_my_account($1::uuid[])', [[w]])
    expect((res.rows[0] as { delete_my_account: { ok: boolean } }).delete_my_account.ok).toBe(true)
    expect(await item(id)).toBeUndefined()
  })
})

describe('export allowlist (reads the app makes)', () => {
  it('a user reads only their own private items and the items of their wallets', async () => {
    const mine = await addItem(C, { wallet: null, name: 'C private' })
    const rows = await q<{ id: string; wallet_id: string | null }>(C, 'select id, wallet_id from public.wishlist_items')
    expect(rows.some((r) => r.id === mine)).toBe(true)
    for (const r of rows) expect([null, WA, WB]).toContain(r.wallet_id)
    const xRows = await q<{ id: string }>(X, 'select id from public.wishlist_items')
    expect(xRows.some((r) => r.id === mine)).toBe(false)
    const incomes = await q<Record<string, unknown>>(C, 'select * from public.profiles')
    expect(incomes.length).toBe(1) // only their own profile row (and so only their own declaration)
  })
})
