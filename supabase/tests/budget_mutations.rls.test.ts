// Offline budget writes: budgets.version, the budget_mutations ledger and apply_budget_mutation, against real migrations + RLS in PGlite.
import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111' // owner of WA
const B = '22222222-2222-4222-8222-222222222222' // member of WA
const C = '33333333-3333-4333-8333-333333333333' // outsider, owns WC
const D = '44444444-4444-4444-8444-444444444444' // former member of WA
const E = '55555555-5555-4555-8555-555555555555' // owner of a solo wallet (account deletion)
const dir = new URL('../migrations/', import.meta.url)
let db: PGlite
let WA: string
let WC: string
let catSeq = 0

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${uid ? 'authenticated' : 'anon'}`)
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ''])
  try {
    return await fn()
  } finally {
    await db.exec('reset role')
  }
}
const createWallet = (uid: string, name: string) => as(uid, () => db.query<{ id: string }>('select * from public.create_wallet($1)', [name])).then((r) => r.rows[0]!.id)
/** A fresh top-level expense category per call, so tests never collide on the (wallet, category, month) key. */
const newCategory = (wallet: string) =>
  db.query<{ id: string }>(`insert into public.categories (id, wallet_id, name, kind) values (gen_random_uuid(), $1, $2, 'expense') returning id`, [wallet, `Cat ${++catSeq}`]).then((r) => r.rows[0]!.id)

type R = { status: string; version?: number; reason?: string; id?: string }
const create = (cat: string) => ({ category_id: cat, month: '2026-10-01', amount_minor: 800000, rollover: false })
const mutate = (uid: string | null, op: string, id: string, wallet: string, expected: number | null, p: unknown = null, mid = crypto.randomUUID()) =>
  as(uid, () => db.query<{ r: R }>(`select public.apply_budget_mutation($1, $2, $3, $4, $5, $6::jsonb) as r`, [mid, op, id, wallet, expected, p === null ? null : JSON.stringify(p)])).then((r) => r.rows[0]!.r)
const row = (id: string) => db.query<{ amount_minor: string; version: string; rollover: boolean; wallet_id: string }>(`select amount_minor, version, rollover, wallet_id from public.budgets where id = $1`, [id]).then((r) => r.rows[0])
const ledger = (budgetId: string) => db.query(`select 1 from public.budget_mutations where budget_id = $1`, [budgetId]).then((r) => r.rows.length)
/** Creates a budget through the RPC as the owner and returns its id. */
async function made(wallet = WA, uid = A, cat?: string) {
  const id = crypto.randomUUID()
  const r = await mutate(uid, 'CREATE', id, wallet, null, create(cat ?? (await newCategory(wallet))))
  expect(r.status).toBe('APPLIED')
  return id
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
  for (const u of [A, B, C, D, E]) await db.query(`insert into auth.users (id) values ($1)`, [u])
  WA = await createWallet(A, 'Household')
  WC = await createWallet(C, 'Private')
  await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member'), ($1, $3, 'member')`, [WA, B, D])
})

describe('budgets.version', () => {
  it('starts at 1 and every update raises it, also a direct one', async () => {
    const id = await made()
    expect(Number((await row(id))!.version)).toBe(1)
    await as(A, () => db.query(`update public.budgets set amount_minor = 900000 where id = $1`, [id]))
    expect(Number((await row(id))!.version)).toBe(2)
    await as(A, () => db.query(`update public.budgets set rollover = true where id = $1`, [id]))
    expect(Number((await row(id))!.version)).toBe(3)
  })
  it('clients cannot write version', async () => {
    const id = await made()
    await expect(as(A, () => db.query(`update public.budgets set version = 99 where id = $1`, [id]))).rejects.toThrow(/permission denied/)
    await expect(
      as(A, async () => db.query(`insert into public.budgets (id, wallet_id, category_id, month, amount_minor, version) values (gen_random_uuid(), $1, $2, '2026-11-01', 1, 9)`, [WA, await newCategory(WA)])),
    ).rejects.toThrow(/permission denied/)
  })
})

