// Queued event choices (spec 12.2, 14): the outbox kind, its fold rules, the projection, the sender and the sync run.
import { describe, expect, it } from 'vitest'
import { ADJUST_DENIED, CHOICE_CONFLICT, CHOICE_NOT_EXPENSE, EventError, type ChoiceCall, type ChoiceResult } from '../events/eventService'
import { dropChoicesFor, listEventChoiceItems, queueEventChoice, sameAsBase, withPendingChoices, type EventChoiceBase, type EventChoiceOutboxItem, type EventChoicePayload } from './outbox/eventChoiceOutbox'
import { OutboxBusyError } from './outbox/outbox'
import { IntegrityError } from './sync/errors'
import { CHOICE_TX_NOT_SYNCED, choiceCall, sendEventChoiceItem } from './sync/sendEventChoiceItem'
import { sendItem } from './sync/sendItem'
import { syncOutbox } from './sync/syncEngine'
import { createTransactionService } from '../transactions/transactionService'
import { fakeServer, freshStores, queued } from './testing'

type Stores = Awaited<ReturnType<typeof freshStores>>
const none: EventChoiceBase = { added_to: null, excluded_from: [] }
const addTo = (e: string, date: string | null = 'trip'): EventChoicePayload => ({ choice: 'add', event_id: e, date_event_id: date })
const noEvent = (date = 'trip'): EventChoicePayload => ({ choice: 'none', event_id: null, date_event_id: date })
const byDate = (date: string | null = 'trip'): EventChoicePayload => ({ choice: 'date', event_id: null, date_event_id: date })
const q = (s: Stores, tx: string, payload: EventChoicePayload, base = none, user = 'A', id?: string) =>
  queueEventChoice(s.outbox, { transaction_id: tx, user_id: user, wallet_id: 'w1', payload, base, ...(id ? { id } : {}) })
const items = (s: Stores, user = 'A') => listEventChoiceItems(s.outbox, user)

describe('sameAsBase', () => {
  it('compares the chosen state with the base, relative to the date event', () => {
    expect(sameAsBase(addTo('xmas'), { added_to: 'xmas', excluded_from: [] })).toBe(true)
    expect(sameAsBase(addTo('xmas'), none)).toBe(false)
    expect(sameAsBase(byDate(), none)).toBe(true)
    expect(sameAsBase(byDate(), { added_to: null, excluded_from: ['trip'] })).toBe(false)
    expect(sameAsBase(byDate('xmas'), { added_to: null, excluded_from: ['trip'] })).toBe(true)
    expect(sameAsBase(noEvent(), { added_to: null, excluded_from: ['trip'] })).toBe(true)
    expect(sameAsBase(noEvent(), { added_to: 'trip', excluded_from: ['trip'] })).toBe(false)
  })
})

describe('the outbox kind', () => {
  it('queues one item per expense; list() (transactions) never returns it; other users never see it', async () => {
    const s = await freshStores()
    expect(await q(s, 't1', addTo('xmas'))).toBe('queued')
    expect(await s.outbox.list('A')).toEqual([])
    expect(await items(s, 'B')).toEqual([])
    const [i] = await items(s)
    expect(i).toMatchObject({ kind: 'event_choice', transaction_id: 't1', wallet_id: 'w1', user_id: 'A', payload: addTo('xmas'), base: none, status: 'PENDING', attempt_count: 0 })
    expect(await s.outbox.hasAny('A')).toBe(true)
  })
  it('a choice equal to the base queues nothing', async () => {
    const s = await freshStores()
    expect(await q(s, 't1', byDate())).toBe('unchanged')
    expect(await items(s)).toEqual([])
  })
  it('a new choice replaces an unsent item and keeps its base and id; back to the base drops it', async () => {
    const s = await freshStores()
    await q(s, 't1', addTo('xmas'), { added_to: null, excluded_from: ['trip'] }, 'A', 'item-1')
    expect(await q(s, 't1', addTo('trip'), none)).toBe('queued')
    const [i] = await items(s)
    expect(i).toMatchObject({ id: 'item-1', payload: addTo('trip'), base: { added_to: null, excluded_from: ['trip'] } })
    expect(await q(s, 't1', noEvent(), none)).toBe('dropped') // the KEPT base was "excluded from trip"
    expect(await items(s)).toEqual([])
  })
  it('an item already sent, syncing or with a warning cannot be changed (OutboxBusyError)', async () => {
    const s = await freshStores()
    await q(s, 't1', addTo('xmas'), none, 'A', 'item-1')
    await s.outbox.markSyncing({ id: 'item-1' })
    await expect(q(s, 't1', addTo('trip'))).rejects.toBeInstanceOf(OutboxBusyError)
    await s.outbox.markConflict('item-1', 'x')
    await expect(q(s, 't1', addTo('trip'))).rejects.toThrow('Dismiss the sync warning')
    await s.outbox.discard('item-1')
    expect(await items(s)).toEqual([])
  })
  it('deleting the expense drops its unsent choice only', async () => {
    const s = await freshStores()
    await q(s, 't1', addTo('xmas'), none, 'A', 'a')
    await q(s, 't2', addTo('xmas'), none, 'A', 'b')
    await s.outbox.markSyncing({ id: 'b' })
    await dropChoicesFor(s.outbox, 'A', 't1')
    await dropChoicesFor(s.outbox, 'A', 't2')
    expect((await items(s)).map((i) => i.id)).toEqual(['b'])
  })
})

