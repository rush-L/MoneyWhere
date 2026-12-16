// Notification centre (spec 16): the pure rules. Made-up names and amounts only.
import { describe, expect, it } from 'vitest'
import { classifyOccurrences, formatPeso } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Budget } from '../budgets/budget'
import type { Category } from '../categories/category'
import type { DashboardInputs } from '../dashboard/dashboard'
import { classifyPayments, handledPayments, type InstallmentPlan, type PaymentLink } from '../installments/installments'
import { projectDashboard } from '../offline/localFinance'
import type { NewTransaction } from '../transactions/transaction'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import { handledKeys, toRuleRef, type RecurringRule } from '../recurring/recurring'
import type { RecurringData } from '../recurring/recurringData'
import type { FundEntry, FundsBaseline, ReservedFund } from '../reserved/reserved'
import type { Wallet } from '../wallets/wallet'
import type { WishlistItem, WishlistSnapshot } from '../wishlist/wishlist'
import {
  badgeText, bellLabel, buildNotifications, EMPTY_READ, GROUP_ORDER, GROUP_TITLE, groupActivity, markShownRead, missingNote, parseReadState, reconcileRead, scopeOf, settleRead, shortDay, sortNotices, startLastSeen, unreadNotices,
  type ActivityRow, type Baseline, type Notice, type ReadState, type WalletBaseline,
} from './notifications'

const TODAY = '2026-12-05'
const MONTH = '2026-12-01'
const wallet = (id: string, name: string, o: Partial<Wallet> = {}): Wallet => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const W1 = wallet('w1', 'Home')
const W2 = wallet('w2', 'Family')

const cat = (id: string, name = id): Category => ({ id, walletId: 'w1', parentId: null, name, kind: 'expense' })
const bud = (categoryId: string, amountMinor: number, month = MONTH, rollover = false): Budget => ({ id: `${categoryId}-${month}`, walletId: 'w1', categoryId, month, amountMinor, rollover })
let n = 0
const exp = (category_id: string, amount_minor: number, date = '2026-12-02') => ({ id: `s${n++}`, type: 'expense' as const, amount_minor, category_id, date })
const acct = (o: Partial<Account> = {}): Account => ({ id: 'a1', walletId: 'w1', name: 'Wallet cash', type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false, ...o })
const card = (o: Partial<Account> = {}) => acct({ id: 'visa', name: 'Visa', type: 'credit_card', creditLimitMinor: 5000000, dueDay: null, ...o })

/** `budgets` = every budget of the wallet (all months, as the Dashboard service loads them); the month's own are picked out. */
const inputs = (o: Partial<DashboardInputs> = {}): DashboardInputs => {
  const all: Budget[] = [...(o.budgets ?? [])]
  return { month: MONTH, accounts: [], spend: [], income: [], carry: { budgets: all, spend: [] }, categories: [cat('food', 'Food'), cat('fun', 'Fun')], confirmed: [], ...o, budgets: all.filter((b) => b.month === MONTH) }
}
const rule = (o: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 'r1', wallet_id: 'w1', type: 'expense', amount_minor: 1500000, account_id: 'a1', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: 'Rent',
  frequency: 'monthly', interval_count: 1, start_date: '2026-12-05', end_date: null, paused_at: null, created_by: 'me', ...o,
})
const recurring = (rules: RecurringRule[] = [], o: Partial<RecurringData> = {}): RecurringData => ({ rules, skips: [], links: [], accounts: [acct()], categories: [cat('food', 'Food')], ...o })

const outboxItem = (id: string, payload: Partial<NewTransaction>, status: OutboxStatus = 'PENDING', wallet_id = 'w1'): OutboxItem => ({
  seq: 1, id, op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: 'me', wallet_id, created_at: 'x', status, attempt_count: 0, last_error: null,
  payload: { type: 'expense', account_id: 'a1', destination_account_id: null, category_id: 'food', amount_minor: 100, date: '2026-12-04', note: null, ...payload },
})

const wl = (o: Partial<WishlistItem> = {}): WishlistItem => ({
  id: 'i1', wallet_id: 'w1', created_by: 'me', name: 'Bike', target_minor: 100000, funding_account_id: 'fund', category_id: null, target_date: null, wait_until: null, note: null, decision: 'planned', created_at: 'x', ...o,
})
const snapshot = (items: WishlistItem[], linked: WishlistSnapshot['linked'] = []): WishlistSnapshot => ({ items, linked, wallets: [], declaration: null })
const funding = (amount_minor: number, itemId = 'i1') => ({
  id: `f${n++}`, type: 'transfer' as const, amount_minor, account_id: 'src', destination_account_id: 'fund', category_id: null, date: '2026-12-01', note: null, created_by: 'me', paid_by_user_id: null, wishlist_item_id: itemId,
})

const base = (wallets: WalletBaseline[], wishlist: WishlistSnapshot | null = snapshot([])): Baseline => ({ userId: 'me', today: TODAY, walletsLoaded: true, wallets, wishlist })
const forWallet = (i: DashboardInputs, r: RecurringData = recurring(), w = W1): WalletBaseline => ({ wallet: w, inputs: i, recurring: r })
const texts = (notices: readonly Notice[]) => notices.map((x) => x.text)
const build = (b: Baseline, items: OutboxItem[] = []) => buildNotifications(b, items)