describe('apply_budget_mutation (owner)', () => {
  it('CREATE, UPDATE and DELETE apply; the version is raised by the RPC update', async () => {
    const id = await made()
    expect(await row(id)).toMatchObject({ amount_minor: 800000, version: 1, rollover: false, wallet_id: WA })
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 900000, rollover: true })).toEqual({ status: 'APPLIED', version: 2 })
    expect(await row(id)).toMatchObject({ amount_minor: 900000, version: 2, rollover: true })
    expect(await mutate(A, 'DELETE', id, WA, 2)).toEqual({ status: 'APPLIED', version: 2 })
    expect(await row(id)).toBeUndefined()
    expect(await ledger(id)).toBe(3)
  })
  it('replaying a mutation id is ALREADY_APPLIED and leaves one row', async () => {
    const id = crypto.randomUUID()
    const mid = crypto.randomUUID()
    const p = create(await newCategory(WA))
    expect((await mutate(A, 'CREATE', id, WA, null, p, mid)).status).toBe('APPLIED')
    expect(await mutate(A, 'CREATE', id, WA, null, p, mid)).toEqual({ status: 'ALREADY_APPLIED', version: 1 })
    expect((await db.query(`select 1 from public.budgets where id = $1`, [id])).rows).toHaveLength(1)
    const upd = crypto.randomUUID()
    await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 5, rollover: false }, upd)
    await mutate(A, 'UPDATE', id, WA, 2, { amount_minor: 6, rollover: false }) // a later edit
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 5, rollover: false }, upd)).toEqual({ status: 'ALREADY_APPLIED', version: 2 })
    expect(await row(id)).toMatchObject({ amount_minor: 6, version: 3 })
  })
  it('a CREATE replayed with a new mutation id but the same budget id is ALREADY_APPLIED', async () => {
    const id = crypto.randomUUID()
    const p = create(await newCategory(WA))
    await mutate(A, 'CREATE', id, WA, null, p)
    expect(await mutate(A, 'CREATE', id, WA, null, p)).toEqual({ status: 'ALREADY_APPLIED', version: 1 })
    expect((await db.query(`select 1 from public.budgets where id = $1`, [id])).rows).toHaveLength(1)
  })
  it('a duplicate category and month from another id is CONFLICT duplicate, nothing written', async () => {
    const cat = await newCategory(WA)
    const first = await made(WA, A, cat)
    const other = crypto.randomUUID()
    const ledgerBefore = (await db.query(`select 1 from public.budget_mutations`)).rows.length
    expect(await mutate(A, 'CREATE', other, WA, null, create(cat))).toEqual({ status: 'CONFLICT', reason: 'duplicate', id: first })
    expect(await row(other)).toBeUndefined()
    expect((await db.query(`select 1 from public.budget_mutations`)).rows).toHaveLength(ledgerBefore)
  })
  it('a stale UPDATE and a stale DELETE are CONFLICT version_mismatch; the row is unchanged', async () => {
    const id = await made()
    await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 700000, rollover: false })
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: true })).toEqual({ status: 'CONFLICT', reason: 'version_mismatch', version: 2 })
    expect(await mutate(A, 'DELETE', id, WA, 1)).toEqual({ status: 'CONFLICT', reason: 'version_mismatch', version: 2 })
    expect(await row(id)).toMatchObject({ amount_minor: 700000, version: 2, rollover: false })
  })
  it('an UPDATE of a missing budget is CONFLICT not_found and never recreates it; a DELETE is ALREADY_GONE', async () => {
    const id = crypto.randomUUID()
    expect(await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: false })).toEqual({ status: 'CONFLICT', reason: 'not_found' })
    expect(await mutate(A, 'DELETE', id, WA, 1)).toEqual({ status: 'ALREADY_GONE' })
    expect(await row(id)).toBeUndefined()
  })
  it('a mutation id cannot be reused for another budget', async () => {
    const id = await made()
    const mid = crypto.randomUUID()
    await mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 2, rollover: false }, mid)
    const other = await made()
    await expect(mutate(A, 'UPDATE', other, WA, 1, { amount_minor: 3, rollover: false }, mid)).rejects.toMatchObject({ code: '22023' })
    expect(await row(other)).toMatchObject({ amount_minor: 800000, version: 1 })
  })
  it('bad input is refused: invalid op, missing payload, amount 0, deleted category', async () => {
    const id = await made()
    await expect(mutate(A, 'DROP', id, WA, 1)).rejects.toMatchObject({ code: '22023' })
    await expect(mutate(A, 'UPDATE', id, WA, 1)).rejects.toMatchObject({ code: '22023' })
    await expect(mutate(A, 'UPDATE', id, WA, 1, { amount_minor: 0, rollover: false })).rejects.toMatchObject({ code: '23514' })
    expect(await row(id)).toMatchObject({ amount_minor: 800000, version: 1 })
    const gone = await newCategory(WA)
    await db.query(`delete from public.categories where id = $1`, [gone])
    const nid = crypto.randomUUID()
    await expect(mutate(A, 'CREATE', nid, WA, null, create(gone))).rejects.toMatchObject({ code: '23503' })
    expect(await row(nid)).toBeUndefined()
    expect(await ledger(nid)).toBe(0)
  })
  it('an owner may write budgets in an archived wallet', async () => {
    const W = await createWallet(A, 'Old')
    const cat = await newCategory(W)
    await as(A, () => db.query(`select public.archive_wallet($1)`, [W]))
    const id = crypto.randomUUID()
    expect((await mutate(A, 'CREATE', id, W, null, create(cat))).status).toBe('APPLIED')
    expect((await mutate(A, 'UPDATE', id, W, 1, { amount_minor: 3, rollover: false })).status).toBe('APPLIED')
    expect((await mutate(A, 'DELETE', id, W, 2)).status).toBe('APPLIED')
  })
})

