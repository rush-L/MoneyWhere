// Hosted verification for spec 9.6 (Split mode, migration 20261113000000_split_mode). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/split_mode
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSplitService, SplitError } from '../../src/features/split/splitService'
import { createTransactionService } from '../../src/features/transactions/transactionService'
import { SPLIT_MEMBER_MESSAGE, SPLIT_SHARES_MESSAGE, SPLIT_TYPE_MESSAGE, SplitRefusedError } from '../../src/features/offline/sync/errors'
import type { NewTransaction } from '../../src/features/transactions/transaction'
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
const tag = `mwsplit${Date.now()}`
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
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof SplitError || e instanceof Error ? e.message : String(e)))
const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string }) =>
  e instanceof SplitRefusedError ? ({ [SPLIT_MEMBER_MESSAGE]: 'MW011', [SPLIT_SHARES_MESSAGE]: 'MW012', [SPLIT_TYPE_MESSAGE]: 'MW013' } as Record<string, string>)[e.message] ?? 'ERR' : e.code ?? 'ERR')

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, food: string

const tx = (split?: NewTransaction['split'], amount = 10_000, over: Partial<NewTransaction> = {}): NewTransaction => ({
  type: 'expense', account_id: cash, destination_account_id: null, category_id: food, amount_minor: amount, date: '2026-12-01', note: tag, ...(split !== undefined ? { split } : {}), ...over,
})
const equal = (amount: number, users: string[]) => ({ method: 'equal' as const, shares: users.map((u, i) => ({ user_id: u, amount_minor: Math.floor(amount / users.length) + (i === 0 ? amount % users.length : 0) })) })
const sharesOf = async (u: U, id: string) => ((await u.c.from('transaction_split_shares').select('user_id, amount_minor').eq('transaction_id', id)).data ?? []) as { user_id: string | null; amount_minor: number }[]
const mutate = (u: U, id: string, version: number, payload: Record<string, unknown>) =>
  u.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'UPDATE', p_transaction_id: id, p_expected_version: version, p_payload: payload })
