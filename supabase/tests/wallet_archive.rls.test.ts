// Wallet archive (spec section 5). Real migrations + RLS in PGlite with a stubbed `auth` schema.
// Not provable here (single session): true concurrency. The lock choices are explained in the migration header.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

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
const uuid = () => crypto.randomUUID()
const mkUser = async () => {
  const id = uuid()
  await db.query(`insert into auth.users (id) values ($1)`, [id])
  return id
}
const rpc = async <T = unknown>(uid: string | null, sql: string, params: unknown[] = []) =>
  (await as(uid, () => db.query<{ r: T }>(`select ${sql} as r`, params))).rows[0]!.r
const mkWallet = (uid: string, name: string) =>
  as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
const join = (w: string, uid: string) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w, uid])
const archive = (uid: string | null, w: string) => rpc(uid, 'public.archive_wallet($1)', [w])
const unarchive = (uid: string | null, w: string) => rpc(uid, 'public.unarchive_wallet($1)', [w])
const archivedAt = (w: string) => db.query<{ a: string | null }>(`select archived_at::text a from public.wallets where id = $1`, [w]).then((r) => r.rows[0]!.a)
/** SQLSTATE of a rejected call (undefined if it succeeded). */
const codeOf = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string }) => e.code ?? 'no-code')

interface W { id: string; acc: string; cat: string; food: string }
async function setup(owner: string, name: string): Promise<W> {
  const id = await mkWallet(owner, name)
  const acc = (await db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type, opening_balance_minor) values (gen_random_uuid(), $1, 'Cash', 'cash', 100000) returning id`, [id])).rows[0]!.id
  const food = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Food' and parent_id is null`, [id])).rows[0]!.id
  const cat = (await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and name = 'Groceries'`, [id])).rows[0]!.id
  return { id, acc, cat, food }
}
const insertTx = (uid: string, w: W, id = uuid()) =>
  as(uid, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 500, '2026-10-10')`, [id, w.acc, w.cat])).then(() => id)
const payload = (w: W, amount = 700) => ({ type: 'expense', account_id: w.acc, destination_account_id: null, category_id: w.cat, amount_minor: amount, date: '2026-10-10', note: null })
const version = (id: string) => db.query<{ v: string }>(`select version v from public.transactions where id = $1`, [id]).then((r) => (r.rows[0] ? Number(r.rows[0].v) : null))
type R = { status: string }
const mutate = async (uid: string, w: W, op: 'UPDATE' | 'DELETE', id: string, o: { mid?: string; v?: number | null } = {}) =>
  rpc<R>(uid, 'public.apply_transaction_mutation($1, $2, $3, $4, $5::jsonb, false)', [
    o.mid ?? uuid(), op, id, o.v === undefined ? await version(id) : o.v, op === 'UPDATE' ? JSON.stringify(payload(w)) : null,
  ])
const summary = (uid: string, w: string) =>
  as(uid, () => db.query(`select * from public.account_summaries($1)`, [w])).then((r) => JSON.stringify(r.rows))
const state = (w: string) =>
  db.query<{ s: string }>(`select json_build_object(
    'tx', (select json_agg(t order by id) from public.transactions t where wallet_id = $1),
    'budgets', (select json_agg(t order by id) from public.budgets t where wallet_id = $1))::text s`, [w]).then((r) => r.rows[0]!.s)
const openInvites = (w: string) =>
  db.query<{ n: string }>(`select count(*) n from public.wallet_invitations where wallet_id = $1 and accepted_at is null and revoked_at is null`, [w]).then((r) => Number(r.rows[0]!.n))
const isMember = (w: string, u: string) => db.query(`select 1 from public.wallet_members where wallet_id = $1 and user_id = $2`, [w, u]).then((r) => r.rows.length > 0)

let A: string, B: string, C: string, F: string, G: string, H: string, I: string, J: string
let WA: W, WC: W
let tokenOld: string
let tA: string, tB: string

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
  ;[A, B, C, F, G, H, I, J] = await Promise.all(Array.from({ length: 8 }, mkUser))
  WA = await setup(A, 'Household')
  WC = await setup(C, 'Private')
  for (const u of [B, F, G, H, I]) await join(WA.id, u)
  tA = await insertTx(A, WA)
  tB = await insertTx(B, WA)
  await insertTx(C, WC)
  await db.query(`insert into public.budgets (wallet_id, category_id, month, amount_minor) values ($1, $2, '2026-10-01', 5000)`, [WA.id, WA.food])
  await rpc(A, 'public.remove_wallet_member($1, $2)', [WA.id, F]) // F: removed
  await rpc(G, 'public.leave_wallet($1)', [WA.id]) // G: left
  tokenOld = (await rpc<{ token: string }>(A, 'public.create_wallet_invitation($1)', [WA.id])).token
}, 60_000)