describe('apply_budget_mutation (denied)', () => {
  const nothingWritten = async (id: string, before: unknown) => {
    expect(await row(id)).toEqual(before)
  }
  it('a member is FORBIDDEN and nothing is written', async () => {
    const id = await made()
    const before = await row(id)
    const nid = crypto.randomUUID()
    const cat = await newCategory(WA)
    expect(await mutate(B, 'CREATE', nid, WA, null, create(cat))).toEqual({ status: 'FORBIDDEN' })
    expect((await mutate(B, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: true })).status).toBe('FORBIDDEN')
    expect((await mutate(B, 'DELETE', id, WA, 1)).status).toBe('FORBIDDEN')
    await nothingWritten(id, before)
    expect(await row(nid)).toBeUndefined()
    expect(await ledger(nid)).toBe(0)
    expect(await ledger(id)).toBe(1) // only the owner's create
  })
  it('an outsider is FORBIDDEN and nothing is written', async () => {
    const id = await made()
    const before = await row(id)
    const nid = crypto.randomUUID()
    expect((await mutate(C, 'CREATE', nid, WA, null, create(await newCategory(WA)))).status).toBe('FORBIDDEN')
    expect((await mutate(C, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: true })).status).toBe('FORBIDDEN')
    expect((await mutate(C, 'DELETE', id, WA, 1)).status).toBe('FORBIDDEN')
    await nothingWritten(id, before)
    expect(await row(nid)).toBeUndefined()
  })
  it('a former member is FORBIDDEN and nothing is written', async () => {
    const id = await made()
    const before = await row(id)
    await db.query(`delete from public.wallet_members where wallet_id = $1 and user_id = $2`, [WA, D])
    expect((await mutate(D, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: true })).status).toBe('FORBIDDEN')
    expect((await mutate(D, 'DELETE', id, WA, 1)).status).toBe('FORBIDDEN')
    const nid = crypto.randomUUID()
    expect((await mutate(D, 'CREATE', nid, WA, null, create(await newCategory(WA)))).status).toBe('FORBIDDEN')
    await nothingWritten(id, before)
    expect(await row(nid)).toBeUndefined()
  })
  it('a former owner (ownership transferred away) is FORBIDDEN', async () => {
    const W = await createWallet(C, 'Handover')
    const id = await made(W, C)
    await db.query(`insert into public.wallet_members (wallet_id, user_id, role) values ($1, $2, 'member')`, [W, B])
    await db.query(`update public.wallet_members set role = 'member' where wallet_id = $1 and user_id = $2`, [W, C])
    await db.query(`update public.wallet_members set role = 'owner' where wallet_id = $1 and user_id = $2`, [W, B])
    expect((await mutate(C, 'UPDATE', id, W, 1, { amount_minor: 1, rollover: false })).status).toBe('FORBIDDEN')
    expect(await row(id)).toMatchObject({ amount_minor: 800000, version: 1 })
    expect((await mutate(B, 'UPDATE', id, W, 1, { amount_minor: 1, rollover: false })).status).toBe('APPLIED')
  })
  it('cross-wallet: another wallet\'s owner naming their own wallet finds nothing; naming the victim wallet is FORBIDDEN', async () => {
    const id = await made() // in WA
    const before = await row(id)
    expect(await mutate(C, 'UPDATE', id, WC, 1, { amount_minor: 1, rollover: true })).toEqual({ status: 'CONFLICT', reason: 'not_found' })
    expect(await mutate(C, 'DELETE', id, WC, 1)).toEqual({ status: 'ALREADY_GONE' })
    expect((await mutate(C, 'UPDATE', id, WA, 1, { amount_minor: 1, rollover: true })).status).toBe('FORBIDDEN')
    expect((await mutate(C, 'DELETE', id, WA, 1)).status).toBe('FORBIDDEN')
    await nothingWritten(id, before)
  })
  it('CREATE with a budget id that belongs to another wallet is refused and writes nothing', async () => {
    const id = await made() // in WA
    const cat = await newCategory(WC)
    const r = await mutate(C, 'CREATE', id, WC, null, create(cat))
    expect(r.status).toBe('FORBIDDEN')
    expect((await row(id))!.wallet_id).toBe(WA)
    expect((await db.query(`select 1 from public.budgets where wallet_id = $1 and category_id = $2`, [WC, cat])).rows).toHaveLength(0)
  })
  it('anon cannot execute, nobody signed in is refused', async () => {
    await expect(mutate(null, 'DELETE', crypto.randomUUID(), WA, 1)).rejects.toThrow(/permission denied/)
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`)
    await db.exec('set role authenticated')
    await expect(db.query(`select public.apply_budget_mutation(gen_random_uuid(), 'DELETE', gen_random_uuid(), $1, 1)`, [WA])).rejects.toMatchObject({ code: '42501' })
    await db.exec('reset role')
  })
})

describe('budget_mutations ledger', () => {
  it('is readable only by the user who wrote it and not writable by clients beyond their own insert', async () => {
    const id = await made()
    expect((await as(A, () => db.query(`select 1 from public.budget_mutations where budget_id = $1`, [id]))).rows).toHaveLength(1)
    expect((await as(B, () => db.query(`select 1 from public.budget_mutations where budget_id = $1`, [id]))).rows).toHaveLength(0)
    expect((await as(C, () => db.query(`select 1 from public.budget_mutations where budget_id = $1`, [id]))).rows).toHaveLength(0)
    await expect(as(A, () => db.query(`update public.budget_mutations set applied_version = 1`))).rejects.toThrow(/permission denied/)
    await expect(as(A, () => db.query(`delete from public.budget_mutations`))).rejects.toThrow(/permission denied/)
    await expect(as(null, () => db.query(`select 1 from public.budget_mutations`))).rejects.toThrow(/permission denied/)
    await expect(
      as(A, () => db.query(`insert into public.budget_mutations (mutation_id, user_id, budget_id, wallet_id, op, applied_version) values (gen_random_uuid(), $1, gen_random_uuid(), $2, 'CREATE', 1)`, [B, WA])),
    ).rejects.toThrow(/permission denied/) // user_id is not a granted column
  })
})

describe('delete_my_account with ledger rows', () => {
  it('still works, and the ledger rows go with the user', async () => {
    const W = await createWallet(E, 'Solo')
    const id = await made(W, E)
    await mutate(E, 'UPDATE', id, W, 1, { amount_minor: 5, rollover: false })
    expect(await ledger(id)).toBe(2)
    const r = await as(E, () => db.query<{ r: { ok: boolean } }>(`select public.delete_my_account($1::uuid[]) as r`, [`{${W}}`])).then((x) => x.rows[0]!.r)
    expect(r.ok).toBe(true)
    expect((await db.query(`select 1 from auth.users where id = $1`, [E])).rows).toHaveLength(0)
    expect(await ledger(id)).toBe(0)
    expect(await row(id)).toBeUndefined() // the solo wallet and its budgets went with it
  })
})
