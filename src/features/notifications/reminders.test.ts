import { describe, expect, it } from 'vitest'
import { formatPeso } from '../../domain/finance'
import type { Statement } from '../../domain/finance/cardStatement'
import type { Account } from '../accounts/account'
import type { CardSnapshot } from '../cards/cards'
import type { DashboardInputs } from '../dashboard/dashboard'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { Wallet } from '../wallets/wallet'
import { alertBody, ALERT_GROUPS } from './deviceAlerts'
import { buildNotifications, type Baseline } from './notifications'
import {
  DEFAULT_REMINDERS, dueKey, dueReminders, LOG_TEXT, logKey, logReminderDue, nextWakeMs, parseReminderSettings, queuedToday, type DueAccount, type ReminderSettings,
} from './reminders'

const TODAY = '2026-12-05'
const ON: ReminderSettings = { log: { enabled: true, time: '20:00' }, leadDays: 3 }
const at = (time: string) => ({ today: TODAY, time })
const localIso = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString()
const item = (o: Partial<OutboxItem> = {}): Pick<OutboxItem, 'op' | 'user_id' | 'created_at'> => ({ op: 'CREATE', user_id: 'me', created_at: localIso(2026, 12, 5), ...o })

describe('settings (per user, per device)', () => {
  it('defaults: log off at 20:00, 3 days before due', () => {
    expect(parseReminderSettings(undefined)).toEqual(DEFAULT_REMINDERS)
    expect(DEFAULT_REMINDERS).toEqual({ log: { enabled: false, time: '20:00' }, leadDays: 3 })
  })
  it('keeps valid values and replaces each invalid field with its default', () => {
    expect(parseReminderSettings({ log: { enabled: true, time: '07:30' }, leadDays: 7 })).toEqual({ log: { enabled: true, time: '07:30' }, leadDays: 7 })
    expect(parseReminderSettings({ log: { enabled: 'yes', time: '25:00' }, leadDays: 2 })).toEqual(DEFAULT_REMINDERS)
    expect(parseReminderSettings({ log: { enabled: true, time: '7:30' }, leadDays: 1 })).toEqual({ log: { enabled: true, time: '20:00' }, leadDays: 1 })
  })
})

describe('log reminder', () => {
  it('only when on, at or after its time, with nothing recorded today', () => {
    expect(logReminderDue(ON, at('19:59'), null, [], 'me')).toBe(false)
    expect(logReminderDue(ON, at('20:00'), null, [], 'me')).toBe(true)
    expect(logReminderDue(ON, at('23:59'), null, [], 'me')).toBe(true)
    expect(logReminderDue({ ...ON, log: { ...ON.log, enabled: false } }, at('21:00'), null, [], 'me')).toBe(false)
  })
  it('a server answer of today (or saved today) means recorded; one of an earlier day does not', () => {
    expect(logReminderDue(ON, at('21:00'), TODAY, [], 'me')).toBe(false)
    expect(logReminderDue(ON, at('21:00'), '2026-12-04', [], 'me')).toBe(true)
  })
  it('a create queued today on this device counts in any status; edits, deletes, other users and earlier days do not', () => {
    expect(queuedToday([item()], 'me', TODAY)).toBe(true)
    expect(queuedToday([item({ op: 'UPDATE' }), item({ op: 'DELETE' }), item({ user_id: 'other' }), item({ created_at: localIso(2026, 12, 4) })], 'me', TODAY)).toBe(false)
    expect(logReminderDue(ON, at('21:00'), null, [item()], 'me')).toBe(false)
  })
  it('offline with nothing known: listed (never claims a transaction it cannot see)', () => {
    expect(logReminderDue(ON, at('21:00'), null, [], 'me')).toBe(true)
  })
  it('wakes at the reminder time when ahead, else at the next midnight', () => {
    const now = new Date(2026, 11, 5, 19, 0)
    expect(nextWakeMs(ON, now)).toBe(60 * 60 * 1000)
    expect(nextWakeMs(ON, new Date(2026, 11, 5, 21, 0))).toBe(3 * 60 * 60 * 1000)
    expect(nextWakeMs(DEFAULT_REMINDERS, now)).toBe(5 * 60 * 60 * 1000)
  })
})

