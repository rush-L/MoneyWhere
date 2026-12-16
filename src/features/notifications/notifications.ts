/**
 * Notification centre (spec 16): pure rules. No React, no Supabase, no IndexedDB.
 *
 * Every notification except Activity is a CONDITION computed from the same functions and figures the Dashboard, Budgets,
 * the Upcoming & due card and the Wishlist use (projectDashboard, classifyOccurrences + handledKeys, itemStatus +
 * itemFigures + linkedView), so the centre can never disagree with them. Pending outbox items count exactly as there.
 */
import { addDays, classifyOccurrences, daysBetween, formatPeso, overReservedAccounts, shortDay, suggestPayments } from '../../domain/finance'
import type { DashboardData, DashboardInputs } from '../dashboard/dashboard'
import { isCreditType } from '../accounts/account'
import { projectAccounts, projectDashboard } from '../offline/localFinance'
import type { OutboxItem } from '../offline/outbox/outbox'
import { cardViews, interestTitle } from '../cards/cards'
import { classifyPayments, handledPayments, paymentTitle } from '../installments/installments'
import { handledKeys, planSnapshot, ruleTitle, toRuleRef } from '../recurring/recurring'
import type { RecurringData } from '../recurring/recurringData'
import { boughtIds, itemFigures, itemStatus, linkedView, PRIVATE_LABEL, type WishlistSnapshot } from '../wishlist/wishlist'
import { buildFunds, scheduledReserves, type FundsBaseline } from '../reserved/reserved'
import type { FundEntryOutboxItem } from '../offline/outbox/fundEntryOutbox'
import { eventLinks, eventRows, type EventSnapshot } from '../events/eventSnapshot'
import { eventProgress } from '../events/events'
import { balancesCard, memberName, partyLabeler, projectBalances, projectSplits, typedBaseline } from '../split/split'
import { todayLocal } from '../transactions/transaction'
import { DEFAULT_REMINDERS, dueKey, dueReminders, dueWhen, LOG_TEXT, LOG_WALLET_LABEL, logKey, logReminderDue, REMINDER_SCOPE, type ReminderSettings } from './reminders'
import type { Statement } from '../../domain/finance/cardStatement'
import type { Member } from '../wallets/membership'
import { activeWallets, type Wallet } from '../wallets/wallet'

export type Group = 'bills' | 'budgets' | 'wishlist' | 'reserved' | 'events' | 'splits' | 'reminders' | 'activity'
/** Groups are shown in this order (spec 16). */
export const GROUP_ORDER: readonly Group[] = ['bills', 'budgets', 'wishlist', 'reserved', 'events', 'splits', 'reminders', 'activity']
export const GROUP_TITLE: Record<Group, string> = { bills: 'Bills & dues', budgets: 'Budgets', wishlist: 'Wishlist', reserved: 'Reserved funds', events: 'Events', splits: 'Splits', reminders: 'Reminders', activity: 'Activity' }

/** Where tapping a notification goes: the Dashboard with that wallet, that wallet's Reserved or Balances view, an event's page, the Wishlist tab, that wallet's Transactions, or the Wallets tab (the log reminder). */
export type NoticeTarget = 'dashboard' | 'reserved' | 'balances' | 'event' | 'wishlist' | 'transactions' | 'log'

export const WISHLIST_SCOPE = 'wishlist'
/** Days ahead that count as "soon" for a credit due date, a recurring occurrence and a wishlist target date (spec 16). */
export const SOON_DAYS = 7

export const OFFLINE_ACTIVITY_NOTE = 'Activity from co-members needs a connection'
export const FORMER_MEMBER_NAME = 'A former member'

export interface Notice {
  /** Stable key from what it is about AND its state. Begins with its scope (a wallet id, or `wishlist`): see scopeOf. */
  key: string
  group: Group
  scope: string
  text: string
  /** null for a private wishlist item. */
  wallet: Wallet | null
  /** Wallet name, or "Private". */
  walletName: string
  /** Overdue / over limit / over budget / target date passed: listed first within the group. */
  urgent: boolean
  /** A recurring occurrence whose date has passed (shown with an Overdue marker). */
  overdue: boolean
  /** Sort date (YYYY-MM-DD); null when the notification has none. */
  date: string | null
  target: NoticeTarget
  /** The event a 'event' notification opens. */
  eventId?: string
}