describe('budgets: Warning and Exceeded at the edges', () => {
  const at = (spent: number, amount = 10000) => texts(build(base([forWallet(inputs({ budgets: [bud('food', amount)], spend: [exp('food', spent)] }))])).notices)
  it('79% lists nothing', () => expect(at(7900)).toEqual([]))
  it('80% reached lists the warning', () => expect(at(8000)).toEqual(['Food reached 80% of its budget']))
  it('99% is still the warning', () => expect(at(9900)).toEqual(['Food reached 80% of its budget']))
  it('exactly 100% is over budget', () => expect(at(10000)).toEqual(['Food is over budget']))
  it('a limit of zero is over budget from the start', () => expect(at(0, 0)).toEqual(['Food is over budget']))
  it('uses the limit including carry-over (spec 12.1)', () => {
    const prev = bud('food', 10000, '2026-11-01', true)
    const i = inputs({ budgets: [prev, bud('food', 10000)], spend: [exp('food', 14400)], carry: { budgets: [prev, bud('food', 10000)], spend: [exp('food', 2000, '2026-11-10')] } })
    // limit 10000 + carry 8000 = 18000: 14400 is 80% (warning). Without the carry it would be over budget.
    expect(texts(build(base([forWallet(i)])).notices)).toEqual(['Food reached 80% of its budget'])
  })
  it('only budgets of the current month are listed', () => {
    const i = inputs({ budgets: [bud('food', 1000, '2026-11-01'), bud('fun', 10000)], spend: [exp('food', 5000, '2026-11-10')] })
    expect(build(base([forWallet(i)])).notices).toEqual([])
  })
  it('keys carry the category, month and level, so a change of level is a new notification', () => {
    const warn = build(base([forWallet(inputs({ budgets: [bud('food', 10000)], spend: [exp('food', 8000)] }))])).notices[0]!
    const over = build(base([forWallet(inputs({ budgets: [bud('food', 10000)], spend: [exp('food', 10000)] }))])).notices[0]!
    expect(warn.key).toBe('w1:budget:food:2026-12-01:warning')
    expect(over.key).toBe('w1:budget:food:2026-12-01:exceeded')
  })
  it('lists every budget, not only the three the Dashboard shows', () => {
    const cats = ['a', 'b', 'c', 'd', 'e'].map((c) => cat(c, c.toUpperCase()))
    const i = inputs({ categories: cats, budgets: cats.map((c) => bud(c.id, 1000)), spend: cats.map((c) => exp(c.id, 1000)) })
    expect(build(base([forWallet(i)])).notices).toHaveLength(5)
  })
})

describe('credit accounts (spec 7.1)', () => {
  const run = (a: Account[]) => build(base([forWallet(inputs({ accounts: a }))])).notices
  it('lists a card with something owed whose due date is within the lead time, with the Dashboard wording', () => {
    const [x] = run([card({ currentBalanceMinor: -1200000, dueDay: 8 })])
    expect(x!.text).toBe(`Visa: ${formatPeso(1200000)} owed. Due in 3 days.`)
    expect(x!.key).toBe('w1:credit-due:visa:2026-12-08')
  })
  it('the lead-time edge (spec 16, Reminders): default 3 days lists due in 3 days, not in 4 (Needs attention keeps 7)', () => {
    expect(run([card({ currentBalanceMinor: -100, dueDay: 8 })])).toHaveLength(1)
    expect(run([card({ currentBalanceMinor: -100, dueDay: 9 })])).toHaveLength(0)
  })
  it('a lead time of 7 lists due in 7 days, not in 8', () => {
    const lead7 = (a: Account[]) => build({ ...base([forWallet(inputs({ accounts: a }))]), reminders: { log: { enabled: false, time: '20:00' }, leadDays: 7 } }).notices
    expect(lead7([card({ currentBalanceMinor: -100, dueDay: 12 })])).toHaveLength(1)
    expect(lead7([card({ currentBalanceMinor: -100, dueDay: 13 })])).toHaveLength(0)
  })
  it('on the due day the reminder is a new key and urgent', () => {
    const [x] = run([card({ currentBalanceMinor: -100, dueDay: 5 })])
    expect(x).toMatchObject({ key: 'w1:credit-due:visa:2026-12-05:today', urgent: true, text: `Visa: ${formatPeso(100)} owed. Due today.` })
  })
  it('only while owed: a paid-off or in-credit account is not listed', () => {
    expect(run([card({ currentBalanceMinor: 0, dueDay: 8 })])).toEqual([])
    expect(run([card({ currentBalanceMinor: 500, dueDay: 8 })])).toEqual([])
  })
  it('a loan with a due day counts too', () => {
    expect(texts(run([acct({ id: 'l', name: 'Phone loan', type: 'loan', currentBalanceMinor: -50000, dueDay: 5 })]))).toEqual([`Phone loan: ${formatPeso(50000)} owed. Due today.`])
  })
  it('over its limit is listed (and is urgent); exactly at the limit is over too', () => {
    const [x] = run([card({ currentBalanceMinor: -5000000 })])
    expect(x).toMatchObject({ text: 'Visa is over its credit limit', urgent: true, key: 'w1:credit-over:visa', group: 'bills' })
    expect(run([card({ currentBalanceMinor: -4999900 })])).toEqual([])
  })
  it('a pending payment (outbox transfer into the card) clears it, like the Dashboard', () => {
    const a = [card({ currentBalanceMinor: -1200000, dueDay: 8 }), acct({ id: 'a1', currentBalanceMinor: 5000000 })]
    const pay = outboxItem('p1', { type: 'transfer', account_id: 'a1', destination_account_id: 'visa', category_id: null, amount_minor: 1200000 })
    expect(build(base([forWallet(inputs({ accounts: a }))]), [pay]).notices).toEqual([])
  })
})

