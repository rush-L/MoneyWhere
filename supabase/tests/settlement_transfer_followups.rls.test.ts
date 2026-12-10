// Settlement transfers in another wallet and linking a transfer already recorded (spec section 9.6). Real migrations + RLS in PGlite
// with a stubbed `auth` schema. Wallets: T (the settlement's "Trip" wallet) and H (the transfer's "Household" wallet).
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // Alice: owner of T, member of H
const B = '22222222-2222-4222-8222-222222222222' // Bella: member of T, owner of H
const C = '33333333-3333-4333-8333-333333333333' // Carl: member of T only
const H1 = '44444444-4444-4444-8444-444444444444' // Hana: member of H only
const L = '55555555-5555-4555-8555-555555555555' // Lara: member of T, former member of H
const X = '66666666-6666-4666-8666-666666666666' // Xavier: member of neither
const D = '77777777-7777-4777-8777-777777777777' // Dana: deletes her account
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
const acc = (uid: string, w: string, n: string) =>
  as(uid, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type, opening_balance_minor) values (gen_random_uuid(), $1, $2, 'cash', 100000) returning id`, [w, n])).then((r) => r.rows[0]!.id)
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? 'ERR')
const join = (w: string, ...users: string[]) => Promise.all(users.map((u) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, u])))
const setOwner = (w: string, u: string) => db.query(`update public.wallet_members set role = case when user_id = $2 then 'owner' else 'member' end where wallet_id = $1`, [w, u])

type Pair = { settlement_id: string; transfer_transaction_id: string }
interface W { T: string; H: string; t1: string; t2: string; h1: string; h2: string }
type O = { id?: string; wallet?: string; payer?: string; receiver?: string; amount?: number; date?: string; note?: string | null; from?: string; to?: string }
const withTransfer = (uid: string | null, w: W, o: O = {}) =>
  rpc(uid, 'public.record_settlement_with_transfer($1, $2, $3, $4, $5, $6, $7, $8, $9) as r', [
    o.id ?? crypto.randomUUID(), o.wallet ?? w.T, o.payer ?? A, o.receiver ?? B, o.amount ?? 5000, o.date ?? '2026-11-03', o.note ?? null, o.from ?? w.h1, o.to ?? w.h2,
  ]).then((r) => (r.rows[0] as { r: Pair }).r)
const link = (uid: string | null, w: W, transfer: string, o: { id?: string; wallet?: string; payer?: string; receiver?: string; amount?: number; note?: string | null } = {}) =>
  rpc(uid, 'public.link_settlement_transfer($1, $2, $3, $4, $5, $6, $7) as r', [o.id ?? crypto.randomUUID(), o.wallet ?? w.T, o.payer ?? A, o.receiver ?? B, o.amount ?? 5000, o.note ?? null, transfer])
    .then((r) => (r.rows[0] as { r: Pair }).r)
const transfer = (uid: string, from: string, to: string, amount = 5000) => {
  const id = crypto.randomUUID()
  return as(uid, () => db.query(`insert into public.transactions (id, account_id, destination_account_id, type, amount_minor, date, note) values ($1, $2, $3, 'transfer', $4, '2026-10-20', 'Earlier')`, [id, from, to, amount])).then(() => id)
}
const delSettle = (uid: string, id: string) => as(uid, () => db.query(`delete from public.split_settlements where id = $1`, [id])).then((r) => r.affectedRows)
const setRow = (id: string) => db.query<Record<string, string | null>>(`select * from public.split_settlements where id = $1`, [id]).then((r) => r.rows[0])
const txRow = (id: string) => db.query<Record<string, string | null>>(`select * from public.transactions where id = $1`, [id]).then((r) => r.rows[0])
const counts = (w: string) =>
  db.query<{ s: string; t: string; l: string }>(`select (select count(*) from public.split_settlements where wallet_id = $1) s, (select count(*) from public.transactions where wallet_id = $1) t,
    (select count(*) from public.split_settlements where transfer_wallet_id = $1) l`, [w]).then((r) => `${r.rows[0]!.s}/${r.rows[0]!.t}/${r.rows[0]!.l}`)
const both = async (w: W) => `${await counts(w.T)}|${await counts(w.H)}`
const version = async (id: string) => Number((await txRow(id))!.version)
const mutate = (uid: string, id: string, op: 'UPDATE' | 'DELETE', payload: Record<string, unknown> | null, v: number) =>
  as(uid, () => db.query(`select public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false) as r`, [crypto.randomUUID(), op, id, v, payload ? JSON.stringify(payload) : null])).then((r) => r.rows[0])
const balances = (uid: string, w: string) =>
  as(uid, () => db.query<{ account_id: string; current_balance_minor: string }>(`select account_id, current_balance_minor from public.account_summaries($1)`, [w])).then((r) =>
    Object.fromEntries(r.rows.map((x) => [x.account_id, Number(x.current_balance_minor)])))
const links = (uid: string | null, w: string) =>
  rpc(uid, '* from public.settlement_transfer_links($1)', [w]).then((r) => r.rows as { transfer_transaction_id: string; payer_user_id: string | null; receiver_user_id: string | null; other_wallet: boolean; settlement_wallet_id: string | null }[])

/** A fresh pair of wallets: T (owner A; members B, C, L) and H (owner B; members A, H1, and L who then leaves). */
async function setup(): Promise<W> {
  const T = await wallet(A, 'Trip')
  await join(T, B, C, L)
  const t1 = await acc(A, T, 'T cash')
  const t2 = await acc(A, T, 'T bank')
  const H = await wallet(B, 'Household')
  await join(H, A, H1, L)
  const h1 = await acc(B, H, 'GCash')
  const h2 = await acc(B, H, 'BPI')
  await rpc(L, 'public.leave_wallet($1)', [H])
  return { T, H, t1, t2, h1, h2 }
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
  for (const u of [A, B, C, H1, L, X, D]) await db.query(`insert into auth.users (id) values ($1)`, [u])
})

describe('a new transfer in another wallet', () => {
  it('a member of both wallets records it: settlement in T, transfer in H, H balances move', async () => {
    const w = await setup()
    const before = await balances(B, w.H)
    const r = await withTransfer(A, w, { amount: 2500, note: 'Trip' })
    expect(await setRow(r.settlement_id)).toMatchObject({ wallet_id: w.T, transfer_wallet_id: w.H, transfer_transaction_id: r.transfer_transaction_id, created_by: A, payer_user_id: A, receiver_user_id: B })
    expect(await txRow(r.transfer_transaction_id)).toMatchObject({ wallet_id: w.H, type: 'transfer', account_id: w.h1, destination_account_id: w.h2, created_by: A, category_id: null, paid_by_user_id: null, note: 'Trip' })
    const after = await balances(B, w.H)
    expect(after[w.h1]).toBe(before[w.h1]! - 2500)
    expect(after[w.h2]).toBe(before[w.h2]! + 2500)
    // Bella (payee, member of both, owner of H) records one too; the owner of T records one between two others when also in H
    const byB = await withTransfer(B, w, { payer: A, receiver: B })
    expect((await setRow(byB.settlement_id))!.created_by).toBe(B)
    await join(w.H, C)
    const byOwnerOfT = await withTransfer(A, w, { payer: C, receiver: B })
    expect(await setRow(byOwnerOfT.settlement_id)).toMatchObject({ payer_user_id: C, receiver_user_id: B, created_by: A })
  })

  it('a member of only one of the two wallets, a former member, a non-member and anon are refused; nothing is written', async () => {
    const w = await setup()
    const before = await both(w)
    expect(await code(withTransfer(C, w, { payer: C, receiver: A }))).toBe('22023') // T only: H's accounts look unknown
    expect(await code(withTransfer(L, w, { payer: L, receiver: A }))).toBe('22023') // left H
    expect(await code(withTransfer(H1, w, { payer: A, receiver: B }))).toBe('42501') // H only: not a member of T
    expect(await code(withTransfer(X, w))).toBe('42501')
    expect(await code(withTransfer(null, w))).not.toBeNull()
    // Bella (H owner) cannot record one between two others in T: she is not T's owner
    expect(await code(withTransfer(B, w, { payer: A, receiver: C }))).toBe('42501')
    expect(await both(w)).toBe(before)
  })

  it('refuses accounts split over two wallets and a wallet the caller cannot see; the message never reveals it', async () => {
    const w = await setup()
    const before = await both(w)
    const mine = await wallet(X, 'Xavier')
    const x1 = await acc(X, mine, 'X1')
    const x2 = await acc(X, mine, 'X2')
    for (const [from, to] of [[w.t1, w.h2], [w.h1, w.t2], [x1, x2], [w.h1, w.h1]]) {
      expect(await code(withTransfer(A, w, { from, to }))).toBe('22023')
    }
    const err = await withTransfer(A, w, { from: x1, to: x2 }).catch((e: { message: string }) => e.message)
    expect(err).toBe('choose two different accounts of this wallet')
    expect(await both(w)).toBe(before)
  })

  it('either wallet archived refuses (MW002); a retry with the same id is idempotent, other inputs refused', async () => {
    const w = await setup()
    const id = crypto.randomUUID()
    const first = await withTransfer(A, w, { id })
    const before = await both(w)
    expect(await withTransfer(A, w, { id })).toEqual(first)
    expect(await code(withTransfer(A, w, { id, from: w.h2, to: w.h1 }))).toBe('22023')
    expect(await code(withTransfer(A, w, { id, from: w.t1, to: w.t2 }))).toBe('22023')
    expect(await both(w)).toBe(before)
    await rpc(B, 'public.archive_wallet($1)', [w.H])
    expect(await code(withTransfer(A, w))).toBe('MW002')
    await rpc(B, 'public.unarchive_wallet($1)', [w.H])
    await rpc(A, 'public.archive_wallet($1)', [w.T])
    expect(await code(withTransfer(A, w))).toBe('MW002')
    await rpc(A, 'public.unarchive_wallet($1)', [w.T])
    expect(await both(w)).toBe(before)
  })

  it('the lock holds in the other wallet, also for its owner and a member who recorded nothing', async () => {
    const w = await setup()
    const r = await withTransfer(A, w, { amount: 3000 })
    const id = r.transfer_transaction_id
    const base = { account_id: w.h1, destination_account_id: w.h2, category_id: null, type: 'transfer', amount_minor: 3000, date: '2026-11-03', note: null }
    for (const uid of [A, B]) {
      expect(await code(mutate(uid, id, 'UPDATE', { ...base, amount_minor: 3001 }, await version(id)))).toBe('MW024')
      expect(await code(mutate(uid, id, 'DELETE', null, await version(id)))).toBe('MW024')
    }
    expect(await txRow(id)).toBeDefined()
  })
})

describe('deleting a settlement whose transfer is in another wallet', () => {
  it('the recorder, a member of both, deletes both', async () => {
    const w = await setup()
    const r = await withTransfer(A, w)
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await txRow(r.transfer_transaction_id)).toBeUndefined()
  })

  it('the owner of T who is not allowed in H deletes the settlement; the transfer is kept, unlocked', async () => {
    const w = await setup()
    const r = await withTransfer(B, w) // Bella records it; Alice (T owner) is a plain member of H and did not record the transfer
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await setRow(r.settlement_id)).toBeUndefined()
    expect(await txRow(r.transfer_transaction_id)).toMatchObject({ wallet_id: w.H, type: 'transfer' })
    // an ordinary transfer again: its recorder (H's owner) can delete it
    expect(((await mutate(B, r.transfer_transaction_id, 'DELETE', null, await version(r.transfer_transaction_id)))!.r as { status: string }).status).toBe('APPLIED')
  })

  it('a recorder who left the transfer\'s wallet deletes the settlement; the transfer is kept', async () => {
    const w = await setup()
    await join(w.H, C)
    const r = await withTransfer(C, w, { payer: C, receiver: A })
    await rpc(C, 'public.leave_wallet($1)', [w.H])
    expect(await delSettle(C, r.settlement_id)).toBe(1)
    expect(await txRow(r.transfer_transaction_id)).toBeDefined()
  })

  it('another member of T deletes nothing; the owner of H who may delete it there is refused while H is archived (MW002)', async () => {
    const w = await setup()
    const r = await withTransfer(B, w)
    expect(await delSettle(C, r.settlement_id)).toBe(0)
    await rpc(B, 'public.archive_wallet($1)', [w.H])
    expect(await code(delSettle(B, r.settlement_id))).toBe('MW002')
    expect(await setRow(r.settlement_id)).toBeDefined()
    // Alice, who may not delete it in H, can still delete the settlement: the transfer is kept and H is not written
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await txRow(r.transfer_transaction_id)).toBeDefined()
  })

  it('deleting T keeps the transfer in H; deleting H keeps a plain settlement in T', async () => {
    const w = await setup()
    const r1 = await withTransfer(A, w)
    await as(A, () => db.query(`delete from public.wallets where id = $1`, [w.T]))
    expect(await setRow(r1.settlement_id)).toBeUndefined()
    expect(await txRow(r1.transfer_transaction_id)).toMatchObject({ wallet_id: w.H })

    const w2 = await setup()
    const r2 = await withTransfer(A, w2)
    await as(B, () => db.query(`delete from public.wallets where id = $1`, [w2.H]))
    expect(await txRow(r2.transfer_transaction_id)).toBeUndefined()
    expect(await setRow(r2.settlement_id)).toMatchObject({ wallet_id: w2.T, transfer_transaction_id: null, transfer_wallet_id: null })
    expect(await delSettle(A, r2.settlement_id)).toBe(1)
  })

  it('delete_my_account of the recorder anonymizes both and keeps the link', async () => {
    const w = await setup()
    await join(w.T, D)
    await join(w.H, D)
    const r = await withTransfer(D, w, { payer: D, receiver: A })
    const res = await as(D, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account('{}') as r`))
    expect(res.rows[0]!.r.ok).toBe(true)
    expect(await setRow(r.settlement_id)).toMatchObject({ created_by: null, payer_user_id: null, transfer_transaction_id: r.transfer_transaction_id, transfer_wallet_id: w.H })
    expect(await txRow(r.transfer_transaction_id)).toMatchObject({ created_by: null })
    // T's owner (plain member of H) deletes the settlement: transfer kept; H's owner can then delete it
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await txRow(r.transfer_transaction_id)).toBeDefined()
  })
})

