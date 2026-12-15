// Settlements recorded with a same-wallet transfer (spec section 9.6). Real migrations + RLS in PGlite with a stubbed `auth` schema.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of WA
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of WA
const C = '33333333-3333-4333-8333-333333333333' // Carl: member of WA, never a party
const X = '44444444-4444-4444-8444-444444444444' // Xavier: owner of WX only
const L = '55555555-5555-4555-8555-555555555555' // Lara: a member who leaves
const D = '66666666-6666-4666-8666-666666666666' // Dana: deletes her account
const S = '77777777-7777-4777-8777-777777777777' // Sam: sole owner of a wallet who deletes the account
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WX: string
let gcash: string
let bpi: string
let cashA: string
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
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type, opening_balance_minor) values (gen_random_uuid(), $1, $2, 'cash', 100000) returning id`, [w, n])).then((r) => r.rows[0]!.id)
const cat = (w: string, name: string) => db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = $2`, [w, name]).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const join = (w: string, ...users: string[]) => Promise.all(users.map((u) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, u])))

type Pair = { settlement_id: string; transfer_transaction_id: string }
type O = { id?: string; wallet?: string; payer?: string; receiver?: string; amount?: number; date?: string; note?: string | null; from?: string; to?: string }
const withTransfer = (uid: string | null, o: O = {}) =>
  rpc(uid, 'public.record_settlement_with_transfer($1, $2, $3, $4, $5, $6, $7, $8, $9) as r', [
    o.id ?? crypto.randomUUID(), o.wallet ?? WA, o.payer ?? B, o.receiver ?? A, o.amount ?? 5000, 'date' in o ? o.date : '2026-11-03',
    o.note === undefined ? null : o.note, 'from' in o ? o.from : gcash, 'to' in o ? o.to : bpi,
  ]).then((r) => (r.rows[0] as { r: Pair }).r)
const plain = (uid: string | null, o: { wallet?: string; payer?: string; receiver?: string } = {}) =>
  rpc(uid, 'public.record_settlement($1, $2, $3, 5000, $4, null) as id', [o.wallet ?? WA, o.payer ?? B, o.receiver ?? A, '2026-11-03']).then((r) => (r.rows[0] as { id: string }).id)
const delSettle = (uid: string, id: string) => as(uid, () => db.query(`delete from public.split_settlements where id = $1`, [id])).then((r) => r.affectedRows)
const setRow = (id: string) => db.query<Record<string, string | null>>(`select * from public.split_settlements where id = $1`, [id]).then((r) => r.rows[0])
const txRow = (id: string) => db.query<Record<string, string | null>>(`select * from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const counts = (w: string) =>
  db.query<{ s: string; t: string }>(`select (select count(*) from public.split_settlements where wallet_id = $1) s, (select count(*) from public.transactions where wallet_id = $1) t`, [w]).then((r) => `${r.rows[0]!.s}/${r.rows[0]!.t}`)
const version = async (id: string) => Number((await txRow(id))!.version)
const mutate = (uid: string, id: string, op: 'UPDATE' | 'DELETE', payload: Record<string, unknown> | null, v: number) =>
  as(uid, () => db.query(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, v, payload ? JSON.stringify(payload) : null])).then((r) => r.rows[0])
const balances = (w: string) =>
  as(A, () => db.query<{ account_id: string; current_balance_minor: string }>(`select account_id, current_balance_minor from public.account_summaries($1)`, [w])).then((r) =>
    Object.fromEntries(r.rows.map((x) => [x.account_id, Number(x.current_balance_minor)])))
const archive = (uid: string, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])

/** A wallet where `leaver` took part in a split expense (so they stay a settlement party) and then left. */
async function walletWithFormer(owner: string, members: string[], leaver: string) {
  const w = await wallet(owner, 'Former ' + crypto.randomUUID().slice(0, 4))
  await join(w, ...members, leaver)
  const a1 = await acc(owner, w, 'GCash')
  const a2 = await acc(owner, w, 'BPI')
  const groceries = await cat(w, 'Groceries')
  const id = crypto.randomUUID()
  await as(owner, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date, split_input)
    values ($1, $2, $3, 'expense', 1000, '2026-11-02', $4)`, [id, a1, groceries, JSON.stringify({ method: 'equal', shares: [{ user_id: owner, amount_minor: 500 }, { user_id: leaver, amount_minor: 500 }] })]))
  await rpc(owner, 'public.remove_wallet_member($1, $2)', [w, leaver])
  return { w, a1, a2 }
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
  for (const u of [A, B, C, X, L, D, S]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await wallet(A, 'Household')
  WX = await wallet(X, 'Other')
  await join(WA, B, C)
  gcash = await acc(A, WA, 'GCash')
  bpi = await acc(A, WA, 'BPI')
  cashA = await acc(A, WA, 'Cash')
  cashX = await acc(X, WX, 'X cash')
})

