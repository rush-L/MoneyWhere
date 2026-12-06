// Split mode (spec section 9.6). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Charlie: member of WA
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only (outsider to WA)
const L = '55555555-5555-4555-8555-555555555555' // member of WA who is removed later
const D = '66666666-6666-4666-8666-666666666666' // member of WA who deletes their account
const Z = '77777777-7777-4777-8777-777777777777' // a user with no relation to WA at all
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let cash: string
let food: string
let salary: string
let cashX: string
let cash2: string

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
const acc = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, $2, 'cash') returning id`, [w, n])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')

type Share = { user_id: string | null; amount_minor: number; percentage_bp?: number | null }
type Split = { method: string; shares: Share[] }
const equal = (amount: number, users: string[]): Split => {
  const base = Math.floor(amount / users.length)
  return { method: 'equal', shares: users.map((u, i) => ({ user_id: u, amount_minor: base + (i === 0 ? amount - base * users.length : 0) })) }
}

/** Direct client INSERT of a transaction, optionally carrying a split (the CREATE path). */
const add = async (uid: string | null, o: { split?: Split | null; type?: string; amount?: number; id?: string; payer?: string; wallet?: string; account?: string } = {}) => {
  const id = o.id ?? crypto.randomUUID()
  const own = o.wallet ? { food: await cat(o.wallet, 'Groceries'), salary: await cat(o.wallet, 'Salary') } : { food, salary }
  const type = o.type ?? 'expense'
  const cols: Record<string, unknown> = {
    id,
    account_id: o.account ?? cash,
    destination_account_id: null,
    category_id: type === 'expense' ? own.food : type === 'income' ? own.salary : null,
    type,
    amount_minor: o.amount ?? 10000,
    date: '2026-11-02',
    paid_by_user_id: o.payer ?? uid,
    split_input: o.split === undefined ? null : o.split === null ? null : JSON.stringify(o.split),
  }
  if (type === 'transfer') { cols.destination_account_id = cash2; cols.paid_by_user_id = null }
  const keys = Object.keys(cols)
  return as(uid, () => db.query(`insert into public.transactions (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => cols[k]))).then(() => id)
}
type TxRow = { id: string; version: string; amount_minor: string; type: string; split_input: unknown; split_rev: number }
const tx = (id: string) => db.query<TxRow>(`select id, version, amount_minor, type, split_input, split_rev from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const shares = (id: string) =>
  db.query<{ user_id: string | null; amount_minor: string; percentage_bp: number | null }>(`select user_id, amount_minor, percentage_bp from public.transaction_split_shares where transaction_id = $1 order by user_id nulls last`, [id]).then((r) =>
    r.rows.map((x) => ({ user_id: x.user_id, amount_minor: Number(x.amount_minor), percentage_bp: x.percentage_bp })))
const method = (id: string) => db.query<{ method: string }>(`select method from public.transaction_splits where transaction_id = $1`, [id]).then((r) => r.rows[0]?.method ?? null)
const payload = (o: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 10000, date: '2026-11-02', note: null, ...o })
const edit = async (uid: string | null, id: string, p: Record<string, unknown>, ownOnly = false) => {
  const v = Number((await tx(id))!.version)
  return as(uid, () => db.query<{ r: { status: string; version?: number } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, $5) as r`, [crypto.randomUUID(), id, v, JSON.stringify(p), ownOnly])).then((r) => r.rows[0]!.r)
}
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])
const mode = (w: string) => db.query<{ mode: string }>(`select mode from public.wallets where id = $1`, [w]).then((r) => r.rows[0]!.mode)
const setMode = (uid: string | null, w: string, m: string) => rpc(uid, 'public.set_wallet_mode($1, $2)', [w, m])

const settle = (uid: string | null, o: { wallet?: string; payer?: string; receiver?: string; amount?: number; date?: string; note?: string | null } = {}) =>
  rpc(uid, 'public.record_settlement($1, $2, $3, $4, $5, $6) as id', [o.wallet ?? WA, o.payer ?? B, o.receiver ?? A, o.amount ?? 5000, 'date' in o ? o.date : '2026-11-03', o.note === undefined ? null : o.note]).then((r) => (r.rows[0] as { id: string }).id)
