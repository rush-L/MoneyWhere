// Split notifications (spec 16): owe / owed, 30-day reminders, settlements others recorded. Made-up names and amounts only.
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
import { balancesCard, positionText, type Settlement, type SplitBaseline } from '../split/split'
import type { NewTransaction } from '../transactions/transaction'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { loadBaseline } from './notificationData'
import { buildNotifications, GROUP_ORDER, GROUP_TITLE, type Baseline, type Notice, type WalletBaseline } from './notifications'

const TODAY = '2026-12-05'
const ME = 'me'
const wallet = (id: string, name: string, o: Partial<Wallet> = {}): Wallet => ({ id, name, currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const W1 = wallet('w1', 'Family')
const member = (userId: string, displayName: string | null, joinedAt: string): Member => ({ userId, role: 'member', joinedAt, displayName, avatarUrl: null })
const MEMBERS = [member(ME, 'Me', '1'), member('bella', 'Bella', '2'), member('carlo', 'Carlo', '3')]

/** An exact split: `payer` paid, each [user, share] owes its share. */
const exp = (id: string, payer: string | null, date: string, ...s: [string | null, number][]): SplitExpense => ({ id, type: 'expense', method: 'exact', payer, date, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const noon = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y!, m! - 1, d, 12).toISOString() }
let seq = 0
const settle = (o: Partial<Settlement> = {}): Settlement => ({ id: `s${++seq}`, payer_user_id: 'bella', receiver_user_id: ME, amount_minor: 50000, date: '2026-12-04', note: null, created_by: 'bella', created_at: noon('2026-12-04'), ...o })
const inputs = (splits: SplitBaseline | undefined): DashboardInputs => ({ month: '2026-12-01', accounts: [], budgets: [], spend: [], income: [], carry: { budgets: [], spend: [] }, categories: [], confirmed: [], ...(splits ? { splits } : {}) })
const wb = (splits: SplitBaseline | undefined, o: Partial<WalletBaseline> = {}): WalletBaseline => ({ wallet: W1, inputs: inputs(splits), recurring: { rules: [], skips: [], links: [], accounts: [], categories: [] }, funds: undefined, events: undefined, members: MEMBERS, ...o })
const base = (...wallets: WalletBaseline[]): Baseline => ({ userId: ME, today: TODAY, walletsLoaded: true, wallets, wishlist: { items: [], linked: [], wallets: [], declaration: null } as never })
const splitsOf = (...a: Notice[]) => a.filter((n) => n.group === 'splits')
const run = (b: SplitBaseline | undefined, o: Partial<WalletBaseline> = {}, items: OutboxItem[] = [], today = TODAY) => splitsOf(...buildNotifications({ ...base(wb(b, o)), today }, items).notices)
const texts = (n: Notice[]) => n.map((x) => x.text)
/** The user paid 1,000.00 and Bella's share is 600.00 (Bella owes the user 600.00). */
const owed = (date: string): SplitBaseline => ({ expenses: [exp('t1', ME, date, [ME, 40000], ['bella', 60000])], settlements: [] })
/** Bella paid 1,000.00 and the user's share is 600.00 (the user owes 600.00). */
const owes = (date: string): SplitBaseline => ({ expenses: [exp('t1', 'bella', date, ['bella', 40000], [ME, 60000])], settlements: [] })

describe('group', () => {
  it('Splits is after Events and before Activity', () => {
    expect(GROUP_ORDER.slice(-4)).toEqual(['events', 'splits', 'reminders', 'activity'])
    expect(GROUP_TITLE.splits).toBe('Splits')
  })
})

describe('owe and owed (the Balances card figures)', () => {
  it('owed: "You are owed" with the same amount as the Balances card, tapping opens Balances', () => {
    const b = owed('2026-12-01')
    const [n, ...rest] = run(b)
    expect(rest).toEqual([])
    expect(n!.text).toBe(`You are owed ${formatPeso(60000)} in Family`)
    expect(n!.key).toBe('w1:split:owed')
    expect(n).toMatchObject({ group: 'splits', target: 'balances', scope: 'w1', urgent: false, date: null, walletName: 'Family' })
    const card = balancesCard('split', b, [], [], 'w1', ME)
    expect(card.kind === 'position' && positionText(card.position, formatPeso)).toBe(`You are owed ${formatPeso(60000)}`)
  })
  it('owes: "You owe" with the card amount', () => {
    const [n] = run(owes('2026-12-01'))
    expect(n!.text).toBe(`You owe ${formatPeso(60000)} in Family`)
    expect(n!.key).toBe('w1:split:owe')
  })
  it('nothing when settled up, and a settlement that squares the balance clears it', () => {
    expect(run({ expenses: [], settlements: [] })).toEqual([])
    const sq = { ...owes('2026-12-01'), settlements: [settle({ payer_user_id: ME, receiver_user_id: 'bella', amount_minor: 60000, date: '2026-12-02', created_by: ME })] }
    expect(run(sq)).toEqual([])
  })
  it('pending outbox splits count like on the Balances card (and a blocked one does not)', () => {
    const payload: NewTransaction = { type: 'expense', account_id: 'a', destination_account_id: null, category_id: null, amount_minor: 3000, date: '2026-12-04', note: null, paid_by_user_id: 'bella', split: { method: 'exact', shares: [{ user_id: ME, amount_minor: 1000 }, { user_id: 'bella', amount_minor: 2000 }] } }
    const item = (status: OutboxItem['status']): OutboxItem => ({ seq: 1, id: 'n1', op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: ME, wallet_id: 'w1', created_at: 'x', status, attempt_count: 0, last_error: null, payload })
    expect(texts(run({ expenses: [], settlements: [] }, {}, [item('PENDING')]))).toEqual([`You owe ${formatPeso(1000)} in Family`])
    expect(run({ expenses: [], settlements: [] }, {}, [item('BLOCKED')])).toEqual([])
    expect(run({ expenses: [], settlements: [] }, {}, [item('CONFLICT')])).toEqual([])
  })
})

describe('coverage', () => {
  it('a shared-log wallet is covered only once it has a split or a settlement', () => {
    const shared = wallet('w1', 'Family', { mode: 'shared_log' })
    expect(splitsOf(...buildNotifications(base(wb({ expenses: [], settlements: [] }, { wallet: shared })), []).notices)).toEqual([])
    expect(texts(splitsOf(...buildNotifications(base(wb(owes('2026-12-01'), { wallet: shared })), []).notices))).toEqual([`You owe ${formatPeso(60000)} in Family`])
  })
  it('a shared-log wallet without split data is simply not covered (and not named)', () => {
    const shared = wallet('w1', 'Family', { mode: 'shared_log' })
    const c = buildNotifications(base(wb(undefined, { wallet: shared })), [])
    expect(splitsOf(...c.notices)).toEqual([])
    expect(c.missing).toEqual([])
  })
  it('a Split wallet saved before Split mode is named in the could-not-be-loaded note, never read as settled; its other notices stay', () => {
    const c = buildNotifications(base(wb(undefined)), [])
    expect(splitsOf(...c.notices)).toEqual([])
    expect(c.missing).toEqual(['Family'])
    expect(c.retain.scopes).toEqual(['w1'])
  })
  it('only the wallets passed (active ones) are covered: an archived wallet is not in the baseline', async () => {
    const { cache } = await freshStores()
    const NOW = new Date(2026, 11, 5, 10)
    const month = currentMonth(NOW)
    const archived = wallet('w9', 'Old', { archivedAt: '2026-01-01T00:00:00Z' })
    await cache.put(walletsKey('u1'), [W1, archived])
    for (const id of ['w1', 'w9']) {
      await cache.put(dashboardKey('u1', id, month), { ...inputs(owes('2026-12-01')), month })
      await cache.put(recurringKey('u1', id), { rules: [], skips: [], links: [], accounts: [], categories: [] })
      await cache.put(fundsKey('u1', id), { funds: [], entries: [], linked: [] })
      await cache.put(eventsKey('u1', id), { events: [], categories: [], spend: [], labels: null })
    }
    await cache.put(membersKey('u1', 'w1'), MEMBERS) // offline: the saved member list names people
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = { from: () => { throw new TypeError('Failed to fetch') }, rpc: () => { throw new TypeError('Failed to fetch') } } as unknown as SupabaseClient
    const b = await loadBaseline(cache, down, 'u1', [], NOW)
    spy.mockRestore()
    expect(b.userId).toBe('u1')
    expect(b.wallets.map((w) => w.wallet.id)).toEqual(['w1'])
    expect(b.wallets[0]!.members).toEqual(MEMBERS)
    expect(texts(splitsOf(...buildNotifications({ ...b, userId: ME }, []).notices))).toEqual([`You owe ${formatPeso(60000)} in Family`])
  })
})

describe('open for 30 days', () => {
  it('29 days: still the plain line; 30 days: the reminder replaces it', () => {
    expect(texts(run(owes('2026-11-06')))).toEqual([`You owe ${formatPeso(60000)} in Family`]) // 29 days
    const [n, ...rest] = run(owes('2026-11-05')) // 30 days
    expect(rest).toEqual([])
    expect(n!.text).toBe(`You still owe ${formatPeso(60000)} in Family`)
    expect(n!.key).toBe('w1:split:still-owe:2026-11-05:1')
    expect(n).toMatchObject({ urgent: false, date: null, target: 'balances' })
  })
  it('comes back as a new key every further 30 days (59 days is still period 1, 60 days is 2)', () => {
    expect(run(owes('2026-10-07'))[0]!.key).toBe('w1:split:still-owe:2026-10-07:1') // 59 days
    expect(run(owes('2026-10-06'))[0]!.key).toBe('w1:split:still-owe:2026-10-06:2') // 60 days
  })
  it('the open-since date is the EARLIEST involving expense on or after the latest settlement; a settlement restarts the count', () => {
    const b: SplitBaseline = { expenses: [exp('t1', 'bella', '2026-09-01', ['bella', 100], [ME, 1000]), exp('t2', 'bella', '2026-11-20', ['bella', 100], [ME, 3000])], settlements: [] }
    expect(run(b)[0]!.key).toBe('w1:split:still-owe:2026-09-01:3') // 95 days
    // the user settled on 2026-11-10 (paying back the first debt of 1000): t2 (after it) is what is open
    const settled: SplitBaseline = { ...b, settlements: [settle({ payer_user_id: ME, receiver_user_id: 'bella', amount_minor: 1000, date: '2026-11-10', created_by: ME })] }
    expect(texts(run(settled))).toEqual([`You owe ${formatPeso(3000)} in Family`]) // open since 2026-11-20: 15 days, no reminder
  })
  it('with no expense after the latest settlement, the count starts at that settlement', () => {
    const b: SplitBaseline = { expenses: [exp('t1', 'bella', '2026-08-01', ['bella', 100], [ME, 5000])], settlements: [settle({ payer_user_id: ME, receiver_user_id: 'bella', amount_minor: 2000, date: '2026-10-20', created_by: ME })] }
    expect(run(b)[0]!.key).toBe('w1:split:still-owe:2026-10-20:1') // 46 days; 3000 left
    expect(run(b)[0]!.text).toBe(`You still owe ${formatPeso(3000)} in Family`)
  })
  it('a settlement involving the user restarts it; one between two other people does not', () => {
    const old = owes('2026-10-01')
    const between = { ...old, settlements: [settle({ payer_user_id: 'carlo', receiver_user_id: 'bella', amount_minor: 1, date: '2026-12-01', created_by: 'carlo' })] }
    expect(run(between).find((n) => n.key.includes('still-owe'))!.key).toBe('w1:split:still-owe:2026-10-01:2')
    const mine = { ...old, settlements: [settle({ payer_user_id: ME, receiver_user_id: 'bella', amount_minor: 100, date: '2026-12-01', created_by: ME })] }
    expect(texts(run(mine))).toEqual([`You owe ${formatPeso(59900)} in Family`]) // settlement on 12-01: 4 days, plain line
  })
  it('an expense where the user is the payer of a split with nobody else (or only zero shares) is not "involving"', () => {
    const b: SplitBaseline = { expenses: [exp('t0', ME, '2026-01-01', [ME, 1000], ['bella', 0]), exp('t1', 'bella', '2026-12-01', ['bella', 100], [ME, 4000])], settlements: [] }
    expect(texts(run(b))).toEqual([`You owe ${formatPeso(4000)} in Family`])
  })
  it('a snapshot saved before expense dates were kept gives no reminder (the plain line), never a wrong date', () => {
    const b: SplitBaseline = { expenses: [{ id: 't1', type: 'expense', method: 'exact', payer: 'bella', shares: [{ user_id: 'bella', amount_minor: 100 }, { user_id: ME, amount_minor: 900 }] }], settlements: [] }
    expect(texts(run(b))).toEqual([`You owe ${formatPeso(900)} in Family`])
  })
  it('a pending split in the outbox is dated by its own date', () => {
    const payload: NewTransaction = { type: 'expense', account_id: 'a', destination_account_id: null, category_id: null, amount_minor: 3000, date: '2026-10-01', note: null, paid_by_user_id: 'bella', split: { method: 'exact', shares: [{ user_id: ME, amount_minor: 1000 }, { user_id: 'bella', amount_minor: 2000 }] } }
    const item: OutboxItem = { seq: 1, id: 'n1', op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: ME, wallet_id: 'w1', created_at: 'x', status: 'PENDING', attempt_count: 0, last_error: null, payload }
    expect(run({ expenses: [], settlements: [] }, {}, [item])[0]!.key).toBe('w1:split:still-owe:2026-10-01:2')
  })
})

describe('creditor reminders', () => {
  const two = (date: string): SplitBaseline => ({ expenses: [exp('t1', ME, date, [ME, 20000], ['bella', 30000], ['carlo', 50000])], settlements: [] })
  it('29 days: one plain "You are owed"; 30 days: one reminder per suggested payment to the user, replacing it', () => {
    expect(texts(run(two('2026-11-06')))).toEqual([`You are owed ${formatPeso(80000)} in Family`])
    const n = run(two('2026-11-05'))
    expect(texts(n).sort()).toEqual([`Bella still owes you ${formatPeso(30000)}`, `Carlo still owes you ${formatPeso(50000)}`])
    expect(n.map((x) => x.key).sort()).toEqual(['w1:split:still-owed:bella:2026-11-05:1', 'w1:split:still-owed:carlo:2026-11-05:1'])
    expect(n.every((x) => x.target === 'balances' && !x.urgent && x.date === null)).toBe(true)
  })
  it('a payer who left is "Former member"; unknown member list reads "Another member"', () => {
    const left = MEMBERS.filter((m) => m.userId !== 'bella')
    expect(texts(run(two('2026-11-05'), { members: left }))).toContain(`Former member still owes you ${formatPeso(30000)}`)
    expect(texts(run(two('2026-11-05'), { members: null }))).toContain(`Another member still owes you ${formatPeso(30000)}`)
  })
  it('a deleted account is in no suggestion, so in no reminder', () => {
    const b: SplitBaseline = { expenses: [exp('t1', ME, '2026-10-01', [ME, 20000], [null, 30000], ['bella', 10000])], settlements: [] }
    const n = run(b)
    expect(texts(n)).toEqual([`Bella still owes you ${formatPeso(10000)}`])
    expect(texts(n).join()).not.toMatch(/Deleted/)
    const onlyDeleted: SplitBaseline = { expenses: [exp('t1', ME, '2026-10-01', [ME, 20000], [null, 30000])], settlements: [] }
    // nobody can be reminded: the plain "You are owed" line stays instead of the user losing the notice
    expect(run(onlyDeleted).map((x) => [x.key, x.text])).toEqual([['w1:split:owed', `You are owed ${formatPeso(30000)} in ${run(onlyDeleted)[0]!.walletName}`]])
  })
  it('60 days is a new key', () => {
    expect(run(two('2026-10-06')).every((x) => x.key.endsWith(':2'))).toBe(true)
  })
})

describe('settlement notices', () => {
  const make = (o: Partial<Settlement>): Notice[] => run({ expenses: [], settlements: [settle(o)] }).filter((n) => n.key.includes(':split:settlement:'))
  it('someone else recorded a payment to the user: listed with the payer and amount, dated by the settlement', () => {
    const [n] = make({ id: 'sx' })
    expect(n!.text).toBe(`Settlement: Bella paid you ${formatPeso(50000)}`)
    expect(n!.key).toBe('w1:split:settlement:sx')
    expect(n).toMatchObject({ date: '2026-12-04', target: 'balances', urgent: false, group: 'splits' })
  })
  it('and a payment from the user recorded by another member reads "You paid Bella"', () => {
    expect(make({ payer_user_id: ME, receiver_user_id: 'bella', created_by: 'bella' })[0]!.text).toBe(`Settlement: You paid Bella ${formatPeso(50000)}`)
  })
  it('7 days is listed (inclusive), 8 days is not', () => {
    expect(make({ created_at: noon('2026-11-28') })).toHaveLength(1)
    expect(make({ created_at: noon('2026-11-27') })).toHaveLength(0)
  })
  it('never one the user recorded, and never one between two other people', () => {
    expect(make({ created_by: ME })).toHaveLength(0)
    expect(make({ payer_user_id: 'bella', receiver_user_id: 'carlo', created_by: 'bella' })).toHaveLength(0)
    expect(make({ payer_user_id: 'bella', receiver_user_id: 'carlo', created_by: 'carlo' })).toHaveLength(0)
  })
  it('a deleted settlement is gone', () => {
    expect(make({})).toHaveLength(1)
    expect(run({ expenses: [], settlements: [] })).toEqual([])
  })
  it('names a third-party recorder, and a former or anonymized one', () => {
    expect(make({ payer_user_id: 'bella', receiver_user_id: ME, created_by: 'carlo' })[0]!.text).toBe(`Settlement: Bella paid you ${formatPeso(50000)} · recorded by Carlo`)
    expect(make({ created_by: 'gone' })[0]!.text).toMatch(/ · recorded by Former member$/)
    expect(make({ created_by: null })[0]!.text).toMatch(/ · recorded by Deleted account$/)
    expect(make({ payer_user_id: null, created_by: null })[0]!.text).toBe(`Settlement: Deleted account paid you ${formatPeso(50000)}`.concat(' · recorded by Deleted account'))
  })
  it('a null recorder with the user not the recorder still counts as someone else', () => {
    expect(make({ payer_user_id: 'bella', created_by: null })).toHaveLength(1)
  })
})

describe('keys', () => {
  it('never contain an amount, so a balance that grows stays read', () => {
    const all = [...run(owes('2026-12-01')), ...run(owed('2026-10-01')), ...run(owes('2026-10-01')), ...run({ expenses: [], settlements: [settle()] })]
    expect(all.length).toBeGreaterThan(3)
    for (const n of all) expect(n.key).not.toMatch(/60000|600|50000|500/)
    expect(run(owes('2026-12-01'))[0]!.key).toBe(run({ expenses: [exp('t1', 'bella', '2026-12-01', ['bella', 100], [ME, 99999])], settlements: [] })[0]!.key)
  })
})