describe('recurring: due and upcoming (spec 9.3)', () => {
  const run = (rules: RecurringRule[], r: Partial<RecurringData> = {}, items: OutboxItem[] = []) => build(base([forWallet(inputs(), recurring(rules, r))]), items).notices
  it('due today is Due, not overdue; a passed date is Due and overdue; the next 7 days are Upcoming', () => {
    const out = run([rule({ id: 'today' }), rule({ id: 'late', start_date: '2026-12-03', note: 'Water' }), rule({ id: 'soon', start_date: '2026-12-09', note: 'Gym' }), rule({ id: 'far', start_date: '2026-12-13', note: 'Later' })])
    expect(out.map((x) => [x.text, x.overdue, x.key])).toEqual([
      ['Water is due', true, 'w1:rec:late:2026-12-03:due'],
      ['Rent is due', false, 'w1:rec:today:2026-12-05:due'],
      ['Gym on 9 Dec', false, 'w1:rec:soon:2026-12-09:upcoming'],
    ])
  })
  it('an occurrence handled by a server transaction, a skip or an outbox item (any status) is not listed', () => {
    expect(run([rule()], { links: [{ recurring_rule_id: 'r1', occurrence_date: '2026-12-05' }] })).toEqual([])
    expect(run([rule()], { skips: [{ rule_id: 'r1', occurrence_date: '2026-12-05' }] })).toEqual([])
    for (const status of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) {
      const item = outboxItem('c1', { recurring_rule_id: 'r1', occurrence_date: '2026-12-05' }, status)
      expect(run([rule()], {}, [item]), status).toEqual([])
    }
  })
  it("another wallet's outbox item does not hide it", () => {
    const item = outboxItem('c1', { recurring_rule_id: 'r1', occurrence_date: '2026-12-05' }, 'PENDING', 'w2')
    expect(run([rule()], {}, [item])).toHaveLength(1)
  })
  it('a paused rule produces nothing; an ended rule produces nothing', () => {
    expect(run([rule({ paused_at: '2026-12-01T00:00:00Z' }), rule({ id: 'e', end_date: '2026-12-01' })])).toEqual([])
  })
  it('keeps the 12-per-rule cap of the Upcoming & due card', () => {
    const weekly = rule({ frequency: 'weekly', start_date: '2026-01-01' }) // ~48 unhandled weekly occurrences are due by 2026-12-05
    const due = run([weekly]).filter((x) => x.key.endsWith(':due'))
    expect(due).toHaveLength(12)
  })
  it('matches Upcoming & due exactly for the same data (same classifier, same handled set)', () => {
    const rules = [rule({ id: 'a', start_date: '2026-11-20' }), rule({ id: 'b', start_date: '2026-12-08', note: 'Gym' }), rule({ id: 'c', frequency: 'weekly', start_date: '2026-11-28', note: 'Bus' })]
    const items = [outboxItem('c1', { recurring_rule_id: 'c', occurrence_date: '2026-12-05' })]
    const r = recurring(rules, { skips: [{ rule_id: 'c', occurrence_date: '2026-11-28' }] })
    const lists = classifyOccurrences(rules.map(toRuleRef), handledKeys(r, items), TODAY)
    const out = build(base([forWallet(inputs(), r)]), items).notices
    expect(out.filter((x) => x.key.endsWith(':due')).map((x) => x.date)).toEqual(lists.due.map((o) => o.date))
    expect(out.filter((x) => x.key.endsWith(':upcoming')).map((x) => x.date)).toEqual(lists.upcoming.map((o) => o.date))
  })
  it('a transfer rule is named by its accounts and an income rule without a note by "Income"', () => {
    const r = recurring([rule({ id: 't', type: 'transfer', note: null, destination_account_id: 'a2', category_id: null }), rule({ id: 'i', type: 'income', note: null, category_id: null })], { accounts: [acct(), acct({ id: 'a2', name: 'Savings' })] })
    expect(texts(build(base([forWallet(inputs(), r)])).notices).sort()).toEqual(['Income is due', 'Wallet cash → Savings is due'])
  })
})

describe('wishlist (spec 9.4)', () => {
  const run = (items: WishlistItem[], linked: WishlistSnapshot['linked'] = [], outbox: OutboxItem[] = []) => build(base([forWallet(inputs())], snapshot(items, linked)), outbox).notices
  it('Still want it? lists once the waiting period has ended (the wait-until day itself)', () => {
    expect(texts(run([wl({ decision: 'waiting', wait_until: '2026-12-05' })]))).toEqual(['Still want the Bike?'])
    expect(run([wl({ decision: 'waiting', wait_until: '2026-12-06' })])).toEqual([])
  })
  it('target date within 7 days, today, tomorrow and passed; not beyond 7 days, not without a date', () => {
    const at = (target_date: string | null) => texts(run([wl({ target_date })]))
    expect(at('2026-12-10')).toEqual(['Bike: target date in 5 days'])
    expect(at('2026-12-12')).toEqual(['Bike: target date in 7 days'])
    expect(at('2026-12-13')).toEqual([])
    expect(at('2026-12-05')).toEqual(['Bike: target date is today'])
    expect(at('2026-12-06')).toEqual(['Bike: target date tomorrow'])
    expect(at('2026-12-01')).toEqual(['Bike: target date passed'])
    expect(at(null)).toEqual([])
    expect(run([wl({ target_date: '2026-12-01' })])[0]!.urgent).toBe(true)
    expect(run([wl({ target_date: '2026-12-10' })])[0]!.urgent).toBe(false)
  })
  it('a waiting item (not yet asked again) also gets the target-date notification', () => {
    expect(texts(run([wl({ decision: 'waiting', wait_until: '2026-12-20', target_date: '2026-12-08' })]))).toEqual(['Bike: target date in 3 days'])
  })
  it('fully funded when Funded >= target, instead of the target-date line', () => {
    const out = run([wl({ target_date: '2026-12-08' })], [funding(100000)])
    expect(texts(out)).toEqual(['Bike is fully funded'])
    expect(texts(run([wl()], [funding(99999)]))).toEqual([])
  })
  it('pending funding counts like on the Wishlist (and a rejected one does not)', () => {
    const fund = (status: OutboxStatus) => outboxItem('f1', { type: 'transfer', account_id: 'src', destination_account_id: 'fund', category_id: null, amount_minor: 100000, wishlist_item_id: 'i1' }, status)
    expect(texts(run([wl()], [], [fund('PENDING')]))).toEqual(['Bike is fully funded'])
    expect(run([wl()], [], [fund('BLOCKED')])).toEqual([])
  })
  it('nothing once bought (a server purchase, or an outbox purchase in any status) or cancelled', () => {
    const late = { target_date: '2026-12-01' }
    const buy = { id: 'p1', type: 'expense' as const, amount_minor: 100000, account_id: 'fund', destination_account_id: null, category_id: null, date: '2026-12-02', note: null, created_by: 'me', paid_by_user_id: 'me', wishlist_item_id: 'i1' }
    expect(texts(run([wl(late)]))).toEqual(['Bike: target date passed']) // control: it does notify while open
    expect(run([wl(late)], [buy])).toEqual([])
    for (const status of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) {
      expect(run([wl(late)], [], [outboxItem('b1', { wishlist_item_id: 'i1', amount_minor: 100000 }, status)]), status).toEqual([])
    }
    expect(run([wl({ ...late, decision: 'cancelled' })], [funding(100000)])).toEqual([]) // cancelled: not even "fully funded"
    expect(run([wl({ decision: 'cancelled', wait_until: '2026-12-01' })])).toEqual([])
  })
  it('names the wallet, or Private for a private item; an archived wallet\'s items are left out', () => {
    const b = base([forWallet(inputs())], snapshot([wl({ target_date: '2026-12-08' }), wl({ id: 'i2', name: 'Camera', wallet_id: null, funding_account_id: null, target_date: '2026-12-08' }), wl({ id: 'i3', name: 'Sofa', wallet_id: 'archived-w', target_date: '2026-12-08' })]))
    const out = build(b).notices
    expect(out.map((x) => [x.text, x.walletName, x.wallet?.id ?? null])).toEqual([['Bike: target date in 3 days', 'Home', 'w1'], ['Camera: target date in 3 days', 'Private', null]])
    expect(out.every((x) => x.target === 'wishlist' && x.scope === 'wishlist')).toBe(true)
  })
  it('keys include the item and its event', () => {
    expect(run([wl({ target_date: '2026-12-08' })])[0]!.key).toBe('wishlist:date:i1:2026-12-08')
    expect(run([wl({ decision: 'waiting', wait_until: '2026-12-01' })])[0]!.key).toBe('wishlist:still:i1')
    expect(run([wl()], [funding(100000)])[0]!.key).toBe('wishlist:funded:i1')
  })
})

