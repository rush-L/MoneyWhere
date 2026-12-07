import { describe, expect, it, vi } from 'vitest'
import type { CategoryRef } from '../../domain/finance'
import { adjustmentState, applyEventChoice, choiceHint, choiceOps, choiceOptions, currentChoice, dateEventFor, effectiveChoice, finishEventChoice, QUEUED_NOTICE, showEventChoice } from './eventChoice'
import { EventError } from './eventService'
import type { EventAdjustment, WalletEvent } from './events'

const ev = (id: string, name: string, startDate: string, endDate: string, o: Partial<WalletEvent> = {}): WalletEvent => ({
  id, walletId: 'w', name, startDate, endDate, limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
const trip = ev('trip', 'Trip', '2026-12-01', '2026-12-10')
const xmas = ev('xmas', 'Christmas', '2026-12-20', '2026-12-31')
const events = [trip, xmas]
const cats: CategoryRef[] = [{ id: 'food', parentId: null }, { id: 'groc', parentId: 'food' }, { id: 'fun', parentId: null }]
const adj = (eventId: string, transactionId: string, kind: 'added' | 'excluded'): EventAdjustment => ({ eventId, transactionId, kind })
const tx = (date: string, account_id = 'cash', category_id: string | null = 'food') => ({ date, account_id, category_id })

describe('dateEventFor', () => {
  it('gives the event whose days and cover include the expense, else null', () => {
    expect(dateEventFor(events, tx('2026-12-05'), cats)?.id).toBe('trip')
    expect(dateEventFor(events, tx('2026-12-10'), cats)?.id).toBe('trip') // last day included
    expect(dateEventFor(events, tx('2026-12-15'), cats)).toBeNull()
  })
  it('follows the account and category cover, a subcategory through its parent', () => {
    const covered = [ev('t', 'Trip', '2026-12-01', '2026-12-10', { coverAccountIds: ['cash'], coverCategoryIds: ['food'] })]
    expect(dateEventFor(covered, tx('2026-12-05', 'cash', 'groc'), cats)?.id).toBe('t')
    expect(dateEventFor(covered, tx('2026-12-05', 'bank', 'food'), cats)).toBeNull()
    expect(dateEventFor(covered, tx('2026-12-05', 'cash', 'fun'), cats)).toBeNull()
    expect(dateEventFor(covered, tx('2026-12-05', 'cash', null), cats)).toBeNull()
  })
  it('tries the oldest start first', () => {
    const a = ev('a', 'A', '2026-12-05', '2026-12-09')
    const b = ev('b', 'B', '2026-12-01', '2026-12-09')
    expect(dateEventFor([a, b], tx('2026-12-06'), cats)?.id).toBe('b')
  })
})

describe('starting state', () => {
  it('Add to X when added to X', () => expect(currentChoice('t1', [adj('xmas', 't1', 'added')], trip, events)).toEqual({ kind: 'add', eventId: 'xmas' }))
  it('an add to an event that no longer exists is ignored', () => expect(currentChoice('t1', [adj('gone', 't1', 'added')], trip, events)).toEqual({ kind: 'date' }))
  it('No event when excluded from the event its date gives', () => expect(currentChoice('t1', [adj('trip', 't1', 'excluded')], trip, events)).toEqual({ kind: 'none' }))
  it('an exclusion from another event than the date event reads as By date', () => expect(currentChoice('t1', [adj('xmas', 't1', 'excluded')], trip, events)).toEqual({ kind: 'date' }))
  it('By date with no adjustments, and for another transaction', () => {
    expect(currentChoice('t1', [], trip, events)).toEqual({ kind: 'date' })
    expect(currentChoice('t1', [adj('trip', 't2', 'excluded')], trip, events)).toEqual({ kind: 'date' })
  })
  it('No event reads as By date when the date gives no event', () => expect(effectiveChoice({ kind: 'none' }, null)).toEqual({ kind: 'date' }))
  it('adjustmentState lists the add and the exclusions of existing events', () => {
    const s = adjustmentState('t1', [adj('trip', 't1', 'excluded'), adj('xmas', 't1', 'added'), adj('gone', 't1', 'excluded')], events)
    expect(s.addedTo).toBe('xmas')
    expect([...s.excludedFrom]).toEqual(['trip'])
  })
})

describe('hint', () => {
  const base = { events, nowEventId: null }
  it('names the event the date, account and category give', () => {
    expect(choiceHint({ ...base, choice: { kind: 'date' }, dateEvent: trip })).toBe('Counts toward Trip by its date')
    expect(choiceHint({ ...base, choice: { kind: 'date' }, dateEvent: null })).toBe('No event by its date')
  })
  it('follows the date, account and category as they change', () => {
    const covered = [ev('t', 'Trip', '2026-12-01', '2026-12-10', { coverAccountIds: ['cash'], coverCategoryIds: ['food'] })]
    const hint = (t: ReturnType<typeof tx>) => choiceHint({ events: covered, nowEventId: null, choice: { kind: 'date' }, dateEvent: dateEventFor(covered, t, cats) })
    expect(hint(tx('2026-12-05', 'cash', 'groc'))).toBe('Counts toward Trip by its date')
    expect(hint(tx('2026-12-12', 'cash', 'groc'))).toBe('No event by its date')
    expect(hint(tx('2026-12-05', 'bank', 'groc'))).toBe('No event by its date')
    expect(hint(tx('2026-12-05', 'cash', 'fun'))).toBe('No event by its date')
  })
  it('names the event it counts toward now when the choice differs', () => {
    expect(choiceHint({ ...base, nowEventId: 'xmas', choice: { kind: 'add', eventId: 'trip' }, dateEvent: null })).toBe('Counts toward Christmas now; saving moves it to Trip')
    expect(choiceHint({ ...base, nowEventId: 'xmas', choice: { kind: 'none' }, dateEvent: trip })).toBe('Counts toward Christmas now; saving leaves it in no event')
    expect(choiceHint({ ...base, nowEventId: 'xmas', choice: { kind: 'date' }, dateEvent: trip })).toBe('Counts toward Trip by its date · Counts toward Christmas now; saving moves it to Trip')
  })
  it('says nothing extra when the choice is where it counts now, or for a new expense choosing Add to', () => {
    expect(choiceHint({ ...base, nowEventId: 'trip', choice: { kind: 'add', eventId: 'trip' }, dateEvent: null })).toBe('')
    expect(choiceHint({ ...base, nowEventId: null, choice: { kind: 'add', eventId: 'trip' }, dateEvent: null })).toBe('')
  })
})

describe('choiceOps', () => {
  const none = { addedTo: null, excludedFrom: new Set<string>() }
  it('sends nothing when unchanged', () => {
    expect(choiceOps(none, { kind: 'date' }, 'trip')).toEqual([])
    expect(choiceOps({ addedTo: 'xmas', excludedFrom: new Set() }, { kind: 'add', eventId: 'xmas' }, 'trip')).toEqual([])
    expect(choiceOps({ addedTo: null, excludedFrom: new Set(['trip']) }, { kind: 'none' }, 'trip')).toEqual([])
    expect(choiceOps(none, { kind: 'none' }, null)).toEqual([])
  })
  it('By date removes an add and the exclusion from the date event', () => {
    expect(choiceOps({ addedTo: 'xmas', excludedFrom: new Set(['trip']) }, { kind: 'date' }, 'trip')).toEqual([{ op: 'remove', eventId: 'xmas' }, { op: 'remove', eventId: 'trip' }])
    expect(choiceOps({ addedTo: null, excludedFrom: new Set(['trip']) }, { kind: 'date' }, 'trip')).toEqual([{ op: 'remove', eventId: 'trip' }])
  })
  it('Add to adds, moving from another event in the same call', () => {
    expect(choiceOps(none, { kind: 'add', eventId: 'trip' }, null)).toEqual([{ op: 'add', eventId: 'trip' }])
    expect(choiceOps({ addedTo: 'xmas', excludedFrom: new Set() }, { kind: 'add', eventId: 'trip' }, null)).toEqual([{ op: 'add', eventId: 'trip' }])
  })
  it('No event removes the add first, then excludes the date event', () => {
    expect(choiceOps({ addedTo: 'xmas', excludedFrom: new Set() }, { kind: 'none' }, 'trip')).toEqual([{ op: 'remove', eventId: 'xmas' }, { op: 'exclude', eventId: 'trip' }])
    expect(choiceOps(none, { kind: 'none' }, 'trip')).toEqual([{ op: 'exclude', eventId: 'trip' }])
  })
  it('No event with no date event only removes the add', () => {
    expect(choiceOps({ addedTo: 'xmas', excludedFrom: new Set() }, { kind: 'none' }, null)).toEqual([{ op: 'remove', eventId: 'xmas' }])
  })
})

describe('showEventChoice', () => {
  const ok = { type: 'expense', role: 'owner' as const, userId: 'me', adjusters: [] as string[], online: true, stale: false, archived: false, eventsCount: 1, installment: false, editingPending: false }
  it('is shown for an owner adding or editing an expense', () => expect(showEventChoice(ok)).toBe(true))
  it('is shown for an allowed member, not for another member', () => {
    expect(showEventChoice({ ...ok, role: 'member', adjusters: ['me'] })).toBe(true)
    expect(showEventChoice({ ...ok, role: 'member', adjusters: ['other'] })).toBe(false)
  })
  it.each([
    ['income', { type: 'income' }], ['a transfer', { type: 'transfer' }], ['offline', { online: false }], ['a saved snapshot', { stale: true }],
    ['an archived wallet', { archived: true }], ['no events', { eventsCount: 0 }], ['an installment purchase', { installment: true }], ['a pending expense', { editingPending: true }],
  ])('is hidden for %s', (_n, o) => expect(showEventChoice({ ...ok, ...o })).toBe(false))
})

describe('choiceOptions', () => {
  it('lists By date, every event newest start first with its dates, and No event only when the date gives one', () => {
    const labels = choiceOptions(events, trip).map((o) => o.label)
    expect(labels).toEqual(['By date', 'Add to Christmas (20 Dec 2026 to 31 Dec 2026)', 'Add to Trip (1 Dec 2026 to 10 Dec 2026)', 'No event'])
    expect(choiceOptions(events, null).map((o) => o.value)).toEqual(['date', 'add:xmas', 'add:trip'])
  })
})

describe('applyEventChoice', () => {
  const svc = () => ({ addExpense: vi.fn().mockResolvedValue(undefined), excludeExpense: vi.fn().mockResolvedValue(undefined), removeAdjustment: vi.fn().mockResolvedValue(undefined) })
  it('sends the operations in order and returns null', async () => {
    const s = svc()
    const order: string[] = []
    s.removeAdjustment.mockImplementation(async () => void order.push('remove'))
    s.excludeExpense.mockImplementation(async () => void order.push('exclude'))
    expect(await applyEventChoice(s, 't1', [{ op: 'remove', eventId: 'xmas' }, { op: 'exclude', eventId: 'trip' }])).toBeNull()
    expect(order).toEqual(['remove', 'exclude'])
    expect(s.removeAdjustment).toHaveBeenCalledWith('xmas', 't1')
    expect(s.excludeExpense).toHaveBeenCalledWith('trip', 't1')
  })
  it('stops at the first refusal and returns its message', async () => {
    const s = svc()
    s.removeAdjustment.mockRejectedValue(new EventError('Only the wallet owner can adjust.'))
    expect(await applyEventChoice(s, 't1', [{ op: 'remove', eventId: 'xmas' }, { op: 'exclude', eventId: 'trip' }])).toBe('Only the wallet owner can adjust.')
    expect(s.excludeExpense).not.toHaveBeenCalled()
  })
})

describe('finishEventChoice (what save() does after the transaction is saved)', () => {
  const add = [{ op: 'add' as const, eventId: 'trip' }]
  const svc = () => ({ addExpense: vi.fn().mockResolvedValue(undefined), excludeExpense: vi.fn().mockResolvedValue(undefined), removeAdjustment: vi.fn().mockResolvedValue(undefined) })
  it('a synced save with Add to X calls addExpense once, then reports the normal notice and asks for a reload', async () => {
    const s = svc()
    expect(await finishEventChoice({ result: 'synced', ops: add, txId: 't1', service: s, savedNotice: 'Saved' })).toEqual({ notice: 'Saved', reload: true })
    expect(s.addExpense).toHaveBeenCalledTimes(1)
    expect(s.addExpense).toHaveBeenCalledWith('trip', 't1')
  })
  it('a queued save sends nothing and says so', async () => {
    const s = svc()
    expect(await finishEventChoice({ result: 'queued', ops: add, txId: 't1', service: s, savedNotice: 'Saved to device · Pending sync' })).toEqual({ notice: QUEUED_NOTICE, reload: false })
    expect(QUEUED_NOTICE).toBe('Saved to device · Pending sync. The event choice needs the expense on the server: set it on the event page once it syncs.')
    expect(s.addExpense).not.toHaveBeenCalled()
  })
  it('a refused adjustment keeps the transaction and gives the reason', async () => {
    const s = svc()
    s.addExpense.mockRejectedValue(new EventError('Only the wallet owner, or a member the owner allowed, can adjust event expenses.'))
    expect(await finishEventChoice({ result: 'synced', ops: add, txId: 't1', service: s, savedNotice: 'Saved' })).toEqual({ notice: 'Saved. The event choice was not changed: Only the wallet owner, or a member the owner allowed, can adjust event expenses.', reload: true })
  })
  it('with no operations nothing is sent and the notice is unchanged', async () => {
    const s = svc()
    expect(await finishEventChoice({ result: 'synced', ops: [], txId: 't1', service: s, savedNotice: 'Saved' })).toEqual({ notice: 'Saved', reload: false })
    expect(await finishEventChoice({ result: 'queued', ops: [], txId: 't1', service: s, savedNotice: 'Saved to device · Pending sync' })).toEqual({ notice: 'Saved to device · Pending sync', reload: false })
  })
})