describe('recording', () => {
  it('the payer, the receiver and the owner (for two others) record; the transfer is complete', async () => {
    const byPayer = await withTransfer(B, { payer: B, receiver: A, amount: 7000, date: '2026-11-04', note: 'Dinner' })
    const s = (await setRow(byPayer.settlement_id))!
    expect(s).toMatchObject({ wallet_id: WA, payer_user_id: B, receiver_user_id: A, created_by: B, transfer_transaction_id: byPayer.transfer_transaction_id, note: 'Dinner' })
    const t = (await txRow(byPayer.transfer_transaction_id))!
    expect(t).toMatchObject({ wallet_id: WA, type: 'transfer', account_id: gcash, destination_account_id: bpi, category_id: null, paid_by_user_id: null, created_by: B, note: 'Dinner' })
    expect(Number(t.amount_minor)).toBe(7000)
    expect(String(t.date)).toContain('2026')
    expect(new Date(t.date as string).toISOString().slice(0, 10)).toBe('2026-11-04')
    expect(t.split_input).toBeNull()

    const byReceiver = await withTransfer(A, { payer: B, receiver: A })
    expect((await setRow(byReceiver.settlement_id))!.created_by).toBe(A)
    expect((await txRow(byReceiver.transfer_transaction_id))!.created_by).toBe(A)
    const byOwner = await withTransfer(A, { payer: B, receiver: C })
    expect((await setRow(byOwner.settlement_id))).toMatchObject({ payer_user_id: B, receiver_user_id: C, created_by: A })
  })

  it('the owner records one between two others including a former member', async () => {
    const { w, a1, a2 } = await walletWithFormer(A, [B], L)
    const r = await withTransfer(A, { wallet: w, payer: L, receiver: B, from: a1, to: a2 })
    expect(await setRow(r.settlement_id)).toMatchObject({ payer_user_id: L, receiver_user_id: B, created_by: A })
    expect((await txRow(r.transfer_transaction_id))!.created_by).toBe(A)
    // the former member cannot record anything any more
    const before = await counts(w)
    expect(await code(withTransfer(L, { wallet: w, payer: L, receiver: B, from: a1, to: a2 }))).toBe('42501')
    expect(await counts(w)).toBe(before)
  })

  it('another non-party member, a non-member and anon are denied and nothing is written', async () => {
    const before = await counts(WA)
    expect(await code(withTransfer(C, { payer: B, receiver: A }))).toBe('42501')
    expect(await code(withTransfer(X, { payer: B, receiver: A }))).toBe('42501')
    expect(await code(withTransfer(null, { payer: B, receiver: A }))).not.toBeNull()
    expect(await counts(WA)).toBe(before)
  })

  it('refuses from = to, an account of another wallet and an unknown account; nothing is written', async () => {
    const before = await counts(WA)
    const beforeX = await counts(WX)
    expect(await code(withTransfer(A, { from: gcash, to: gcash }))).toBe('22023')
    expect(await code(withTransfer(A, { from: gcash, to: cashX }))).toBe('22023')
    expect(await code(withTransfer(A, { from: cashX, to: bpi }))).toBe('22023')
    expect(await code(withTransfer(A, { from: gcash, to: crypto.randomUUID() }))).toBe('22023')
    expect(await code(withTransfer(A, { from: gcash, to: null as unknown as string }))).toBe('22023')
    expect(await counts(WA)).toBe(before)
    expect(await counts(WX)).toBe(beforeX)
  })

  it('an invalid settlement writes no transfer either', async () => {
    const before = await counts(WA)
    expect(await code(withTransfer(A, { amount: 0 }))).toBe('22023')
    expect(await code(withTransfer(A, { payer: B, receiver: B }))).toBe('22023')
    expect(await code(withTransfer(A, { note: 'x'.repeat(201) }))).toBe('22023')
    expect(await code(withTransfer(A, { date: null as unknown as string }))).toBe('22023')
    expect(await code(withTransfer(A, { payer: X, receiver: A }))).toBe('22023') // not part of this wallet
    expect(await counts(WA)).toBe(before)
  })

  it('cross-wallet: a member of WA cannot settle in WX nor use its accounts', async () => {
    const before = await counts(WX)
    expect(await code(withTransfer(A, { wallet: WX, payer: A, receiver: X, from: cashX, to: cashX }))).toBe('42501')
    expect(await code(withTransfer(B, { wallet: WX, payer: B, receiver: X, from: cashX, to: cashX }))).toBe('42501')
    expect(await counts(WX)).toBe(before)
  })

  it('a retry with the same id and inputs records nothing twice; other inputs are refused', async () => {
    const id = crypto.randomUUID()
    const first = await withTransfer(B, { id, payer: B, receiver: A, amount: 1234, note: 'Retry' })
    const before = await counts(WA)
    const again = await withTransfer(B, { id, payer: B, receiver: A, amount: 1234, note: 'Retry' })
    expect(again).toEqual(first)
    expect(await counts(WA)).toBe(before)
    expect(await code(withTransfer(B, { id, payer: B, receiver: A, amount: 1235, note: 'Retry' }))).toBe('22023')
    expect(await code(withTransfer(B, { id, payer: B, receiver: A, amount: 1234, note: 'Retry', from: cashA }))).toBe('22023')
    expect(await code(withTransfer(B, { id, payer: B, receiver: A, amount: 1234, note: 'Retry', to: cashA }))).toBe('22023')
    expect(await code(withTransfer(A, { id, payer: B, receiver: A, amount: 1234, note: 'Retry' }))).toBe('22023') // another caller
    expect(await counts(WA)).toBe(before)
    // the id of a plain settlement cannot be reused for a transfer either
    const p = await plain(B)
    expect(await code(withTransfer(B, { id: p }))).toBe('22023')
  })

  it('moves the accounts, not the wallet total', async () => {
    const before = await balances(WA)
    await withTransfer(A, { payer: B, receiver: A, amount: 2500, from: gcash, to: bpi })
    const after = await balances(WA)
    expect(after[gcash]).toBe(before[gcash]! - 2500)
    expect(after[bpi]).toBe(before[bpi]! + 2500)
    expect(after[cashA]).toBe(before[cashA])
    expect(Object.values(after).reduce((s, x) => s + x, 0)).toBe(Object.values(before).reduce((s, x) => s + x, 0))
  })
})