/** What loading one active wallet produced. `inputs` / `recurring` null = it could not be loaded (and has no saved snapshot). */
export interface WalletBaseline {
  wallet: Wallet
  inputs: DashboardInputs | null
  recurring: RecurringData | null
  /**
   * The wallet's funds, entries, skips and linked expenses (spec 12.3). null = could not be loaded (and has no saved snapshot), which
   * leaves the wallet out like the other data. Absent = no fund data was asked for (treated as no funds).
   */
  funds?: FundsBaseline | null
  /**
   * The wallet's events snapshot (spec 12.2). null = could not be loaded (and has no saved snapshot), which leaves the wallet out like the
   * other data. Absent = no event data was asked for (treated as no events).
   */
  events?: EventSnapshot | null
  /**
   * The wallet's CURRENT members (network, else this device's members snapshot), for naming people in split notices. null / absent = unknown: others are then
   * "Another member", never a guess. Only loaded for wallets with split data.
   */
  members?: Member[] | null
}

/** Server baselines (network, else the per-user snapshot) before pending outbox items are applied. */
export interface Baseline {
  /** The signed-in user: the split notices are about their own balance. */
  userId: string
  /** The device's local date when it was loaded. */
  today: string
  /** False when the wallet list itself could not be loaded: nothing is known, so nothing may be pruned. */
  walletsLoaded: boolean
  /** Active (not archived) wallets only. */
  wallets: WalletBaseline[]
  /** null = the wishlist could not be loaded. */
  wishlist: WishlistSnapshot | null
  /** This device's reminder settings (spec 16, Reminders). Absent = the defaults. */
  reminders?: ReminderSettings
  /** Local time HH:MM when it was loaded (the log reminder's clock). Absent = no log reminder. */
  time?: string
  /** Last local date a transaction created by the user was seen on the server (or saved on this device). */
  loggedOn?: string | null
}

/** Which read keys a failed load must keep: every key (all) or those of the listed scopes. */
export interface Retain {
  all: boolean
  scopes: string[]
}

export interface Computed {
  notices: Notice[]
  /** Names of wallets (and "Wishlist") that were left out because their data could not be loaded. */
  missing: string[]
  retain: Retain
}