const st = (o: Partial<Statement>): Statement => ({ statementDate: '2026-11-20', periodStart: '2026-10-21', dueDate: '2026-12-08', nextStatementDate: '2026-12-20', balance: 10000, paid: 0, left: 10000, minimum: null, status: 'open', interest: null, ...o }) as Statement
const acc = (o: Partial<DueAccount> = {}): DueAccount => ({ id: 'visa', name: 'Visa', dueDay: 8, currentBalanceMinor: -5000, ...o })

describe('card due reminder', () => {
  it('lists from the lead time down to 1 day, and on the due day; not before the lead time', () => {
    expect(dueReminders([acc({ dueDay: 8 })], new Map(), 3, TODAY).map((r) => r.days)).toEqual([3])
    expect(dueReminders([acc({ dueDay: 6 })], new Map(), 3, TODAY).map((r) => r.days)).toEqual([1])
    expect(dueReminders([acc({ dueDay: 5 })], new Map(), 3, TODAY).map((r) => r.days)).toEqual([0])
    expect(dueReminders([acc({ dueDay: 9 })], new Map(), 3, TODAY)).toEqual([])
    expect(dueReminders([acc({ dueDay: 12 })], new Map(), 7, TODAY)).toHaveLength(1)
    expect(dueReminders([acc({ dueDay: 1 })], new Map(), 7, TODAY)).toEqual([]) // next due date is Jan 1
  })
  it('owed-based without a statement: only while something is owed; no due day, no reminder', () => {
    expect(dueReminders([acc({ currentBalanceMinor: 0 }), acc({ id: 'x', currentBalanceMinor: 500 }), acc({ id: 'y', dueDay: null })], new Map(), 3, TODAY)).toEqual([])
    expect(dueReminders([acc()], new Map(), 3, TODAY)[0]!.basis).toEqual({ kind: 'owed', owed: 5000 })
  })
  it('a card with a statement for that due date is about what is left on it; none when paid in full or nothing to pay', () => {
    const one = (s: Statement, bal = -5000) => dueReminders([acc({ currentBalanceMinor: bal })], new Map([['visa', [s]]]), 3, TODAY)
    expect(one(st({ left: 8000 }))[0]!.basis).toEqual({ kind: 'statement', statementDate: '2026-11-20', left: 8000 })
    expect(one(st({ left: 0, status: 'paid_in_full' }))).toEqual([])
    expect(one(st({ balance: 0, left: 0 }), -9000)).toEqual([]) // new purchases after the statement are the next statement's
  })
  it('a statement with another due date falls back to what is owed; Can\'t compute (empty list) too', () => {
    expect(dueReminders([acc()], new Map([['visa', [st({ dueDate: '2026-11-08' })]]]), 3, TODAY)[0]!.basis.kind).toBe('owed')
  })
  it('keys: the days before keep the earlier key, the due day adds :today', () => {
    expect(dueKey('w1', { accountId: 'visa', dueDate: '2026-12-08', days: 3 })).toBe('w1:credit-due:visa:2026-12-08')
    expect(dueKey('w1', { accountId: 'visa', dueDate: '2026-12-05', days: 0 })).toBe('w1:credit-due:visa:2026-12-05:today')
  })
})

