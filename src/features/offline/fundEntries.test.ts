// Offline reserve and release entries (spec 12.3, 14): the outbox kind, the replay through add_fund_entry, and the fund figures.
import { describe, expect, it } from 'vitest'
import { buildFunds, type FundsBaseline, type NewEntry, type ReservedFund } from '../reserved/reserved'
import type { FundEntryOutcome } from '../reserved/reservedFundService'
import { createTransactionService } from '../transactions/transactionService'
import { enqueueBudget } from './outbox/budgetOutbox'
import { enqueueFundEntry, listFundEntryItems, projectEntries, type FundEntryOutboxItem } from './outbox/fundEntryOutbox'
import { sendFundEntryItem } from './sync/sendFundEntryItem'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { describeEntrySync } from './syncLabels'
import { archiveBlockReason, ARCHIVE_PENDING_MESSAGE, hasPendingForWallet } from '../wallets/wallet'
import { fakeServer, freshStores, queued } from './testing'

type Stores = Awaited<ReturnType<typeof freshStores>>
type Call = { id: string; walletId: string; fundId: string; entry: NewEntry }

const reserve: NewEntry = { kind: 'reserve', amount_minor: 50000, entry_date: '2026-12-01', note: null }
const mk = (s: Stores, id = 'e1', user = 'A', payload = reserve, fund = 'f1') => enqueueFundEntry(s.outbox, { id, user_id: user, wallet_id: 'w1', fund_id: fund, payload })
const items = (s: Stores, user = 'A') => listFundEntryItems(s.outbox, user)

/** A tiny add_fund_entry: entries by id, funds that exist, members, occurrences, a down switch and lost responses. */
function entryServer(o: { down?: () => boolean; lose?: () => boolean; member?: () => boolean; funds?: Set<string>; raw?: () => object | null } = {}) {
  const rows = new Map<string, Call>()
  const occ = new Set<string>()
  const funds = o.funds ?? new Set(['f1', 'f2'])
  const calls: Call[] = []
  const svc = {
    entryMutate: async (m: Call): Promise<FundEntryOutcome> => {
      if (o.down?.()) throw { message: 'TypeError: Failed to fetch', status: 0 }
      const raw = o.raw?.()
      if (raw) throw raw
      calls.push(m)
      let r: FundEntryOutcome
      if (rows.has(m.id)) r = { status: 'ALREADY_APPLIED' }
      else if (o.member && !o.member()) r = { status: 'FORBIDDEN' }
      else if (!funds.has(m.fundId)) r = { status: 'FUND_GONE' }
      else if (m.entry.occurrence_date && occ.has(`${m.fundId}|${m.entry.occurrence_date}`)) r = { status: 'OCCURRENCE_TAKEN' }
      else {
        rows.set(m.id, m)
        if (m.entry.occurrence_date) occ.add(`${m.fundId}|${m.entry.occurrence_date}`)
        r = { status: 'APPLIED' }
      }
      if (o.lose?.()) throw { message: 'TypeError: Failed to fetch', status: 0 }
      return r
    },
  }
  return { rows, occ, funds, calls, svc }
}

function runner(s: Stores, es: ReturnType<typeof entryServer>, state = { user: 'A' }, tx = fakeServer(() => state.user)) {
  const txSvc = createTransactionService(tx.client)
  return (as = state.user) => syncOutbox({ outbox: s.outbox, userId: as, currentUserId: () => state.user, send: (i) => sendItem(txSvc, i), sendBudget: async () => 'ok', sendFundEntry: (i) => sendFundEntryItem(es.svc, i) })
}

