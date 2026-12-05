// Hosted verification for spec 11.2 (archived categories and colours). NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/category_archive
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCategoryService } from '../../src/features/categories/categoryService'
import { categoryFromRow, CATEGORY_COLUMNS, type CategoryRow } from '../../src/features/categories/category'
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
const tag = `mwcat${Date.now()}`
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
const cat = async (u: U, w: string, name: string) => {
  const { data } = await u.c.from('categories').select(CATEGORY_COLUMNS).eq('wallet_id', w).eq('name', name).single<CategoryRow>()
  return categoryFromRow(data!)
}
const firstOfNextMonth = () => {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 10)
}

let A: U, B: U, C: U, D: U
let WA: string, WD: string, acc: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  acc = crypto.randomUUID()
  const r = await A.c.from('accounts').insert({ id: acc, wallet_id: WA, name: 'Cash', type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (D) await D.c.from('wallets').delete().eq('id', WD)
})

describe('archive and colour on the hosted DEV project', () => {
  it('owner sets a colour and archives; subcategory colour and unknown names are refused', async () => {
    const svc = createCategoryService(A.c)
    const food = await cat(A, WA, 'Food')
    await svc.setColor(food, 'teal')
    expect((await cat(A, WA, 'Food')).color).toBe('teal')
    const sub = await cat(A, WA, 'Coffee')
    expect((await A.c.from('categories').update({ color: 'teal' }).eq('id', sub.id)).error?.code).toBe('23514')
    expect((await A.c.from('categories').update({ color: '#ff0000' }).eq('id', food.id)).error?.code).toBe('23514')
  })

  it('member, former member, other wallet owner and anon cannot archive or colour', async () => {
    const bills = await cat(A, WA, 'Bills')
    for (const c of [B.c, C.c, D.c, anon()]) {
      const r = await c.from('categories').update({ archived_at: new Date().toISOString(), color: 'pink' }).eq('id', bills.id).select('id')
      expect(r.error ? true : r.data!.length === 0).toBe(true)
    }
    const after = await cat(A, WA, 'Bills')
    expect(after.archivedAt).toBeNull()
    expect(after.color).toBeNull()
  })

  it('a budget for a later month blocks the archive (MW004, named); a past-only budget does not', async () => {
    const svc = createCategoryService(A.c)
    const life = await cat(A, WA, 'Lifestyle')
    const past = await A.c.from('budgets').insert({ id: crypto.randomUUID(), wallet_id: WA, category_id: life.id, month: '2026-01-01', amount_minor: 100 })
    expect(past.error).toBeNull()
    const trans = await cat(A, WA, 'Transportation')
    const later = await A.c.from('budgets').insert({ id: crypto.randomUUID(), wallet_id: WA, category_id: trans.id, month: firstOfNextMonth(), amount_minor: 100 })
    expect(later.error).toBeNull()
    await expect(svc.setArchived(trans, true)).rejects.toThrow(/has a budget for/)
    await svc.setArchived(life, true)
    expect((await cat(A, WA, 'Lifestyle')).archivedAt).not.toBeNull()
  })

  it('a live rule on a subcategory blocks archiving its parent; an ended rule does not', async () => {
    const svc = createCategoryService(A.c)
    const bills = await cat(A, WA, 'Bills')
    const water = await cat(A, WA, 'Water')
    const rule = { type: 'expense', amount_minor: 100, account_id: acc, destination_account_id: null, paid_by_user_id: null, note: `${tag} rule`, frequency: 'monthly', interval_count: 1 }
    const live = await B.c.from('recurring_rules').insert({ id: crypto.randomUUID(), ...rule, category_id: water.id, start_date: '2026-01-05', end_date: null })
    expect(live.error).toBeNull()
    const { error } = await A.c.from('categories').update({ archived_at: new Date().toISOString() }).eq('id', bills.id)
    expect(error?.code).toBe('MW004')
    await expect(svc.setArchived(bills, true)).rejects.toThrow(/rule/i)
    const elec = await cat(A, WA, 'Electricity')
    const ended = await B.c.from('recurring_rules').insert({ id: crypto.randomUUID(), ...rule, category_id: elec.id, start_date: '2026-01-05', end_date: '2026-02-05' })
    expect(ended.error).toBeNull()
    await svc.setArchived(elec, true)
    expect((await cat(A, WA, 'Electricity')).archivedAt).not.toBeNull()
  })

  it('a member can still record a transaction with an archived category; unarchive is allowed; duplicate name is refused with the hint', async () => {
    const svc = createCategoryService(A.c)
    const life = await cat(A, WA, 'Lifestyle')
    expect(life.archivedAt).not.toBeNull()
    const tx = await B.c.from('transactions').insert({ id: crypto.randomUUID(), account_id: acc, category_id: life.id, type: 'expense', amount_minor: 100, date: '2026-02-01' })
    expect(tx.error).toBeNull()
    await expect(svc.create(WA, 'lifestyle', null, 'expense')).rejects.toThrow('An archived category has that name. Unarchive it instead.')
    await svc.setArchived(life, false)
    expect((await cat(A, WA, 'Lifestyle')).archivedAt).toBeNull()
  })
})
