// Hosted verification for spec 9.6 "Settlements with a transfer" (migration 20261123000000_settlement_transfers). NOT part of `npm test`
// (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/settlement_transfers
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Throwaway @example.com users tagged mwb24…; wallets are deleted, then each user through delete_my_account.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSplitService, SplitError } from '../../src/features/split/splitService'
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
const tag = `mwb24v${Date.now()}`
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
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof SplitError || e instanceof Error ? e.message : String(e)))
const rpc = (u: U, args: { id?: string; payer: string; receiver: string; amount?: number; from: string; to: string; wallet?: string }) =>
  u.c.rpc('record_settlement_with_transfer', {
    p_settlement_id: args.id ?? crypto.randomUUID(), p_wallet_id: args.wallet ?? WA, p_payer: args.payer, p_receiver: args.receiver,
    p_amount_minor: args.amount ?? 5_000, p_date: '2026-12-05', p_note: tag, p_from_account_id: args.from, p_to_account_id: args.to,
  })
const mutate = async (u: U, op: 'UPDATE' | 'DELETE', id: string, payload: Record<string, unknown> | null = null) => {
  const v = ((await u.c.from('transactions').select('version').eq('id', id).single()).data as { version: number }).version
  return u.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: op, p_transaction_id: id, p_expected_version: v, p_payload: payload })
}
const txRow = async (u: U, id: string) => (await u.c.from('transactions').select('id, type, amount_minor, date, note, category_id, paid_by_user_id, created_by, account_id, destination_account_id').eq('id', id)).data ?? []
const settlementsOf = async (u: U) => ((await u.c.from('split_settlements').select('id, transfer_transaction_id, created_by').eq('wallet_id', WA)).data ?? []) as { id: string; transfer_transaction_id: string | null; created_by: string }[]

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, bank: string, foreign: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'split' })).error).toBeNull()
  cash = await account(A, WA, 'Cash')
  bank = await account(A, WA, 'Bank', 'bank')
  foreign = await account(D, WD, 'Other')
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u && w) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, C, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('settlements with a transfer on the hosted DEV project', () => {
  it('the payer records one: settlement and transfer together, with the settlement\'s fields and the recorder as creator', async () => {
    const id = crypto.randomUUID()
    const r = await rpc(B, { id, payer: B.id, receiver: A.id, from: cash, to: bank })
    expect(r.error).toBeNull()
    const { settlement_id, transfer_transaction_id } = r.data as { settlement_id: string; transfer_transaction_id: string }
    expect(settlement_id).toBe(id)
    expect(await txRow(A, transfer_transaction_id)).toEqual([{ id: transfer_transaction_id, type: 'transfer', amount_minor: 5_000, date: '2026-12-05', note: tag, category_id: null, paid_by_user_id: null, created_by: B.id, account_id: cash, destination_account_id: bank }])
    // a retry with the same id and inputs returns the same pair and creates nothing new; other inputs are refused
    const again = await rpc(B, { id, payer: B.id, receiver: A.id, from: cash, to: bank })
    expect(again.data).toEqual(r.data)
    expect((await rpc(B, { id, payer: B.id, receiver: A.id, from: cash, to: bank, amount: 6_000 })).error?.code).toBe('22023')
    expect((await A.c.from('transactions').select('id').eq('note', tag).eq('type', 'transfer')).data).toHaveLength(1)
  })
  it('refuses another non-party member, an outsider, and wrong accounts, writing nothing', async () => {
    const before = (await settlementsOf(A)).length
    expect((await rpc(C, { payer: B.id, receiver: A.id, from: cash, to: bank })).error?.code).toBe('42501')
    expect((await rpc(D, { payer: B.id, receiver: A.id, from: cash, to: bank })).error?.code).toBe('42501')
    expect((await rpc(B, { payer: B.id, receiver: A.id, from: cash, to: cash })).error?.code).toBe('22023')
    expect((await rpc(B, { payer: B.id, receiver: A.id, from: cash, to: foreign })).error?.code).toBe('22023')
    expect((await rpc(D, { payer: D.id, receiver: D.id, from: foreign, to: cash, wallet: WD })).error).not.toBeNull()
    expect(await failure(createSplitService(B.c).recordWithTransfer(WA, { id: crypto.randomUUID(), payer: B.id, receiver: A.id, amount_minor: 100, date: '2026-12-05', note: null, from_account_id: cash, to_account_id: foreign }))).toBe('Choose two different accounts of one wallet you belong to.')
    expect((await settlementsOf(A)).length).toBe(before)
  })
  it('the transfer cannot be edited or deleted on its own, by the recorder or the owner', async () => {
    const [s] = (await settlementsOf(A)).filter((x) => x.transfer_transaction_id)
    const t = s!.transfer_transaction_id!
    const payload = { account_id: cash, destination_account_id: bank, category_id: null, type: 'transfer', amount_minor: 1, date: '2026-12-05', note: tag }
    expect((await mutate(B, 'UPDATE', t, payload)).error?.code).toBe('MW024')
    expect((await mutate(B, 'DELETE', t)).error?.code).toBe('MW024')
    expect((await mutate(A, 'DELETE', t)).error?.code).toBe('MW024')
    expect(await txRow(A, t)).toHaveLength(1)
  })
  it('another member cannot delete the settlement; the owner deletes it and its transfer together', async () => {
    const [s] = (await settlementsOf(A)).filter((x) => x.transfer_transaction_id)
    expect(await failure(createSplitService(C.c).remove(s!.id))).not.toBeNull()
    expect(await txRow(A, s!.transfer_transaction_id!)).toHaveLength(1)
    await createSplitService(A.c).remove(s!.id)
    expect(await txRow(A, s!.transfer_transaction_id!)).toEqual([])
    expect((await settlementsOf(A)).find((x) => x.id === s!.id)).toBeUndefined()
  })
  it('the recorder deletes their own; the owner records one between two others', async () => {
    const r = await rpc(A, { payer: B.id, receiver: C.id, from: bank, to: cash })
    expect(r.error).toBeNull()
    const own = await rpc(C, { payer: C.id, receiver: A.id, from: cash, to: bank })
    const { settlement_id, transfer_transaction_id } = own.data as { settlement_id: string; transfer_transaction_id: string }
    await createSplitService(C.c).remove(settlement_id)
    expect(await txRow(A, transfer_transaction_id)).toEqual([])
  })
  it('archived wallet: recording with a transfer and deleting one with a transfer are refused; plain settlements still work', async () => {
    const [linked] = (await settlementsOf(A)).filter((x) => x.transfer_transaction_id)
    expect((await A.c.rpc('archive_wallet', { p_wallet_id: WA })).error).toBeNull()
    try {
      expect((await rpc(B, { payer: B.id, receiver: A.id, from: cash, to: bank })).error?.code).toBe('MW002')
      expect(await failure(createSplitService(A.c).remove(linked!.id))).toMatch(/archived/)
      expect(await txRow(A, linked!.transfer_transaction_id!)).toHaveLength(1)
      const svcB = createSplitService(B.c)
      await svcB.record(WA, { payer: B.id, receiver: A.id, amount_minor: 100, date: '2026-12-06', note: null })
      const plain = (await settlementsOf(B)).find((x) => !x.transfer_transaction_id && x.created_by === B.id)!
      await svcB.remove(plain.id)
    } finally {
      expect((await A.c.rpc('unarchive_wallet', { p_wallet_id: WA })).error).toBeNull()
    }
  })
  it('an outsider reads nothing; deleting the whole wallet removes settlement and transfer without error', async () => {
    expect((await D.c.from('split_settlements').select('id').eq('wallet_id', WA)).data ?? []).toEqual([])
    expect((await A.c.from('wallets').delete().eq('id', WA)).error).toBeNull()
    expect((await A.c.from('wallets').select('id').eq('id', WA)).data).toEqual([])
    WA = ''
  })
})
