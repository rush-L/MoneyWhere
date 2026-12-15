// Receipts (spec 9.7). Real migrations + RLS in PGlite with a stubbed `auth` schema AND a stubbed `storage` schema
// (buckets + objects with RLS), so the receipts migration creates its bucket and Storage policies here. An "upload" is an
// INSERT into storage.objects as the user, a "read" a SELECT, a "remove" a DELETE: what the Storage API does with the
// caller's JWT. Not provable here: the Storage server itself (size and type limits of the bucket, signed links), which
// supabase/hosted/receipts.verify.ts checks against the DEV project.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { isReceiptsBlock } from '../../src/features/receipts/receiptService'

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
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'no-code')
const errOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string }) => e)

async function mkUser(name: string): Promise<string> {
  const id = uuid()
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `${name}@private.example`, JSON.stringify({ display_name: name })])
  return id
}
interface W { id: string; acc: string; cat: string }
async function setup(owner: string, name = 'W'): Promise<W> {
  const id = await as(owner, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
  const acc = await db.query<{ id: string }>(`insert into public.accounts (id, wallet_id, name, type) values (gen_random_uuid(), $1, 'Cash', 'cash') returning id`, [id]).then((r) => r.rows[0]!.id)
  const cat = await db.query<{ id: string }>(`select id from public.categories where wallet_id = $1 and parent_id is null order by name limit 1`, [id]).then((r) => r.rows[0]!.id)
  return { id, acc, cat }
}
const join = (w: W, uid: string) => db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [w.id, uid])
async function tx(uid: string, w: W): Promise<string> {
  const id = uuid()
  await as(uid, () => db.query(`insert into public.transactions (id, account_id, category_id, type, amount_minor, date) values ($1, $2, $3, 'expense', 1000, '2026-12-01')`, [id, w.acc, w.cat]))
  return id
}
const add = (uid: string | null, txId: string, o: { id?: string; mime?: string; size?: number } = {}) =>
  as(uid, () => db.query<{ r: { id: string; path: string } }>(`select public.add_receipt($1, $2, $3, $4) as r`, [o.id ?? uuid(), txId, o.mime ?? 'image/jpeg', o.size ?? 1000])).then((r) => r.rows[0]!.r)
const upload = (uid: string | null, path: string) => as(uid, () => db.query(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [path]))
const readable = (uid: string | null, path: string) =>
  as(uid, () => db.query(`select 1 from storage.objects where bucket_id = 'receipts' and name = $1`, [path])).then((r) => r.rows.length === 1, () => false)
const removeFile = (uid: string | null, path: string) =>
  as(uid, () => db.query(`delete from storage.objects where bucket_id = 'receipts' and name = $1 returning name`, [path])).then((r) => r.rows.length, () => 0)