describe('linking a transfer already recorded', () => {
  it('the recorder of a transfer in this wallet or another links it; the settlement takes its date; the transfer is unchanged and locked', async () => {
    const w = await setup()
    const own = await transfer(A, w.h1, w.h2)
    const before = (await txRow(own))!
    const r = await link(A, w, own, { note: 'Paid back' })
    expect(r.transfer_transaction_id).toBe(own)
    const s = (await setRow(r.settlement_id))!
    expect(s).toMatchObject({ wallet_id: w.T, transfer_wallet_id: w.H, transfer_transaction_id: own, note: 'Paid back', created_by: A })
    expect(new Date(s.date as string).toISOString().slice(0, 10)).toBe('2026-10-20')
    expect(await txRow(own)).toEqual(before)
    expect(await code(mutate(A, own, 'DELETE', null, await version(own)))).toBe('MW024')

    const sameWallet = await transfer(B, w.t1, w.t2)
    const r2 = await link(B, w, sameWallet, { payer: A, receiver: B })
    expect(await setRow(r2.settlement_id)).toMatchObject({ transfer_wallet_id: w.T, transfer_transaction_id: sameWallet })
  })

  it('the owner of the transfer\'s wallet links anyone\'s transfer there; a member only their own', async () => {
    const w = await setup()
    const hanas = await transfer(H1, w.h1, w.h2)
    expect(await code(link(A, w, hanas))).toBe('42501') // Alice is a plain member of H
    const r = await link(B, w, hanas) // Bella owns H
    expect((await setRow(r.settlement_id))!.transfer_transaction_id).toBe(hanas)
    const carls = await transfer(C, w.t1, w.t2)
    expect(await code(link(B, w, carls))).toBe('42501') // Bella is a plain member of T
  })

  it('refuses a member of only one wallet, a former member, a non-member and anon; nothing is written', async () => {
    const w = await setup()
    const inH = await transfer(B, w.h1, w.h2)
    const before = await both(w)
    expect(await code(link(C, w, inH, { payer: C, receiver: A }))).toBe('22023') // T only: H's transfer looks unknown
    expect(await code(link(L, w, inH, { payer: L, receiver: A }))).toBe('22023') // left H
    expect(await code(link(H1, w, inH))).toBe('42501') // H only
    expect(await code(link(X, w, inH))).toBe('42501')
    expect(await code(link(null, w, inH))).not.toBeNull()
    expect(await code(link(A, w, crypto.randomUUID()))).toBe('22023')
    expect(await both(w)).toBe(before)
  })

  it('refuses another amount, a non-transfer, a linked transfer and a payment, funding or recurring transfer', async () => {
    const w = await setup()
    const t = await transfer(B, w.h1, w.h2, 5000)
    expect(await code(link(B, w, t, { payer: A, receiver: B, amount: 4999 }))).toBe('22023')
    const expense = crypto.randomUUID()
    const cat = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and kind = 'expense' limit 1`, [w.H])).rows[0]!.id
    await as(B, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 5000, '2026-10-20')`, [expense, w.h1, cat]))
    expect(await code(link(B, w, expense, { payer: A, receiver: B }))).toBe('22023')
    const funding = crypto.randomUUID()
    await db.exec(`set session_replication_role = replica`) // as if a wishlist funding: the link triggers would clear an unknown item id
    await db.query(`insert into public.transactions (id, wallet_id, account_id, destination_account_id, type, amount_minor, date, wishlist_item_id, created_by) values ($1, $5, $2, $3, 'transfer', 5000, '2026-10-20', gen_random_uuid(), $4)`, [funding, w.h1, w.h2, B, w.H])
    await db.exec(`set session_replication_role = origin`)
    expect((await txRow(funding))!.wishlist_item_id).not.toBeNull()
    expect(await code(link(B, w, funding, { payer: A, receiver: B }))).toBe('22023')
    const first = await link(B, w, t, { payer: A, receiver: B })
    expect(await code(link(B, w, t, { payer: A, receiver: B }))).toBe('22023') // already linked
    expect(await setRow(first.settlement_id)).toBeDefined()
  })

  it('is idempotent on the settlement id; other inputs refused; archived wallets refused (MW002)', async () => {
    const w = await setup()
    const t = await transfer(A, w.h1, w.h2)
    const id = crypto.randomUUID()
    const first = await link(A, w, t, { id })
    const before = await both(w)
    expect(await link(A, w, t, { id })).toEqual(first)
    expect(await code(link(A, w, t, { id, note: 'other' }))).toBe('22023')
    expect(await code(link(B, w, t, { id }))).toBe('22023')
    expect(await both(w)).toBe(before)
    const t2 = await transfer(A, w.h1, w.h2)
    const before2 = await both(w)
    await rpc(B, 'public.archive_wallet($1)', [w.H])
    expect(await code(link(A, w, t2))).toBe('MW002')
    await rpc(B, 'public.unarchive_wallet($1)', [w.H])
    await rpc(A, 'public.archive_wallet($1)', [w.T])
    expect(await code(link(A, w, t2))).toBe('MW002')
    await rpc(A, 'public.unarchive_wallet($1)', [w.T])
    expect(await both(w)).toBe(before2)
  })

  it('deleting the settlement deletes the linked transfer when the deleter may, else keeps it', async () => {
    const w = await setup()
    const t = await transfer(A, w.h1, w.h2)
    const r = await link(A, w, t)
    expect(await delSettle(A, r.settlement_id)).toBe(1)
    expect(await txRow(t)).toBeUndefined()

    const hanas = await transfer(H1, w.h1, w.h2)
    const r2 = await link(B, w, hanas) // linked by H's owner
    await setOwner(w.H, H1) // H's ownership moves to Hana; Bella (recorder) is now a plain member of H and not the transfer's recorder
    expect(await delSettle(B, r2.settlement_id)).toBe(1)
    expect(await txRow(hanas)).toBeDefined()
  })
})

