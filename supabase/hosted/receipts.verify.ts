// Hosted verification for spec 9.7 receipts (migration 20261203000000_receipts): the real Storage server and its policies.
// NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/receipts
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up files only (a few bytes).
// Throwaway @example.com users (tag mwb34…) are removed at the end through delete_my_account, after their receipts and wallets.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertDevProject } from './guard.mjs'
import { rpcDel } from './mutate'
import { isReceiptsBlock } from '../../src/features/receipts/receiptService'

assertDevProject() // refuses unless .env.local, the linked project and the approved dev list agree

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const URL = env.VITE_SUPABASE_URL!
const KEY = env.VITE_SUPABASE_ANON_KEY!
const tag = `mwb34rcp${Date.now()}`
const PW = `Tx!${Math.random().toString(36).slice(2)}Aa1`
const anon = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
type U = { c: SupabaseClient; id: string }
async function user(n: string): Promise<U> {
  const c = anon()
  const { data, error } = await c.auth.signUp({ email: `moneywhere.test+${tag}${n}@example.com`, password: PW })
  if (error || !data.session) throw new Error(`signup ${n}: ${error?.message ?? 'no session (email confirm on?)'}`)
  return { c, id: data.user!.id }
}
const wallet = async (u: U, name: string) => {
  const { data, error } = await u.c.rpc('create_wallet', { p_name: name })
  if (error) throw error
  return (data as { id: string }).id
}
async function join(owner: U, w: string, u: U) {
  const { data, error } = await owner.c.rpc('create_wallet_invitation', { p_wallet_id: w })
  if (error) throw error
  const r = await u.c.rpc('accept_wallet_invitation', { p_token: (data as { token: string }).token })
  if (r.error) throw r.error
}
interface Kit { w: string; acc: string; cat: string }
const made: [U, string][] = [] // every wallet this suite creates, cleared in afterAll even when a check fails
async function kit(u: U, name: string): Promise<Kit> {
  const w = await wallet(u, name)
  made.push([u, w])
  const acc = crypto.randomUUID()
  const a = await u.c.from('accounts').insert({ id: acc, wallet_id: w, name: 'Cash', type: 'cash', opening_balance_minor: 0 })
  if (a.error) throw a.error
  const cats = (await u.c.from('categories').select('id, kind, parent_id').eq('wallet_id', w)).data as { id: string; kind: string; parent_id: string | null }[]
  return { w, acc, cat: cats.find((c) => c.kind === 'expense' && c.parent_id === null)!.id }
}
async function tx(u: U, k: Kit): Promise<string> {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, account_id: k.acc, category_id: k.cat, type: 'expense', amount_minor: 100, date: '2026-12-01' })
  if (r.error) throw r.error
  return id
}
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])
const addRec = (u: U, t: string, mime = 'image/jpeg', size = JPEG.length) =>
  u.c.rpc('add_receipt', { p_id: crypto.randomUUID(), p_transaction_id: t, p_mime_type: mime, p_size_bytes: size })
async function stored(u: U, t: string): Promise<{ id: string; path: string }> {
  const r = await addRec(u, t)
  if (r.error) throw r.error
  const rec = r.data as { id: string; path: string }
  const up = await u.c.storage.from('receipts').upload(rec.path, new Blob([JPEG], { type: 'image/jpeg' }), { contentType: 'image/jpeg', upsert: false })
  if (up.error) throw up.error
  return rec
}
/** Can this user fetch the file through a signed link? */
async function canRead(u: U | SupabaseClient, path: string): Promise<boolean> {
  const c = 'c' in u ? u.c : u
  const s = await c.storage.from('receipts').createSignedUrl(path, 60)
  if (s.error || !s.data?.signedUrl) return false
  return (await fetch(s.data.signedUrl)).ok
}
const removeFile = async (u: U, path: string) => ((await u.c.storage.from('receipts').remove([path])).data ?? []).length
const removeRow = async (u: U, id: string) => ((await u.c.from('receipts').delete().eq('id', id).select('id')).data ?? []).length

let A: U, M: U, F: U, X: U
let KA: Kit, KX: Kit

beforeAll(async () => {
  ;[A, M, F, X] = [await user('a'), await user('m'), await user('f'), await user('x')]
  KA = await kit(A, `${tag} A`)
  KX = await kit(X, `${tag} X`)
  await join(A, KA.w, M)
  await join(A, KA.w, F)
})