const base = (over: Record<string, unknown> = {}) => ({ account_id: cash, destination_account_id: null, category_id: food, type: 'expense', amount_minor: 10_000, date: '2026-12-01', note: tag, ...over })
const versionOf = async (u: U, id: string) => ((await u.c.from('transactions').select('version').eq('id', id).single()).data as { version: number }).version

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  cash = await account(A, WA, 'Cash')
  const cats = await A.c.from('categories').select('id, name, kind').eq('wallet_id', WA)
  food = (cats.data as { id: string; kind: string }[]).find((c) => c.kind === 'expense')!.id
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
  // Throwaway users: no wallets left, so each account deletion confirms an empty list.
  for (const u of [A, B, C, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('split mode on the hosted DEV project', () => {
  it('the owner switches the mode; a member, an outsider cannot; nothing existing changes', async () => {
    const before = crypto.randomUUID()
    await createTransactionService(A.c).send(before, A.id, tx())
    const v = await versionOf(A, before)
    expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'split' })).error).toBeNull()
    expect((await A.c.from('wallets').select('mode').eq('id', WA).single()).data).toEqual({ mode: 'split' })
    expect(await versionOf(A, before)).toBe(v)
    expect((await B.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'shared_log' })).error?.code).toBe('42501')
    expect((await D.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'shared_log' })).error?.code).toBe('42501')
    expect((await A.c.from('wallets').update({ mode: 'shared_log' }).eq('id', WA)).error).not.toBeNull() // no column grant
  })
  it('creates an expense and its split in one statement, and a replay of the same id does not duplicate the shares', async () => {
    const id = crypto.randomUUID()
    const svc = createTransactionService(A.c)
    await svc.send(id, A.id, tx(equal(10_000, [A.id, B.id, C.id])))
    await svc.send(id, A.id, tx(equal(10_000, [A.id, B.id, C.id]))) // lost-response replay: a duplicate id counts as already applied
    expect((await sharesOf(B, id)).map((s) => s.amount_minor).sort()).toEqual([3333, 3333, 3334])
    expect((await A.c.from('transactions').select('split_input').eq('id', id).single()).data).toEqual({ split_input: null })
  })
  it('refuses a bad split with the distinct codes, and writes nothing', async () => {
    const svc = createTransactionService(A.c)
    const bad = crypto.randomUUID()
    expect(await code(svc.send(bad, A.id, tx({ method: 'exact', shares: [{ user_id: A.id, amount_minor: 1 }] })))).toBe('MW012')
    expect(await code(svc.send(bad, A.id, tx(equal(10_000, [A.id, D.id]))))).toBe('MW011') // not a member of this wallet
    expect(await code(svc.send(bad, A.id, tx(equal(10_000, [A.id]), 10_000, { type: 'income', category_id: null })))).toBe('MW013')
    expect((await A.c.from('transactions').select('id').eq('id', bad)).data).toEqual([])
  })
  it('edits set, change and remove the split through the versioned RPC; a split-only edit moves the version', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, tx())
    let v = await versionOf(A, id)
    expect((await mutate(A, id, v, base({ split: equal(10_000, [A.id, B.id]) }))).error).toBeNull()
    expect(await versionOf(A, id)).toBe(v + 1)
    v = await versionOf(A, id)
    expect((await mutate(A, id, v, base({ split: null }))).error).toBeNull()
    expect(await sharesOf(A, id)).toEqual([])
    expect((await mutate(B, id, await versionOf(B, id), base({ split: equal(10_000, [A.id]) }))).data).toMatchObject({ status: 'FORBIDDEN' }) // not B's expense
  })
  it('a former member cannot read splits or settlements; a participant who left blocks a changed split but not an unchanged one', async () => {
    const id = crypto.randomUUID()
    await createTransactionService(A.c).send(id, A.id, tx(equal(10_000, [A.id, C.id])))
    expect((await C.c.rpc('leave_wallet', { p_wallet_id: WA })).error).toBeNull()
    expect(await sharesOf(C, id)).toEqual([])
    expect((await C.c.from('split_settlements').select('id').eq('wallet_id', WA)).data ?? []).toEqual([])
    const v = await versionOf(A, id)
    expect((await mutate(A, id, v, base({ note: 'unchanged split', split: equal(10_000, [A.id, C.id]) }))).error).toBeNull()
    expect((await mutate(A, id, await versionOf(A, id), base({ split: { method: 'exact', shares: [{ user_id: A.id, amount_minor: 1 }, { user_id: C.id, amount_minor: 9_999 }] } }))).error?.code).toBe('MW011')
  })
  it('settlements: payer, receiver or owner records; others cannot; recorder or owner deletes; the server sets created_by', async () => {
    const svcA = createSplitService(A.c)
    const svcB = createSplitService(B.c)
    await svcB.record(WA, { payer: B.id, receiver: A.id, amount_minor: 2_500, date: '2026-12-02', note: tag })
    await svcA.record(WA, { payer: B.id, receiver: A.id, amount_minor: 1_000, date: '2026-12-03', note: null })
    expect(await failure(svcB.record(WA, { payer: A.id, receiver: C.id, amount_minor: 100, date: '2026-12-03', note: null }))).toMatch(/only record a settlement you pay or receive/)
    expect(await failure(svcB.record(WA, { payer: B.id, receiver: B.id, amount_minor: 100, date: '2026-12-03', note: null }))).not.toBeNull()
    expect(await failure(svcB.record(WA, { payer: B.id, receiver: A.id, amount_minor: 0, date: '2026-12-03', note: null }))).not.toBeNull()
    expect(await failure(createSplitService(D.c).record(WA, { payer: A.id, receiver: B.id, amount_minor: 100, date: '2026-12-03', note: null }))).not.toBeNull() // outsider
    const rows = await svcA.settlements(WA)
    expect(rows.map((r) => r.created_by).sort()).toEqual([A.id, B.id].sort())
    const mine = rows.find((r) => r.created_by === B.id)!
    expect(await failure(createSplitService(D.c).remove(mine.id))).not.toBeNull()
    await svcB.remove(mine.id)
    await svcA.remove(rows.find((r) => r.created_by === A.id)!.id) // the owner deletes another member's too
    expect(await svcA.settlements(WA)).toEqual([])
  })
  it('settlements are allowed while the wallet is archived; the mode and a split are not', async () => {
    expect((await A.c.rpc('archive_wallet', { p_wallet_id: WA })).error).toBeNull()
    expect((await A.c.rpc('set_wallet_mode', { p_wallet_id: WA, p_mode: 'shared_log' })).error?.code).toBe('MW002')
    expect(await code(createTransactionService(A.c).send(crypto.randomUUID(), A.id, tx(equal(10_000, [A.id]))))).toBe('MW002')
    const svcB = createSplitService(B.c)
    await svcB.record(WA, { payer: B.id, receiver: A.id, amount_minor: 500, date: '2026-12-04', note: null })
    const [s] = await svcB.settlements(WA)
    await svcB.remove(s!.id)
    expect((await A.c.rpc('unarchive_wallet', { p_wallet_id: WA })).error).toBeNull()
  })
  it('an outsider reads nothing of the wallet\'s splits or settlements', async () => {
    expect((await D.c.from('transaction_splits').select('transaction_id').eq('wallet_id', WA)).data ?? []).toEqual([])
    expect((await D.c.from('transaction_split_shares').select('id').eq('wallet_id', WA)).data ?? []).toEqual([])
    expect((await D.c.from('split_settlements').select('id').eq('wallet_id', WA)).data ?? []).toEqual([])
  })
})
