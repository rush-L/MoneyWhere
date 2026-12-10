// Hosted verification for spec 9.4 (Wishlist link and price history, migration 20261125000000). NOT part of `npm test`.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/wishlist_prices
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Tag "mwbxxvi" = batch/26 (cleanup.mjs only matches letters after "mw"). Leftover users are swept by cleanup.mjs.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWishlistService } from '../../src/features/wishlist/wishlistService'
import { assertDevProject } from './guard.mjs'

assertDevProject() // refuses unless .env.local, the linked project and the approved dev list agree

const env = Object.fromEntries(
  readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const URL = env.VITE_SUPABASE_URL!
const KEY = env.VITE_SUPABASE_ANON_KEY!
const tag = `mwbxxvi${Date.now()}`
const PW = `Tx!${Math.random().toString(36).slice(2)}Aa1`
const anon = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
type U = { c: SupabaseClient; id: string }
async function user(n: string): Promise<U> {
  const c = anon()
  const { data, error } = await c.auth.signUp({ email: `reambillo.russel+${tag}${n}@gmail.com`, password: PW })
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
const item = (over: Record<string, unknown>) => ({ wallet_id: null, name: `${tag} item`, target_minor: 50_000, funding_account_id: null, category_id: null, target_date: null, note: null, link: null, ...over })
const ids = (r: { data: { id: string }[] | null }) => (r.data ?? []).map((x) => x.id)

let A: U, B: U, C: U, D: U // A owner of WA; B, C members; C leaves later; D outsider
let WA: string, WD: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (D) await D.c.from('wallets').delete().eq('id', WD)
  for (const u of [A, B]) if (u) await u.c.from('wishlist_items').delete().is('wallet_id', null)
})

describe('wishlist link and price history on the hosted DEV project', () => {
  it('a link is saved through the service, refused for other schemes, and cleared', async () => {
    const svc = createWishlistService(B.c)
    const id = await svc.create(item({ wallet_id: WA, link: 'https://shop.example.com/bike' }))
    expect((await A.c.from('wishlist_items').select('link').eq('id', id).single()).data?.link).toBe('https://shop.example.com/bike')
    const bad = await B.c.from('wishlist_items').update({ link: 'javascript:alert(1)' }).eq('id', id)
    expect(bad.error?.code).toBe('23514')
    await svc.update(id, item({ wallet_id: WA, link: null }))
    expect((await B.c.from('wishlist_items').select('link').eq('id', id).single()).data?.link).toBeNull()
  })

  it('members log and read prices; an outsider and anon see nothing and cannot log', async () => {
    const id = await createWishlistService(A.c).create(item({ wallet_id: WA }))
    await createWishlistService(C.c).logPrice({ item_id: id, price_minor: 47_500, seen_on: '2026-12-01', note: 'Shop' })
    const mine = await C.c.from('wishlist_price_checks').select('id, created_by').eq('item_id', id)
    expect(mine.data).toHaveLength(1)
    expect(mine.data![0]!.created_by).toBe(C.id)
    expect(ids(await B.c.from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(1)
    expect(ids(await D.c.from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(0)
    expect(ids(await anon().from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(0)
    expect((await D.c.from('wishlist_price_checks').insert({ item_id: id, price_minor: 1, seen_on: '2026-12-01' })).error?.code).toBe('42501')
    expect((await B.c.from('wishlist_price_checks').insert({ item_id: id, price_minor: 1, seen_on: '2026-12-01', created_by: A.id })).error).not.toBeNull()
    expect((await B.c.from('wishlist_price_checks').update({ price_minor: 2 }).eq('item_id', id)).error).not.toBeNull()
  })

  it('delete: another plain member cannot; the owner can; a former member loses access', async () => {
    const id = await createWishlistService(A.c).create(item({ wallet_id: WA }))
    await createWishlistService(B.c).logPrice({ item_id: id, price_minor: 49_000, seen_on: '2026-12-02', note: null })
    await createWishlistService(C.c).logPrice({ item_id: id, price_minor: 48_000, seen_on: '2026-12-03', note: null })
    const rows = (await A.c.from('wishlist_price_checks').select('id, created_by').eq('item_id', id)).data!
    const byB = rows.find((r) => r.created_by === B.id)!.id
    const byC = rows.find((r) => r.created_by === C.id)!.id
    await expect(createWishlistService(C.c).removePrice(byB)).rejects.toThrow(/logged this price/)
    const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA })
    if (left.error) throw left.error
    expect(ids(await C.c.from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(0)
    expect(ids(await C.c.from('wishlist_price_checks').delete().eq('id', byC).select('id'))).toHaveLength(0)
    expect(ids(await A.c.from('wishlist_price_checks').select('id').eq('id', byC))).toHaveLength(1) // their entry stays
    await createWishlistService(A.c).removePrice(byC) // owner
    await createWishlistService(B.c).removePrice(byB) // own
    expect(ids(await A.c.from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(0)
  })

  it('entries go with a deleted item', async () => {
    const svc = createWishlistService(B.c)
    const id = await svc.create(item({ wallet_id: WA }))
    await svc.logPrice({ item_id: id, price_minor: 10_000, seen_on: '2026-12-01', note: null })
    await svc.remove(id)
    expect(ids(await A.c.from('wishlist_price_checks').select('id').eq('item_id', id))).toHaveLength(0)
  })
})