describe('withPendingChoices (what this device counts while waiting)', () => {
  const item = (o: Partial<EventChoiceOutboxItem>): EventChoiceOutboxItem => ({ kind: 'event_choice', seq: 1, id: 'i', transaction_id: 't1', wallet_id: 'w1', user_id: 'A', payload: addTo('xmas'), base: none, created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, ...o })
  const server = [{ eventId: 'trip', transactionId: 't1', kind: 'excluded' as const }, { eventId: 'trip', transactionId: 't9', kind: 'added' as const }]
  it('Add to replaces the add and the exclusion from that event', () => {
    expect(withPendingChoices([{ eventId: 'old', transactionId: 't1', kind: 'added' }], [item({})], 'w1')).toEqual([{ eventId: 'xmas', transactionId: 't1', kind: 'added' }])
    expect(withPendingChoices(server, [item({ payload: addTo('trip') })], 'w1')).toEqual([server[1], { eventId: 'trip', transactionId: 't1', kind: 'added' }])
  })
  it('By date clears the add and the date exclusion; No event excludes', () => {
    expect(withPendingChoices(server, [item({ payload: byDate() })], 'w1')).toEqual([server[1]])
    expect(withPendingChoices([], [item({ payload: noEvent() })], 'w1')).toEqual([{ eventId: 'trip', transactionId: 't1', kind: 'excluded' }])
  })
  it('BLOCKED, CONFLICT and other wallets are left out', () => {
    for (const status of ['BLOCKED', 'CONFLICT'] as const) expect(withPendingChoices(server, [item({ status })], 'w1')).toEqual(server)
    expect(withPendingChoices(server, [item({ wallet_id: 'w2' })], 'w1')).toEqual(server)
    expect(withPendingChoices(server, [item({ status: 'FAILED' })], 'w1')).toContainEqual({ eventId: 'xmas', transactionId: 't1', kind: 'added' })
  })
})

