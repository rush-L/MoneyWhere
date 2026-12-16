// Hosted verification for spec 10.1 "Transfer to another wallet" (migration 20261208000000_wallet_transfers). NOT part of `npm test`
// (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/wallet_transfers
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users tagged mwb52…; wallets are deleted, then each user through delete_my_account.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWalletTransferService, WalletTransferConflictError, WalletTransferError } from '../../src/features/walletTransfers/walletTransferService'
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
const tag = `mwb52v${Date.now()}`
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
async function account(u: U, w: string, name: string, type = 'cash') {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type, opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)))
const rec = (u: U, o: { id?: string; from: string; to: string; amount?: number }) =>
  u.c.rpc('record_wallet_transfer', { p_link_id: o.id ?? crypto.randomUUID(), p_from_account_id: o.from, p_to_account_id: o.to, p_amount_minor: o.amount ?? 5_000, p_date: '2026-12-05', p_note: tag })
const pair = async (u: U, link: string) => ((await u.c.from('transactions').select('id, version, amount_minor, wallet_transfer_leg, created_by, destination_account_id, category_id, paid_by_user_id').eq('wallet_transfer_id', link)).data ?? []) as { id: string; version: number; amount_minor: number; wallet_transfer_leg: string }[]
const mutate = async (u: U, op: 'UPDATE' | 'DELETE', id: string, payload: Record<string, unknown> | null = null) => {
  const v = ((await u.c.from('transactions').select('version').eq('id', id).single()).data as { version: number }).version
  return u.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: op, p_transaction_id: id, p_expected_version: v, p_payload: payload })
}
const balance = async (u: U, w: string, acc: string) => Number(((await u.c.rpc('account_summaries', { p_wallet_id: w })).data as { account_id: string; current_balance_minor: number }[]).find((x) => x.account_id === acc)!.current_balance_minor)

let A: U, B: U, C: U, D: U
let WH: string, WT: string, h1: string, t1: string, tCard: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WH = await wallet(A, `${tag} Household`)
  WT = await wallet(B, `${tag} Trip`)
  await join(A, WH, B)
  await join(A, WH, C)
  await join(B, WT, A)
  h1 = await account(A, WH, 'GCash')
  t1 = await account(B, WT, 'BPI')
  tCard = await account(B, WT, 'Visa', 'credit_card')
}, 120_000)

afterAll(async () => {
  for (const [u, w] of [[A, WH], [B, WT]] as const) if (u && w) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, C, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
}, 120_000)