afterAll(async () => {
  for (const [u, w] of made) {
    const rows = ((await u.c.from('receipts').select('id, path').eq('wallet_id', w)).data ?? []) as { id: string; path: string }[]
    if (rows.length) {
      await u.c.storage.from('receipts').remove(rows.map((r) => r.path))
      await u.c.from('receipts').delete().in('id', rows.map((r) => r.id))
    }
    await u.c.from('wallets').delete().eq('id', w)
  }
  for (const u of [A, M, F, X]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('receipts on the hosted DEV project', () => {
  it('the bucket is private: no public link works, signed-out clients read nothing', async () => {
    const t = await tx(A, KA)
    const r = await stored(A, t)
    const pub = A.c.storage.from('receipts').getPublicUrl(r.path).data.publicUrl
    expect((await fetch(pub)).ok).toBe(false)
    expect(await canRead(anon(), r.path)).toBe(false)
    expect(await canRead(A, r.path)).toBe(true)
  })

  it('the bucket refuses a file over 2 MB and a type outside the list', async () => {
    const t = await tx(A, KA)
    const big = await addRec(A, t)
    const p1 = (big.data as { path: string }).path
    const up = await A.c.storage.from('receipts').upload(p1, new Blob([new Uint8Array(2 * 1024 * 1024 + 10)], { type: 'image/jpeg' }), { contentType: 'image/jpeg', upsert: false })
    expect(up.error).not.toBeNull()
    const bad = await A.c.storage.from('receipts').upload(p1, new Blob(['<html></html>'], { type: 'text/html' }), { contentType: 'text/html', upsert: false })
    expect(bad.error).not.toBeNull()
    expect(await removeRow(A, (big.data as { id: string }).id)).toBe(1) // no file stored: the record can go
    expect((await addRec(A, t, 'text/html')).error?.code).toBe('MWR01')
    expect((await addRec(A, t, 'application/pdf', 3 * 1024 * 1024)).error?.code).toBe('MWR02')
  })

  it('every member reads; outsiders and former members do not; members change only their own', async () => {
    const tA = await tx(A, KA), tM = await tx(M, KA)
    const rA = await stored(A, tA), rM = await stored(M, tM)
    expect(await canRead(M, rA.path)).toBe(true)
    expect(await canRead(F, rA.path)).toBe(true)
    expect(await canRead(X, rA.path)).toBe(false)
    expect(((await X.c.from('receipts').select('id').eq('id', rA.id)).data ?? []).length).toBe(0)
    expect((await addRec(M, tA)).error?.code).toBe('42501')
    expect((await addRec(X, tA)).error?.code).toBe('MWR05')
    expect((await addRec(A, await tx(X, KX))).error?.code).toBe('MWR05')
    // A file without its record, or someone else's record, cannot be uploaded; an existing file is never overwritten.
    expect((await M.c.storage.from('receipts').upload(`${KA.w}/${crypto.randomUUID()}.jpg`, new Blob([JPEG]), { contentType: 'image/jpeg' })).error).not.toBeNull()
    expect((await M.c.storage.from('receipts').upload(rA.path, new Blob([JPEG]), { contentType: 'image/jpeg', upsert: true })).error).not.toBeNull()
    expect(await removeFile(M, rA.path)).toBe(0)
    expect(await canRead(A, rA.path)).toBe(true) // still there
    expect(await removeRow(A, rA.id)).toBe(0) // the record stays while its file exists

    expect((await F.c.rpc('leave_wallet', { p_wallet_id: KA.w })).error).toBeNull() // F is now a former member
    expect(await canRead(F, rA.path)).toBe(false)

    expect(await removeFile(M, rM.path)).toBe(1)
    expect(await removeRow(M, rM.id)).toBe(1)
  })

  it('a deleted transaction detaches its receipts; another member cleans them up', async () => {
    const tM = await tx(M, KA)
    const r = await stored(M, tM)
    expect((await rpcDel(M.c, tM)).data).toHaveLength(1)
    const row = ((await A.c.from('receipts').select('transaction_id').eq('id', r.id)).data ?? [])[0] as { transaction_id: string | null }
    expect(row.transaction_id).toBeNull()
    expect(await removeFile(A, r.path)).toBe(1)
    expect(await removeRow(A, r.id)).toBe(1)
  })

  it('a wallet with receipts cannot be deleted until they are removed', async () => {
    const k = await kit(A, `${tag} D`)
    const r = await stored(A, await tx(A, k))
    const del = await A.c.from('wallets').delete().eq('id', k.w).select('id')
    expect(isReceiptsBlock(del.error)).toBe(true) // 23503 on hosted Postgres, naming receipts_wallet_id_fkey
    expect(await removeFile(A, r.path)).toBe(1)
    expect(await removeRow(A, r.id)).toBe(1)
    expect(((await A.c.from('wallets').delete().eq('id', k.w).select('id')).data ?? []).length).toBe(1)
  })
})