describe('consistency with the Dashboard for the same data, including pending items', () => {
  it('budget lines and credit attention come from the very figures projectDashboard returns', () => {
    const i = inputs({ budgets: [bud('food', 10000), bud('fun', 5000)], spend: [exp('food', 7000), exp('fun', 5100)], accounts: [card({ currentBalanceMinor: -1500000, dueDay: 6 }), acct({ id: 'a1', currentBalanceMinor: 100000 })] })
    const pending = [outboxItem('p1', { category_id: 'food', amount_minor: 1500 }), outboxItem('p2', { category_id: 'fun', amount_minor: 100 }, 'BLOCKED')]
    const d = projectDashboard(i, pending, 'w1', TODAY)
    const out = build(base([forWallet(i)]), pending).notices
    const flagged = d.budgetLines.filter((l) => l.status !== 'normal')
    expect(out.filter((x) => x.group === 'budgets').map((x) => x.key.replace('w1:budget:', '')).sort()).toEqual(flagged.map((l) => `${l.categoryId}:${d.month}:${l.status}`).sort())
    expect(flagged.map((l) => [l.categoryId, l.status]).sort()).toEqual([['food', 'warning'], ['fun', 'exceeded']]) // 8500/10000 with the pending one; the BLOCKED one never counts
    expect(out.filter((x) => x.group === 'bills').map((x) => x.key).sort()).toEqual(d.creditAttention.map((c) => (c.kind === 'over-limit' ? `w1:credit-over:${c.accountId}` : `w1:credit-due:${c.accountId}:${c.dueDate}`)).sort())
  })
  it('a pending expense moves a budget from normal to Warning and then to Exceeded, as on the Dashboard', () => {
    const i = inputs({ budgets: [bud('food', 10000)], spend: [exp('food', 7000)] })
    const st = (amount: number) => build(base([forWallet(i)]), [outboxItem('p1', { amount_minor: amount })]).notices.map((x) => x.key.split(':').pop())
    expect(st(500)).toEqual([])
    expect(st(1000)).toEqual(['warning'])
    expect(st(3000)).toEqual(['exceeded'])
  })
  it('the budget-line list is a superset of the Dashboard attention list and does not change it', () => {
    const i = inputs({ budgets: [bud('food', 1000), bud('fun', 1000)], spend: [] })
    const d = projectDashboard(i, [], 'w1', TODAY)
    expect(d.attention).toEqual(d.budgetLines.slice(0, 3))
  })
})

describe('what is covered', () => {
  it('a wallet that could not be loaded is named and left out, never "nothing due"', () => {
    const missing: WalletBaseline = { wallet: W2, inputs: null, recurring: null }
    const c = build(base([forWallet(inputs({ budgets: [bud('food', 100)], spend: [exp('food', 100)] })), missing]))
    expect(c.missing).toEqual(['Family'])
    expect(c.retain).toEqual({ all: false, scopes: ['w2'] })
    expect(c.notices.every((x) => x.scope === 'w1')).toBe(true)
    expect(missingNote(c.missing)).toBe('Family could not be loaded and is left out. Connect to the internet to load it.')
  })
  it('a wallet with only one of its two loads failing is also left out', () => {
    const half: WalletBaseline = { wallet: W2, inputs: inputs(), recurring: null }
    expect(build(base([half])).missing).toEqual(['Family'])
  })
  it('an unloaded wishlist is named and its keys kept', () => {
    const c = build(base([forWallet(inputs())], null))
    expect(c.missing).toEqual(['Wishlist'])
    expect(c.retain.scopes).toEqual(['wishlist'])
  })
  it('an unloaded wallet list keeps every read key', () => {
    const c = build({ userId: 'me', today: TODAY, walletsLoaded: false, wallets: [], wishlist: null })
    expect(c.notices).toEqual([])
    expect(c.retain.all).toBe(true)
    expect(missingNote(c.missing)).toContain('Your wallets')
  })
  it('names several missing wallets in one sentence', () => {
    expect(missingNote(['A', 'B', 'C'])).toBe('A, B and C could not be loaded and are left out. Connect to the internet to load them.')
    expect(missingNote([])).toBeNull()
  })
  it('notifies for every wallet it is given and names each', () => {
    const b = base([forWallet(inputs({ budgets: [bud('food', 100)], spend: [exp('food', 100)] })), forWallet(inputs(), recurring([rule({ wallet_id: 'w2' })]), W2)])
    expect(build(b).notices.map((x) => [x.group, x.walletName])).toEqual([['bills', 'Family'], ['budgets', 'Home']])
  })
})

