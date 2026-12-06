import { describe, expect, it } from 'vitest'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import { eventRows, type EventSnapshot } from './eventData'
import { eventProgress, eventSummary, type WalletEvent } from './events'

const cats = [{ id: 'food', parentId: null }, { id: 'groceries', parentId: 'food' }]
const e: WalletEvent = { id: 'e1', walletId: 'w1', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14', limitMinor: 100000, categoryLimits: [{ categoryId: 'food', limitMinor: 50000 }], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null }
const server = { id: 's1', type: 'expense' as const, amount_minor: 10000, category_id: 'groceries', date: '2026-12-11', paid_by_user_id: 'B', account_id: 'a' }
const snap = (spend = [server]): EventSnapshot => ({ events: [e], categories: [], accounts: [], spend, labels: null, adjustments: [], adjusters: [], comparable: true })
const item = (id: string, payload = expense(), status: OutboxItem['status'] = 'PENDING', op: 'CREATE' | 'UPDATE' | 'DELETE' = 'CREATE', wallet_id = 'w1'): OutboxItem =>
  ({ seq: 1, id, user_id: 'A', wallet_id, created_at: '', status, attempt_count: 0, last_error: null, payload, op, expected_version: null, mutation_id: null, base: null })
const spent = (rows: ReturnType<typeof eventRows>) => eventProgress(e, rows, cats).total.spent

describe('pending outbox items count like they do for Budgets', () => {
  it('a transaction recorded offline inside the dates counts, with its payer, and needs no re-tagging after sync', () => {
    const pending = item('p1', expense({ category_id: 'groceries', amount_minor: 2500, date: '2026-12-12' }))
    const rows = eventRows(snap(), [pending], 'w1')
    expect(spent(rows)).toBe(12500)
    expect(eventSummary(e, rows, cats, new Date(2026, 11, 20)).byPayer.map((p) => p.payerId).sort()).toEqual(['A', 'B']) // the pending item's payer is its owner
    // once synced the server row replaces it, counted once
    expect(spent(eventRows(snap([server, { ...server, id: 'p1', amount_minor: 2500, paid_by_user_id: 'A', date: '2026-12-12' }]), [pending], 'w1'))).toBe(12500)
  })
  it('a pending item dated outside the event does not count; the date it was given decides', () => {
    expect(spent(eventRows(snap(), [item('p1', expense({ category_id: 'groceries', amount_minor: 999, date: '2026-12-09' })), item('p2', expense({ category_id: 'groceries', amount_minor: 999, date: '2026-12-15' }))], 'w1'))).toBe(10000)
  })
  it('BLOCKED items never count; FAILED and SYNCING do; another wallet is ignored', () => {
    const mk = (status: OutboxItem['status'], wallet = 'w1') => spent(eventRows(snap(), [item('p', expense({ category_id: 'groceries', amount_minor: 100, date: '2026-12-12' }), status, 'CREATE', wallet)], 'w1'))
    expect(mk('FAILED')).toBe(10100)
    expect(mk('SYNCING')).toBe(10100)
    expect(mk('BLOCKED')).toBe(10000)
    expect(mk('PENDING', 'w2')).toBe(10000)
  })
  it('a pending edit of the date moves a server expense out of the event, and a pending delete removes it', () => {
    const base = { id: 's1', type: 'expense' as const, amount_minor: 10000, category_id: 'groceries', date: '2026-12-11', account_id: 'a', destination_account_id: null, version: 1 }
    const edit = { ...item('s1', expense({ category_id: 'groceries', amount_minor: 10000, date: '2026-12-20' }), 'PENDING', 'UPDATE'), base: base as never, expected_version: 1 }
    expect(spent(eventRows(snap(), [edit], 'w1'))).toBe(0)
    const del = { ...item('s1', undefined, 'PENDING', 'DELETE'), payload: null, base: base as never, expected_version: 1 } as unknown as OutboxItem
    expect(spent(eventRows(snap(), [del], 'w1'))).toBe(0)
  })
})