describe('who can archive / unarchive', () => {
  it('denied for a member, a non-member, a former member (removed / left), the owner of another wallet and anon', async () => {
    for (const u of [B, J, F, G, C]) {
      expect(await codeOf(archive(u, WA.id)), 'archive').toBe('42501')
      expect(await codeOf(unarchive(u, WA.id)), 'unarchive').toBe('42501')
    }
    expect(await codeOf(archive(null, WA.id))).toBe('42501') // anon: no execute grant
    expect(await codeOf(unarchive(null, WA.id))).toBe('42501')
    expect(await codeOf(archive(A, uuid()))).toBe('42501') // unknown wallet
    expect(await archivedAt(WA.id)).toBeNull()
  })
  it('the owner cannot write archived_at directly (no column grant), even to unarchive', async () => {
    expect(await codeOf(as(A, () => db.query(`update public.wallets set archived_at = now() where id = $1`, [WA.id])))).toBe('42501')
    expect(await archivedAt(WA.id)).toBeNull()
  })
  it('the functions are executable by authenticated only; the internal ones by nobody', async () => {
    const r = await db.query<Record<string, boolean>>(
      `select has_function_privilege('anon', 'public.archive_wallet(uuid)', 'execute') as anon,
              has_function_privilege('public', 'public.unarchive_wallet(uuid)', 'execute') as pub,
              has_function_privilege('authenticated', 'public.archive_wallet(uuid)', 'execute') as a1,
              has_function_privilege('authenticated', 'public.unarchive_wallet(uuid)', 'execute') as a2,
              has_function_privilege('authenticated', 'public.assert_wallet_writable(uuid)', 'execute') as guard,
              has_function_privilege('authenticated', 'public.transactions_guard_archived()', 'execute') as trg`)
    expect(r.rows[0]).toEqual({ anon: false, pub: false, a1: true, a2: true, guard: false, trg: false })
  })
})

describe('archiving', () => {
  let before: string
  let summaryBefore: string
  let stamp: string
  beforeAll(async () => {
    before = await state(WA.id)
    summaryBefore = await summary(A, WA.id)
    expect(await openInvites(WA.id)).toBe(1)
    await archive(A, WA.id)
    stamp = (await archivedAt(WA.id))!
  })
  it('sets archived_at and revokes every open invitation in the same step', async () => {
    expect(stamp).not.toBeNull()
    expect(await openInvites(WA.id)).toBe(0)
  })
  it('is idempotent: repeating it keeps the original timestamp', async () => {
    await archive(A, WA.id)
    expect(await archivedAt(WA.id)).toBe(stamp)
  })
  it('changes no transaction, balance, budget or dashboard figure', async () => {
    expect(await state(WA.id)).toBe(before)
    expect(await summary(A, WA.id)).toBe(summaryBefore)
    expect(await summary(B, WA.id)).toBe(summaryBefore)
  })
  it('everything stays readable for the owner and members', async () => {
    for (const u of [A, B]) {
      expect((await as(u, () => db.query(`select id from public.transactions where wallet_id = $1`, [WA.id]))).rows.length).toBe(2)
      expect((await as(u, () => db.query(`select archived_at from public.wallets where id = $1`, [WA.id]))).rows[0]).toMatchObject({ archived_at: expect.anything() })
    }
  })
})