export { shortDay }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// ---------------------------------------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------------------------------------
function walletNotices(w: WalletBaseline & { inputs: DashboardInputs; recurring: RecurringData }, items: readonly OutboxItem[], today: string, leadDays: number = DEFAULT_REMINDERS.leadDays): Notice[] {
  const { wallet } = w
  const base = { scope: wallet.id, wallet, walletName: wallet.name, overdue: false, urgent: false }
  const out: Notice[] = []

  // Recurring: exactly what Upcoming & due lists (handled by server link, skip or ANY outbox item; paused rules produce nothing; 12 per rule).
  const mine = items.filter((i) => i.wallet_id === wallet.id)
  const lists = classifyOccurrences(w.recurring.rules.map(toRuleRef), handledKeys(w.recurring, mine), today)
  const ruleOf = new Map(w.recurring.rules.map((r) => [r.id, r]))
  for (const o of lists.due) {
    const r = ruleOf.get(o.ruleId)
    if (!r) continue
    out.push({ ...base, key: `${wallet.id}:rec:${o.ruleId}:${o.date}:due`, group: 'bills', text: `${ruleTitle(r, w.recurring.accounts, w.recurring.categories)} is due`, overdue: o.overdue, urgent: o.overdue, date: o.date, target: 'dashboard' })
  }
  for (const o of lists.upcoming) {
    const r = ruleOf.get(o.ruleId)
    if (!r) continue
    out.push({ ...base, key: `${wallet.id}:rec:${o.ruleId}:${o.date}:upcoming`, group: 'bills', text: `${ruleTitle(r, w.recurring.accounts, w.recurring.categories)} on ${shortDay(o.date)}`, date: o.date, target: 'dashboard' })
  }

  // Installment payments (spec 9.5): exactly what Upcoming & due lists (handled by server link or ANY outbox item; ended and completed plans produce nothing).
  // A snapshot saved before installments has no plans: none are listed until the next load fills them in. The state is part of the key.
  const inst = planSnapshot(w.recurring)
  if (inst) {
    const pay = classifyPayments(inst.plans, handledPayments(inst.planLinks, mine), today)
    const planOf = new Map(inst.plans.map((p) => [p.id, p]))
    for (const p of pay.due) {
      const plan = planOf.get(p.planId)
      if (plan) out.push({ ...base, key: `${wallet.id}:inst:${p.planId}:${p.number}:due`, group: 'bills', text: `${paymentTitle(plan, p.number, w.recurring.accounts)} is due`, overdue: p.overdue, urgent: p.overdue, date: p.date, target: 'dashboard' })
    }
    for (const p of pay.upcoming) {
      const plan = planOf.get(p.planId)
      if (plan) out.push({ ...base, key: `${wallet.id}:inst:${p.planId}:${p.number}:upcoming`, group: 'bills', text: `${paymentTitle(plan, p.number, w.recurring.accounts)} on ${shortDay(p.date)}`, date: p.date, target: 'dashboard' })
    }
  }
  // Card interest charges (spec 7.2): exactly what Upcoming & due lists. A snapshot saved before card statements has none until the next load.
  const statements = new Map<string, readonly Statement[]>()
  if (w.recurring.cards) {
    for (const v of cardViews(w.recurring.cards, w.recurring.accounts, items, wallet.id, today)) {
      if (!v.ok) {
        statements.set(v.account.id, []) // Can't compute: no statement reminder, and never a guess from what is owed
        continue
      }
      statements.set(v.account.id, v.statements)
      for (const c of v.interest.due) out.push({ ...base, key: `${wallet.id}:interest:${c.accountId}:${c.statementDate}:due`, group: 'bills', text: `${interestTitle(v.account.name, c.statementDate)} is due`, overdue: c.overdue, urgent: c.overdue, date: c.date, target: 'dashboard' })
      for (const c of v.interest.upcoming) out.push({ ...base, key: `${wallet.id}:interest:${c.accountId}:${c.statementDate}:upcoming`, group: 'bills', text: `${interestTitle(v.account.name, c.statementDate)} on ${shortDay(c.date)}`, date: c.date, target: 'dashboard' })
    }
  }

  // Dashboard figures with pending items, the same projection the Dashboard page renders.
  const dash: DashboardData = projectDashboard(w.inputs, items, wallet.id, today)
  for (const c of dash.creditAttention) {
    if (c.kind === 'over-limit') out.push({ ...base, key: `${wallet.id}:credit-over:${c.accountId}`, group: 'bills', text: `${c.name} is over its credit limit`, urgent: true, date: null, target: 'dashboard' })
  }
  // Card due reminder (spec 16, Reminders): replaces the centre's 7-day due notice; Needs attention keeps its 7 days.
  const credit = projectAccounts(w.inputs, items.filter((i) => i.wallet_id === wallet.id), wallet.id).filter((a) => isCreditType(a.type)).map((a) => ({ id: a.id, name: a.name, dueDay: a.dueDay ?? null, currentBalanceMinor: a.currentBalanceMinor }))
  for (const r of dueReminders(credit, statements, leadDays, today)) {
    const what = r.basis.kind === 'statement' ? `${formatPeso(r.basis.left)} left on the ${shortDay(r.basis.statementDate)} statement` : `${formatPeso(r.basis.owed)} owed`
    out.push({ ...base, key: dueKey(wallet.id, r), group: 'bills', text: `${r.name}: ${what}. ${dueWhen(r.days)}.`, urgent: r.days === 0, date: r.dueDate, target: 'dashboard' })
  }
  for (const l of dash.budgetLines) {
    if (l.status === 'normal') continue
    const exceeded = l.status === 'exceeded'
    out.push({ ...base, key: `${wallet.id}:budget:${l.categoryId}:${dash.month}:${l.status}`, group: 'budgets', text: exceeded ? `${l.name} is over budget` : `${l.name} reached 80% of its budget`, urgent: exceeded, date: null, target: 'dashboard' })
  }
  return out
}

const daysText = (n: number) => (n < 0 ? 'target date passed' : n === 0 ? 'target date is today' : n === 1 ? 'target date tomorrow' : `target date in ${n} days`)