describe('the lock', () => {
  it('refuses a direct edit or delete of the linked transfer (MW024), for the recorder and for the owner', async () => {
    const r = await withTransfer(B, { payer: B, receiver: A, amount: 3000, note: 'Locked' })
    const id = r.transfer_transaction_id
    const base = { account_id: gcash, destination_account_id: bpi, category_id: null, type: 'transfer', amount_minor: 3000, date: '2026-11-03', note: 'Locked' }
    for (const uid of [B, A]) {
      expect(await code(mutate(uid, id, 'UPDATE', { ...base, amount_minor: 3001 }, await version(id)))).toBe('MW024')
      expect(await code(mutate(uid, id, 'UPDATE', { ...base, note: 'changed' }, await version(id)))).toBe('MW024')
      expect(await code(mutate(uid, id, 'UPDATE', { ...base, destination_account_id: cashA }, await version(id)))).toBe('MW024')
      expect(await code(mutate(uid, id, 'UPDATE', { ...base, account_id: cashA }, await version(id)))).toBe('MW024')
      expect(await code(mutate(uid, id, 'DELETE', null, await version(id)))).toBe('MW024')
      // the client has no direct write grant; the trigger itself still holds for any writer (here the table owner)
      expect(await code(as(uid, () => db.query(`delete from public.transactions where id = $1`, [id])))).toBe('42501')
      expect(await code(db.query(`delete from public.transactions where id = $1`, [id]))).toBe('MW024')
      expect(await code(db.query(`update public.transactions set amount_minor = 1 where id = $1`, [id]))).toBe('MW024')
      expect(await code(db.query(`update public.transactions set created_by = null where id = $1`, [id]))).toBeNull() // anonymizing is allowed
      await db.query(`update public.transactions set created_by = $2 where id = $1`, [id, B])
    }
    expect(Number((await txRow(id))!.amount_minor)).toBe(3000)
    expect(await setRow(r.settlement_id)).toMatchObject({ transfer_transaction_id: id })
  })

  it('an ordinary transfer is unaffected', async () => {
    const id = crypto.randomUUID()
    await as(B, () => db.query(`insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date) values ($1, $2, $3, 'transfer', 900, '2026-11-03')`, [id, gcash, bpi]))
    const edited = await mutate(B, id, 'UPDATE', { account_id: gcash, destination_account_id: bpi, category_id: null, type: 'transfer', amount_minor: 950, date: '2026-11-03', note: null }, await version(id))
    expect((edited!.r as { status: string }).status).toBe('APPLIED')
    expect(((await mutate(B, id, 'DELETE', null, await version(id)))!.r as { status: string }).status).toBe('APPLIED')
  })

  it('the settlement columns are not client-writable', async () => {
    const r = await withTransfer(B, { payer: B, receiver: A })
    expect(await code(as(B, () => db.query(`update public.split_settlements set transfer_transaction_id = null where id = $1`, [r.settlement_id])))).toBe('42501')
    expect(await code(as(B, () => db.query(`insert into public.split_settlements (wallet_id, payer_user_id, receiver_user_id, amount_minor, date, transfer_transaction_id) values ($1, $2, $3, 5, '2026-11-01', $4)`, [WA, B, A, r.transfer_transaction_id])))).toBe('42501')
  })
})