describe('while archived: blocked (server-enforced) with MW002', () => {
  it('direct transaction insert, owner and member', async () => {
    expect(await codeOf(insertTx(A, WA))).toBe('MW002')
    expect(await codeOf(insertTx(B, WA))).toBe('MW002')
  })
  it('apply_transaction_mutation UPDATE and DELETE: owner, member on own transaction, and with a stale version', async () => {
    expect(await codeOf(mutate(A, WA, 'UPDATE', tA))).toBe('MW002')
    expect(await codeOf(mutate(A, WA, 'DELETE', tA))).toBe('MW002')
    expect(await codeOf(mutate(B, WA, 'UPDATE', tB))).toBe('MW002')
    expect(await codeOf(mutate(B, WA, 'DELETE', tB))).toBe('MW002')
    expect(await codeOf(mutate(B, WA, 'UPDATE', tB, { v: 99 }))).toBe('MW002') // not a CONFLICT
    expect(await version(tA)).toBe(1)
    expect(await version(tB)).toBe(1)
  })
  it('a direct UPDATE (superuser, bypassing the revoked grants) is stopped by the trigger', async () => {
    expect(await codeOf(db.query(`update public.transactions set note = 'x' where id = $1`, [tA]))).toBe('MW002')
  })
  it('replay after a lost response: inserting an id that already exists is still a plain duplicate (23505), not MW002', async () => {
    expect(await codeOf(insertTx(A, WA, tA))).toBe('23505')
  })
  it('a rejected mutation leaves no ledger row, so a retry after unarchive is applied, not "already applied"', async () => {
    const mid = uuid()
    expect(await codeOf(mutate(B, WA, 'UPDATE', tB, { mid }))).toBe('MW002')
    expect((await db.query(`select 1 from public.transaction_mutations where mutation_id = $1`, [mid])).rows.length).toBe(0)
  })
  it('create_wallet_invitation raises MW002 (owner)', async () => {
    expect(await codeOf(rpc(A, 'public.create_wallet_invitation($1)', [WA.id]))).toBe('MW002')
    expect(await openInvites(WA.id)).toBe(0)
  })
  it('accept: a token made before the archive was revoked and answers the generic ok:false; unarchive does not restore it', async () => {
    expect(await rpc(J, 'public.accept_wallet_invitation($1)', [tokenOld])).toEqual({ ok: false })
    expect(await isMember(WA.id, J)).toBe(false)
  })
  it('accept never consumes a still-open token of an archived wallet and gives the same generic answer (defence in depth)', async () => {
    // A token cannot exist through the API while archived; plant one to prove the accept path itself refuses.
    const token = 'ab'.repeat(32)
    await db.query(`insert into public.wallet_invitations (wallet_id, created_by, token_hash) values ($1, $2, sha256(convert_to($3, 'utf8')))`, [WA.id, A, token])
    expect(await rpc(J, 'public.accept_wallet_invitation($1)', [token])).toEqual({ ok: false })
    expect(await isMember(WA.id, J)).toBe(false)
    expect(await openInvites(WA.id)).toBe(1) // token intact, not consumed
    await rpc(A, 'public.revoke_wallet_invitation($1)', [(await db.query<{ id: string }>(`select id from public.wallet_invitations where wallet_id = $1 and revoked_at is null`, [WA.id])).rows[0]!.id])
    expect(await openInvites(WA.id)).toBe(0) // revoke still works while archived
  })
  it('another wallet of the same user is unaffected', async () => {
    const WD = await setup(A, 'Second')
    await insertTx(A, WD)
    await archive(A, WD.id)
    expect(await archivedAt(WA.id)).not.toBeNull()
    expect(await archivedAt(WC.id)).toBeNull()
    await insertTx(C, WC)
    await unarchive(A, WD.id)
  })
})