describe('reserved funds (spec 12.3 and 16)', () => {
  const MONTHLY = { schedule_amount_minor: 50000, schedule_frequency: 'monthly' as const, schedule_interval: 1, schedule_start_date: '2026-12-05', schedule_end_date: null as string | null }
  const fund = (o: Partial<ReservedFund> = {}): ReservedFund => ({
    id: 'f1', wallet_id: 'w1', account_id: 'a1', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: 'x', ...o,
  })
  const ent = (o: Partial<FundEntry> & { id: string }): FundEntry => ({ fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 100000, entry_date: '2026-12-01', note: null, created_by: 'me', created_at: 'x', ...o })
  const funds = (f: ReservedFund[], entries: FundEntry[] = [], o: Partial<FundsBaseline> = {}): FundsBaseline => ({ funds: f, entries, linked: [], skips: [], ...o })
  const wb = (fb: FundsBaseline | null | undefined, i = inputs({ accounts: [acct({ currentBalanceMinor: 1000000 })] }), w = W1): WalletBaseline => ({ wallet: w, inputs: i, recurring: recurring(), funds: fb })
  const run = (fb: FundsBaseline | null | undefined, i?: DashboardInputs, items: OutboxItem[] = []) => build(base([wb(fb, i)]), items).notices.filter((x) => x.group === 'reserved')
  const one = (fb: FundsBaseline) => run(fb)

  it('a scheduled reserve that is due lists "Reserve ₱500.00 for Christmas", overdue and urgent when its date has passed', () => {
    const [x, ...rest] = one(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-01', schedule_end_date: '2026-12-01' })]))
    expect(rest).toEqual([])
    expect(x).toMatchObject({ text: `Reserve ${formatPeso(50000)} for Christmas`, overdue: true, urgent: true, target: 'dashboard', date: '2026-12-01', group: 'reserved', walletName: 'Home' })
    expect(x!.key).toBe('w1:fund:f1:reserve:2026-12-01:due')
  })
  it('due today is due but not overdue; within 7 days is upcoming, 8 days is not listed', () => {
    const today = one(funds([fund(MONTHLY)]))[0]!
    expect(today).toMatchObject({ overdue: false, urgent: false, target: 'dashboard' })
    expect(today.key).toBe('w1:fund:f1:reserve:2026-12-05:due')
    const soon = one(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-12' })]))[0]!
    expect(soon).toMatchObject({ text: `Reserve ${formatPeso(50000)} for Christmas on 12 Dec`, target: 'dashboard', date: '2026-12-12' })
    expect(soon.key).toBe('w1:fund:f1:reserve:2026-12-12:upcoming')
    expect(one(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-13' })]))).toEqual([])
  })
  it('the state is part of the key: upcoming then due is a new notification', () => {
    expect(one(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-08' })]))[0]!.key).not.toBe(one(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-05' })]))[0]!.key)
  })
  it('handled occurrences (an entry with the date, or a skip) and fully reserved funds list no scheduled reserve', () => {
    expect(one(funds([fund(MONTHLY)], [ent({ id: 'e1', occurrence_date: '2026-12-05' })]))).toEqual([])
    expect(one(funds([fund(MONTHLY)], [], { skips: [{ fund_id: 'f1', occurrence_date: '2026-12-05' }] }))).toEqual([])
    expect(one(funds([fund({ ...MONTHLY, target_amount_minor: 100000 })], [ent({ id: 'e1' })])).map((x) => x.text)).toEqual(['Christmas is fully reserved']) // 100%: no scheduled reserve either
  })
  it('a snapshot saved before skips existed lists the occurrence and never fails', () => {
    const old = { funds: [fund(MONTHLY)], entries: [], linked: [] } as FundsBaseline
    expect(one(old).map((x) => x.text)).toEqual([`Reserve ${formatPeso(50000)} for Christmas`])
  })
  it('suggests min(amount, Left to reserve)', () => {
    const f = fund({ ...MONTHLY, target_amount_minor: 120000 })
    expect(one(funds([f], [ent({ id: 'e1', amount_minor: 90000 })]))[0]!.text).toBe(`Reserve ${formatPeso(30000)} for Christmas`)
  })
  it('fully reserved: 99.99% is not, exactly 100% is; it goes to the Reserved view and the key has no amount', () => {
    const f = fund({ target_amount_minor: 100000 })
    expect(one(funds([f], [ent({ id: 'e1', amount_minor: 99999 })]))).toEqual([])
    const [x] = one(funds([f], [ent({ id: 'e1', amount_minor: 100000 })]))
    expect(x).toMatchObject({ text: 'Christmas is fully reserved', target: 'reserved', urgent: false })
    expect(x!.key).toBe('w1:fund:f1:full')
    expect(one(funds([fund()], [ent({ id: 'e1', amount_minor: 100000 })]))).toEqual([]) // no target: never fully reserved
  })
  it('target date: 7 days is listed, 8 is not, passed is urgent; fully reserved or no target says nothing about it', () => {
    const tgt = (d: string, entries: FundEntry[] = []) => one(funds([fund({ target_amount_minor: 100000, target_date: d })], entries))
    expect(tgt('2026-12-12').map((x) => x.text)).toEqual(['Christmas: target date in 7 days'])
    expect(tgt('2026-12-13')).toEqual([])
    expect(tgt('2026-12-05').map((x) => x.text)).toEqual(['Christmas: target date is today'])
    const passed = tgt('2026-12-04')[0]!
    expect(passed).toMatchObject({ text: 'Christmas: target date passed', urgent: true, target: 'reserved' })
    expect(passed.key).toBe('w1:fund:f1:target-passed')
    expect(tgt('2026-12-10')[0]!.key).toBe('w1:fund:f1:target-soon')
    expect(tgt('2026-12-04', [ent({ id: 'e', amount_minor: 100000 })]).map((x) => x.text)).toEqual(['Christmas is fully reserved'])
    expect(one(funds([fund({ target_date: '2026-12-04' })]))).toEqual([]) // a date without a target
    expect(one(funds([fund({ target_amount_minor: 100000 })]))).toEqual([]) // a target without a date
  })
  it('an overspent fund is urgent, goes to the Reserved view, and its key carries no amount', () => {
    const f = fund()
    const items = [{ ...outboxItem('x1', { amount_minor: 30000, reserved_fund_id: 'f1' } as Partial<NewTransaction>) }]
    const [x] = run(funds([f], [ent({ id: 'e', amount_minor: 10000 })]), undefined, items)
    expect(x).toMatchObject({ text: `Christmas is overspent by ${formatPeso(20000)}`, urgent: true, target: 'reserved' })
    expect(x!.key).toBe('w1:fund:f1:overspent')
  })
  it('over-reserved: an asset account whose Free is below zero, with the pending-aware balance', () => {
    const i = inputs({ accounts: [acct({ currentBalanceMinor: 80000 })] })
    const fb = funds([fund()], [ent({ id: 'e', amount_minor: 100000 })])
    const [x] = run(fb, i)
    expect(x).toMatchObject({ text: `Wallet cash is over-reserved by ${formatPeso(20000)}`, urgent: true, target: 'reserved' })
    expect(x!.key).toBe('w1:fund:account:a1:over')
    expect(run(funds([fund()], [ent({ id: 'e', amount_minor: 80000 })]), i)).toEqual([]) // Free exactly 0
    // a queued expense lowers the balance, so the account becomes over-reserved at once
    expect(run(funds([fund()], [ent({ id: 'e', amount_minor: 80000 })]), i, [outboxItem('p1', { amount_minor: 1 })]).map((y) => y.text)).toEqual([`Wallet cash is over-reserved by ${formatPeso(1)}`])
  })
  it('a credit account is never "over-reserved"', () => {
    const i = inputs({ accounts: [acct({ currentBalanceMinor: 1000000 }), card({ currentBalanceMinor: -900000 })] })
    expect(run(funds([fund()]), i)).toEqual([])
  })
  it('a wallet without funds, and one whose funds list is empty, adds nothing; no key ever holds an amount', () => {
    expect(run(funds([]))).toEqual([])
    expect(run(undefined)).toEqual([])
    const all = one(funds([fund({ ...MONTHLY, target_amount_minor: 100000, target_date: '2026-12-04' })], [ent({ id: 'e', amount_minor: 150000 })]))
    expect(all.length).toBeGreaterThan(0)
    for (const x of all) for (const amount of ['50000', '100000', '150000', '500']) expect(x.key).not.toContain(amount)
  })
  it('an archived wallet is not covered, so none of its funds notify', () => {
    const archivedBaseline = base([]) // archived wallets are left out of Baseline.wallets by the loader
    expect(build(archivedBaseline).notices).toEqual([])
  })
  it('a wallet whose funds could not be loaded is named and left out with its keys retained; other wallets still notify', () => {
    const c = build(base([wb(null, inputs(), W2), wb(funds([fund({ ...MONTHLY, schedule_start_date: '2026-12-01', schedule_end_date: '2026-12-01' })]))]))
    expect(c.missing).toEqual(['Family'])
    expect(c.retain).toEqual({ all: false, scopes: ['w2'] })
    expect(c.notices.filter((x) => x.group === 'reserved')).toHaveLength(1)
    expect(c.notices.every((x) => x.scope === 'w1')).toBe(true)
  })
  it('sits between Wishlist and Activity, and urgent items come first within the group', () => {
    const b = base([wb(funds([fund({ id: 'a', name: 'A', target_amount_minor: 100000 }), fund({ id: 'b', name: 'B', ...MONTHLY, schedule_start_date: '2026-12-01', schedule_end_date: '2026-12-01' })], [ent({ id: 'e', fund_id: 'a', amount_minor: 100000 })]))], snapshot([wl({ name: 'Bike', target_date: '2026-12-01' })]))
    const groups = build(b).notices.map((x) => x.group)
    expect(groups).toContain('wishlist')
    expect(groups.lastIndexOf('wishlist')).toBeLessThan(groups.indexOf('reserved'))
    const reserved = build(b).notices.filter((x) => x.group === 'reserved')
    expect(reserved.map((x) => x.urgent)).toEqual([true, false]) // the overdue scheduled reserve before "fully reserved"
    expect(GROUP_ORDER).toEqual(['bills', 'budgets', 'wishlist', 'reserved', 'events', 'splits', 'reminders', 'activity'])
    expect(GROUP_TITLE.reserved).toBe('Reserved funds')
  })
})

