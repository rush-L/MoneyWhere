/**
 * Recurring transactions (spec section 9.3). Pure: occurrences are computed here and never stored.
 * Dates are calendar days ("YYYY-MM-DD") handled as numbers, with no Date object and so no timezone.
 *
 * Schedule: weekly = every N weeks on the start weekday. Monthly = every N months on the start's day of month; a month
 * without that day uses its last day, and the next month goes back to the original day (Jan 31 -> Feb 28/29 -> Mar 31).
 * Yearly = every N years on the start date; Feb 29 falls on Feb 28 in non-leap years. Every occurrence is computed from
 * the start date (never from the previous occurrence), which is what makes the original day come back.
 */

export type RecurringFrequency = 'weekly' | 'monthly' | 'yearly'

export const RECURRING_MAX_INTERVAL = 12
/** How many days ahead an occurrence counts as upcoming. */
export const UPCOMING_DAYS = 7
/** At most this many due occurrences are listed per rule; older ones stay due and are only counted. */
export const DUE_LIST_CAP = 12
/** Hard stop for iteration (a weekly rule over centuries), so a bad date can never loop for long. */
const MAX_OCCURRENCES = 20000

/** What the schedule needs from a rule. */
export interface RecurringSchedule {
  frequency: RecurringFrequency
  /** Every `interval` weeks / months / years, 1 to 12. */
  interval: number
  startDate: string
  /** The last possible occurrence (inclusive), or null for no end. */
  endDate: string | null
}

export interface RecurringRuleRef extends RecurringSchedule {
  id: string
  paused: boolean
}

/** One occurrence of one rule. `overdue` is a due occurrence whose date is before today. */
export interface OccurrenceRef {
  ruleId: string
  date: string
  overdue: boolean
}

export interface OccurrenceLists {
  /** Oldest first, capped per rule. */
  due: OccurrenceRef[]
  /** Soonest first. */
  upcoming: OccurrenceRef[]
  /** Due occurrences older than the per-rule cap, by rule id (only rules with some). Never skipped, only not listed. */
  earlier: Record<string, number>
  earlierTotal: number
}

export const occurrenceKey = (ruleId: string, date: string) => `${ruleId}|${date}`

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
export const daysInMonth = (y: number, m: number) => (m === 2 ? (isLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31)

/** True for a real calendar day in the 4-digit-year range. */
export function isCalendarDate(s: string): boolean {
  const m = DATE_RE.exec(s)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  return y >= 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)
}

const pad = (n: number, w: number) => String(n).padStart(w, '0')
const fmt = (y: number, m: number, d: number) => `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`
function parts(s: string): [number, number, number] {
  if (!isCalendarDate(s)) throw new RangeError(`Not a calendar date: "${s}"`)
  return [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))]
}

/** Days since 1970-01-01 (proleptic Gregorian), integer math only. */
function toDayNumber(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y
  const era = Math.floor(yy / 400)
  const yoe = yy - era * 400
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}
function fromDayNumber(z0: number): string {
  const z = z0 + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  return fmt(yoe + era * 400 + (m <= 2 ? 1 : 0), m, d)
}

/** "YYYY-MM-DD" plus whole days (negative allowed). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = parts(date)
  return fromDayNumber(toDayNumber(y, m, d) + days)
}

/** The k-th occurrence (k = 0 is the start date), computed from the start date. */
export function occurrenceAt(schedule: RecurringSchedule, k: number): string {
  const [y, m, d] = parts(schedule.startDate)
  const step = schedule.interval * k
  if (schedule.frequency === 'weekly') return addDays(schedule.startDate, 7 * step)
  if (schedule.frequency === 'yearly') {
    const ny = y + step
    return fmt(ny, m, Math.min(d, daysInMonth(ny, m)))
  }
  const idx = y * 12 + (m - 1) + step
  const ny = Math.floor(idx / 12)
  const nm = (idx % 12) + 1
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)))
}