describe('while archived: still allowed', () => {
  it('owner CRUD on accounts, categories and budgets, and rename', async () => {
    const acc = await as(A, () => db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Bank', 'bank') returning id`, [WA.id])).then((r) => r.rows[0]!.id)
    await as(A, () => db.query(`update public.accounts set name = 'Bank 2' where id = $1`, [acc]))
    await as(A, () => db.query(`delete from public.accounts where id = $1`, [acc]))
    const cat = await as(A, () => db.query<{ id: string }>(`insert into public.categories (id, wallet_id, name) values (gen_random_uuid(), $1, 'Pets') returning id`, [WA.id])).then((r) => r.rows[0]!.id)
    await as(A, () => db.query(`update public.categories set name = 'Pets 2' where id = $1`, [cat]))
    await as(A, () => db.query(`delete from public.categories where id = $1`, [cat]))
    const b = await as(A, () => db.query<{ id: string }>(`select id from public.budgets where wallet_id = $1`, [WA.id])).then((r) => r.rows[0]!.id)
    await as(A, () => db.query(`update public.budgets set amount_minor = 6000 where id = $1`, [b]))
    await as(A, () => db.query(`delete from public.budgets where id = $1`, [b]))
    await as(A, () => db.query(`insert into public.budgets (wallet_id, category_id, month, amount_minor) values ($1, $2, '2026-11-01', 100)`, [WA.id, WA.food]))
    await as(A, () => db.query(`update public.wallets set name = 'Household 2' where id = $1`, [WA.id]))
    expect((await db.query<{ name: string }>(`select name from public.wallets where id = $1`, [WA.id])).rows[0]!.name).toBe('Household 2')
    expect(await archivedAt(WA.id)).not.toBeNull()
  })
  it('remove member and leave', async () => {
    await rpc(A, 'public.remove_wallet_member($1, $2)', [WA.id, H])
    expect(await isMember(WA.id, H)).toBe(false)
    await rpc(I, 'public.leave_wallet($1)', [WA.id])
    expect(await isMember(WA.id, I)).toBe(false)
  })
})

describe('mutation ledger and ownership transfer', () => {
  it('transfers ownership while archived; the new owner can unarchive, the old owner can no longer', async () => {
    await rpc(A, 'public.transfer_wallet_ownership($1, $2)', [WA.id, B])
    expect(await codeOf(unarchive(A, WA.id))).toBe('42501')
    expect(await codeOf(archive(A, WA.id))).toBe('42501')
    expect(await archivedAt(WA.id)).not.toBeNull()
  })
  it('after unarchive a retry of a previously rejected mutation is applied; insert, update and delete all work again', async () => {
    const mid = uuid()
    expect(await codeOf(mutate(A, WA, 'UPDATE', tA, { mid }))).toBe('MW002')
    await unarchive(B, WA.id)
    expect(await archivedAt(WA.id)).toBeNull()
    await unarchive(B, WA.id) // idempotent
    expect((await mutate(A, WA, 'UPDATE', tA, { mid })).status).toBe('APPLIED')
    const n1 = await insertTx(A, WA)
    const n2 = await insertTx(B, WA)
    expect((await mutate(B, WA, 'UPDATE', n2)).status).toBe('APPLIED')
    expect((await mutate(A, WA, 'DELETE', n1)).status).toBe('APPLIED')
    expect((await mutate(B, WA, 'DELETE', n2)).status).toBe('APPLIED')
  })
  it('unarchive did not restore any invitation', async () => {
    expect(await openInvites(WA.id)).toBe(0)
    expect(await rpc(J, 'public.accept_wallet_invitation($1)', [tokenOld])).toEqual({ ok: false })
  })
  it('create_wallet_invitation works again once unarchived', async () => {
    const r = await rpc<{ token: string }>(B, 'public.create_wallet_invitation($1)', [WA.id])
    expect(await rpc(J, 'public.accept_wallet_invitation($1)', [r.token])).toMatchObject({ ok: true, joined: true })
  })
})

describe('deleting while archived', () => {
  it('the owner can delete an archived wallet; its transactions cascade away', async () => {
    const W = await setup(A, 'Doomed')
    await insertTx(A, W)
    await archive(A, W.id)
    await as(A, () => db.query(`delete from public.wallets where id = $1`, [W.id]))
    expect((await db.query(`select 1 from public.wallets where id = $1`, [W.id])).rows.length).toBe(0)
    expect((await db.query(`select 1 from public.transactions where wallet_id = $1`, [W.id])).rows.length).toBe(0)
  })
  it('delete_my_account: a sole owner of an archived wallet is listed in the plan and the wallet goes with the account', async () => {
    const U = await mkUser()
    const W = await setup(U, 'Mine')
    await insertTx(U, W)
    await archive(U, W.id)
    expect(await rpc<{ will_delete: { id: string }[] }>(U, 'public.account_deletion_preview()')).toMatchObject({ will_delete: [{ id: W.id }] })
    expect(await rpc(U, 'public.delete_my_account($1::uuid[])', [`{${W.id}}`])).toEqual({ ok: true })
    expect((await db.query(`select 1 from public.wallets where id = $1`, [W.id])).rows.length).toBe(0)
  })
  it('delete_my_account: a plain member of an archived wallet leaves; their transactions are anonymized, the wallet stays archived', async () => {
    const O = await mkUser(), M = await mkUser()
    const W = await setup(O, 'Shared')
    await join(W.id, M)
    const t = await insertTx(M, W)
    await archive(O, W.id)
    expect(await rpc<{ leaving: { id: string }[] }>(M, 'public.account_deletion_preview()')).toMatchObject({ leaving: [{ id: W.id }] })
    expect(await rpc(M, 'public.delete_my_account($1::uuid[])', ['{}'])).toEqual({ ok: true })
    const row = (await db.query<{ created_by: string | null; paid_by_user_id: string | null }>(`select created_by, paid_by_user_id from public.transactions where id = $1`, [t])).rows[0]!
    expect(row).toEqual({ created_by: null, paid_by_user_id: null })
    expect(await archivedAt(W.id)).not.toBeNull()
  })
  it('delete_my_account: an owner of an archived wallet with other members is still blocked', async () => {
    const O = await mkUser(), M = await mkUser()
    const W = await setup(O, 'Shared 2')
    await join(W.id, M)
    await archive(O, W.id)
    expect(await rpc(O, 'public.delete_my_account($1::uuid[])', ['{}'])).toMatchObject({ ok: false, reason: 'blocked' })
  })
})