type SetRow = { id: string; wallet_id: string; payer_user_id: string | null; receiver_user_id: string | null; created_by: string | null; amount_minor: string }
const setRow = (id: string) => db.query<SetRow>(`select * from public.split_settlements where id = $1`, [id]).then((r) => r.rows[0])
const delSettle = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.split_settlements where id = $1`, [id])).then((r) => r.affectedRows, (e) => (uid === null ? 0 : Promise.reject(e)))
const seen = (uid: string | null, table: string, col: string, id: string) => q<object>(uid, `select 1 from public.${table} where ${col} = $1`, [id]).then((r) => r.length, () => 0)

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
  for (const u of [A, B, C, X, L, D, Z]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  for (const u of [B, C, L, D]) await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [WA, u])
  cash = await acc(A, WA, 'Cash')
  cash2 = await acc(A, WA, 'Cash 2')
  cashX = await acc(X, WX, 'X cash')
  food = await cat(WA, 'Groceries')
  salary = await cat(WA, 'Salary')
})

describe('wallet mode', () => {
  it('defaults to shared_log; the owner switches both ways and nothing else changes', async () => {
    expect(await mode(WA)).toBe('shared_log')
    const before = await add(B)
    const v = (await tx(before))!.version
    await setMode(A, WA, 'split')
    expect(await mode(WA)).toBe('split')
    expect((await tx(before))!.version).toBe(v) // forward-only: no existing row changes
    expect(await method(before)).toBeNull()
    await setMode(A, WA, 'split') // idempotent
    await setMode(A, WA, 'shared_log')
    expect(await mode(WA)).toBe('shared_log')
    await setMode(A, WA, 'split')
  })
  it('is denied to a member, a non-member, anon, and for an unknown mode', async () => {
    expect(await code(setMode(B, WA, 'shared_log'))).toBe('42501')
    expect(await code(setMode(X, WA, 'shared_log'))).toBe('42501')
    expect(await code(setMode(null, WA, 'shared_log'))).not.toBeNull()
    expect(await code(setMode(A, WA, 'bogus'))).toBe('22023')
    expect(await code(setMode(A, WX, 'split'))).toBe('42501')
    expect(await mode(WA)).toBe('split')
    // the column is not client-writable
    expect(await code(as(A, () => db.query(`update public.wallets set mode = 'shared_log' where id = $1`, [WA])))).toBe('42501')
  })
  it('is denied to a former member', async () => {
    const W = await wallet(A, 'Former test')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await code(setMode(L, W, 'split'))).toBe('42501')
  })
  it('is refused with MW002 while the wallet is archived, and works again after unarchive', async () => {
    const W = await wallet(A, 'Archived mode')
    await archive(A, W)
    expect(await code(setMode(A, W, 'split'))).toBe('MW002')
    expect(await mode(W)).toBe('shared_log')
    await unarchive(A, W)
    await setMode(A, W, 'split')
    expect(await mode(W)).toBe('split')
  })
})

describe('split create (direct INSERT with split_input)', () => {
  it('stores the expense and its shares together; split_input is never kept', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B, C]) })
    expect(await method(id)).toBe('equal')
    expect(await shares(id)).toHaveLength(3)
    expect((await shares(id)).reduce((s, x) => s + x.amount_minor, 0)).toBe(10000)
    const t = await tx(id)
    expect(t!.split_input).toBeNull()
    expect(Number(t!.version)).toBe(1) // creating with a split does not move the version
  })
  it('accepts a percentage split and an exact split; keeps the basis points', async () => {
    const p = await add(A, { amount: 10000, split: { method: 'percentage', shares: [{ user_id: A, amount_minor: 3334, percentage_bp: 3333 }, { user_id: B, amount_minor: 6666, percentage_bp: 6667 }] } })
    expect(await method(p)).toBe('percentage')
    expect((await shares(p)).map((s) => s.percentage_bp).sort()).toEqual([3333, 6667])
    const e = await add(A, { amount: 10000, split: { method: 'exact', shares: [{ user_id: A, amount_minor: 0 }, { user_id: B, amount_minor: 10000 }] } })
    expect((await shares(e)).map((s) => s.amount_minor).sort((a, b) => a - b)).toEqual([0, 10000])
  })
  it('a member may split their own expense with others (the payer need not take part)', async () => {
    const id = await add(B, { amount: 5000, payer: B, split: equal(5000, [A]) })
    expect((await shares(id))[0]).toMatchObject({ user_id: A, amount_minor: 5000 })
  })
  it('refuses shares that do not add up (MW012) and writes nothing', async () => {
    const id = crypto.randomUUID()
    expect(await code(add(A, { id, amount: 10000, split: { method: 'exact', shares: [{ user_id: A, amount_minor: 4000 }, { user_id: B, amount_minor: 5000 }] } }))).toBe('MW012')
    expect(await tx(id)).toBeUndefined() // the expense is rolled back with its split
  })
  it('refuses negative, fractional, duplicate, empty and malformed shares (MW012)', async () => {
    const bad: Split[] = [
      { method: 'exact', shares: [{ user_id: A, amount_minor: -100 }, { user_id: B, amount_minor: 10100 }] },
      { method: 'exact', shares: [{ user_id: A, amount_minor: 5000.5 }, { user_id: B, amount_minor: 4999.5 }] },
      { method: 'exact', shares: [{ user_id: A, amount_minor: 5000 }, { user_id: A, amount_minor: 5000 }] },
      { method: 'exact', shares: [] },
      { method: 'nope', shares: [{ user_id: A, amount_minor: 10000 }] },
      { method: 'percentage', shares: [{ user_id: A, amount_minor: 5000, percentage_bp: 5000 }, { user_id: B, amount_minor: 5000, percentage_bp: 4000 }] },
      { method: 'percentage', shares: [{ user_id: A, amount_minor: 10000 }] },
      { method: 'equal', shares: [{ user_id: A, amount_minor: 10000, percentage_bp: 10000 }] },
    ]
    for (const s of bad) expect(await code(add(A, { amount: 10000, split: s }))).toBe('MW012')
    expect(await code(as(A, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, split_input) values (gen_random_uuid(), $1, $2, 'expense', 100, '2026-11-02', '"text"')`, [cash, food])))).toBe('MW012')
  })
  it('refuses a participant who is not a current member (MW011): a stranger, another wallet\'s member, a former member', async () => {
    expect(await code(add(A, { amount: 10000, split: equal(10000, [A, Z]) }))).toBe('MW011')
    expect(await code(add(A, { amount: 10000, split: equal(10000, [A, X]) }))).toBe('MW011')
    const W = await wallet(A, 'Former participants')
    const acct = await acc(A, W, 'c')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await code(add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, L]) }))).toBe('MW011')
    expect(await code(add(A, { amount: 10000, split: { method: 'equal', shares: [{ user_id: null, amount_minor: 10000 }] } }))).toBe('MW011')
  })
  it('refuses a split on income or a transfer (MW013)', async () => {
    expect(await code(add(A, { type: 'income', amount: 10000, split: equal(10000, [A, B]) }))).toBe('MW013')
    expect(await code(add(A, { type: 'transfer', amount: 10000, split: equal(10000, [A, B]) }))).toBe('MW013')
  })
  it('a replay of the same CREATE does not duplicate or overwrite the shares', async () => {
    const id = crypto.randomUUID()
    await add(A, { id, amount: 10000, split: equal(10000, [A, B]) })
    expect(await code(add(A, { id, amount: 10000, split: equal(10000, [A, B]) }))).toBe('23505')
    expect(await code(add(A, { id, amount: 10000, split: equal(10000, [A, C]) }))).toBe('23505')
    expect(await shares(id)).toHaveLength(2)
    expect((await shares(id)).map((s) => s.user_id).sort()).toEqual([A, B].sort())
  })
  it('is refused with MW002 in an archived wallet and writes nothing', async () => {
    const W = await wallet(A, 'Archived split')
    const acct = await acc(A, W, 'c')
    await archive(A, W)
    const id = crypto.randomUUID()
    expect(await code(add(A, { id, wallet: W, account: acct, amount: 10000, split: equal(10000, [A]) }))).toBe('MW002')
    expect(await tx(id)).toBeUndefined()
  })
  it('a plain expense without a split is unaffected', async () => {
    const id = await add(A)
    expect(await method(id)).toBeNull()
    expect(await shares(id)).toEqual([])
  })
})

