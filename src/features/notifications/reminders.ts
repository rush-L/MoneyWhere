/**
 * Reminders (spec 16, Reminders): pure rules. No React, no Supabase, no IndexedDB.
 *
 * - Log reminder: once a day, at or after the chosen time, while the user has recorded no transaction today.
 * - Card due reminder: for a credit account with a due day, from the chosen lead time down to the due day itself; a card
 *   with a statement for that due date is about what is left on that statement, any other credit account about what is owed.
 *
 * The settings are per user and per device. Nothing here names a wallet, account or amount beyond what the centre already shows.
 */
import { daysBetween, nextDueDate, type Minor } from '../../domain/finance'
import type { Statement } from '../../domain/finance/cardStatement'
import type { OutboxItem } from '../offline/outbox/outbox'
import { todayLocal } from '../transactions/transaction'

export const LEAD_DAYS = [1, 3, 5, 7] as const
export type LeadDays = (typeof LEAD_DAYS)[number]

export interface ReminderSettings {
  log: { enabled: boolean; time: string }
  /** Days before a due date the card due reminder starts. */
  leadDays: LeadDays
}
export const DEFAULT_REMINDERS: ReminderSettings = { log: { enabled: false, time: '20:00' }, leadDays: 3 }

/** Per user, per device (IndexedDB cache store, purged on sign-out with every `${userId}:` record). */
export const remindersKey = (userId: string) => `${userId}:reminders`
/** The last local date this device saw that the user recorded a transaction (server answer). */
export const loggedOnKey = (userId: string) => `${userId}:logged-on`
/** Posted on the window when the settings change, so a running centre recomputes at once. */
export const REMINDERS_CHANGED = 'moneywhere:reminders-changed'

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export const isTime = (t: string): boolean => TIME.test(t)

/** Accepts only what this module wrote; anything else falls back to the default for that field. */
export function parseReminderSettings(v: unknown): ReminderSettings {
  if (!v || typeof v !== 'object') return DEFAULT_REMINDERS
  const o = v as { log?: { enabled?: unknown; time?: unknown }; leadDays?: unknown }
  const time = typeof o.log?.time === 'string' && isTime(o.log.time) ? o.log.time : DEFAULT_REMINDERS.log.time
  const leadDays = (LEAD_DAYS as readonly unknown[]).includes(o.leadDays) ? (o.leadDays as LeadDays) : DEFAULT_REMINDERS.leadDays
  return { log: { enabled: o.log?.enabled === true, time }, leadDays }
}

/** "HH:MM" of a local time. */
export const localTime = (d = new Date()): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

// ---------------------------------------------------------------------------------------------------------
// Log reminder
// ---------------------------------------------------------------------------------------------------------
export const LOG_TEXT = "Time to log today's transactions"
export const LOG_WALLET_LABEL = 'All wallets'
export const REMINDER_SCOPE = 'reminders'
export const logKey = (today: string) => `${REMINDER_SCOPE}:log:${today}`

/** A create of this user's in this device's outbox (any status) made today, local date. */
export const queuedToday = (items: readonly Pick<OutboxItem, 'op' | 'user_id' | 'created_at'>[], userId: string, today: string): boolean =>
  items.some((i) => i.op === 'CREATE' && i.user_id === userId && todayLocal(new Date(i.created_at)) === today)

/**
 * Whether the log reminder is listed now. `loggedOn`: the last local date the server (or a saved answer) showed a transaction
 * created by the user. Unknown (offline, nothing on this device) counts as not recorded: the app never claims what it cannot see.
 */
export function logReminderDue(s: ReminderSettings, now: { today: string; time: string }, loggedOn: string | null, items: readonly Pick<OutboxItem, 'op' | 'user_id' | 'created_at'>[], userId: string): boolean {
  if (!s.log.enabled || now.time < s.log.time) return false
  return loggedOn !== now.today && !queuedToday(items, userId, now.today)
}

/** Milliseconds until the next recompute: the reminder time today (when on and still ahead), else the next local midnight. */
export function nextWakeMs(s: ReminderSettings, now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  let at = midnight
  if (s.log.enabled) {
    const [h, m] = s.log.time.split(':').map(Number) as [number, number]
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m)
    if (t > now) at = t
  }
  return Math.max(1000, at.getTime() - now.getTime())
}

// ---------------------------------------------------------------------------------------------------------
// Card due reminder
// ---------------------------------------------------------------------------------------------------------
export interface DueAccount {
  id: string
  name: string
  dueDay: number | null
  currentBalanceMinor: Minor
}

export interface DueReminder {
  accountId: string
  name: string
  dueDate: string
  /** 0 = due today. */
  days: number
  /** What the line is about: what is left on the statement due that day, or what is owed. */
  basis: { kind: 'statement'; statementDate: string; left: Minor } | { kind: 'owed'; owed: Minor }
}

export const dueWhen = (days: number): string => (days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : `Due in ${days} days`)

/**
 * One reminder per credit account (Credit Card or Loan) with a due day whose next due date is at most `leadDays` away.
 * `statements`: account id -> its statements (cards with terms whose figures could be computed); absent = owed-based.
 * A card whose statement for that due date has nothing left is not reminded.
 */
export function dueReminders(accounts: readonly DueAccount[], statements: ReadonlyMap<string, readonly Statement[]>, leadDays: number, today: string): DueReminder[] {
  const out: DueReminder[] = []
  for (const a of accounts) {
    if (a.dueDay === null) continue
    const dueDate = nextDueDate(a.dueDay, today)
    const days = daysBetween(today, dueDate)
    if (days > leadDays) continue
    const st = statements.get(a.id)?.find((s) => s.dueDate === dueDate)
    if (st) {
      if (st.left > 0) out.push({ accountId: a.id, name: a.name, dueDate, days, basis: { kind: 'statement', statementDate: st.statementDate, left: st.left } })
    } else if (a.currentBalanceMinor < 0) {
      out.push({ accountId: a.id, name: a.name, dueDate, days, basis: { kind: 'owed', owed: -a.currentBalanceMinor } })
    }
  }
  return out
}

/** Read key: the pre-reminder key for the days before (so read notices stay read), plus `:today` on the due day. */
export const dueKey = (walletId: string, r: Pick<DueReminder, 'accountId' | 'dueDate' | 'days'>) => `${walletId}:credit-due:${r.accountId}:${r.dueDate}${r.days === 0 ? ':today' : ''}`