describe('deleting the settlement', () => {
  it('the recorder deletes both; the owner deletes a member\'s; another member deletes neither', async () => {
    const r1 = await withTransfer(B, { payer: B, receiver: A })
    expect(await delSettle(C, r1.settlement_id)).toBe(0)
    expect(await setRow(r1.settlement_id)).toBeDefined()
    expect(await txRow(r1.transfer_transaction_id)).toBeDefined()
    expect(await delSettle(B, r1.settlement_id)).toBe(1)
    expect(await setRow(r1.settlement_id)).toBeUndefined()
    expect(await txRow(r1.transfer_transaction_id)).toBeUndefined()

    const r2 = await withTransfer(B, { payer: B, receiver: A })
    expect(await delSettle(A, r2.settlement_id)).toBe(1)
    expect(await setRow(r2.settlement_id)).toBeUndefined()
    expect(await txRow(r2.transfer_transaction_id)).toBeUndefined()
  })

  it('restores the account balances', async () => {
    const before = await balances(WA)
    const r = await withTransfer(A, { payer: B, receiver: A, amount: 4000 })
    await delSettle(A, r.settlement_id)
    expect(await balances(WA)).toEqual(before)
  })
})

describe('archived wallet', () => {
  it('refuses to record or delete a settlement with a transfer (MW002); a plain settlement still works', async () => {
    const w = await wallet(A, 'Archived')
    await join(w, B)
    const a1 = await acc(A, w, 'GCash')
    const a2 = await acc(A, w, 'BPI')
    const linked = await withTransfer(A, { wallet: w, payer: B, receiver: A, from: a1, to: a2 })
    await archive(A, w)
    const before = await counts(w)
    expect(await code(withTransfer(A, { wallet: w, payer: B, receiver: A, from: a1, to: a2 }))).toBe('MW002')
    expect(await counts(w)).toBe(before)
    expect(await code(delSettle(A, linked.settlement_id))).toBe('MW002')
    expect(await setRow(linked.settlement_id)).toBeDefined()
    expect(await txRow(linked.transfer_transaction_id)).toBeDefined()
    expect(await counts(w)).toBe(before)
    const p = await plain(A, { wallet: w })
    expect(await delSettle(A, p)).toBe(1)
  })
})