function wishlistNotices(snapshot: WishlistSnapshot, wallets: ReadonlyMap<string, Wallet>, items: readonly OutboxItem[], today: string): Notice[] {
  const view = linkedView(snapshot.linked, items)
  const bought = boughtIds(view)
  const horizon = addDays(today, SOON_DAYS)
  const out: Notice[] = []
  for (const item of snapshot.items) {
    const wallet = item.wallet_id === null ? null : (wallets.get(item.wallet_id) ?? null)
    if (item.wallet_id !== null && !wallet) continue // an archived (or unknown) wallet's items are left out
    const status = itemStatus(item, bought.has(item.id), today)
    const base = { scope: WISHLIST_SCOPE, wallet, walletName: wallet?.name ?? PRIVATE_LABEL, overdue: false, urgent: false, target: 'wishlist' as const }
    if (status === 'still_want') {
      out.push({ ...base, key: `${WISHLIST_SCOPE}:still:${item.id}`, group: 'wishlist', text: `Still want the ${item.name}?`, date: item.target_date })
      continue
    }
    if (status !== 'waiting' && status !== 'planned') continue // bought and cancelled never notify
    const f = itemFigures(item, view.counted)
    if (f.complete) {
      out.push({ ...base, key: `${WISHLIST_SCOPE}:funded:${item.id}`, group: 'wishlist', text: `${item.name} is fully funded`, date: item.target_date })
    } else if (item.target_date !== null && item.target_date <= horizon) {
      const passed = item.target_date < today
      out.push({ ...base, key: `${WISHLIST_SCOPE}:date:${item.id}:${item.target_date}`, group: 'wishlist', text: `${item.name}: ${daysText(daysBetween(today, item.target_date))}`, urgent: passed, date: item.target_date })
    }
  }
  return out
}

/**
 * Reserved funds (spec 12.3 and 16), from the SAME functions the Reserved view and the Upcoming & due card use: buildFunds (pending linked
 * expenses included), scheduledReserves and overReservedAccounts. Keys name the fund (or the account) and its state, never an amount.
 */
function fundNotices(w: WalletBaseline & { inputs: DashboardInputs; funds: FundsBaseline }, items: readonly OutboxItem[], today: string, entryItems: readonly FundEntryOutboxItem[]): Notice[] {
  const { wallet } = w
  const base = { scope: wallet.id, wallet, walletName: wallet.name, overdue: false, urgent: false }
  const mine = items.filter((i) => i.wallet_id === wallet.id)
  const figures = buildFunds(w.funds, mine, wallet.id, entryItems)
  if (figures.funds.length === 0) return []
  const out: Notice[] = []
  const horizon = addDays(today, SOON_DAYS)

  const sched = scheduledReserves(figures.funds, w.funds.skips, today)
  for (const r of sched.due) {
    out.push({ ...base, key: `${wallet.id}:fund:${r.view.fund.id}:reserve:${r.date}:due`, group: 'reserved', text: `Reserve ${formatPeso(r.suggested)} for ${r.view.fund.name}`, overdue: r.overdue, urgent: r.overdue, date: r.date, target: 'dashboard' })
  }
  for (const r of sched.upcoming) {
    out.push({ ...base, key: `${wallet.id}:fund:${r.view.fund.id}:reserve:${r.date}:upcoming`, group: 'reserved', text: `Reserve ${formatPeso(r.suggested)} for ${r.view.fund.name} on ${shortDay(r.date)}`, date: r.date, target: 'dashboard' })
  }

  for (const v of figures.funds) {
    const { fund } = v
    if (v.progress?.full) {
      out.push({ ...base, key: `${wallet.id}:fund:${fund.id}:full`, group: 'reserved', text: `${fund.name} is fully reserved`, date: fund.target_date, target: 'reserved' })
    } else if (v.progress && fund.target_date !== null && fund.target_date <= horizon) {
      const passed = fund.target_date < today
      out.push({ ...base, key: `${wallet.id}:fund:${fund.id}:${passed ? 'target-passed' : 'target-soon'}`, group: 'reserved', text: `${fund.name}: ${daysText(daysBetween(today, fund.target_date))}`, urgent: passed, date: fund.target_date, target: 'reserved' })
    }
    if (v.overspent > 0) {
      out.push({ ...base, key: `${wallet.id}:fund:${fund.id}:overspent`, group: 'reserved', text: `${fund.name} is overspent by ${formatPeso(v.overspent)}`, urgent: true, date: null, target: 'reserved' })
    }
  }

  // Free below zero on an asset account (the pending-aware balances the Reserved view and the Dashboard use).
  const assets = projectAccounts(w.inputs, mine, wallet.id).filter((a) => !isCreditType(a.type))
  for (const o of overReservedAccounts(assets, figures.byAccount)) {
    out.push({ ...base, key: `${wallet.id}:fund:account:${o.accountId}:over`, group: 'reserved', text: `${o.name} is over-reserved by ${formatPeso(o.overBy)}`, urgent: true, date: null, target: 'reserved' })
  }
  return out
}