describe('entry outbox', () => {
  it('queues a CREATE with the entry id and payload; transaction list() never returns it; hasAny sees it', async () => {
    const s = await freshStores()
    await mk(s, 'e1', 'A', { ...reserve, occurrence_date: '2026-12-01' })
    expect(await items(s)).toEqual([expect.objectContaining({ kind: 'fund_entry', op: 'CREATE', id: 'e1', fund_id: 'f1', wallet_id: 'w1', status: 'PENDING', attempt_count: 0, payload: { ...reserve, occurrence_date: '2026-12-01' } })])
    expect(await s.outbox.list('A')).toEqual([])
    expect(await s.outbox.hasAny('A')).toBe(true)
    expect(await items(s, 'B')).toEqual([])
  })
  it('a duplicate id is refused, the first item kept', async () => {
    const s = await freshStores()
    await mk(s)
    expect(await mk(s, 'e1', 'A', { ...reserve, amount_minor: 1 }).then(() => 'saved', () => 'refused')).toBe('refused')
    expect((await items(s))[0]!.payload.amount_minor).toBe(50000)
  })
  it('a queued entry in any status refuses wallet archive and delete for its wallet (and account deletion via hasAny)', async () => {
    const s = await freshStores()
    await mk(s)
    await s.outbox.markBlocked('e1', 'x')
    const all = await s.outbox.listAny('A')
    expect(hasPendingForWallet(all, 'w1')).toBe(true)
    expect(hasPendingForWallet(all, 'w2')).toBe(false)
    expect(archiveBlockReason(true, all, 'w1')).toBe(ARCHIVE_PENDING_MESSAGE)
    expect(await s.outbox.hasAny('A')).toBe(true)
  })
  it('discard drops only a BLOCKED or CONFLICT item', async () => {
    const s = await freshStores()
    await mk(s)
    await s.outbox.discard('e1')
    expect(await items(s)).toHaveLength(1)
    await s.outbox.markBlocked('e1', 'x')
    await s.outbox.discard('e1')
    expect(await items(s)).toEqual([])
  })
})

describe('entry replay', () => {
  it('replays oldest first together with transaction and budget items, then removes them', async () => {
    const s = await freshStores()
    const tx = fakeServer(() => 'A')
    await s.outbox.enqueue(queued('t1', 'A'))
    await mk(s, 'e1')
    await enqueueBudget(s.outbox, { id: 'b1', user_id: 'A', wallet_id: 'w1', payload: { category_id: 'c', month: '2026-12-01', amount_minor: 1, rollover: false } })
    await mk(s, 'e2', 'A', { ...reserve, kind: 'release', amount_minor: 100 })
    const es = entryServer()
    expect(await runner(s, es, { user: 'A' }, tx)()).toEqual({ synced: 4, conflicted: 0, stoppedBy: null })
    expect(tx.sent).toEqual(['t1'])
    expect(es.calls.map((c) => [c.id, c.walletId, c.fundId, c.entry.kind])).toEqual([['e1', 'w1', 'f1', 'reserve'], ['e2', 'w1', 'f1', 'release']])
    expect(await s.outbox.listAny('A')).toEqual([])
  })
  it('a lost response replays as ALREADY_APPLIED: one entry on the server', async () => {
    const s = await freshStores()
    await mk(s)
    let lose = true
    const es = entryServer({ lose: () => lose })
    expect((await runner(s, es)()).stoppedBy).toBe('network')
    expect((await items(s))[0]).toMatchObject({ status: 'PENDING', attempt_count: 1 })
    lose = false
    expect((await runner(s, es)()).synced).toBe(1)
    expect(es.rows.size).toBe(1)
    expect(es.calls.map((c) => c.id)).toEqual(['e1', 'e1'])
  })
  it('offline (unreachable) keeps the item PENDING and stops the run in order', async () => {
    const s = await freshStores()
    await mk(s, 'e1')
    await mk(s, 'e2')
    const es = entryServer({ down: () => true })
    expect(await runner(s, es)()).toMatchObject({ synced: 0, stoppedBy: 'network' })
    expect((await items(s)).map((i) => i.status)).toEqual(['PENDING', 'PENDING'])
  })
  it('a deleted fund is CONFLICT (server wins), never retried', async () => {
    const s = await freshStores()
    await mk(s, 'e1', 'A', reserve, 'gone')
    const es = entryServer()
    expect(await runner(s, es)()).toMatchObject({ conflicted: 1 })
    expect((await items(s))[0]).toMatchObject({ status: 'CONFLICT', last_error: 'This fund was deleted, so the entry was not recorded.' })
    await runner(s, es)()
    expect(es.calls).toHaveLength(1)
  })
  it('a former member, an occurrence already recorded and an invalid entry are BLOCKED, kept, never retried', async () => {
    const s = await freshStores()
    const es = entryServer()
    es.occ.add('f1|2026-12-01')
    await mk(s, 'e1', 'A', { ...reserve, occurrence_date: '2026-12-01' })
    expect((await runner(s, es)()).synced).toBe(0)
    expect((await items(s))[0]).toMatchObject({ status: 'BLOCKED', last_error: 'This reserve was already recorded.' })

    const s2 = await freshStores()
    await mk(s2)
    await runner(s2, entryServer({ member: () => false }))()
    expect((await items(s2))[0]).toMatchObject({ status: 'BLOCKED', last_error: 'Only members of this wallet can reserve or release money.' })

    const s3 = await freshStores()
    await mk(s3)
    const bad = entryServer({ raw: () => ({ code: '23514', message: 'check', status: 400 }) })
    await runner(s3, bad)()
    await runner(s3, bad)()
    expect((await items(s3))[0]).toMatchObject({ status: 'BLOCKED', attempt_count: 1 })
    expect(describeEntrySync('BLOCKED', (await items(s3))[0]!.last_error).text).toContain('the server rejected this entry')
  })
  it('a 5xx is FAILED and retried on the next run', async () => {
    const s = await freshStores()
    await mk(s)
    let raw: object | null = { code: 'XX000', message: 'boom', status: 503 }
    const es = entryServer({ raw: () => raw })
    expect((await runner(s, es)()).stoppedBy).toBe('transient')
    expect((await items(s))[0]!.status).toBe('FAILED')
    raw = null
    expect((await runner(s, es)()).synced).toBe(1)
  })
  it("is never sent for another user, and stays on the device for its owner", async () => {
    const s = await freshStores()
    await mk(s, 'e1', 'A')
    const state = { user: 'B' }
    const es = entryServer()
    await runner(s, es, state)('B')
    expect(es.calls).toEqual([])
    expect(await items(s, 'A')).toHaveLength(1)
    state.user = 'A'
    expect((await runner(s, es, state)('A')).synced).toBe(1)
  })
  it('without an entry sender the item is BLOCKED, never sent', async () => {
    const s = await freshStores()
    await mk(s)
    const txSvc = createTransactionService(fakeServer(() => 'A').client)
    await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: (i) => sendItem(txSvc, i) })
    expect((await items(s))[0]!.status).toBe('BLOCKED')
  })
})

