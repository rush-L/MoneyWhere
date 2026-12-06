// Hosted verification for spec 12.2 event follow-ups (migration 20261115000000_event_followups): cover, adjustments, who may adjust,
// repeat / Create next. NOT part of `npm test` (touches the real dev project). DO NOT run against production.
// Run: npx vitest run --config supabase/hosted/vitest.hosted.config.ts supabase/hosted/event_followups
// Only app paths are used (anon-key clients that sign up; invitations through the RPCs; the app's own services). Made-up amounts only.
// Throwaway users (@example.com) delete themselves in afterAll through delete_my_account, even when a test failed; leftovers are swept by cleanup.mjs.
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
const tag = `mwevfu${Date.now()}`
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
const ev = (start: string, end: string, over: Partial<ParsedEvent> = {}): ParsedEvent => ({
  name: `${tag} trip`, start_date: start, end_date: end, limit_minor: 500_000, category_limits: [], cover_accounts: [], cover_categories: [], repeat: null, ...over,
})
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof EventError ? e.message : String(e)))
const today = new Date().toISOString().slice(0, 10)
const day = (n: number) => new Date(Date.parse(today) + n * 86_400_000).toISOString().slice(0, 10)
const adjustmentsOf = async (c: SupabaseClient, event: string) => ((await c.from('event_adjustments').select('transaction_id, kind').eq('event_id', event)).data ?? []) as { transaction_id: string; kind: string }[]

let A: U, B: U, M: U, L: U, C: U, D: U
let WA: string, WD: string, food: string, transport: string, groceries: string, salary: string, cash: string, bank: string, cashD: string
const made: string[] = []

async function expense(u: U, account: string, category: string, date: string, amount = 1_234) {
  const id = crypto.randomUUID()
  const r = await u.c.from('transactions').insert({ id, type: 'expense', account_id: account, category_id: category, amount_minor: amount, date })
  if (r.error) throw r.error
  made.push(id)
  return id
}

beforeAll(async () => {
  ;[A, B, M, L, C, D] = [await user('a'), await user('b'), await user('m'), await user('l'), await user('c'), await user('d')]
  WA = await wallet(A, `${tag} A`)
  WD = await wallet(D, `${tag} D`)
  for (const u of [B, M, L]) await join(A, WA, u)
  const left = await L.c.rpc('leave_wallet', { p_wallet_id: WA }) // L is now a former member
  if (left.error) throw left.error
  const cat = async (n: string) => (await A.c.from('categories').select('id').eq('wallet_id', WA).eq('name', n).single()).data!.id as string
  ;[food, transport, groceries, salary] = [await cat('Food'), await cat('Transportation'), await cat('Groceries'), await cat('Salary')]
  const acc = async (c: SupabaseClient, w: string, name: string) => {
    const id = crypto.randomUUID()
    const r = await c.from('accounts').insert({ id, wallet_id: w, name, type: 'cash', opening_balance_minor: 0 })
    if (r.error) throw r.error
    return id
  }
  cash = await acc(A.c, WA, 'Cash')
  bank = await acc(A.c, WA, 'Bank')
  cashD = await acc(D.c, WD, 'Cash')
})

afterAll(async () => {
  // The users delete themselves even when a test failed: wallets first (an owner with other members cannot delete the account), then each account.
  for (const [u, w] of [[A, WA], [D, WD]] as const) if (u && w) await u.c.from('wallets').delete().eq('id', w)
  for (const u of [A, B, M, L, C, D]) if (u) await u.c.rpc('delete_my_account', { p_confirmed_wallet_ids: [] })
})