/**
 * Events (spec 12.2 and 16), from the SAME functions the event page uses: eventRows (pending items included), the links with the
 * adjustments and eventProgress. An Upcoming event notifies within SOON_DAYS of its start; an Active one when its total is Warning (80%) or
 * Exceeded and when a category limit is Exceeded (80% of a category limit is not notified). Keys name the event and its state, never an amount.
 */
export function eventNotices(snapshot: EventSnapshot, wallet: Wallet, items: readonly OutboxItem[], today: string): Notice[] {
  if (snapshot.events.length === 0) return []
  const base = { scope: wallet.id, wallet, walletName: wallet.name, overdue: false, target: 'event' as const }
  const mine = items.filter((i) => i.wallet_id === wallet.id)
  const rows = eventRows(snapshot, mine, wallet.id)
  const links = eventLinks(snapshot, rows)
  const nameOf = new Map(snapshot.categories.map((c) => [c.id, c.name]))
  const out: Notice[] = []
  for (const e of snapshot.events) {
    const common = { ...base, eventId: e.id }
    if (today < e.startDate) {
      const n = daysBetween(today, e.startDate)
      if (n >= 1 && n <= SOON_DAYS) {
        out.push({ ...common, key: `${wallet.id}:event:${e.id}:starts-soon`, group: 'events', text: n === 1 ? `${e.name} starts tomorrow` : `${e.name} starts in ${n} days`, urgent: false, date: e.startDate })
      }
      continue
    }
    if (today > e.endDate) continue
    const p = eventProgress(e, rows, snapshot.categories, links)
    if (p.total.status === 'exceeded') out.push({ ...common, key: `${wallet.id}:event:${e.id}:exceeded`, group: 'events', text: `${e.name} is over budget`, urgent: true, date: null })
    else if (p.total.status === 'warning') out.push({ ...common, key: `${wallet.id}:event:${e.id}:80`, group: 'events', text: `${e.name} reached 80% of its budget`, urgent: false, date: null })
    for (const l of p.limits) {
      if (l.status === 'exceeded') out.push({ ...common, key: `${wallet.id}:event:${e.id}:cat:${l.categoryId}:exceeded`, group: 'events', text: `${e.name}: ${nameOf.get(l.categoryId) ?? 'A category'} is over its limit`, urgent: true, date: null })
    }
  }
  return out
}

/** Days a balance may stay open before the reminder, and days a settlement recorded by someone else stays listed (spec 16). */
export const SPLIT_REMINDER_DAYS = 30
export const SETTLEMENT_NOTICE_DAYS = 7

/**
 * True when this wallet has no usable split data in its dashboard snapshot but is a Split wallet: it is named in the could-not-be-loaded note, never read as settled.
 * Split data whose splits have no transaction type (saved before split incomes, spec 9.6) is unusable: its direction is unknown.
 */
export const splitDataMissing = (w: WalletBaseline & { inputs: DashboardInputs }): boolean => w.wallet.mode === 'split' && !typedBaseline(w.inputs.splits)

/**
 * Splits (spec 9.6 and 16) for one covered wallet: the Dashboard's Balances card decides coverage and the user's position (balancesCard), the nets and suggested
 * payments come from projectBalances / suggestPayments (pending outbox items included) - no second net formula. Keys name the wallet and the state (owe / owed,
 * the reminder's open-since date and 30-day period, the payer, the settlement id), never an amount.
 */