describe('order', () => {
  const n = (o: Partial<Notice>): Notice => ({ key: 'k', group: 'bills', scope: 'w1', text: 't', wallet: W1, walletName: 'Home', urgent: false, overdue: false, date: null, target: 'dashboard', ...o })
  it('groups in spec order; urgent first, then by date, undated last', () => {
    const out = sortNotices([
      n({ key: 'a', group: 'wishlist' }), n({ key: 'b', group: 'budgets' }), n({ key: 'c', date: '2026-12-09' }), n({ key: 'd', date: '2026-12-06' }),
      n({ key: 'e', urgent: true, date: '2026-12-04' }), n({ key: 'f', urgent: true }), n({ key: 'g' }), n({ key: 'h', group: 'activity' }),
    ])
    expect(out.map((x) => x.key)).toEqual(['e', 'f', 'd', 'c', 'g', 'b', 'a', 'h'])
  })
  it('an overdue bill and an over-limit card come before upcoming ones in the real build', () => {
    const i = inputs({ accounts: [card({ currentBalanceMinor: -5000000 })] })
    const r = recurring([rule({ id: 'up', start_date: '2026-12-07', note: 'Gym' }), rule({ id: 'late', start_date: '2026-12-01', note: 'Water' })])
    expect(texts(build(base([forWallet(i, r)])).notices)).toEqual(['Water is due', 'Visa is over its credit limit', 'Gym on 7 Dec'])
  })
  it('shortDay', () => expect(shortDay('2026-12-09')).toBe('9 Dec'))
})