// ---------------------------------------------------------------------------------------------------------
// In the centre
// ---------------------------------------------------------------------------------------------------------
const W1: Wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'member', createdAt: 'x', archivedAt: null }
const visa: Account = { id: 'visa', walletId: 'w1', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: -1500000, hasTransactions: true, dueDay: 8 }
const inputs = (accounts: Account[]): DashboardInputs => ({ month: '2026-12-01', accounts, budgets: [], spend: [], income: [], carry: { budgets: [], spend: [] }, categories: [], confirmed: [] })
const cards = (paid = 0): CardSnapshot => ({
  terms: [{ account_id: 'visa', statement_day: 20, track_from: '2026-10-20', rate_bps: null, min_pct_bps: null, min_amount_minor: null }],
  skips: [],
  txs: [
    { id: 't1', type: 'expense', amount_minor: 1000000, account_id: 'visa', destination_account_id: null, date: '2026-11-10', version: 1, interest_statement_date: null },
    { id: 't2', type: 'expense', amount_minor: 500000, account_id: 'visa', destination_account_id: null, date: '2026-11-25', version: 1, interest_statement_date: null },
    ...(paid ? [{ id: 't3', type: 'transfer' as const, amount_minor: paid, account_id: 'bpi', destination_account_id: 'visa', date: '2026-12-01', version: 1, interest_statement_date: null }] : []),
  ],
})
const baseline = (o: Partial<Baseline> = {}, c: CardSnapshot | null = cards()): Baseline => ({
  userId: 'me', today: TODAY, walletsLoaded: true, wishlist: { items: [], linked: [], wallets: [], declaration: null },
  wallets: [{ wallet: W1, inputs: inputs([visa]), recurring: { rules: [], skips: [], links: [], accounts: [visa], categories: [], ...(c ? { cards: c } : {}) } }],
  ...o,
})
const bills = (b: Baseline, items: OutboxItem[] = []) => buildNotifications(b, items).notices.filter((n) => n.group === 'bills').map((n) => n.text)

describe('in the centre', () => {
  it('a card with a statement: what is left on the statement due that day (not what is owed now)', () => {
    expect(bills(baseline())).toEqual([`Visa: ${formatPeso(1000000)} left on the 20 Nov statement. Due in 3 days.`])
  })
  it('a statement partly paid shows what is left; paid in full shows nothing although the card still owes', () => {
    expect(bills(baseline({}, cards(400000)))).toEqual([`Visa: ${formatPeso(600000)} left on the 20 Nov statement. Due in 3 days.`])
    expect(bills(baseline({}, cards(1000000)))).toEqual([])
  })
  it('without card terms: owed-based as before; a snapshot from before card statements too', () => {
    expect(bills(baseline({}, { terms: [], skips: [], txs: [] }))).toEqual([`Visa: ${formatPeso(1500000)} owed. Due in 3 days.`])
    expect(bills(baseline({}, null))).toEqual([`Visa: ${formatPeso(1500000)} owed. Due in 3 days.`])
  })
  it('the lead time from this device\'s settings applies', () => {
    expect(bills(baseline({ reminders: { ...DEFAULT_REMINDERS, leadDays: 1 } }))).toEqual([])
  })
  it('the log reminder: in Reminders, no wallet, opens the log target, a key per day', () => {
    const n = buildNotifications(baseline({ reminders: ON, time: '20:30', loggedOn: null }), []).notices.find((x) => x.group === 'reminders')!
    expect(n).toMatchObject({ key: logKey(TODAY), text: LOG_TEXT, wallet: null, walletName: 'All wallets', target: 'log', scope: 'reminders' })
    expect(buildNotifications(baseline({ reminders: ON, time: '20:30', loggedOn: TODAY }), []).notices.some((x) => x.group === 'reminders')).toBe(false)
    expect(buildNotifications(baseline({ reminders: ON, time: '19:30', loggedOn: null }), []).notices.some((x) => x.group === 'reminders')).toBe(false)
  })
  it('the log reminder is listed even when the wallet list could not be loaded', () => {
    const c = buildNotifications(baseline({ reminders: ON, time: '21:00', walletsLoaded: false, wallets: [] }), [])
    expect(c.notices.map((x) => x.key)).toEqual([logKey(TODAY)])
    expect(c.retain.all).toBe(true)
  })
  it('the device alert says only the count in Reminders, no names or amounts', () => {
    const n = buildNotifications(baseline({ reminders: ON, time: '21:00' }), []).notices
    expect(ALERT_GROUPS).toContain('reminders')
    expect(alertBody(n, { enabled: true, muted: [] })).toBe('1 new in Bills & dues · 1 in Reminders')
  })
})
