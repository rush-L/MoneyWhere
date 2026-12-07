// Split incomes in the split notifications (spec 16): the receiver owes, the open-since date counts incomes, and an old snapshot without
// transaction types is left out like one without splits. Made-up names and amounts only.
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { formatPeso, type SplitExpense } from '../../domain/finance'
import { currentMonth } from '../budgets/budget'
import type { DashboardInputs } from '../dashboard/dashboard'
import { membersKey, walletsKey } from '../offline/db/cache'
import { dashboardKey } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { freshStores } from '../offline/testing'
import { eventsKey } from '../events/eventData'
import { recurringKey } from '../recurring/recurring'
import { fundsKey } from '../reserved/reserved'
import type { Settlement, SplitBaseline } from '../split/split'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { loadBaseline } from './notificationData'
import { buildNotifications, splitDataMissing, type Baseline, type Notice, type WalletBaseline } from './notifications'

const TODAY = '2026-12-05'
const ME = 'me'
const W1: Wallet = { id: 'w1', name: 'Family', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null }
const member = (userId: string, displayName: string | null, joinedAt: string): Member => ({ userId, role: 'member', joinedAt, displayName, avatarUrl: null })
const MEMBERS = [member(ME, 'Me', '1'), member('bella', 'Bella', '2'), member('carlo', 'Carlo', '3')]
const tx = (type: 'expense' | 'income' | undefined, id: string, payer: string | null, date: string, ...s: [string | null, number][]): SplitExpense =>
  ({ id, ...(type ? { type } : {}), method: 'exact', payer, date, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const inputs = (splits: SplitBaseline | undefined): DashboardInputs => ({ month: '2026-12-01', accounts: [], budgets: [], spend: [], income: [], carry: { budgets: [], spend: [] }, categories: [], confirmed: [], ...(splits ? { splits } : {}) })
const wb = (splits: SplitBaseline | undefined, o: Partial<WalletBaseline> = {}): WalletBaseline => ({ wallet: W1, inputs: inputs(splits), recurring: { rules: [], skips: [], links: [], accounts: [], categories: [] }, funds: undefined, events: undefined, members: MEMBERS, ...o })
const base = (...wallets: WalletBaseline[]): Baseline => ({ userId: ME, today: TODAY, walletsLoaded: true, wallets, wishlist: { items: [], linked: [], wallets: [], declaration: null } as never })
const run = (b: SplitBaseline | undefined, o: Partial<WalletBaseline> = {}, items: OutboxItem[] = [], today = TODAY) => buildNotifications({ ...base(wb(b, o)), today }, items)
const splitsOf = (n: Notice[]) => n.filter((x) => x.group === 'splits')
const texts = (n: Notice[]) => n.map((x) => x.text)
const settlement = (o: Partial<Settlement>): Settlement => ({ id: 's1', payer_user_id: ME, receiver_user_id: 'bella', amount_minor: 1, date: '2026-12-01', note: null, created_by: ME, created_at: '2026-12-01T04:00:00.000Z', ...o })

describe('split incomes in the notifications', () => {
  it('the user received it and owes the others: "You owe"', () => {
    const b: SplitBaseline = { expenses: [tx('income', 't1', ME, '2026-12-01', [ME, 40000], ['bella', 60000])], settlements: [] }
    expect(texts(splitsOf(run(b).notices))).toEqual([`You owe ${formatPeso(60000)} in Family`])
  })
  it('someone else received it with a share for the user: "You are owed"', () => {
    const b: SplitBaseline = { expenses: [tx('income', 't1', 'bella', '2026-12-01', ['bella', 40000], [ME, 60000])], settlements: [] }
    expect(texts(splitsOf(run(b).notices))).toEqual([`You are owed ${formatPeso(60000)} in Family`])
  })
  it('the open-since date counts a split income: 30 days after it the reminder replaces the plain line', () => {
    const owed = (date: string): SplitBaseline => ({ expenses: [tx('income', 't1', 'bella', date, ['bella', 40000], [ME, 60000])], settlements: [] })
    expect(texts(splitsOf(run(owed('2026-11-06')).notices))).toEqual([`You are owed ${formatPeso(60000)} in Family`]) // 29 days
    const n = splitsOf(run(owed('2026-11-05')).notices) // 30 days
    expect(texts(n)).toEqual([`Bella still owes you ${formatPeso(60000)}`])
    expect(n[0]!.key).toBe('w1:split:still-owed:bella:2026-11-05:1')
    const owes: SplitBaseline = { expenses: [tx('income', 't1', ME, '2026-11-05', [ME, 40000], ['bella', 60000])], settlements: [] }
    expect(splitsOf(run(owes).notices)[0]!.key).toBe('w1:split:still-owe:2026-11-05:1')
  })
  it('the earliest of an expense and an income counts, and a settlement restarts the count', () => {
    const expenses = [tx('income', 'i1', ME, '2026-10-01', [ME, 100], ['bella', 900]), tx('expense', 'e1', 'bella', '2026-11-20', ['bella', 100], [ME, 900])]
    expect(splitsOf(run({ expenses, settlements: [] }).notices)[0]!.key).toBe('w1:split:still-owe:2026-10-01:2') // 65 days, since the income
    const after = run({ expenses, settlements: [settlement({ amount_minor: 500, date: '2026-11-01' })] }) // the income is before the settlement: only the expense counts
    expect(texts(splitsOf(after.notices)).filter((t) => !t.startsWith('Settlement'))).toEqual([`You owe ${formatPeso(1300)} in Family`]) // 15 days: still the plain line
  })
  it('an income the user is not involved in does not move their open-since date', () => {
    const b: SplitBaseline = { expenses: [tx('income', 'i1', 'bella', '2026-09-01', ['bella', 100], ['carlo', 900]), tx('expense', 'e1', 'bella', '2026-12-01', ['bella', 100], [ME, 900])], settlements: [] }
    expect(texts(splitsOf(run(b).notices))).toEqual([`You owe ${formatPeso(900)} in Family`]) // only the 4 day old expense involves the user
  })
})

describe('an old snapshot without transaction types', () => {
  const untyped: SplitBaseline = { expenses: [tx(undefined, 't1', ME, '2026-10-01', [ME, 40000], ['bella', 60000])], settlements: [] }
  it('gives no split notification and names a Split wallet in the could-not-be-loaded note', () => {
    const r = run(untyped)
    expect(splitsOf(r.notices)).toEqual([])
    expect(r.missing).toContain('Family')
    expect(splitDataMissing({ ...wb(untyped), inputs: inputs(untyped) })).toBe(true)
    expect(splitDataMissing({ ...wb({ expenses: [], settlements: [] }), inputs: inputs({ expenses: [], settlements: [] }) })).toBe(false) // zero splits have no rows: fine
  })
  it('a Shared Log wallet with such a snapshot is simply left out', () => {
    const r = run(untyped, { wallet: { ...W1, mode: 'shared_log' } })
    expect(splitsOf(r.notices)).toEqual([])
    expect(r.missing).not.toContain('Family')
  })
  it('read back from the device snapshot it is dropped the same way', async () => {
    const { cache } = await freshStores()
    const NOW = new Date(2026, 11, 5, 10)
    const month = currentMonth(NOW)
    await cache.put(walletsKey('u1'), [W1])
    await cache.put(dashboardKey('u1', 'w1', month), { ...inputs(untyped), month })
    await cache.put(recurringKey('u1', 'w1'), { rules: [], skips: [], links: [], accounts: [], categories: [] })
    await cache.put(fundsKey('u1', 'w1'), { funds: [], entries: [], linked: [] })
    await cache.put(eventsKey('u1', 'w1'), { events: [], categories: [], spend: [], labels: null })
    await cache.put(membersKey('u1', 'w1'), MEMBERS)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = { from: () => { throw new TypeError('Failed to fetch') }, rpc: () => { throw new TypeError('Failed to fetch') } } as unknown as SupabaseClient
    const b = await loadBaseline(cache, down, 'u1', [], NOW)
    spy.mockRestore()
    expect(b.wallets[0]!.inputs?.splits).toBeUndefined()
    const r = buildNotifications({ ...b, userId: ME }, [])
    expect(splitsOf(r.notices)).toEqual([])
    expect(r.missing).toContain('Family')
  })
})