describe('split edit (apply_transaction_mutation)', () => {
  it('sets, changes and removes a split; every change moves the version', async () => {
    const id = await add(A, { amount: 10000 })
    const v0 = Number((await tx(id))!.version)
    expect((await edit(A, id, payload({ split: equal(10000, [A, B]) }))).status).toBe('APPLIED')
    expect(await method(id)).toBe('equal')
    expect(Number((await tx(id))!.version)).toBe(v0 + 1)
    const newSplit: Split = { method: 'exact', shares: [{ user_id: A, amount_minor: 2500 }, { user_id: C, amount_minor: 7500 }] }
    await edit(A, id, payload({ split: newSplit }))
    expect(await method(id)).toBe('exact')
    expect((await shares(id)).map((s) => s.user_id).sort()).toEqual([A, C].sort())
    expect(Number((await tx(id))!.version)).toBe(v0 + 2)
    await edit(A, id, payload({ split: null }))
    expect(await method(id)).toBeNull()
    expect(await shares(id)).toEqual([])
    expect(Number((await tx(id))!.version)).toBe(v0 + 3)
  })
  it('an absent split key keeps the split; an unchanged split does not move the version', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    const v = Number((await tx(id))!.version)
    await edit(A, id, payload({ note: 'same split' }))
    expect(await shares(id)).toHaveLength(2)
    expect(Number((await tx(id))!.version)).toBe(v + 1) // the note moved it, not the split
    const v1 = Number((await tx(id))!.version)
    await edit(A, id, payload({ note: 'same split', split: equal(10000, [B, A]) })) // same shares, any order
    expect(Number((await tx(id))!.version)).toBe(v1)
  })
  it('a kept split whose amount moved must add up (MW012); resending recomputed shares works', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    expect(await code(edit(A, id, payload({ amount_minor: 20000 })))).toBe('MW012')
    expect(Number((await tx(id))!.amount_minor)).toBe(10000) // rolled back
    expect((await edit(A, id, payload({ amount_minor: 20000, split: equal(20000, [A, B]) }))).status).toBe('APPLIED')
    expect((await shares(id)).reduce((s, x) => s + x.amount_minor, 0)).toBe(20000)
  })
  it('refuses sum mismatch and negative shares (MW012)', async () => {
    const id = await add(A, { amount: 10000 })
    expect(await code(edit(A, id, payload({ split: { method: 'exact', shares: [{ user_id: A, amount_minor: 1 }] } })))).toBe('MW012')
    expect(await code(edit(A, id, payload({ split: { method: 'exact', shares: [{ user_id: A, amount_minor: -1 }, { user_id: B, amount_minor: 10001 }] } })))).toBe('MW012')
    expect(await code(edit(A, id, payload({ split: 'x' })))).toBe('MW012')
    expect(await method(id)).toBeNull()
  })
  it('refuses a non-member participant on set or change (MW011)', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    expect(await code(edit(A, id, payload({ split: equal(10000, [A, Z]) })))).toBe('MW011')
    expect((await shares(id)).map((s) => s.user_id).sort()).toEqual([A, B].sort())
    const plain = await add(A, { amount: 10000 })
    expect(await code(edit(A, plain, payload({ split: equal(10000, [X]) })))).toBe('MW011')
  })
  it('a former participant: refused on change, accepted on an edit that leaves the split unchanged', async () => {
    const W = await wallet(A, 'Leaver edits')
    const acct = await acc(A, W, 'c')
    const cat2 = await cat(W, 'Groceries')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    const id = await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, L]) })
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    const p = (o: Record<string, unknown> = {}) => payload({ account_id: acct, category_id: cat2, ...o })
    // note-only edit, split resent as it is
    expect((await edit(A, id, p({ note: 'later', split: equal(10000, [A, L]) }))).status).toBe('APPLIED')
    expect((await edit(A, id, p({ note: 'again' }))).status).toBe('APPLIED') // key absent: kept
    expect((await shares(id)).map((s) => s.user_id).sort()).toEqual([A, L].sort())
    // a change that still names the former member is refused
    expect(await code(edit(A, id, p({ split: { method: 'exact', shares: [{ user_id: A, amount_minor: 1 }, { user_id: L, amount_minor: 9999 }] } })))).toBe('MW011')
    // a change that drops them is fine
    expect((await edit(A, id, p({ split: equal(10000, [A]) }))).status).toBe('APPLIED')
    expect(await shares(id)).toHaveLength(1)
  })
  it('a type change away from expense removes the split; a split sent with it is refused (MW013)', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    expect(await code(edit(A, id, payload({ type: 'income', category_id: salary, split: equal(10000, [A, B]) })))).toBe('MW013')
    expect(await method(id)).toBe('equal')
    expect((await edit(A, id, payload({ type: 'income', category_id: salary }))).status).toBe('APPLIED')
    expect(await method(id)).toBeNull()
    expect(await shares(id)).toEqual([])
    // and an income cannot be given a split later
    expect(await code(edit(A, id, payload({ type: 'income', category_id: salary, split: equal(10000, [A]) })))).toBe('MW013')
    // back to expense: no split comes back
    await edit(A, id, payload({}))
    expect(await method(id)).toBeNull()
  })
  it('a stale version is a conflict and changes nothing; a replayed mutation id is ALREADY_APPLIED', async () => {
    const id = await add(A, { amount: 10000 })
    const mid = crypto.randomUUID()
    const v = Number((await tx(id))!.version)
    const call = () => as(A, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, true) as r`, [mid, id, v, JSON.stringify(payload({ split: equal(10000, [A, B]) }))])).then((r) => r.rows[0]!.r.status)
    expect(await call()).toBe('APPLIED')
    expect(await call()).toBe('ALREADY_APPLIED')
    expect(await shares(id)).toHaveLength(2)
    const stale = await as(A, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'UPDATE', $2, $3, $4::jsonb, true) as r`, [crypto.randomUUID(), id, v, JSON.stringify(payload({ split: null }))]))
    expect(stale.rows[0]!.r.status).toBe('CONFLICT')
    expect(await shares(id)).toHaveLength(2)
  })
  it('a member cannot split or unsplit another member\'s expense; the owner can', async () => {
    const id = await add(B, { amount: 10000, payer: B, split: equal(10000, [B, C]) })
    expect((await edit(C, id, payload({ split: null }))).status).toBe('FORBIDDEN')
    expect((await edit(C, id, payload({ split: equal(10000, [C]) }))).status).toBe('FORBIDDEN')
    expect(await shares(id)).toHaveLength(2)
    expect((await edit(A, id, payload({ split: null }))).status).toBe('APPLIED')
    expect(await method(id)).toBeNull()
  })
  it('a non-member learns nothing and changes nothing', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    expect(await edit(X, id, payload({ split: null }))).toMatchObject({ status: 'CONFLICT', reason: 'not_found' })
    expect(await shares(id)).toHaveLength(2)
  })
  it('is refused with MW002 in an archived wallet (also a stale version), then works after unarchive', async () => {
    const W = await wallet(A, 'Archived edit')
    const acct = await acc(A, W, 'c')
    const cat2 = await cat(W, 'Groceries')
    const id = await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A]) })
    await archive(A, W)
    const p = payload({ account_id: acct, category_id: cat2, split: null })
    expect(await code(edit(A, id, p))).toBe('MW002')
    expect(await method(id)).toBe('equal')
    await unarchive(A, W)
    expect((await edit(A, id, p)).status).toBe('APPLIED')
    expect(await method(id)).toBeNull()
  })
  it('deleting the expense removes its split', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    const v = Number((await tx(id))!.version)
    await as(A, () => db.query(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false)`, [crypto.randomUUID(), id, v]))
    expect(await method(id)).toBeNull()
    expect(await shares(id)).toEqual([])
  })
  it('clients cannot write splits or shares directly, nor update split_input', async () => {
    const id = await add(A, { amount: 10000, split: equal(10000, [A, B]) })
    expect(await code(as(A, () => db.query(`insert into public.transaction_splits (transaction_id, wallet_id, method) values ($1, $2, 'equal')`, [crypto.randomUUID(), WA])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.transaction_split_shares set amount_minor = 1 where transaction_id = $1`, [id])))).toBe('42501')
    expect(await code(as(A, () => db.query(`delete from public.transaction_split_shares where transaction_id = $1`, [id])))).toBe('42501')
    expect(await code(as(A, () => db.query(`update public.transactions set split_input = '{}' where id = $1`, [id])))).toBe('42501')
    expect(await shares(id)).toHaveLength(2)
  })
})