export function splitNotices(w: WalletBaseline & { inputs: DashboardInputs }, items: readonly OutboxItem[], today: string, userId: string): Notice[] {
  const { wallet } = w
  const b = typedBaseline(w.inputs.splits)
  if (!b) return [] // a shared-log wallet without split data is not covered; a Split wallet is reported by splitDataMissing
  const server = w.inputs.confirmed.map((id) => ({ id }))
  const card = balancesCard(wallet.mode, b, server, items, wallet.id, userId)
  if (card.kind !== 'position') return []
  const base = { scope: wallet.id, wallet, walletName: wallet.name, overdue: false, urgent: false, target: 'balances' as const, group: 'splits' as const }
  const out: Notice[] = []
  const { nets } = projectBalances(b, server, items, wallet.id)
  const current = w.members ? new Map(w.members.map((m) => [m.userId, memberName(m)])) : null // unknown list: others are "Another member"
  const label = partyLabeler([...nets.keys(), ...b.settlements.flatMap((s) => [s.payer_user_id, s.receiver_user_id, s.created_by])], current)
  const nameOf = (id: string) => (current?.get(id) ?? label(id))

  // Open since: the earliest date of a split expense or income involving the user on or after their latest settlement; else that settlement's date.
  const position = card.position
  if (position.state !== 'settled') {
    const mine = b.settlements.filter((s) => s.payer_user_id === userId || s.receiver_user_id === userId)
    const latest = mine.reduce<string | null>((max, s) => (max === null || s.date > max ? s.date : max), null)
    const involving = projectSplits(b.expenses, server, items, wallet.id).expenses.filter((e) =>
      e.payer === userId ? e.shares.some((s) => s.user_id !== userId && s.amount_minor !== 0) : e.shares.some((s) => s.user_id === userId))
    const dated = involving.every((e) => e.date !== undefined) // a snapshot saved before expense dates were kept cannot say: no reminder until the next load
    const since = !dated ? null : (involving.flatMap((e) => (e.date !== undefined && (latest === null || e.date >= latest) ? [e.date] : [])).sort()[0] ?? latest)
    const days = since === null ? 0 : daysBetween(since, today)
    const n = Math.floor(days / SPLIT_REMINDER_DAYS)
    const reminders: Notice[] = []
    if (since !== null && n >= 1) {
      if (position.state === 'owes') {
        reminders.push({ ...base, key: `${wallet.id}:split:still-owe:${since}:${n}`, text: `You still owe ${formatPeso(position.amount)} in ${wallet.name}`, date: null })
      } else {
        for (const p of suggestPayments(nets, nameOf)) {
          if (p.to === userId) reminders.push({ ...base, key: `${wallet.id}:split:still-owed:${p.from}:${since}:${n}`, text: `${nameOf(p.from)} still owes you ${formatPeso(p.amount)}`, date: null })
        }
      }
    }
    // A reminder replaces the plain line; when there is none (e.g. only a deleted account owes the user, which is in no suggestion), the plain line stays.
    if (reminders.length > 0) out.push(...reminders)
    else if (position.state === 'owes') {
      out.push({ ...base, key: `${wallet.id}:split:owe`, text: `You owe ${formatPeso(position.amount)} in ${wallet.name}`, date: null })
    } else {
      out.push({ ...base, key: `${wallet.id}:split:owed`, text: `You are owed ${formatPeso(position.amount)} in ${wallet.name}`, date: null })
    }
  }

  // Settlements someone else recorded with the user, for 7 days from the server's created_at (local date).
  for (const s of b.settlements) {
    if ((s.payer_user_id !== userId && s.receiver_user_id !== userId) || s.created_by === userId) continue
    const created = new Date(s.created_at)
    if (Number.isNaN(created.getTime()) || daysBetween(todayLocal(created), today) > SETTLEMENT_NOTICE_DAYS) continue
    const by = s.created_by === null || (s.created_by !== s.payer_user_id && s.created_by !== s.receiver_user_id) ? ` · recorded by ${s.created_by === null ? label(null) : nameOf(s.created_by)}` : ''
    const payer = s.payer_user_id === userId ? 'You' : label(s.payer_user_id)
    const receiver = s.receiver_user_id === userId ? 'you' : label(s.receiver_user_id)
    out.push({ ...base, key: `${wallet.id}:split:settlement:${s.id}`, text: `Settlement: ${payer} paid ${receiver} ${formatPeso(s.amount_minor)}${by}`, date: s.date })
  }
  return out
}

/** Urgent first, then by date (none last), then a stable tiebreak (wallet name, key). */
export function compareNotices(a: Notice, b: Notice): number {
  if (a.urgent !== b.urgent) return a.urgent ? -1 : 1
  if (a.date !== b.date) return a.date === null ? 1 : b.date === null ? -1 : a.date < b.date ? -1 : 1
  return a.walletName.localeCompare(b.walletName) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
}

/** Groups in spec order; within a group overdue / over-limit first, then by date. */
export function sortNotices(notices: readonly Notice[]): Notice[] {
  return [...notices].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || compareNotices(a, b))
}

/**
 * Everything listed right now. A wallet (or the wishlist) whose data could not be loaded is left out and reported in
 * `missing`, never treated as having nothing due; its read keys are retained. Archived wallets are not in `b.wallets`.
 */