describe('event follow-ups on the hosted DEV project', () => {
  it('cover: stored, validated, and a covered account or category cannot be deleted (the message names the event)', async () => {
    const svc = createEventService(A.c)
    const id = await svc.create(WA, ev(day(40), day(45), { name: `${tag} Beach`, cover_accounts: [cash], cover_categories: [food] }))
    expect((await svc.list(WA)).find((e) => e.id === id)).toMatchObject({ coverAccountIds: [cash], coverCategoryIds: [food] })
    expect(await failure(svc.create(WA, ev(day(50), day(51), { cover_categories: [groceries] })))).toMatch(/Check the event/) // a subcategory
    expect(await failure(svc.create(WA, ev(day(50), day(51), { cover_categories: [salary] })))).toMatch(/Check the event/) // an income category
    expect(await failure(svc.create(WA, ev(day(50), day(51), { cover_accounts: [cashD] })))).toMatch(/Check the event/) // another wallet's account
    expect(await failure(svc.create(WA, ev(day(50), day(51), { cover_categories: [food], category_limits: [{ category_id: transport, limit_minor: 5 }] })))).toMatch(/Check the event/) // limit outside the cover
    const del = await A.c.from('accounts').delete().eq('id', cash)
    expect(del.error?.code).toBe('23503')
    expect(await svc.inUseMessage('account', cash)).toMatch(/Beach/)
    expect(await svc.inUseMessage('category', food)).toMatch(/Beach/)
    await svc.remove(id)
    expect(await svc.inUseMessage('account', cash)).toBeNull()
  })

  it('adjustments: add outside the dates, move, exclude, remove, include again; refusals', async () => {
    const svc = createEventService(A.c)
    const e1 = await svc.create(WA, ev(day(60), day(62), { name: `${tag} One` }))
    const e2 = await svc.create(WA, ev(day(70), day(72), { name: `${tag} Two` }))
    const flight = await expense(A, cash, transport, day(-30))
    await svc.addExpense(e1, flight)
    expect(await failure(svc.addExpense(e1, flight))).toMatch(/already added/)
    expect(await failure(svc.excludeExpense(e2, flight))).toMatch(/Remove it from there first/)
    await svc.addExpense(e2, flight) // moves
    expect(await adjustmentsOf(A.c, e1)).toEqual([])
    expect(await adjustmentsOf(A.c, e2)).toEqual([{ transaction_id: flight, kind: 'added' }])
    await svc.removeAdjustment(e2, flight)
    const inside = await expense(A, cash, food, day(61))
    await svc.excludeExpense(e1, inside)
    expect(await adjustmentsOf(A.c, e1)).toEqual([{ transaction_id: inside, kind: 'excluded' }])
    await svc.removeAdjustment(e1, inside)
    // income, a transfer and another wallet's expense are refused
    const income = crypto.randomUUID()
    const ins = await A.c.from('transactions').insert({ id: income, type: 'income', account_id: cash, category_id: null, amount_minor: 5_000, date: day(61) })
    expect(ins.error).toBeNull()
    made.push(income)
    const foreign = crypto.randomUUID()
    const fc = (await D.c.from('categories').select('id').eq('wallet_id', WD).eq('name', 'Food').single()).data!.id as string
    expect((await D.c.from('transactions').insert({ id: foreign, type: 'expense', account_id: cashD, category_id: fc, amount_minor: 100, date: day(61) })).error).toBeNull()
    for (const id of [income, foreign, crypto.randomUUID()]) {
      expect(await failure(svc.addExpense(e1, id))).toMatch(/Only an expense of this wallet/)
      expect(await failure(svc.excludeExpense(e1, id))).toMatch(/Only an expense of this wallet/)
    }
    await svc.remove(e1)
    await svc.remove(e2)
  })

  it('a transaction delete and an event delete remove their adjustments; the transaction is never changed by an adjustment', async () => {
    const svc = createEventService(A.c)
    const e = await svc.create(WA, ev(day(80), day(82)))
    const t = await expense(A, cash, food, day(-5))
    const before = (await A.c.from('transactions').select('*').eq('id', t).single()).data
    await svc.addExpense(e, t)
    expect((await A.c.from('transactions').select('*').eq('id', t).single()).data).toEqual(before)
    const del = await A.c.rpc('apply_transaction_mutation', { p_mutation_id: crypto.randomUUID(), p_op: 'DELETE', p_transaction_id: t, p_expected_version: (before as { version: number }).version, p_payload: null, p_own_only: false })
    expect(del.error).toBeNull()
    expect(await adjustmentsOf(A.c, e)).toEqual([])
    const t2 = await expense(A, cash, food, day(-6))
    await svc.addExpense(e, t2)
    await svc.remove(e)
    expect(await adjustmentsOf(A.c, e)).toEqual([])
    expect((await A.c.from('transactions').select('id').eq('id', t2)).data).toHaveLength(1)
  })

  it('who may adjust: owner, an allowed member, an ungranted member, a former member, an outsider and anon', async () => {
    const svc = createEventService(A.c)
    const e = await svc.create(WA, ev(day(90), day(92)))
    const t = await expense(A, cash, food, day(91))
    expect(await failure(createEventService(M.c).excludeExpense(e, t))).toMatch(/Only the wallet owner, or a member the owner allowed/)
    expect(await failure(createEventService(L.c).excludeExpense(e, t))).toMatch(/Only the wallet owner, or a member the owner allowed/)
    expect(await failure(createEventService(C.c).excludeExpense(e, t))).toMatch(/Only the wallet owner, or a member the owner allowed/)
    expect((await anon().rpc('exclude_event_expense', { p_event_id: e, p_transaction_id: t })).error).not.toBeNull()
    expect(await failure(createEventService(B.c).setAdjuster(WA, B.id, true))).toMatch(/Only the wallet owner/) // a member cannot grant themselves
    await svc.setAdjuster(WA, B.id, true)
    expect(await createEventService(M.c).adjusters(WA)).toEqual([B.id]) // every member reads who may adjust
    expect(await createEventService(C.c).adjusters(WA)).toEqual([]) // an outsider reads nothing
    await createEventService(B.c).excludeExpense(e, t)
    await createEventService(B.c).removeAdjustment(e, t)
    expect(await failure(createEventService(B.c).update(e, ev(day(90), day(93))))).toMatch(/Only the wallet owner/) // still cannot change the event
    await svc.setAdjuster(WA, B.id, false)
    expect(await failure(createEventService(B.c).excludeExpense(e, t))).toMatch(/Only the wallet owner, or a member the owner allowed/)
    // removal ends the permission, rejoining starts without it
    await svc.setAdjuster(WA, M.id, true)
    expect((await A.c.rpc('remove_wallet_member', { p_wallet_id: WA, p_user_id: M.id })).error).toBeNull()
    expect(await createEventService(A.c).adjusters(WA)).toEqual([])
    await join(A, WA, M)
    expect(await createEventService(A.c).adjusters(WA)).toEqual([])
    // no direct writes
    expect((await A.c.from('event_adjusters').insert({ wallet_id: WA, user_id: B.id })).error).not.toBeNull()
    expect((await A.c.from('event_adjustments').insert({ event_id: e, wallet_id: WA, transaction_id: t, kind: 'excluded' })).error).not.toBeNull()
    await svc.remove(e)
  })

  it('an ownership transfer leaves the former owner without the permission', async () => {
    const w = await wallet(A, `${tag} swap`)
    await join(A, w, B)
    const svc = createEventService(A.c)
    await svc.setAdjuster(w, B.id, true)
    expect((await A.c.rpc('transfer_wallet_ownership', { p_wallet_id: w, p_new_owner: B.id })).error).toBeNull()
    expect(await createEventService(B.c).adjusters(w)).toEqual([]) // the new owner's row is gone (the owner always may)
    const e = await createEventService(B.c).create(w, ev(day(100), day(101)))
    const cat = (await B.c.from('categories').select('id').eq('wallet_id', w).eq('name', 'Food').single()).data!.id as string
    const acc = crypto.randomUUID()
    expect((await B.c.from('accounts').insert({ id: acc, wallet_id: w, name: 'Cash', type: 'cash', opening_balance_minor: 0 })).error).toBeNull()
    const t = crypto.randomUUID()
    expect((await B.c.from('transactions').insert({ id: t, type: 'expense', account_id: acc, category_id: cat, amount_minor: 100, date: day(100) })).error).toBeNull()
    expect(await failure(createEventService(A.c).excludeExpense(e, t))).toMatch(/Only the wallet owner, or a member the owner allowed/) // the former owner
    await createEventService(B.c).excludeExpense(e, t) // the owner
    await B.c.from('wallets').delete().eq('id', w)
  })

  it('repeat and Create next: only once Ended, once per event, same wallet; deleting either end removes the link', async () => {
    const svc = createEventService(A.c)
    const prev = await svc.create(WA, ev(day(-20), day(-15), { repeat: { kind: 'yearly' } }))
    const active = await svc.create(WA, ev(day(-2), day(2), { repeat: { kind: 'months', months: 3 } }))
    expect(await failure(svc.create(WA, ev(day(110), day(112)), { eventId: active, today }))).toMatch(/not ended/)
    const next = await svc.create(WA, ev(day(120), day(125), { name: `${tag} next`, repeat: { kind: 'yearly' } }), { eventId: prev, today })
    expect((await svc.list(WA)).find((e) => e.id === next)).toMatchObject({ previousEventId: prev, repeat: { kind: 'yearly' } })
    expect(await failure(svc.create(WA, ev(day(130), day(131)), { eventId: prev, today }))).toMatch(/already has a next event/)
    // two concurrent Create next calls: exactly one wins
    const prev2 = await svc.create(WA, ev(day(-60), day(-55), { repeat: { kind: 'yearly' } }))
    const results = await Promise.all([1, 2, 3].map((i) => failure(svc.create(WA, ev(day(140 + i * 10), day(141 + i * 10)), { eventId: prev2, today }))))
    expect(results.filter((r) => r === null)).toHaveLength(1)
    // not the same wallet, not a member, not an Owner
    expect(await failure(createEventService(D.c).create(WD, ev(day(10), day(11)), { eventId: prev, today }))).toMatch(/Only the wallet owner/)
    expect(await failure(createEventService(B.c).create(WA, ev(day(200), day(201)), { eventId: prev, today }))).toMatch(/Only the wallet owner/)
    const noRepeat = await svc.create(WA, ev(day(-90), day(-85)))
    expect(await failure(svc.create(WA, ev(day(210), day(211)), { eventId: noRepeat, today }))).toMatch(/does not repeat/)
    await svc.remove(prev) // only the link goes
    expect((await svc.list(WA)).find((e) => e.id === next)).toMatchObject({ previousEventId: null })
    for (const e of await svc.list(WA)) if (e.name.startsWith(tag)) await svc.remove(e.id)
  })

  it('an archived wallet still lets the owner and an allowed member adjust', async () => {
    const svc = createEventService(A.c)
    const e = await svc.create(WA, ev(day(300), day(302)))
    const t = await expense(A, cash, food, day(301))
    await svc.setAdjuster(WA, B.id, true)
    expect((await A.c.rpc('archive_wallet', { p_wallet_id: WA })).error).toBeNull()
    try {
      await svc.excludeExpense(e, t)
      await createEventService(B.c).removeAdjustment(e, t)
      await createEventService(B.c).addExpense(e, t)
      await svc.removeAdjustment(e, t)
    } finally {
      await A.c.rpc('unarchive_wallet', { p_wallet_id: WA })
      await svc.setAdjuster(WA, B.id, false)
    }
    await svc.remove(e)
  })

  it('export reads: a member reads the cover, adjustments and adjusters of their wallet through the services', async () => {
    const svc = createEventService(A.c)
    const e = await svc.create(WA, ev(day(400), day(402), { cover_accounts: [bank] }))
    const t = await expense(A, bank, food, day(401))
    await svc.excludeExpense(e, t)
    const seen = createEventService(B.c)
    expect((await seen.list(WA)).find((x) => x.id === e)).toMatchObject({ coverAccountIds: [bank] })
    expect((await seen.adjustments(WA)).filter((a) => a.eventId === e)).toEqual([{ eventId: e, transactionId: t, kind: 'excluded' }])
    await svc.remove(e)
  })
})