describe('split reads', () => {
  it('current members read splits and shares; non-members, another wallet\'s member, former members and anon do not', async () => {
    const W = await wallet(A, 'Reads')
    const acct = await acc(A, W, 'c')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    const id = await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, L]) })
    for (const u of [A, L]) {
      expect(await seen(u, 'transaction_splits', 'transaction_id', id)).toBe(1)
      expect(await seen(u, 'transaction_split_shares', 'transaction_id', id)).toBe(2)
    }
    for (const u of [X, Z, null]) {
      expect(await seen(u, 'transaction_splits', 'transaction_id', id)).toBe(0)
      expect(await seen(u, 'transaction_split_shares', 'transaction_id', id)).toBe(0)
    }
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await seen(L, 'transaction_splits', 'transaction_id', id)).toBe(0)
    expect(await seen(L, 'transaction_split_shares', 'transaction_id', id)).toBe(0)
    expect(await seen(A, 'transaction_split_shares', 'transaction_id', id)).toBe(2) // the former member's share stays
  })
})

describe('settlements', () => {
  it('the payer, the receiver and the owner (for two others) record; created_by is the caller', async () => {
    const byPayer = await settle(B, { payer: B, receiver: A })
    expect((await setRow(byPayer))!.created_by).toBe(B)
    const byReceiver = await settle(A, { payer: B, receiver: A })
    expect((await setRow(byReceiver))!.created_by).toBe(A)
    const byOwner = await settle(A, { payer: B, receiver: C })
    expect((await setRow(byOwner))).toMatchObject({ wallet_id: WA, payer_user_id: B, receiver_user_id: C, created_by: A })
    expect(Number((await setRow(byOwner))!.amount_minor)).toBe(5000)
  })
  it('another member for two others, a non-member, another wallet, a former member as caller and anon are denied', async () => {
    expect(await code(settle(C, { payer: B, receiver: A }))).toBe('42501')
    expect(await code(settle(X, { payer: B, receiver: A }))).toBe('42501')
    expect(await code(settle(null, { payer: B, receiver: A }))).not.toBeNull()
    expect(await code(settle(X, { wallet: WA, payer: X, receiver: A }))).toBe('42501')
    expect(await code(settle(A, { wallet: WX, payer: A, receiver: X }))).toBe('42501')
    const W = await wallet(A, 'Former caller')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    const acct = await acc(A, W, 'c')
    await add(A, { wallet: W, account: acct, amount: 1000, split: equal(1000, [A, L]) })
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await code(settle(L, { wallet: W, payer: L, receiver: A }))).toBe('42501')
  })
  it('refuses payer = receiver, a zero or negative amount, a long note, no date, and parties outside the wallet', async () => {
    expect(await code(settle(A, { payer: B, receiver: B }))).toBe('22023')
    expect(await code(settle(A, { amount: 0 }))).toBe('22023')
    expect(await code(settle(A, { amount: -5 }))).toBe('22023')
    expect(await code(settle(A, { note: 'x'.repeat(201) }))).toBe('22023')
    expect(await code(settle(A, { date: null as unknown as string }))).toBe('22023')
    expect((await setRow(await settle(A, { note: 'x'.repeat(200) })))!.created_by).toBe(A)
    expect(await code(settle(A, { payer: Z, receiver: A }))).toBe('22023') // no relation to the wallet
    expect(await code(settle(A, { payer: B, receiver: X }))).toBe('22023') // belongs to another wallet only
    expect(await code(db.query(`insert into public.split_settlements (wallet_id, payer_user_id, receiver_user_id, amount_minor, date) values ($1, $2, $2, 5, '2026-11-01')`, [WA, B]))).toBe('23514')
    expect(await code(as(A, () => db.query(`insert into public.split_settlements (wallet_id, payer_user_id, receiver_user_id, amount_minor, date) values ($1, $2, $3, 5, '2026-11-01')`, [WA, B, A])))).toBe('42501') // no direct insert
  })
  it('the owner can record for a former member who has a split history; an unrelated former member is refused', async () => {
    const W = await wallet(A, 'Former party')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [W, L, C])
    const acct = await acc(A, W, 'c')
    await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, L]) })
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, C]) // left without any split history
    expect(await settle(A, { wallet: W, payer: L, receiver: A })).toBeTruthy()
    expect(await settle(A, { wallet: W, payer: A, receiver: L })).toBeTruthy()
    expect(await code(settle(A, { wallet: W, payer: C, receiver: A }))).toBe('22023')
    // a former member who PAID a split expense is also known
    const id = await add(A, { wallet: W, account: acct, amount: 10000, payer: A, split: equal(10000, [A]) })
    expect(id).toBeTruthy()
  })
  it('reads: members yes; non-member, another wallet and anon no', async () => {
    const id = await settle(A, { payer: B, receiver: A })
    for (const u of [A, B, C]) expect(await seen(u, 'split_settlements', 'id', id)).toBe(1)
    for (const u of [X, Z, null]) expect(await seen(u, 'split_settlements', 'id', id)).toBe(0)
  })
  it('deletes: the recorder and the owner may; another member may not; there is no update', async () => {
    const a = await settle(B, { payer: B, receiver: A })
    expect(await delSettle(C, a)).toBe(0)
    expect(await delSettle(X, a)).toBe(0)
    expect(await delSettle(null, a)).toBe(0)
    expect(await delSettle(B, a)).toBe(1)
    const b = await settle(B, { payer: B, receiver: A })
    expect(await delSettle(A, b)).toBe(1) // owner
    const c = await settle(A, { payer: B, receiver: A })
    expect(await delSettle(B, c)).toBe(0) // a party who did not record it
    expect(await code(as(A, () => db.query(`update public.split_settlements set amount_minor = 1 where id = $1`, [c])))).toBe('42501')
    expect(await delSettle(A, c)).toBe(1)
  })
  it('is allowed while the wallet is archived, both recording and deleting', async () => {
    const W = await wallet(A, 'Archived settle')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, B])
    const acct = await acc(A, W, 'c')
    await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, B]) })
    await archive(A, W)
    const id = await settle(B, { wallet: W, payer: B, receiver: A })
    expect(await setRow(id)).toBeTruthy()
    expect(await delSettle(B, id)).toBe(1)
    const id2 = await settle(A, { wallet: W, payer: B, receiver: A })
    expect(await delSettle(A, id2)).toBe(1)
  })
  it('a former member\'s own settlement can be deleted by the owner only', async () => {
    const W = await wallet(A, 'Former recorder')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, L])
    const acct = await acc(A, W, 'c')
    await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, L]) })
    const id = await settle(L, { wallet: W, payer: L, receiver: A })
    await rpc(A, 'public.remove_wallet_member($1, $2)', [W, L])
    expect(await delSettle(L, id)).toBe(0)
    expect(await delSettle(A, id)).toBe(1)
  })
})