/** `entryItems`: queued reserve / release entries, counted in the fund notices like on the Reserved view (spec 14). */
export function buildNotifications(b: Baseline, outbox: readonly OutboxItem[], entryItems: readonly FundEntryOutboxItem[] = []): Computed {
  const notices: Notice[] = []
  const missing: string[] = []
  const scopes: string[] = []
  // Log reminder (spec 16, Reminders): not about a wallet, so it is listed whatever failed to load.
  if (b.reminders && b.time && logReminderDue(b.reminders, { today: b.today, time: b.time }, b.loggedOn ?? null, outbox, b.userId)) {
    notices.push({ key: logKey(b.today), group: 'reminders', scope: REMINDER_SCOPE, text: LOG_TEXT, wallet: null, walletName: LOG_WALLET_LABEL, urgent: false, overdue: false, date: b.today, target: 'log' })
  }
  if (!b.walletsLoaded) return { notices, missing: ['Your wallets'], retain: { all: true, scopes } }
  for (const w of b.wallets) {
    if (!w.inputs || !w.recurring || w.funds === null || w.events === null) {
      missing.push(w.wallet.name)
      scopes.push(w.wallet.id)
      continue
    }
    notices.push(...walletNotices({ ...w, inputs: w.inputs, recurring: w.recurring }, outbox, b.today, b.reminders?.leadDays))
    if (splitDataMissing({ ...w, inputs: w.inputs })) {
      missing.push(w.wallet.name) // a Split wallet saved before Split mode: never read as settled up
      scopes.push(w.wallet.id)
    } else notices.push(...splitNotices({ ...w, inputs: w.inputs }, outbox, b.today, b.userId))
    if (w.funds) notices.push(...fundNotices({ ...w, inputs: w.inputs, funds: w.funds }, outbox, b.today, entryItems))
    if (w.events) notices.push(...eventNotices(w.events, w.wallet, outbox, b.today))
  }
  if (b.wishlist) notices.push(...wishlistNotices(b.wishlist, new Map(b.wallets.map((w) => [w.wallet.id, w.wallet])), outbox, b.today))
  else {
    missing.push('Wishlist')
    scopes.push(WISHLIST_SCOPE)
  }
  return { notices: sortNotices(notices), missing, retain: { all: false, scopes } }
}