/** All occurrences from the start date up to `upTo` (inclusive) and the end date, in date order. */
export function occurrencesUpTo(schedule: RecurringSchedule, upTo: string): string[] {
  const limit = schedule.endDate !== null && schedule.endDate < upTo ? schedule.endDate : upTo
  const out: string[] = []
  for (let k = 0; k < MAX_OCCURRENCES; k++) {
    const date = occurrenceAt(schedule, k)
    if (date.length !== 10 || date > limit) break // past year 9999 the string no longer sorts as a date
    out.push(date)
  }
  return out
}

/** The first occurrence on or after `from` that the end date still allows, or null. Handled state is not considered. */
export function nextOccurrenceOnOrAfter(schedule: RecurringSchedule, from: string): string | null {
  for (let k = 0; k < MAX_OCCURRENCES; k++) {
    const date = occurrenceAt(schedule, k)
    if (date.length !== 10 || (schedule.endDate !== null && date > schedule.endDate)) return null
    if (date >= from) return date
  }
  return null
}

/**
 * Due and upcoming occurrences for a set of rules.
 *   handled  keys (occurrenceKey) of occurrences with a transaction (server or outbox, any status) or a skip.
 *   today    the device's local date.
 * A paused rule produces nothing. Due = unhandled, date <= today. Upcoming = unhandled, today < date <= today + 7.
 * Per rule, only the DUE_LIST_CAP most recent due occurrences are listed; the rest are counted in `earlier`.
 */
export function classifyOccurrences(
  rules: readonly RecurringRuleRef[],
  handled: ReadonlySet<string>,
  today: string,
  options: { upcomingDays?: number; dueCap?: number } = {},
): OccurrenceLists {
  const upcomingDays = options.upcomingDays ?? UPCOMING_DAYS
  const dueCap = options.dueCap ?? DUE_LIST_CAP
  const horizon = addDays(today, upcomingDays)
  const due: OccurrenceRef[] = []
  const upcoming: OccurrenceRef[] = []
  const earlier: Record<string, number> = {}
  let earlierTotal = 0
  for (const rule of rules) {
    if (rule.paused) continue
    const dates = occurrencesUpTo(rule, horizon).filter((d) => !handled.has(occurrenceKey(rule.id, d)))
    const dueDates = dates.filter((d) => d <= today)
    const hidden = Math.max(0, dueDates.length - dueCap)
    if (hidden > 0) {
      earlier[rule.id] = hidden
      earlierTotal += hidden
    }
    for (const date of dueDates.slice(hidden)) due.push({ ruleId: rule.id, date, overdue: date < today })
    for (const date of dates) if (date > today) upcoming.push({ ruleId: rule.id, date, overdue: false })
  }
  const order = (a: OccurrenceRef, b: OccurrenceRef) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0)
  due.sort(order)
  upcoming.sort(order)
  return { due, upcoming, earlier, earlierTotal }
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = parts(from)
  const [ty, tm, td] = parts(to)
  return toDayNumber(ty, tm, td) - toDayNumber(fy, fm, fd)
}

/** Last calendar day of a month given as "YYYY-MM-01" (or any day of it). */
export function monthEndDate(month: string): string {
  const [y, m] = parts(`${month.slice(0, 7)}-01`)
  return fmt(y, m, daysInMonth(y, m))
}

/** The day of month `day` (1 to 31) in the month of `anchor`; 29 to 31 fall on the month's last day, as for a monthly rule. */
export function dayInMonthOf(anchor: string, day: number): string {
  const [y, m] = parts(anchor)
  return fmt(y, m, Math.min(day, daysInMonth(y, m)))
}

const SHORT_DAY = new Intl.DateTimeFormat('en-PH', { day: 'numeric', month: 'short', timeZone: 'UTC' })
/** "2026-12-09" -> "9 Dec". Display only. */
export function shortDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return date
  const p = Object.fromEntries(SHORT_DAY.formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.day} ${p.month}`
}