describe('account deletion', () => {
  it('anonymizes shares, settlement parties and recorder; the others\' balances do not change', async () => {
    const W = await wallet(A, 'Deletion')
    const acct = await acc(A, W, 'c')
    const food2 = await cat(W, 'Groceries')
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [W, B, D])
    const paidByD = await add(D, { wallet: W, account: acct, amount: 9000, payer: D, split: equal(9000, [A, B, D]) })
    const paidByA = await add(A, { wallet: W, account: acct, amount: 6000, payer: A, split: equal(6000, [A, D]) })
    const s1 = await settle(D, { wallet: W, payer: D, receiver: A })
    const s2 = await settle(A, { wallet: W, payer: B, receiver: D })
    void food2
    const net = async () => {
      const r = await db.query<{ u: string | null; n: string }>(`
        with flows as (
          select t.paid_by_user_id u, sum(h.amount_minor) n from public.transaction_split_shares h join public.transactions t on t.id = h.transaction_id where h.wallet_id = $1 and h.user_id is distinct from t.paid_by_user_id group by 1
          union all select h.user_id, -sum(h.amount_minor) from public.transaction_split_shares h join public.transactions t on t.id = h.transaction_id where h.wallet_id = $1 and h.user_id is distinct from t.paid_by_user_id group by 1
          union all select payer_user_id, sum(amount_minor) from public.split_settlements where wallet_id = $1 group by 1
          union all select receiver_user_id, -sum(amount_minor) from public.split_settlements where wallet_id = $1 group by 1)
        select u, sum(n)::text n from flows group by u`, [W])
      return Object.fromEntries(r.rows.map((x) => [x.u ?? 'deleted', Number(x.n)]))
    }
    const before = await net()
    const res = await as(D, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}') as r`))
    expect(res.rows[0]!.r.ok).toBe(true)
    const after = await net()
    expect(after[A]).toBe(before[A])
    expect(after[B]).toBe(before[B])
    expect(after.deleted).toBe(before[D])
    expect(Object.values(after).reduce((s, x) => s + x, 0)).toBe(0)
    expect((await shares(paidByD)).filter((s) => s.user_id === null)).toHaveLength(1)
    expect((await shares(paidByA)).filter((s) => s.user_id === null)).toHaveLength(1)
    expect(await setRow(s1)).toMatchObject({ payer_user_id: null, receiver_user_id: A, created_by: null })
    expect(await setRow(s2)).toMatchObject({ payer_user_id: B, receiver_user_id: null, created_by: A })
    // only the owner deletes the anonymized settlement
    expect(await delSettle(B, s1)).toBe(0)
    expect(await delSettle(A, s1)).toBe(1)
  })
  it('an unchanged split with an anonymized participant can be edited; a changed one cannot name them', async () => {
    const W = await wallet(A, 'Deleted participant')
    const acct = await acc(A, W, 'c')
    const cat2 = await cat(W, 'Groceries')
    const E = '88888888-8888-4888-8888-888888888888'
    await db.query(`insert into auth.users (id) values ($1)`, [E])
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, E])
    const id = await add(A, { wallet: W, account: acct, amount: 10000, split: equal(10000, [A, E]) })
    await as(E, () => db.query(`select public.delete_my_account('{}')`))
    const stored: Split = { method: 'equal', shares: (await shares(id)).map((s) => ({ user_id: s.user_id, amount_minor: s.amount_minor })) }
    expect(stored.shares.some((s) => s.user_id === null)).toBe(true)
    const p = (o: Record<string, unknown> = {}) => payload({ account_id: acct, category_id: cat2, ...o })
    expect((await edit(A, id, p({ note: 'n', split: stored }))).status).toBe('APPLIED')
    expect((await edit(A, id, p({ note: 'n2' }))).status).toBe('APPLIED')
    expect(await code(edit(A, id, p({ split: { method: 'exact', shares: [{ user_id: A, amount_minor: 1 }, { user_id: null, amount_minor: 9999 }] } })))).toBe('MW011')
    expect((await shares(id)).filter((s) => s.user_id === null)).toHaveLength(1)
  })
})