/** "Rent and Visa couldn't be loaded ..." sentence for the missing-wallet note. */
export function missingNote(missing: readonly string[]): string | null {
  if (missing.length === 0) return null
  const names = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`
  return `${names} could not be loaded and ${missing.length === 1 ? 'is' : 'are'} left out. Connect to the internet to load ${missing.length === 1 ? 'it' : 'them'}.`
}

/** The active wallets of a wallet list (archived ones are never covered). */
export const coveredWallets = (wallets: readonly Wallet[]): Wallet[] => activeWallets(wallets)

// ---------------------------------------------------------------------------------------------------------
// Read state
// ---------------------------------------------------------------------------------------------------------
/** Stored per user on this device (IndexedDB cache key `${userId}:notifications`). Nothing is stored on the server. */
export interface ReadState {
  readKeys: string[]
  /** ISO time this device last looked at co-member activity; null = never (the first compute starts it at now). */
  lastSeen: string | null
  /** Keys already alerted (or deliberately not alerted) on this device as a device alert (spec 16, Device alerts). Absent in records saved before them. */
  alertedKeys?: string[]
}
export const EMPTY_READ: ReadState = { readKeys: [], lastSeen: null }

export const notificationsKey = (userId: string) => `${userId}:notifications`

/** The scope a key belongs to: the text before its first colon (a wallet id or `wishlist`). */
export const scopeOf = (key: string): string => key.slice(0, Math.max(0, key.indexOf(':')))

export const unreadNotices = (notices: readonly Notice[], read: ReadState): Notice[] => {
  const keys = new Set(read.readKeys)
  return notices.filter((n) => !keys.has(n.key))
}

/** Bell badge text: none at 0, "9+" above 9. */
export const badgeText = (unread: number): string | null => (unread <= 0 ? null : unread > 9 ? '9+' : String(unread))
export const bellLabel = (unread: number): string => (unread > 0 ? `Notifications, ${unread} unread` : 'Notifications')

/**
 * Drops read keys whose notification is no longer listed, so a condition that clears and later returns is unread again.
 * Keys of a scope that failed to load this time (or every key when nothing could be loaded) are kept: a temporary
 * failure never turns old notifications unread. Returns the same object when nothing changes.
 */
export function reconcileRead(read: ReadState, notices: readonly Notice[], retain: Retain): ReadState {
  const listed = new Set(notices.map((n) => n.key))
  const keep = new Set(retain.scopes)
  const kept = (k: string) => retain.all || listed.has(k) || keep.has(scopeOf(k))
  const next = read.readKeys.filter(kept)
  const alerted = read.alertedKeys?.filter(kept)
  if (next.length === read.readKeys.length && alerted?.length === read.alertedKeys?.length) return read
  return alerted ? { ...read, readKeys: next, alertedKeys: alerted } : { ...read, readKeys: next }
}

/** Opening the centre marks every notification shown as read. Returns the same object when nothing changes. */
export function markShownRead(read: ReadState, notices: readonly Notice[]): ReadState {
  const have = new Set(read.readKeys)
  const add = notices.map((n) => n.key).filter((k) => !have.has(k))
  return add.length === 0 ? read : { ...read, readKeys: [...read.readKeys, ...add] }
}

/** A device that has never looked starts at now, so there is no backlog. */
export const startLastSeen = (read: ReadState, now: string): ReadState => (read.lastSeen === null ? { ...read, lastSeen: now } : read)

/** The settled read state after a compute: prune, start last seen, and (while the centre is open) mark everything shown as read. */
export function settleRead(read: ReadState, c: Computed, open: boolean, now: string): ReadState {
  let next = reconcileRead(read, c.notices, c.retain)
  next = startLastSeen(next, now)
  return open ? markShownRead(next, c.notices) : next
}

/** Accepts only what this module wrote; anything else is a fresh state. */
export function parseReadState(v: unknown): ReadState {
  if (!v || typeof v !== 'object') return EMPTY_READ
  const o = v as { readKeys?: unknown; lastSeen?: unknown; alertedKeys?: unknown }
  const strings = (a: unknown): string[] => (Array.isArray(a) ? a.filter((k): k is string => typeof k === 'string') : [])
  const base: ReadState = { readKeys: strings(o.readKeys), lastSeen: typeof o.lastSeen === 'string' ? o.lastSeen : null }
  return Array.isArray(o.alertedKeys) ? { ...base, alertedKeys: strings(o.alertedKeys) } : base
}

// ---------------------------------------------------------------------------------------------------------
// Co-member activity
// ---------------------------------------------------------------------------------------------------------
/** The only columns the activity query reads (spec 16): no amount, note, category or account. */
export interface ActivityRow {
  id: string
  wallet_id: string
  created_by: string | null
  created_at: string
}

/**
 * One line per member per wallet: "Trisha added 3 transactions in Family". The user's own transactions never count; a
 * creator who is not a current member (or was anonymized) is "A former member". `labels`: wallet id -> memberLabels of its
 * current members, or null when the member list could not be loaded (the name is then the neutral "Another member").
 */
export function groupActivity(rows: readonly ActivityRow[], userId: string, wallets: readonly Wallet[], labels: ReadonlyMap<string, ReadonlyMap<string, string> | null>): Notice[] {
  const byWallet = new Map(wallets.map((w) => [w.id, w]))
  const groups = new Map<string, { wallet: Wallet; name: string; count: number; latest: string }>()
  for (const r of rows) {
    const wallet = byWallet.get(r.wallet_id)
    if (!wallet || r.created_by === userId) continue
    const wl = labels.get(r.wallet_id) ?? null
    const current = r.created_by !== null && wl !== null ? wl.get(r.created_by) : undefined
    const former = r.created_by === null || (wl !== null && current === undefined)
    const name = former ? FORMER_MEMBER_NAME : (current ?? 'Another member')
    const id = `${wallet.id}:${former ? 'former' : (r.created_by ?? 'unknown')}`
    const g = groups.get(id) ?? { wallet, name, count: 0, latest: r.created_at }
    g.count += 1
    if (r.created_at > g.latest) g.latest = r.created_at
    groups.set(id, g)
  }
  const order = new Map(wallets.map((w, i) => [w.id, i]))
  return [...groups.entries()]
    .sort(([, a], [, b]) => (order.get(a.wallet.id) ?? 0) - (order.get(b.wallet.id) ?? 0) || (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : 0))
    .map(([id, g]): Notice => ({ key: `activity:${id}`, group: 'activity', scope: g.wallet.id, text: `${g.name} added ${plural(g.count, 'transaction', 'transactions')} in ${g.wallet.name}`, wallet: g.wallet, walletName: g.wallet.name, urgent: false, overdue: false, date: null, target: 'transactions' }))
}

/** What the Activity group shows. Lines stay while the centre is open; the next opening fetches again. */
export type ActivityState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'offline' }
  | { kind: 'error' }
  | { kind: 'ready'; notices: Notice[]; truncated: boolean }