describe('sendEventChoiceItem', () => {
  const item = (o: Partial<EventChoiceOutboxItem> = {}): EventChoiceOutboxItem => ({ kind: 'event_choice', seq: 1, id: 'i', transaction_id: 't1', wallet_id: 'w1', user_id: 'A', payload: noEvent(), base: { added_to: 'xmas', excluded_from: ['trip'] }, created_at: '', status: 'SYNCING', attempt_count: 1, last_error: null, ...o })
  const svc = (r: ChoiceResult | { throw: unknown }) => {
    const calls: ChoiceCall[] = []
    return { calls, setChoice: async (c: ChoiceCall) => { calls.push(c); if (typeof r === 'object') throw r.throw; return r } }
  }
  it('sends the declarative call with the base read against the date event', async () => {
    const s = svc('APPLIED')
    expect(await sendEventChoiceItem(s, item(), () => undefined)).toBe('ok')
    expect(s.calls).toEqual([{ walletId: 'w1', transactionId: 't1', choice: 'none', eventId: null, dateEventId: 'trip', baseAddedTo: 'xmas', baseExcluded: true }])
    expect(choiceCall(item({ payload: addTo('x', null) })).baseExcluded).toBe(false)
  })
  it('UNCHANGED (a replay) and GONE (deleted) count as done; CONFLICT keeps the server version', async () => {
    expect(await sendEventChoiceItem(svc('UNCHANGED'), item(), () => undefined)).toBe('ok')
    expect(await sendEventChoiceItem(svc('GONE'), item(), () => undefined)).toBe('ok')
    expect(await sendEventChoiceItem(svc('CONFLICT'), item(), () => undefined)).toEqual({ conflict: CHOICE_CONFLICT })
  })
  it('not allowed and not an expense are permanent with a plain message', async () => {
    const denied = svc({ throw: new EventError(ADJUST_DENIED, { cause: { code: '42501', message: 'not allowed' } }) })
    await expect(sendEventChoiceItem(denied, item(), () => undefined)).rejects.toEqual(new IntegrityError(ADJUST_DENIED))
    const income = svc({ throw: new EventError(CHOICE_NOT_EXPENSE, { cause: { code: 'MWE05', message: 'x' } }) })
    await expect(sendEventChoiceItem(income, item(), () => undefined)).rejects.toEqual(new IntegrityError(CHOICE_NOT_EXPENSE))
  })
  it('a network failure rethrows the raw error (stays PENDING); the expense item BLOCKED or CONFLICT blocks the choice unsent', async () => {
    const net = { message: 'TypeError: Failed to fetch', status: 0 }
    await expect(sendEventChoiceItem(svc({ throw: new EventError('x', { cause: net }) }), item(), () => undefined)).rejects.toBe(net)
    for (const st of ['BLOCKED', 'CONFLICT']) {
      const s = svc('APPLIED')
      await expect(sendEventChoiceItem(s, item(), () => st)).rejects.toEqual(new IntegrityError(CHOICE_TX_NOT_SYNCED))
      expect(s.calls).toEqual([])
    }
  })
})

describe('sync run', () => {
  it('replays the expense first, then its choice; a lost response replays as done', async () => {
    const s = await freshStores()
    const tx = fakeServer(() => 'A')
    await s.outbox.enqueue(queued('t1', 'A'))
    await q(s, 't1', addTo('xmas'))
    const order: string[] = []
    let lose = true
    const choices = {
      setChoice: async (c: ChoiceCall): Promise<ChoiceResult> => {
        order.push(`choice:${c.transactionId}`)
        if (lose) { lose = false; throw new EventError('x', { cause: { message: 'TypeError: Failed to fetch', status: 0 } }) }
        return 'UNCHANGED'
      },
    }
    const svc = createTransactionService(tx.client)
    const run = () => syncOutbox({
      outbox: s.outbox, userId: 'A', currentUserId: () => 'A',
      send: async (i) => { order.push(`tx:${i.id}`); return sendItem(svc, i) },
      sendEventChoice: (i) => sendEventChoiceItem(choices, i, async (id) => (await s.outbox.list('A')).find((t) => t.id === id)?.status),
    })
    expect((await run()).stoppedBy).toBe('network')
    expect(order).toEqual(['tx:t1', 'choice:t1'])
    expect((await items(s))[0]).toMatchObject({ status: 'PENDING', attempt_count: 1 })
    expect(await run()).toMatchObject({ synced: 1, stoppedBy: null })
    expect(await items(s)).toEqual([])
  })
  it('a choice queued by another user is never sent; without a sender it is BLOCKED', async () => {
    const s = await freshStores()
    await q(s, 't1', addTo('xmas'), none, 'B')
    await q(s, 't2', addTo('xmas'), none, 'A', 'c2')
    const r = await syncOutbox({ outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: async () => 'ok' })
    expect(r.synced).toBe(0)
    expect((await items(s, 'A'))[0]).toMatchObject({ id: 'c2', status: 'BLOCKED' })
    expect((await items(s, 'B'))[0]).toMatchObject({ status: 'PENDING', attempt_count: 0 })
  })
  it('a CONFLICT result marks the item CONFLICT with the conflict text and never retries it', async () => {
    const s = await freshStores()
    await q(s, 't1', addTo('xmas'))
    const deps = { outbox: s.outbox, userId: 'A', currentUserId: () => 'A', send: async () => 'ok' as const, sendEventChoice: (i: EventChoiceOutboxItem) => sendEventChoiceItem({ setChoice: async () => 'CONFLICT' as const }, i, () => undefined) }
    expect((await syncOutbox(deps)).conflicted).toBe(1)
    expect((await items(s))[0]).toMatchObject({ status: 'CONFLICT', last_error: CHOICE_CONFLICT })
    expect((await syncOutbox(deps)).conflicted).toBe(0)
  })
})