describe('entries in the fund figures', () => {
  const fund: ReservedFund = { id: 'f1', wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: 100000, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'A', created_at: '2026-11-01T00:00:00Z' }
  const base: FundsBaseline = { funds: [fund], entries: [{ id: 's1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 30000, entry_date: '2026-11-01', note: null, created_by: 'A', created_at: '2026-11-01T00:00:00Z' }], linked: [] }
  const item = (id: string, status: FundEntryOutboxItem['status'], payload: NewEntry = reserve, wallet = 'w1'): FundEntryOutboxItem => ({ kind: 'fund_entry', seq: 1, id, op: 'CREATE', wallet_id: wallet, user_id: 'A', fund_id: 'f1', payload, created_at: '2026-12-01T00:00:00Z', status, attempt_count: 0, last_error: null })

  it('pending, syncing and failed entries count at once; BLOCKED, CONFLICT and other wallets do not', () => {
    const f = buildFunds(base, [], 'w1', [item('a', 'PENDING'), item('b', 'SYNCING', { ...reserve, kind: 'release', amount_minor: 10000 }), item('c', 'FAILED', { ...reserve, amount_minor: 5000 }), item('d', 'BLOCKED'), item('e', 'CONFLICT'), item('x', 'PENDING', reserve, 'w2')])
    expect(f.funds[0]!.reserved).toBe(30000 + 50000 - 10000 + 5000)
    expect(f.reserved).toBe(75000)
    expect(f.byAccount.get('bpi')).toBe(75000)
    expect(f.funds[0]!.progress?.left).toBe(25000)
    expect(f.funds[0]!.entries.filter((e) => e.pending).map((e) => e.id).sort()).toEqual(['a', 'b', 'c'])
  })
  it('an entry the baseline already lists counts once', () => {
    const f = buildFunds(base, [], 'w1', [item('s1', 'SYNCING', { ...reserve, amount_minor: 30000 })])
    expect(f.funds[0]!.reserved).toBe(30000)
    expect(projectEntries(base.entries, [item('s1', 'PENDING')], 'w1')).toHaveLength(1)
  })
  it('no items: the figures are unchanged', () => {
    expect(buildFunds(base, [], 'w1').funds[0]!.reserved).toBe(30000)
  })
})
