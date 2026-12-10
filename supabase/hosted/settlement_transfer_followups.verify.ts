// Hosted verification for spec 9.6 "Transfer in another wallet" and "Linking a transfer already recorded" (migration
// 20261129000000_settlement_transfer_followups). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/settlement_transfer_followups
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users tagged mwb30…; wallets are deleted, then each user through delete_my_account.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSplitService } from '../../src/features/split/splitService'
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
const tag = `mwb30v${Date.now()}`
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
async function account(u: U, w: string, name: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
async function transfer(u: U, from: string, to: string, amount = 5_000) {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, account_id: from, destination_account_id: to, type: 'transfer', amount_minor: amount, date: '2026-12-01', note: tag })
  if (r.error) throw r.error
  return id
}
const withTransfer = (u: U, o: { payer: string; receiver: string; from: string; to: string }) =>
  u.c.rpc('record_settlement_with_transfer', { p_settlement_id: crypto.randomUUID(), p_wallet_id: WT, p_payer: o.payer, p_receiver: o.receiver, p_amount_minor: 5_000, p_date: '2026-12-05', p_note: tag, p_from_account_id: o.from, p_to_account_id: o.to })
const link = (u: U, o: { payer: string; receiver: string; transfer: string; amount?: number }) =>
  u.c.rpc('link_settlement_transfer', { p_settlement_id: crypto.randomUUID(), p_wallet_id: WT, p_payer: o.payer, p_receiver: o.receiver, p_amount_minor: o.amount ?? 5_000, p_note: null, p_transfer_id: o.transfer })
const txRows = async (u: U, id: string) => (await u.c.from('transactions').select('id, wallet_id').eq('id', id)).data ?? []

// A: owner of T, member of H. B: member of T, owner of H. C: member of T only. H1: member of H only.
let A: U, B: U, C: U, H1: U
let WT: string, WH: string, h1: string, h2: string, t1: string

beforeAll(async () => {
  ;[A, B, C, H1] = [await user('a'), await user('b'), await user('c'), await user('h')]
  WT = await wallet(A, `${tag} Trip`)
  WH = await wallet(B, `${tag} Household`)
  await join(A, WT, B)
  await join(A, WT, C)
  await join(B, WH, A)
  await join(B, WH, H1)
  expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: WT, p_mode: 'split' })).error).toBeNull()
  t1 = await account(A, WT, 'Trip cash')
  h1 = await account(B, WH, 'Joint')
  h2 = await account(B, WH, 'Savings')
})

afterAll(async () => {
  for (const [u, w] of [[A, WT], [B, WH]] as const) if (u && w) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, C, H1]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('settlement transfers in another wallet on the hosted DEV project', () => {
  it('a member of both wallets records one: settlement in T, transfer in H', async () => {
    const r = await withTransfer(A, { payer: A.id, receiver: B.id, from: h1, to: h2 })
    expect(r.error).toBeNull()
    const { settlement_id, transfer_transaction_id } = r.data as { settlement_id: string; transfer_transaction_id: string }
    expect((await A.c.from('split_settlements').select('wallet_id, transfer_wallet_id').eq('id', settlement_id)).data).toEqual([{ wallet_id: WT, transfer_wallet_id: WH }])
    expect(await txRows(B, transfer_transaction_id)).toEqual([{ id: transfer_transaction_id, wallet_id: WH }])
  })
  it('a member of only one wallet is refused, and the message does not reveal the other wallet', async () => {
    expect((await withTransfer(C, { payer: C.id, receiver: A.id, from: h1, to: h2 })).error?.code).toBe('22023')
    expect((await withTransfer(H1, { payer: A.id, receiver: B.id, from: h1, to: h2 })).error?.code).toBe('42501')
    expect((await withTransfer(A, { payer: A.id, receiver: B.id, from: t1, to: h2 })).error?.code).toBe('22023')
  })
  it('the links function shows the lock in H; parties only to members of T; nothing for a non-member', async () => {
    const forB = await createSplitService(B.c).transferLinks(WH)
    expect(forB.length).toBeGreaterThan(0)
    expect(forB.every((l) => l.other_wallet && l.payer_user_id === A.id && l.settlement_wallet_id === WT)).toBe(true)
    const forH1 = await createSplitService(H1.c).transferLinks(WH)
    expect(forH1.every((l) => l.other_wallet && l.payer_user_id === null && l.receiver_user_id === null && l.settlement_wallet_id === null)).toBe(true)
    expect(await createSplitService(C.c).transferLinks(WH)).toEqual([])
    expect((await C.c.from('transactions').select('id').eq('wallet_id', WH)).data).toEqual([])
  })
  it('the lock holds for H\'s owner; T\'s owner who did not record it deletes the settlement and the transfer is kept', async () => {
    const r = await withTransfer(B, { payer: A.id, receiver: B.id, from: h1, to: h2 })
    const { settlement_id, transfer_transaction_id } = r.data as { settlement_id: string; transfer_transaction_id: string }
    const v = ((await B.c.from('transactions').select('version').eq('id', transfer_transaction_id).single()).data as { version: number }).version
    expect((await B.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'DELETE', p_transaction_id: transfer_transaction_id, p_expected_version: v, p_payload: null })).error?.code).toBe('MW024')
    await createSplitService(A.c).remove(settlement_id)
    expect(await txRows(B, transfer_transaction_id)).toHaveLength(1)
  })
  it('linking: own transfer links; a plain member cannot link another\'s; a second link is refused; deleting removes both', async () => {
    const mine = await transfer(A, h1, h2)
    const hanas = await transfer(H1, h1, h2)
    expect((await link(A, { payer: A.id, receiver: B.id, transfer: hanas })).error?.code).toBe('42501')
    expect((await link(A, { payer: A.id, receiver: B.id, transfer: mine, amount: 4_999 })).error?.code).toBe('22023')
    const r = await link(A, { payer: A.id, receiver: B.id, transfer: mine })
    expect(r.error).toBeNull()
    expect((await link(A, { payer: A.id, receiver: B.id, transfer: mine })).error?.code).toBe('22023')
    const { settlement_id } = r.data as { settlement_id: string }
    expect((await A.c.from('split_settlements').select('date').eq('id', settlement_id)).data).toEqual([{ date: '2026-12-01' }])
    await createSplitService(A.c).remove(settlement_id)
    expect(await txRows(A, mine)).toEqual([])
  })
})