const removeRow = (uid: string | null, id: string) => as(uid, () => db.query(`delete from public.receipts where id = $1 returning id`, [id])).then((r) => r.rows.length, () => 0)
const rowsSeen = (uid: string | null, id: string) => as(uid, () => db.query(`select id from public.receipts where id = $1`, [id])).then((r) => r.rows.length, () => 0)
const row = (id: string) => db.query<{ transaction_id: string | null; uploaded_by: string | null; path: string }>(`select * from public.receipts where id = $1`, [id]).then((r) => r.rows[0])
const fileExists = (path: string) => db.query(`select 1 from storage.objects where name = $1`, [path]).then((r) => r.rows.length === 1)
const mutateDelete = async (uid: string, id: string) => {
  const v = await db.query<{ version: string }>(`select version from public.transactions where id = $1`, [id]).then((r) => Number(r.rows[0]!.version))
  return as(uid, () => db.query<{ r: { status: string } }>(`select public.apply_transaction_mutation($1, 'DELETE', $2, $3, null, false) as r`, [uuid(), id, v])).then((r) => r.rows[0]!.r.status)
}
/** add + upload: a stored receipt. */
async function stored(uid: string, txId: string) {
  const r = await add(uid, txId)
  await upload(uid, r.path)
  return r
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
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id), name text not null,
      owner uuid default auth.uid(), unique (bucket_id, name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant select, insert, update, delete on storage.objects to anon, authenticated;
  `)
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) await db.exec(readFileSync(new URL(f, dir), 'utf8'))
}, 60_000)

describe('bucket', () => {
  it('is private with a 2 MB limit and the four types', async () => {
    const b = await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(`select * from storage.buckets where id = 'receipts'`).then((r) => r.rows[0]!)
    expect(b.public).toBe(false)
    expect(Number(b.file_size_limit)).toBe(2097152)
    expect([...b.allowed_mime_types].sort()).toEqual(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
  })
})

describe('add and view', () => {
  it('owner adds to any transaction, member to own only; every member views; outsiders, former members and anon cannot', async () => {
    const O = await mkUser('o'), M = await mkUser('m'), M2 = await mkUser('m2'), X = await mkUser('x')
    const w = await setup(O), wx = await setup(X)
    await join(w, M); await join(w, M2)
    const tO = await tx(O, w), tM = await tx(M, w), tX = await tx(X, wx)

    const rO = await stored(O, tM) // owner on a member's transaction
    const rM = await stored(M, tM)
    expect(rM.path).toBe(`${w.id}/${rM.id}.jpg`)
    expect(await codeOf(add(M, tO))).toBe('42501') // member on the owner's transaction
    expect(await codeOf(add(M2, tM))).toBe('42501') // member on another member's
    expect(await codeOf(add(X, tM))).toBe('MWR05') // outsider: not even visible
    expect(await codeOf(add(O, tX))).toBe('MWR05') // another wallet's transaction
    expect(await codeOf(add(null, tM))).toBe('42501') // anon: no execute grant

    for (const u of [O, M, M2]) {
      expect(await readable(u, rO.path), 'member reads').toBe(true)
      expect(await rowsSeen(u, rO.id)).toBe(1)
    }
    expect(await readable(X, rO.path)).toBe(false)
    expect(await rowsSeen(X, rO.id)).toBe(0)
    expect(await readable(null, rO.path)).toBe(false)

    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [w.id, M2]) // M2 leaves
    expect(await readable(M2, rM.path)).toBe(false)
    expect(await rowsSeen(M2, rM.id)).toBe(0)
    expect(await codeOf(add(M2, tM))).toBe('MWR05')
  })

  it('validates type, size and the per-transaction cap; a retry with the same id is idempotent', async () => {
    const O = await mkUser('o')
    const w = await setup(O)
    const t = await tx(O, w)
    expect(await codeOf(add(O, t, { mime: 'image/gif' }))).toBe('MWR01')
    expect(await codeOf(add(O, t, { mime: 'text/html' }))).toBe('MWR01')
    expect(await codeOf(add(O, t, { size: 2097153 }))).toBe('MWR02')
    expect(await codeOf(add(O, t, { size: 0 }))).toBe('MWR02')
    const id = uuid()
    const a = await add(O, t, { id, mime: 'application/pdf', size: 2097152 })
    expect(a.path.endsWith('.pdf')).toBe(true)
    expect(await add(O, t, { id, mime: 'application/pdf' })).toEqual(a) // lost response retry
    for (let i = 0; i < 4; i++) await add(O, t)
    expect(await codeOf(add(O, t))).toBe('MWR03')
    const t2 = await tx(O, w)
    expect(await codeOf(add(O, t2, { id }))).toBe('23505') // id reused for another transaction
  })

  it('caps a wallet at 100 receipts', async () => {
    const O = await mkUser('o')
    const w = await setup(O)
    for (let i = 0; i < 20; i++) {
      const t = await tx(O, w)
      for (let j = 0; j < 5; j++) await add(O, t)
    }
    expect(await codeOf(add(O, await tx(O, w)))).toBe('MWR04')
  })

  it('a file cannot be uploaded without its record, by someone else, twice, or to another bucket path', async () => {
    const O = await mkUser('o'), M = await mkUser('m')
    const w = await setup(O)
    await join(w, M)
    const t = await tx(O, w)
    expect(await codeOf(upload(O, `${w.id}/${uuid()}.jpg`))).toBe('42501') // no record
    const r = await add(O, t)
    expect(await codeOf(upload(M, r.path))).toBe('42501') // member did not create the record (and may not change the tx)
    expect(await codeOf(upload(O, r.path))).toBe('ok')
    expect(await codeOf(upload(O, r.path))).not.toBe('ok') // never overwritten
    expect(await codeOf(as(O, () => db.query(`update storage.objects set name = name where name = $1`, [r.path])))).toBe('ok')
    expect(await as(O, () => db.query(`update storage.objects set name = 'x' where name = $1 returning 1`, [r.path])).then((q) => q.rows.length)).toBe(0) // no update policy
    expect(await codeOf(as(O, () => db.query(`insert into public.receipts (id, wallet_id, transaction_id, path, mime_type, size_bytes) values ($1, $2, $3, 'p', 'image/jpeg', 1)`, [uuid(), w.id, t])))).toBe('42501') // direct insert revoked
    expect(await codeOf(as(O, () => db.query(`update public.receipts set transaction_id = null where id = $1`, [r.id])))).toBe('42501')
  })
})

describe('remove', () => {
  it('follows the transaction rules; the record only after its file; outsiders and former members cannot', async () => {
    const O = await mkUser('o'), M = await mkUser('m'), M2 = await mkUser('m2'), X = await mkUser('x')
    const w = await setup(O)
    await join(w, M); await join(w, M2)
    const tO = await tx(O, w), tM = await tx(M, w)
    const rO = await stored(O, tO), rM = await stored(M, tM), rM2 = await stored(O, tM)

    expect(await removeFile(M, rO.path)).toBe(0) // member on the owner's transaction
    expect(await removeFile(M2, rM.path)).toBe(0) // another member's
    expect(await removeFile(X, rM.path)).toBe(0)
    expect(await removeFile(null, rM.path)).toBe(0)
    expect(await removeRow(M, rM.id)).toBe(0) // file still there: the record stays
    expect(await removeRow(O, rM.id)).toBe(0)

    expect(await removeFile(M, rM.path)).toBe(1) // own transaction
    expect(await removeRow(X, rM.id)).toBe(0)
    expect(await removeRow(M2, rM.id)).toBe(0)
    expect(await removeRow(M, rM.id)).toBe(1)

    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [w.id, M]) // M removed: former member
    expect(await removeFile(M, rM2.path)).toBe(0)
    expect(await removeFile(O, rM2.path)).toBe(1) // owner, any transaction
    expect(await removeRow(M, rM2.id)).toBe(0)
    expect(await removeRow(O, rM2.id)).toBe(1)
  })

  it('archived wallet: nothing added or removed except by the owner, who may remove', async () => {
    const O = await mkUser('o'), M = await mkUser('m')
    const w = await setup(O)
    await join(w, M)
    const tM = await tx(M, w)
    const r = await stored(M, tM)
    await as(O, () => db.query(`select public.archive_wallet($1)`, [w.id]))
    expect(await codeOf(add(M, tM))).toBe('MW002')
    expect(await codeOf(add(O, tM))).toBe('MW002')
    expect(await readable(M, r.path)).toBe(true)
    expect(await removeFile(M, r.path)).toBe(0)
    expect(await removeFile(O, r.path)).toBe(1)
    expect(await removeRow(M, r.id)).toBe(0)
    expect(await removeRow(O, r.id)).toBe(1)
  })

  it('anonymized transaction (creator null) is owner-only', async () => {
    const O = await mkUser('o'), M = await mkUser('m')
    const w = await setup(O)
    await join(w, M)
    const t = await tx(O, w)
    await db.query(`select set_config('app.account_deletion', 'on', false)`)
    await db.query(`update public.transactions set created_by = null where id = $1`, [t])
    await db.query(`select set_config('app.account_deletion', 'off', false)`)
    expect(await codeOf(add(M, t))).toBe('42501')
    const r = await stored(O, t)
    expect(await removeFile(M, r.path)).toBe(0)
    expect(await removeFile(O, r.path)).toBe(1)
  })
})

describe('deletes', () => {
  it('deleting a transaction detaches its receipts; any member may then clean them up; others may not', async () => {
    const O = await mkUser('o'), M = await mkUser('m'), M2 = await mkUser('m2'), X = await mkUser('x')
    const w = await setup(O)
    await join(w, M); await join(w, M2)
    const tM = await tx(M, w)
    const r = await stored(M, tM)
    expect(await mutateDelete(M, tM)).toBe('APPLIED')
    expect((await row(r.id))!.transaction_id).toBeNull()
    expect(await fileExists(r.path)).toBe(true)
    expect(await codeOf(upload(M, `${w.id}/${uuid()}.jpg`))).toBe('42501')
    expect(await removeFile(X, r.path)).toBe(0)
    expect(await removeRow(M2, r.id)).toBe(0) // file first
    expect(await removeFile(M2, r.path)).toBe(1) // any member, detached
    expect(await removeRow(X, r.id)).toBe(0)
    expect(await removeRow(M2, r.id)).toBe(1)
  })

  it('a wallet with receipt records cannot be deleted; after its receipts are removed it can', async () => {
    const O = await mkUser('o')
    const w = await setup(O)
    const t = await tx(O, w)
    const r = await stored(O, t)
    expect(isReceiptsBlock(await errOf(as(O, () => db.query(`delete from public.wallets where id = $1`, [w.id]))))).toBe(true)
    expect(await db.query(`select 1 from public.transactions where id = $1`, [t]).then((q) => q.rows.length)).toBe(1) // nothing deleted
    expect(await removeFile(O, r.path)).toBe(1)
    expect(await removeRow(O, r.id)).toBe(1)
    expect(await as(O, () => db.query(`delete from public.wallets where id = $1 returning id`, [w.id])).then((q) => q.rows.length)).toBe(1)
  })

  it('account deletion: refused while a sole wallet has receipts; then anonymizes uploaded_by in wallets the user leaves', async () => {
    const O = await mkUser('o'), U = await mkUser('u')
    const shared = await setup(O)
    await join(shared, U)
    const own = await setup(U, 'Own')
    const tS = await tx(U, shared), tOwn = await tx(U, own)
    const rS = await stored(U, tS), rOwn = await stored(U, tOwn)
    const del = () => as(U, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account($1::uuid[]) as r`, [`{${own.id}}`])).then((q) => q.rows[0]!.r)
    expect(isReceiptsBlock(await errOf(del()))).toBe(true)
    expect(await db.query(`select 1 from auth.users where id = $1`, [U]).then((q) => q.rows.length)).toBe(1)
    expect(await removeFile(U, rOwn.path)).toBe(1)
    expect(await removeRow(U, rOwn.id)).toBe(1)
    expect(await del()).toEqual({ ok: true })
    const kept = (await row(rS.id))!
    expect(kept.transaction_id).toBe(tS)
    expect(kept.uploaded_by).toBeNull()
    expect(await readable(O, rS.path)).toBe(true)
    expect(await removeFile(O, rS.path)).toBe(1) // anonymized transaction: owner
  })
})
