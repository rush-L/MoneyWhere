// Hosted verification for spec 16 (Notifications: co-member activity). NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/notifications
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Read state and last seen live on the device only, so this checks the one server read: the activity query under RLS.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ACTIVITY_COLUMNS, createNotificationService } from '../../src/features/notifications/notificationService'
import { createTransactionService } from '../../src/features/transactions/transactionService'
import type { Wallet } from '../../src/features/wallets/wallet'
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
const tag = `mwnote${Date.now()}`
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
async function account(u: U, w: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name: 'Cash', type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const income = (account_id: string) => ({ type: 'income', account_id, destination_account_id: null, category_id: null, amount_minor: 1_234, date: '2026-02-01', note: `${tag} note`, paid_by_user_id: null }) as never
const asWallet = (id: string) => ({ id, name: `${tag}` }) as unknown as Wallet

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string, since: string
const ids: Record<string, string> = {}

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  cash = await account(A, WA)
  since = new Date(Date.now() - 60_000).toISOString() // a minute of slack for clock skew; every row below is newer
  for (const [k, u] of [['a', A], ['b', B], ['c', C]] as const) {
    ids[k] = crypto.randomUUID()
    await createTransactionService(u.c).send(ids[k], u.id, income(cash))
  }
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member; their row stays
  if (left.error) throw left.error
})

afterAll(async () => {
  if (A) await A.c.from('wallets').delete().eq('id', WA)
  if (D) await D.c.from('wallets').delete().eq('id', WD)
})

describe('notifications (co-member activity) on the hosted DEV project', () => {
  it("the owner sees others' new transactions (member and former member), never their own, with only four columns", async () => {
    const rows = await createNotificationService(A.c).activitySince(A.id, [WA], since)
    expect(rows.map((r) => r.id).sort()).toEqual([ids.b, ids.c].sort())
    for (const r of rows) expect(Object.keys(r).sort()).toEqual(ACTIVITY_COLUMNS.split(', ').sort())
    expect(JSON.stringify(rows)).not.toContain('1234')
    expect(JSON.stringify(rows)).not.toContain('note')
  })

  it('a member sees the owner and the former member, not themself', async () => {
    const rows = await createNotificationService(B.c).activitySince(B.id, [WA], since)
    expect(rows.map((r) => r.id).sort()).toEqual([ids.a, ids.c].sort())
  })

  it('nothing older than last seen is returned', async () => {
    const rows = await createNotificationService(A.c).activitySince(A.id, [WA], new Date(Date.now() + 60_000).toISOString())
    expect(rows).toHaveLength(0)
  })

  it('a former member, an outsider and anon get nothing from the wallet', async () => {
    expect(await createNotificationService(C.c).activitySince(C.id, [WA], since)).toHaveLength(0)
    expect(await createNotificationService(D.c).activitySince(D.id, [WA], since)).toHaveLength(0)
    const r = await anon().from('transactions').select(ACTIVITY_COLUMNS).eq('wallet_id', WA)
    expect(r.data ?? []).toHaveLength(0)
  })

  it('the activity lines group per member and name the former member', async () => {
    const notices = await createNotificationService(A.c).activity(A.id, [asWallet(WA)], since)
    expect(notices).toHaveLength(2)
    expect(JSON.stringify(notices)).toContain('A former member')
  })

  it('created_at is server-set: a client cannot backdate a row to hide it from activity', async () => {
    const r = await B.c.from('transactions').insert({ id: crypto.randomUUID(), type: 'income', account_id: cash, amount_minor: 1, date: '2026-02-01', created_at: '2020-01-01T00:00:00Z' })
    expect(r.error).not.toBeNull()
  })
})