describe('read state', () => {
  const nn = (key: string, o: Partial<Notice> = {}): Notice => ({ key, group: 'bills', scope: scopeOf(key), text: key, wallet: W1, walletName: 'Home', urgent: false, overdue: false, date: null, target: 'dashboard', ...o })
  const read = (...keys: string[]): ReadState => ({ readKeys: keys, lastSeen: null })
  const none = { all: false, scopes: [] as string[] }

  it('everything is unread at first; the badge counts the unread ones', () => {
    const list = [nn('w1:a'), nn('w1:b'), nn('w1:c')]
    expect(unreadNotices(list, EMPTY_READ)).toHaveLength(3)
    expect(unreadNotices(list, read('w1:a'))).toHaveLength(2)
  })
  it('opening marks every notification shown as read', () => {
    const list = [nn('w1:a'), nn('w1:b')]
    expect(unreadNotices(list, markShownRead(EMPTY_READ, list))).toEqual([])
    const again = markShownRead(read('w1:a', 'w1:b'), list)
    expect(again).toEqual(read('w1:a', 'w1:b'))
  })
  it('a change of state is a new key, so it is unread again', () => {
    const before = [nn('w1:rec:r1:2026-12-09:upcoming')]
    const readNow = markShownRead(EMPTY_READ, before)
    expect(unreadNotices([nn('w1:rec:r1:2026-12-09:due')], readNow)).toHaveLength(1)
    expect(unreadNotices([nn('w1:budget:food:2026-12-01:exceeded')], markShownRead(EMPTY_READ, [nn('w1:budget:food:2026-12-01:warning')]))).toHaveLength(1)
  })
  it('a condition that clears and later returns is unread again (the key is dropped while it is gone)', () => {
    const a = nn('w1:budget:food:2026-12-01:warning')
    let s = markShownRead(EMPTY_READ, [a])
    s = reconcileRead(s, [], none) // cleared
    expect(s.readKeys).toEqual([])
    expect(unreadNotices([a], s)).toHaveLength(1) // returned
  })
  it('keys of a wallet that failed to load are kept; others are pruned', () => {
    const s = read('w1:x', 'w2:y', 'wishlist:still:i1')
    expect(reconcileRead(s, [], { all: false, scopes: ['w2'] }).readKeys).toEqual(['w2:y'])
    expect(reconcileRead(s, [], { all: false, scopes: ['wishlist', 'w1'] }).readKeys).toEqual(['w1:x', 'wishlist:still:i1'])
    expect(reconcileRead(s, [], { all: true, scopes: [] })).toBe(s)
    expect(reconcileRead(s, [nn('w1:x')], none).readKeys).toEqual(['w1:x'])
  })
  it('settleRead: prunes, starts last seen once, and marks read only while open', () => {
    const c = { notices: [nn('w1:a')], missing: [], retain: none }
    const closed = settleRead(read('w1:gone'), c, false, '2026-12-05T00:00:00.000Z')
    expect(closed).toEqual({ readKeys: [], lastSeen: '2026-12-05T00:00:00.000Z' })
    const open = settleRead(closed, c, true, '2026-12-06T00:00:00.000Z')
    expect(open).toEqual({ readKeys: ['w1:a'], lastSeen: '2026-12-05T00:00:00.000Z' }) // last seen is not moved by a compute
    expect(settleRead(open, c, true, 'later')).toBe(open) // nothing changed: same object, nothing to save
  })
  it('the first compute starts last seen at now and keeps an existing one', () => {
    expect(startLastSeen(EMPTY_READ, 'T0').lastSeen).toBe('T0')
    const s = { readKeys: [], lastSeen: 'T0' }
    expect(startLastSeen(s, 'T1')).toBe(s)
  })
  it('the key scope is the part before the first colon', () => {
    expect(scopeOf('w1:rec:r1:2026-12-05:due')).toBe('w1')
    expect(scopeOf('wishlist:still:i1')).toBe('wishlist')
  })
  it('badge: hidden at 0, the number to 9, 9+ above', () => {
    expect([0, 1, 9, 10, 25].map(badgeText)).toEqual([null, '1', '9', '9+', '9+'])
    expect(bellLabel(3)).toBe('Notifications, 3 unread')
    expect(bellLabel(0)).toBe('Notifications')
  })
  it('a stored record that is not ours is a fresh state', () => {
    expect(parseReadState(null)).toEqual(EMPTY_READ)
    expect(parseReadState({ readKeys: ['a', 3], lastSeen: 5 })).toEqual({ readKeys: ['a'], lastSeen: null })
    expect(parseReadState({ readKeys: ['a'], lastSeen: 'T' })).toEqual({ readKeys: ['a'], lastSeen: 'T' })
  })
})

describe('co-member activity', () => {
  const me = 'me'
  const row = (id: string, created_by: string | null, wallet_id = 'w2', created_at = '2026-12-05T01:00:00Z'): ActivityRow => ({ id, wallet_id, created_by, created_at })
  const labels = new Map<string, ReadonlyMap<string, string> | null>([['w2', new Map([['me', 'You'], ['tri', 'Trisha'], ['bo', 'Bo']])], ['w1', new Map([['tri', 'Trisha']])]])
  const lines = (rows: ActivityRow[], l = labels) => groupActivity(rows, me, [W1, W2], l).map((x) => x.text)

  it('groups one member in one wallet: name, count, wallet', () => {
    expect(lines([row('1', 'tri'), row('2', 'tri'), row('3', 'tri')])).toEqual(['Trisha added 3 transactions in Family'])
    expect(lines([row('1', 'tri')])).toEqual(['Trisha added 1 transaction in Family'])
  })
  it('the same member in two wallets, and two members in one wallet, are separate lines', () => {
    expect(lines([row('1', 'tri', 'w1'), row('2', 'tri', 'w2'), row('3', 'bo', 'w2')]).sort()).toEqual(['Bo added 1 transaction in Family', 'Trisha added 1 transaction in Family', 'Trisha added 1 transaction in Home'])
  })
  it('the user\'s own transactions never appear', () => {
    expect(lines([row('1', me), row('2', me)])).toEqual([])
    expect(lines([row('1', me), row('2', 'tri')])).toEqual(['Trisha added 1 transaction in Family'])
  })
  it('an anonymized creator and a creator who is no longer a member are "A former member", together', () => {
    expect(lines([row('1', null), row('2', 'gone'), row('3', 'gone')])).toEqual(['A former member added 3 transactions in Family'])
  })
  it('an unreadable member list never guesses a name', () => {
    expect(lines([row('1', 'tri')], new Map([['w2', null]]))).toEqual(['Another member added 1 transaction in Family'])
    expect(lines([row('1', null)], new Map([['w2', null]]))).toEqual(['A former member added 1 transaction in Family'])
  })
  it('a wallet that is not covered (archived or unknown) is left out; lines carry no amounts or notes and open that wallet\'s transactions', () => {
    expect(lines([row('1', 'tri', 'archived-w')])).toEqual([])
    const [x] = groupActivity([row('1', 'tri')], me, [W1, W2], labels)
    expect(x).toMatchObject({ group: 'activity', target: 'transactions', walletName: 'Family' })
    expect(x!.wallet?.id).toBe('w2')
    expect(Object.keys(x!).sort()).toEqual(['date', 'group', 'key', 'overdue', 'scope', 'target', 'text', 'urgent', 'wallet', 'walletName'])
  })
  it('wallets in the order given', () => {
    expect(lines([row('1', 'tri', 'w2'), row('2', 'tri', 'w1')])).toEqual(['Trisha added 1 transaction in Home', 'Trisha added 1 transaction in Family'])
  })
})

