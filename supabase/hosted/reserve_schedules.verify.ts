// Hosted verification for spec 12.3 (Scheduled reserving, migration 20261112000000_reserve_schedules). NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/reserve_schedules
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NO_SCHEDULE, type NewFund } from '../../src/features/reserved/reserved'
import { createReservedFundService, ReservedFundError } from '../../src/features/reserved/reservedFundService'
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
const tag = `mwsched${Date.now()}`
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
async function account(u: U, w: string, type: string, name: string) {
  const id = crypto.randomUUID()
  const r = await u.c.from('accounts').insert({ id, wallet_id: w, name, type, opening_balance_minor: 0 })
  if (r.error) throw r.error
  return id
}
const SCHED = { schedule_amount_minor: 50_000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null } as const
const fundOf = (account_id: string, over: Partial<NewFund> = {}): NewFund => ({ account_id, name: `${tag} fund`, target_amount_minor: null, target_date: null, note: null, wishlist_item_id: null, event_id: null, ...NO_SCHEDULE, ...over })
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof ReservedFundError ? e.message : String(e)))
const entry = (date: string | null, over: Record<string, unknown> = {}) => ({ kind: 'reserve' as const, amount_minor: 10_000, entry_date: '2026-12-01', note: null, ...(date ? { occurrence_date: date } : {}), ...over })

let A: U, B: U, C: U, D: U
let WA: string, WD: string, cash: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  cash = await account(A, WA, 'cash', 'Cash')
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
})

describe('scheduled reserving on the hosted DEV project', () => {
  it('any member sets, changes and removes a schedule; a partial one is refused by the database', async () => {
    const svcA = createReservedFundService(A.c)
    const svcB = createReservedFundService(B.c)
    const id = await svcA.create(WA, fundOf(cash, SCHED))
    expect((await svcB.list(WA)).find((f) => f.id === id)).toMatchObject({ schedule_amount_minor: 50_000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-12-01', schedule_end_date: null })
    await svcB.update(id, fundOf(cash, { ...SCHED, schedule_frequency: 'weekly', schedule_interval: 2, schedule_end_date: '2027-06-30' })) // a member who did not create the fund
    expect((await svcA.list(WA)).find((f) => f.id === id)).toMatchObject({ schedule_frequency: 'weekly', schedule_interval: 2, schedule_end_date: '2027-06-30' })
    const partial = await A.c.from('reserved_funds').update({ schedule_amount_minor: 100, schedule_frequency: null }).eq('id', id).select('id')
    expect(partial.error?.code).toBe('23514')
    const backwards = await A.c.from('reserved_funds').update({ schedule_end_date: '2026-11-30' }).eq('id', id).select('id')
    expect(backwards.error?.code).toBe('23514')
    await svcA.update(id, fundOf(cash)) // removed
    expect((await svcB.list(WA)).find((f) => f.id === id)).toMatchObject({ schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null })
    await svcA.remove(id)
  })
  it('a reserve entry carries its occurrence date; a second one for it is refused with the user-safe message; a release cannot carry one', async () => {
    const svcA = createReservedFundService(A.c)
    const svcB = createReservedFundService(B.c)
    const id = await svcA.create(WA, fundOf(cash, SCHED))
    await svcA.addEntry(id, entry('2026-12-01'))
    expect(await failure(svcB.addEntry(id, entry('2026-12-01')))).toBe('This reserve was already recorded.')
    await svcB.addEntry(id, entry('2027-01-01'))
    await svcB.addEntry(id, entry(null))
    const rows = (await svcA.listEntries(WA)).filter((e) => e.fund_id === id)
    expect(rows.map((e) => e.occurrence_date ?? null).sort()).toEqual(['2026-12-01', '2027-01-01', null]) // Array.sort puts null after the date strings
    const release = await A.c.from('reserved_fund_entries').insert({ fund_id: id, kind: 'release', amount_minor: 100, entry_date: '2026-12-01', occurrence_date: '2026-12-08' })
    expect(release.error?.code).toBe('23514')
    const move = await A.c.from('reserved_fund_entries').update({ occurrence_date: '2026-12-08' }).eq('fund_id', id).select('id') // never updatable
    expect(move.error ?? move.data?.length === 0).toBeTruthy()
    await svcA.remove(id)
  })
  it('skip and unskip by any member; skip refused when an entry exists; an entry removes a skip', async () => {
    const svcA = createReservedFundService(A.c)
    const svcB = createReservedFundService(B.c)
    const id = await svcA.create(WA, fundOf(cash, SCHED))
    await svcB.skip(id, '2026-12-01')
    await svcA.skip(id, '2026-12-01') // already skipped counts as done
    expect(await svcA.listSkips(WA)).toContainEqual({ fund_id: id, occurrence_date: '2026-12-01' })
    await svcA.unskip(id, '2026-12-01')
    expect((await svcB.listSkips(WA)).filter((k) => k.fund_id === id)).toEqual([])
    await svcA.addEntry(id, entry('2026-12-01'))
    expect(await failure(svcB.skip(id, '2026-12-01'))).toBe('This reserve was already recorded.') // MW010
    await svcB.skip(id, '2027-01-01')
    await svcA.addEntry(id, entry('2027-01-01')) // the entry wins and removes the skip
    expect((await svcA.listSkips(WA)).filter((k) => k.fund_id === id)).toEqual([])
    const spoof = await A.c.from('reserved_fund_skips').insert({ fund_id: id, occurrence_date: '2027-02-01', created_by: B.id })
    expect(spoof.error).not.toBeNull() // created_by is not client-writable
    await svcB.skip(id, '2027-02-01')
    const row = (await A.c.from('reserved_fund_skips').select('wallet_id, created_by').eq('fund_id', id).single()).data as { wallet_id: string; created_by: string }
    expect(row).toEqual({ wallet_id: WA, created_by: B.id })
    await svcA.remove(id) // deleting the fund deletes its skips
    expect(((await A.c.from('reserved_fund_skips').select('fund_id').eq('fund_id', id)).data ?? []).length).toBe(0)
  })
  it('a former member and an outsider can read and write nothing of it', async () => {
    const id = await createReservedFundService(A.c).create(WA, fundOf(cash, SCHED))
    await createReservedFundService(A.c).addEntry(id, entry('2026-12-01'))
    for (const u of [C, D]) {
      const svc = createReservedFundService(u.c)
      expect(await svc.listSkips(WA)).toEqual([])
      expect(await failure(svc.skip(id, '2026-12-08'))).not.toBeNull()
      expect(await failure(svc.skip(id, '2026-12-01'))).not.toBe('This reserve was already recorded.') // no state-dependent answer
      expect(await failure(svc.addEntry(id, entry('2026-12-08')))).not.toBeNull()
      const upd = await u.c.from('reserved_funds').update({ schedule_amount_minor: null, schedule_frequency: null, schedule_interval: null, schedule_start_date: null, schedule_end_date: null }).eq('id', id).select('id')
      expect(upd.data ?? []).toHaveLength(0)
    }
    const kept = (await createReservedFundService(A.c).list(WA)).find((f) => f.id === id)
    expect(kept?.schedule_amount_minor).toBe(50_000)
    await createReservedFundService(A.c).remove(id)
  })
})
