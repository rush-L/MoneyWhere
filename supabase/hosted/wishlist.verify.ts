// Hosted verification for spec 9.4 (Wishlist). NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/wishlist
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ItemBoughtError } from '../../src/features/offline/sync/errors'
import { createProfileService } from '../../src/features/profile/profileService'
import { createTransactionService } from '../../src/features/transactions/transactionService'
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
const tag = `mwwish${Date.now()}`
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
async function account(u: U, w: string, name: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const item = (over: Record<string, unknown>) => ({ wallet_id: null, name: `${tag} item`, target_minor: 50_000, funding_account_id: null, category_id: null, target_date: null, note: null, ...over })

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, fund: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  cash = await account(A, WA, 'Cash')
  fund = await account(A, WA, 'Fund')
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (D) await D.c.from('wallets').delete().eq('id', WD)
  for (const u of [A, B]) if (u) await u.c.from('wishlist_items').delete().is('wallet_id', null)
})

describe('wishlist on the hosted DEV project', () => {
  it('a private item is visible only to its creator', async () => {
    const id = await createWishlistService(B.c).create(item({ name: `${tag} private` }))
    expect((await B.c.from('wishlist_items').select('id').eq('id', id)).data).toHaveLength(1)
    for (const c of [A.c, C.c, D.c, anon()]) expect((await c.from('wishlist_items').select('id').eq('id', id)).data ?? []).toHaveLength(0)
    const r = await A.c.from('wishlist_items').update({ name: 'x' }).eq('id', id).select('id')
    expect(r.data ?? []).toHaveLength(0)
  })

  it('a client-supplied id is refused', async () => {
    const r = await B.c.from('wishlist_items').insert({ id: crypto.randomUUID(), ...item({}) })
    expect(r.error).not.toBeNull()
  })

  it('a wallet item: members see and edit; former member, outsider and anon do not; only creator or owner delete', async () => {
    const svcB = createWishlistService(B.c)
    const id = await svcB.create(item({ wallet_id: WA, funding_account_id: fund }))
    expect((await A.c.from('wishlist_items').select('id').eq('id', id)).data).toHaveLength(1)
    await createWishlistService(A.c).update(id, item({ wallet_id: WA, funding_account_id: fund, name: `${tag} edited by owner` }))
    for (const c of [C.c, D.c, anon()]) {
      expect((await c.from('wishlist_items').select('id').eq('id', id)).data ?? []).toHaveLength(0)
      expect((await c.from('wishlist_items').update({ name: 'x' }).eq('id', id).select('id')).data ?? []).toHaveLength(0)
    }
    const other = await createWishlistService(A.c).create(item({ wallet_id: WA, name: `${tag} owner's` }))
    expect((await B.c.from('wishlist_items').delete().eq('id', other).select('id')).data ?? []).toHaveLength(0) // member can't delete another's
    await createWishlistService(A.c).remove(other)
  })

  it('funding transfers count, one purchase per item, link is immutable, wallet locks, deletion keeps the link', async () => {
    const tx = createTransactionService(B.c)
    const id = await createWishlistService(B.c).create(item({ wallet_id: WA, funding_account_id: fund, name: `${tag} funded` }))
    const t1 = crypto.randomUUID()
    await tx.send(t1, B.id, { type: 'transfer', account_id: cash, destination_account_id: fund, category_id: null, amount_minor: 20_000, date: '2026-02-01', note: null, paid_by_user_id: null, wishlist_item_id: id } as never)
    // a withdraw (the funding account is the source) is allowed; a transfer of an outsider's wallet is refused
    const withdraw = await B.c.from('transactions').insert({ id: crypto.randomUUID(), type: 'transfer', account_id: fund, destination_account_id: cash, amount_minor: 1, date: '2026-02-01', wishlist_item_id: id })
    expect(withdraw.error).toBeNull()
    const outsider = await D.c.from('transactions').insert({ id: crypto.randomUUID(), type: 'transfer', account_id: cash, destination_account_id: fund, amount_minor: 1, date: '2026-02-01', wishlist_item_id: id })
    expect(outsider.error).not.toBeNull()
    // the purchase, then a second one from another member
    await tx.send(crypto.randomUUID(), B.id, { type: 'expense', account_id: fund, destination_account_id: null, category_id: (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Food').single()).data!.id, amount_minor: 20_000, date: '2026-02-02', note: null, paid_by_user_id: null, wishlist_item_id: id } as never)
    await expect(createTransactionService(A.c).send(crypto.randomUUID(), A.id, { type: 'expense', account_id: fund, destination_account_id: null, category_id: (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Food').single()).data!.id, amount_minor: 20_000, date: '2026-02-02', note: null, paid_by_user_id: null, wishlist_item_id: id } as never)).rejects.toBeInstanceOf(ItemBoughtError)
    // immutable link, wallet change refused
    expect((await B.c.from('transactions').update({ wishlist_item_id: null }).eq('id', t1)).error).not.toBeNull()
    expect((await B.c.from('wishlist_items').update({ wallet_id: null }).eq('id', id)).error).not.toBeNull()
    // deleting the item never changes its transactions
    await createWishlistService(B.c).remove(id)
    expect((await B.c.from('transactions').select('wishlist_item_id').eq('id', t1).single()).data!.wishlist_item_id).toBe(id)
    // a queued insert for the deleted item is recorded without the link
    const late = crypto.randomUUID()
    await tx.send(late, B.id, { type: 'transfer', account_id: cash, destination_account_id: fund, category_id: null, amount_minor: 1, date: '2026-02-03', note: null, paid_by_user_id: null, wishlist_item_id: id } as never)
    expect((await B.c.from('transactions').select('wishlist_item_id').eq('id', late).single()).data!.wishlist_item_id).toBeNull()
  })

  it('the income declaration is own-only and never exposed to co-members', async () => {
    await createProfileService(B.c).updateIncome(B.id, { net_monthly_income_minor: 1_000_000, work_hours_per_week: 40 })
    const own = await B.c.from('profiles').select('net_monthly_income_minor').eq('id', B.id).single()
    expect(own.data!.net_monthly_income_minor).toBe(1_000_000)
    expect((await A.c.from('profiles').select('net_monthly_income_minor').eq('id', B.id)).data ?? []).toHaveLength(0)
    const members = await A.c.rpc('list_wallet_members', { p_wallet_id: WA })
    expect(JSON.stringify(members.data)).not.toContain('income')
    expect(JSON.stringify(members.data)).not.toContain('1000000')
  })
})