describe('transfers to another wallet on the hosted DEV project', () => {
  it('a member of both wallets records one: two linked rows, both balances move once, a retry records nothing twice', async () => {
    const id = crypto.randomUUID()
    const bh = await balance(A, WH, h1)
    const bt = await balance(B, WT, t1)
    const r = await rec(A, { id, from: h1, to: t1 })
    expect(r.error).toBeNull()
    const again = await rec(A, { id, from: h1, to: t1 })
    expect(again.data).toEqual(r.data)
    expect((await rec(A, { id, from: h1, to: t1, amount: 6_000 })).error?.code).toBe('22023')
    const legs = await pair(A, id)
    expect(legs.map((l) => l.wallet_transfer_leg).sort()).toEqual(['in', 'out'])
    expect(legs.every((l) => l.amount_minor === 5_000 && l.version === 1)).toBe(true)
    expect(await balance(A, WH, h1)).toBe(bh - 5_000)
    expect(await balance(B, WT, t1)).toBe(bt + 5_000)
  })
  it('a member of one wallet, an outsider and the same wallet are refused with the same message; nothing is written', async () => {
    const msgs = new Set<string>()
    for (const [u, from, to] of [[C, h1, t1], [D, h1, t1], [A, h1, h1]] as const) {
      const r = await rec(u, { from, to })
      expect(r.error?.code).toBe('22023')
      msgs.add(r.error!.message)
    }
    expect(msgs.size).toBe(1)
    expect(await failure(createWalletTransferService(C.c).record({ id: crypto.randomUUID(), from_account_id: h1, to_account_id: t1, amount_minor: 100, date: '2026-12-05', note: null }))).toMatch(/Choose one account/)
  })
  it('only the recorder edits and deletes; the owner and the other member cannot; a stale version conflicts; delete removes both', async () => {
    const svcA = createWalletTransferService(A.c)
    const id = crypto.randomUUID()
    expect((await rec(A, { id, from: h1, to: tCard })).error).toBeNull()
    const [first] = await pair(A, id)
    expect(await failure(createWalletTransferService(B.c).update(id, first!.version, { amount_minor: 1, date: '2026-12-06', note: null }))).toMatch(/recorded this transfer/)
    expect(await failure(createWalletTransferService(B.c).remove(id, first!.version))).toMatch(/recorded this transfer/)
    await svcA.update(id, first!.version, { amount_minor: 7_000, date: '2026-12-06', note: tag })
    expect((await pair(A, id)).every((l) => l.amount_minor === 7_000 && l.version === 2)).toBe(true)
    await expect(svcA.update(id, 1, { amount_minor: 9_000, date: '2026-12-06', note: null })).rejects.toBeInstanceOf(WalletTransferConflictError)
    expect((await pair(A, id)).every((l) => l.amount_minor === 7_000)).toBe(true)
    await svcA.remove(id, 2)
    expect(await pair(A, id)).toHaveLength(0)
    await svcA.remove(id, 2) // a retry after a lost response
  })
  it('a direct edit or delete of either row is MW025, also for the recorder and the owners', async () => {
    const id = crypto.randomUUID()
    expect((await rec(A, { id, from: h1, to: t1 })).error).toBeNull()
    const legs = await pair(A, id)
    const payload = { account_id: h1, destination_account_id: null, category_id: null, type: 'transfer', amount_minor: 1, date: '2026-12-05', note: tag }
    for (const leg of legs) {
      expect((await mutate(A, 'UPDATE', leg.id, payload)).error?.code).toBe('MW025')
      expect((await mutate(A, 'DELETE', leg.id)).error?.code).toBe('MW025')
    }
    expect((await mutate(B, 'DELETE', legs.find((l) => l.wallet_transfer_leg === 'in')!.id)).error?.code).toBe('MW025')
  })
  it('the link table is readable by members of both wallets only; a member of one learns nothing of the other wallet', async () => {
    const id = crypto.randomUUID()
    expect((await rec(A, { id, from: h1, to: t1 })).error).toBeNull()
    expect(((await A.c.from('wallet_transfers').select('id').eq('id', id)).data ?? []).length).toBe(1)
    expect(((await C.c.from('wallet_transfers').select('id').eq('id', id)).data ?? []).length).toBe(0)
    expect(((await D.c.from('wallet_transfers').select('id').eq('id', id)).data ?? []).length).toBe(0)
    const infoC = (await createWalletTransferService(C.c).info(WH)).find((x) => x.link_id === id)!
    expect(infoC).toMatchObject({ state: 'one', other_wallet_name: null, other_account_name: null, can_manage: false })
    const infoA = (await createWalletTransferService(A.c).info(WH)).find((x) => x.link_id === id)!
    expect(infoA).toMatchObject({ state: 'both', other_wallet_name: `${tag} Trip`, other_account_name: 'BPI', can_manage: true })
    expect(await failure(createWalletTransferService(D.c).info(WH).then((x) => (x.length ? 'rows' : null)))).toBeNull()
  })
  it('refused while either wallet is archived (MW002)', async () => {
    expect((await B.c.rpc('archive_wallet', { p_wallet_id: WT })).error).toBeNull()
    expect((await rec(A, { from: h1, to: t1 })).error?.code).toBe('MW002')
    expect((await B.c.rpc('unarchive_wallet', { p_wallet_id: WT })).error).toBeNull()
  })
  it('deleting one wallet keeps the other side with its balance; only its recorder can delete it', async () => {
    const WX = await wallet(A, `${tag} Temp`)
    await join(A, WX, B)
    const x1 = await account(A, WX, 'Temp cash')
    const id = crypto.randomUUID()
    expect((await rec(B, { id, from: t1, to: x1 })).error).toBeNull()
    const before = await balance(B, WT, t1)
    expect((await A.c.from('wallets').delete().eq('id', WX)).error).toBeNull()
    const [left] = await pair(B, id)
    expect(left).toMatchObject({ wallet_transfer_leg: 'out' })
    expect(await balance(B, WT, t1)).toBe(before)
    expect(await failure(createWalletTransferService(A.c).remove(id, left!.version))).toMatch(/recorded this transfer/)
    await createWalletTransferService(B.c).remove(id, left!.version)
    expect(await pair(B, id)).toHaveLength(0)
    expect(new WalletTransferError('x')).toBeInstanceOf(Error)
  })
})