describe('account and wallet deletion', () => {
  it('delete_my_account of the recorder anonymizes the settlement and the transfer and keeps the link', async () => {
    const w = await wallet(A, 'Dana shares')
    await join(w, B, D)
    const a1 = await acc(A, w, 'GCash')
    const a2 = await acc(A, w, 'BPI')
    const r = await withTransfer(D, { wallet: w, payer: D, receiver: B, from: a1, to: a2 })
    const res = await as(D, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}') as r`))
    expect(res.rows[0]!.r.ok).toBe(true)
    expect(await setRow(r.settlement_id)).toMatchObject({ payer_user_id: null, receiver_user_id: B, created_by: null, transfer_transaction_id: r.transfer_transaction_id })
    expect(await txRow(r.transfer_transaction_id)).toMatchObject({ created_by: null, type: 'transfer' })
    // still locked, and the owner can still delete the settlement (and so the transfer)
    expect(await code(db.query(`delete from public.transactions where id = $1`, [r.transfer_transaction_id]))).toBe('MW024')
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await txRow(r.transfer_transaction_id)).toBeUndefined()
  })

  it('delete_my_account of a sole owner removes the wallet with settlement and transfer', async () => {
    const { w, a1, a2 } = await walletWithFormer(S, [], L)
    const r = await withTransfer(S, { wallet: w, payer: L, receiver: S, from: a1, to: a2 })
    const res = await as(S, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account($1::uuid[]) as r`, [[w]]))
    expect(res.rows[0]!.r.ok).toBe(true)
    expect(await setRow(r.settlement_id)).toBeUndefined()
    expect(await txRow(r.transfer_transaction_id)).toBeUndefined()
  })

  it('deleting the whole wallet removes both', async () => {
    const w = await wallet(A, 'To delete')
    await join(w, B)
    const a1 = await acc(A, w, 'GCash')
    const a2 = await acc(A, w, 'BPI')
    const r = await withTransfer(B, { wallet: w, payer: B, receiver: A, from: a1, to: a2 })
    const p = await plain(A, { wallet: w })
    await as(A, () => db.query(`delete from public.wallets where id = $1`, [w]))
    expect(await setRow(r.settlement_id)).toBeUndefined()
    expect(await setRow(p)).toBeUndefined()
    expect(await txRow(r.transfer_transaction_id)).toBeUndefined()
  })
})

describe('grants', () => {
  it('the new function is not callable by anon and the triggers are not callable at all', async () => {
    expect(await code(rpc(null, 'public.record_settlement_with_transfer($1, $2, $3, $4, 1, $5, null, $6, $7)', [crypto.randomUUID(), WA, B, A, '2026-11-01', gcash, bpi]))).toBe('42501')
    expect(await code(rpc(A, 'public.transactions_settlement_lock()'))).toBe('42501')
    expect(await code(rpc(A, 'public.split_settlements_delete_transfer()'))).toBe('42501')
  })
})