describe('installment payments (spec 9.5)', () => {
  const plan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
    id: 'p1', wallet_id: 'w1', account_id: 'visa', pay_from_account_id: null, principal_minor: 1200000, fee_minor: 0, payment_count: 12, first_payment_date: '2026-12-09', note: 'Laptop',
    purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', ...o,
  })
  const run = (plans: InstallmentPlan[] | undefined, planLinks: PaymentLink[] = [], items: OutboxItem[] = []) =>
    build(base([forWallet(inputs(), recurring([], { accounts: [acct(), card()], ...(plans ? { plans, planLinks } : {}) }))]), items).notices
  const pay = (n: number, planId = 'p1'): Partial<NewTransaction> => ({ type: 'transfer', installment_plan_id: planId, installment_number: n })

  it('an upcoming payment is listed in Bills & dues with its date', () => {
    const [x] = run([plan()])
    expect(x).toMatchObject({ group: 'bills', text: 'Visa: Laptop · payment 1 of 12 on 9 Dec', key: 'w1:inst:p1:1:upcoming', target: 'dashboard', overdue: false, urgent: false, date: '2026-12-09' })
  })
  it('a due payment is listed as due, and an overdue one is urgent', () => {
    expect(run([plan({ first_payment_date: '2026-12-05' })])[0]).toMatchObject({ text: 'Visa: Laptop · payment 1 of 12 is due', key: 'w1:inst:p1:1:due', overdue: false, urgent: false })
    expect(run([plan({ first_payment_date: '2026-12-01' })])[0]).toMatchObject({ key: 'w1:inst:p1:1:due', overdue: true, urgent: true })
  })
  it('the state is in the key: upcoming and due are different notifications, so a state change is unread again', () => {
    const up = run([plan({ first_payment_date: '2026-12-06' })])[0]!.key
    const due = run([plan({ first_payment_date: '2026-12-05' })])[0]!.key
    expect(up).not.toBe(due)
  })
  it('lists exactly what the Upcoming & due card lists (same classification, same handled rules)', () => {
    const p = plan({ first_payment_date: '2026-10-05' })
    const links: PaymentLink[] = [{ installment_plan_id: 'p1', installment_number: 1 }]
    const expected = classifyPayments([p], handledPayments(links, []), TODAY)
    const notices = run([p], links)
    expect(notices).toHaveLength(expected.due.length + expected.upcoming.length)
    expect(notices.filter((x) => x.key.endsWith(':due')).map((x) => x.key)).toEqual(expected.due.map((d) => `w1:inst:p1:${d.number}:due`))
  })
  it('a payment confirmed on the server, or queued here in ANY status, is handled and not listed', () => {
    expect(run([plan({ first_payment_date: '2026-12-05', payment_count: 2 })], [{ installment_plan_id: 'p1', installment_number: 1 }])).toEqual([])
    for (const status of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) {
      expect(run([plan({ first_payment_date: '2026-12-05', payment_count: 2 })], [], [outboxItem('t1', pay(1), status)])).toEqual([])
    }
  })
  it('an outbox item for another plan or wallet does not hide the payment', () => {
    expect(run([plan({ first_payment_date: '2026-12-05', payment_count: 2 })], [], [outboxItem('t1', pay(1, 'other'))])).toHaveLength(1)
    expect(run([plan({ first_payment_date: '2026-12-05', payment_count: 2 })], [], [outboxItem('t2', pay(1), 'PENDING', 'w2')])).toHaveLength(1)
  })
  it('an ended plan and a completed plan list nothing', () => {
    expect(run([plan({ first_payment_date: '2026-12-01', ended_at: '2026-12-02T00:00:00Z' })])).toEqual([])
    const all = Array.from({ length: 12 }, (_, i) => ({ installment_plan_id: 'p1', installment_number: i + 1 }))
    expect(run([plan({ first_payment_date: '2026-01-05' })], all)).toEqual([])
  })
  it('a snapshot saved before installments (no plans field) lists none and does not fail', () => {
    expect(run(undefined)).toEqual([])
  })
  it('a plan whose account is unknown still lists, with a plain name', () => {
    const [x] = build(base([forWallet(inputs(), recurring([], { accounts: [acct()], plans: [plan()], planLinks: [] }))])).notices
    expect(x!.text).toBe('Unknown account: Laptop · payment 1 of 12 on 9 Dec')
  })
  it('sorts with recurring occurrences by date within Bills & dues', () => {
    const r = rule({ start_date: '2026-12-07', note: 'Rent' })
    const b = build(base([forWallet(inputs(), recurring([r], { accounts: [acct(), card()], plans: [plan({ first_payment_date: '2026-12-06' })], planLinks: [] }))]))
    expect(texts(b.notices)).toEqual(['Visa: Laptop · payment 1 of 12 on 6 Dec', 'Rent on 7 Dec'])
  })
})
