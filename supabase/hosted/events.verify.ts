// Hosted verification for spec 12.2 (Events). NOT part of `npm test` (touches the real dev project).
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/events
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs). Made-up amounts only.
// Leftover test users are swept by cleanup.mjs; the wallets are deleted at the end.
import { readFileSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEventService, EventError } from '../../src/features/events/eventService'
import type { ParsedEvent } from '../../src/features/events/events'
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
const tag = `mwevents${Date.now()}`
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
const ev = (start: string, end: string, over: Partial<ParsedEvent> = {}): ParsedEvent => ({ name: `${tag} trip`, start_date: start, end_date: end, limit_minor: 500_000, category_limits: [], cover_accounts: [], cover_categories: [], repeat: null, ...over })
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof EventError ? e.message : String(e)))

let A: U, B: U, C: U, D: U
let WA: string, WB: string, WD: string, food: string, cash: string

beforeAll(async () => {
  ;[A, B, C, D] = [await user('a'), await user('b'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WB = await wallet(A, `${tag} B`)
  WD = await wallet(D, `${tag} D`)
  await join(A, WA, B)
  await join(A, WA, C)
  const left = await C.c.rpc('leave_wallet', { p_wallet_id: WA }) // C is now a former member
  if (left.error) throw left.error
  food = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Food').single()).data!.id
  const a = crypto.randomUUID()
  const r = await A.c.from('accounts').insert({ id: a, wallet_id: WA, name: 'Cash', type: 'cash', opening_balance_minor: 0 })
  if (r.error) throw r.error
  cash = a
})

afterAll(async () => {
  for (const [u, w] of [[A, WA], [A, WB], [D, WD]] as const) if (u) await u.c.from('wallets').delete().eq('id', w)
})

describe('events on the hosted DEV project', () => {
  it('owner creates, reads, edits, ends and deletes; a member reads but cannot write', async () => {
    const svcA = createEventService(A.c)
    const svcB = createEventService(B.c)
    const t = new Date().toISOString().slice(0, 10)
    const day = (n: number) => new Date(Date.parse(t) + n * 86_400_000).toISOString().slice(0, 10)
    const id = await svcA.create(WA, ev(day(-2), day(3), { category_limits: [{ category_id: food, limit_minor: 1_000 }] }))
    const read = await svcB.list(WA)
    expect(read.find((e) => e.id === id)).toMatchObject({ limitMinor: 500_000, categoryLimits: [{ categoryId: food, limitMinor: 1_000 }] })
    expect(await failure(svcB.create(WA, ev(day(20), day(21))))).toMatch(/Only the wallet owner/)
    expect(await failure(svcB.update(id, ev(day(-2), day(3))))).toMatch(/Only the wallet owner/)
    expect(await failure(svcB.endNow(id, t))).toMatch(/Only the wallet owner/)
    expect(await failure(svcB.remove(id))).toMatch(/Only the wallet owner/)
    await svcA.update(id, ev(day(-2), day(4), { name: `${tag} renamed`, limit_minor: 700_000 }))
    expect((await svcA.list(WA)).find((e) => e.id === id)).toMatchObject({ name: `${tag} renamed`, endDate: day(4), categoryLimits: [] })
    await svcA.endNow(id, t)
    expect((await svcA.list(WA)).find((e) => e.id === id)!.endDate).toBe(t)
    const upcoming = await svcA.create(WA, ev(day(10), day(12), { name: `${tag} later` }))
    expect(await failure(svcA.endNow(upcoming, t))).toMatch(/Only an active event/)
    await svcA.remove(upcoming)
    await svcA.remove(id)
    expect((await svcA.list(WA)).filter((e) => e.name.startsWith(tag))).toHaveLength(0)
  })

  it('refuses overlapping dates on create and edit, naming the other event; other wallets are independent', async () => {
    const svc = createEventService(A.c)
    const one = await svc.create(WA, ev('2031-03-10', '2031-03-20', { name: `${tag} Beach` }))
    expect(await failure(svc.create(WA, ev('2031-03-20', '2031-03-25')))).toMatch(/overlap "[^"]*Beach"/) // end == start overlaps
    expect(await failure(svc.create(WA, ev('2031-03-01', '2031-03-10')))).toMatch(/overlap/)
    const two = await svc.create(WA, ev('2031-03-21', '2031-03-25'))
    expect(await failure(svc.update(two, ev('2031-03-20', '2031-03-25')))).toMatch(/overlap/)
    expect(await svc.create(WB, ev('2031-03-10', '2031-03-20'))).toBeTruthy() // another wallet of the same owner
    await svc.remove(one)
    await svc.remove(two)
  })

  it('two concurrent overlapping creates: exactly one wins', async () => {
    const svc = createEventService(A.c)
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => failure(svc.create(WA, ev('2032-05-01', '2032-05-10', { name: `${tag} race${i}` })))))
    expect(results.filter((r) => r === null)).toHaveLength(1)
    expect(results.filter((r) => r !== null).every((r) => /overlap/.test(r!))).toBe(true)
    const left = (await svc.list(WA)).filter((e) => e.startDate === '2032-05-01')
    expect(left).toHaveLength(1)
    await svc.remove(left[0]!.id)
  })

  it('a former member, an outsider and anon see nothing and cannot write', async () => {
    const id = await createEventService(A.c).create(WA, ev('2033-01-01', '2033-01-05'))
    for (const c of [C.c, D.c, anon()]) {
      expect((await c.from('events').select('id').eq('id', id)).data ?? []).toHaveLength(0)
      expect((await c.from('event_category_limits').select('event_id').eq('event_id', id)).data ?? []).toHaveLength(0)
    }
    for (const c of [C.c, D.c]) {
      expect(await failure(createEventService(c).update(id, ev('2033-01-01', '2033-01-06')))).toMatch(/Only the wallet owner/)
      expect(await failure(createEventService(c).remove(id))).toMatch(/Only the wallet owner/)
    }
    expect((await anon().rpc('delete_event', { p_event_id: id })).error).not.toBeNull()
    // no direct writes for anyone, owner included
    expect((await A.c.from('events').update({ name: 'x' }).eq('id', id).select('id')).error).not.toBeNull()
    expect((await A.c.from('events').insert({ wallet_id: WA, name: 'x', start_date: '2034-01-01', end_date: '2034-01-02', limit_minor: 1 })).error).not.toBeNull()
    await createEventService(A.c).remove(id)
  })

  it('category limits: only a top-level expense category of the same wallet', async () => {
    const svc = createEventService(A.c)
    const sub = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Groceries').single()).data!.id
    const income = (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', 'Salary').single()).data!.id
    const other = (await A.c.from('categories').select('id').eq('wallet_id', WB).eq('name', 'Food').single()).data!.id
    for (const category_id of [sub, income, other]) expect(await failure(svc.create(WA, ev('2035-01-01', '2035-01-02', { category_limits: [{ category_id, limit_minor: 5 }] })))).toMatch(/Check the event/)
    expect((await svc.list(WA)).filter((e) => e.startDate === '2035-01-01')).toHaveLength(0)
  })

  it('deleting an event leaves every transaction unchanged; an archived wallet still lets the owner manage events', async () => {
    const svc = createEventService(A.c)
    const id = await svc.create(WA, ev('2036-02-01', '2036-02-05'))
    const tx = crypto.randomUUID()
    const ins = await A.c.from('transactions').insert({ id: tx, type: 'expense', account_id: cash, category_id: food, amount_minor: 1_234, date: '2036-02-02' })
    expect(ins.error).toBeNull()
    const before = (await A.c.from('transactions').select('*').eq('id', tx).single()).data
    await svc.remove(id)
    expect((await A.c.from('transactions').select('*').eq('id', tx).single()).data).toEqual(before)
    // an expense in the event's dates is read through the service the page uses
    const rows = await svc.spending(WA, '2036-02-01', '2036-02-05')
    expect(rows.find((r) => r.id === tx)).toMatchObject({ amount_minor: 1_234, type: 'expense', paid_by_user_id: A.id })

    const kept = await svc.create(WA, ev('2036-03-01', '2036-03-05'))
    const arch = await A.c.rpc('archive_wallet', { p_wallet_id: WA })
    expect(arch.error).toBeNull()
    try {
      const more = await svc.create(WA, ev('2036-04-01', '2036-04-05')) // the owner still manages events
      await svc.update(kept, ev('2036-03-01', '2036-03-06'))
      await svc.remove(more)
      expect(await failure(createEventService(B.c).create(WA, ev('2036-05-01', '2036-05-05')))).toMatch(/Only the wallet owner/)
      expect((await createEventService(B.c).list(WA)).some((e) => e.id === kept)).toBe(true) // still readable
    } finally {
      await A.c.rpc('unarchive_wallet', { p_wallet_id: WA })
    }
    await svc.remove(kept)
  })
})