describe('who sees the link', () => {
  it('members of the transfer\'s wallet see it; parties only when also members of the settlement\'s wallet', async () => {
    const w = await setup()
    const r = await withTransfer(A, w)
    const forBella = await links(B, w.H)
    expect(forBella).toEqual([{ transfer_transaction_id: r.transfer_transaction_id, payer_user_id: A, receiver_user_id: B, other_wallet: true, settlement_wallet_id: w.T }])
    expect(await links(H1, w.H)).toEqual([{ transfer_transaction_id: r.transfer_transaction_id, payer_user_id: null, receiver_user_id: null, other_wallet: true, settlement_wallet_id: null }])
    expect(await links(C, w.H)).toEqual([]) // not a member of H
    expect(await links(L, w.H)).toEqual([]) // former member of H
    expect(await links(X, w.H)).toEqual([])
    expect(await code(links(null, w.H))).toBe('42501')
    expect(await links(A, w.T)).toEqual([]) // the transfer is not in T
    // a member of T only reads the settlement row but not the transfer or H's accounts
    expect((await as(C, () => db.query(`select id from public.split_settlements where id = $1`, [r.settlement_id]))).rows).toHaveLength(1)
    expect((await as(C, () => db.query(`select id from public.transactions where id = $1`, [r.transfer_transaction_id]))).rows).toHaveLength(0)
    expect((await as(H1, () => db.query(`select id from public.split_settlements where id = $1`, [r.settlement_id]))).rows).toHaveLength(0)
  })

  it('a former member of the settlement wallet gets no wallet and no parties, even when still a member of the transfer wallet', async () => {
    const w = await setup()
    const r = await withTransfer(A, w)
    expect(await links(B, w.H)).toEqual([expect.objectContaining({ settlement_wallet_id: w.T })])
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [w.T, B])
    expect(await links(B, w.H)).toEqual([{ transfer_transaction_id: r.transfer_transaction_id, payer_user_id: null, receiver_user_id: null, other_wallet: true, settlement_wallet_id: null }])
  })

  it('the new columns stay unwritable by clients and the helpers are not callable', async () => {
    const w = await setup()
    const r = await withTransfer(A, w)
    expect(await code(as(A, () => db.query(`update public.split_settlements set transfer_wallet_id = null where id = $1`, [r.settlement_id])))).toBe('42501')
    expect(await code(rpc(A, 'public.assert_settlement_input($1, $2, $3, $4, 1, null)', [w.T, crypto.randomUUID(), A, B]))).toBe('42501')
    expect(await code(rpc(null, 'public.link_settlement_transfer($1, $2, $3, $4, 1, null, $5)', [crypto.randomUUID(), w.T, A, B, crypto.randomUUID()]))).toBe('42501')
  })
})