describe('misc', () => {
  it('RLS is enabled on every new table and anon has no access', async () => {
    const r = await db.query<{ relname: string; relrowsecurity: boolean }>(`select relname, relrowsecurity from pg_class where relname in ('transaction_splits','transaction_split_shares','split_settlements')`)
    expect(r.rows).toHaveLength(3)
    expect(r.rows.every((x) => x.relrowsecurity)).toBe(true)
    for (const t of ['transaction_splits', 'transaction_split_shares', 'split_settlements']) expect(await code(q(null, `select * from public.${t}`))).toBe('42501')
  })
  it('the internal functions are not callable by clients', async () => {
    for (const call of [`public.split_validate($1, 1, '{}'::jsonb, true)`, `public.split_store($1, $1, '{}'::jsonb)`, `public.split_stored($1)`, `public.is_settlement_party($1, $1)`]) {
      expect(await code(rpc(A, call, [WA]))).toBe('42501')
      expect(await code(rpc(null, call, [WA]))).toBe('42501')
    }
    expect(await code(rpc(null, 'public.record_settlement($1, $2, $3, 1, $4, null)', [WA, B, A, '2026-11-01']))).toBe('42501')
  })
  it('the wallet of another user is untouched by cross-wallet participants', async () => {
    const id = await add(X, { wallet: WX, account: cashX, amount: 100, split: equal(100, [X]) })
    expect(await method(id)).toBe('equal')
  })
})
