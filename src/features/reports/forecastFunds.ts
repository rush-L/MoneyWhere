import { add, monthEndDate, occurrenceKey, occurrencesUpTo, type Minor } from '../../domain/finance'
import { fundSchedule, handledReserveKeys, type FundSkip, type FundView } from '../reserved/reserved'

/**
 * The reserved-funds lines of the Forecast (spec 13.1 report 18, *Reserved funds*): advisory only. They never change income, spending, net or Net Worth:
 * reserving moves no money and spending from a fund is an ordinary expense. Pure.
 */

export interface FundsForecastMonth {
  month: string
  /** Scheduled reserving: each fund's unhandled schedule occurrences dated in the month, each at min(schedule amount, what is left to the target). */
  reserving: Minor
  /** Planned fund spending: funds whose target date falls in the month, at their expected Reserved on that date. */
  planned: Minor
}

export interface FundsForecast {
  months: FundsForecastMonth[]
  /** Some fund has a schedule or a target date within the horizon (the table shows only then). */
  any: boolean
  /** Today's Reserved over the funds (the sum of the views' `reserved`). */
  reservedNow: Minor
}

const monthOf = (date: string) => `${date.slice(0, 7)}-01`

/**
 * `views` are the wallet's funds as the Funds page sees them (waiting entries included; blocked and conflicted ones are already left out). `months` are
 * the forecast months, the current month first. Occurrences count from the first day of the current month (this month's earlier ones included, nothing before)
 * to the end of the last month. Handled = an entry for the occurrence (any sync state that counts) or a skip. A fund with a target stops at it: the amount of
 * each counted occurrence is lowered by what is left, and what is left is lowered by each one. `today` is accepted for symmetry with the Due & upcoming
 * functions; the horizon starts at the month's first day, so it is not used.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- `_today` keeps the call the same as the Due & upcoming functions
export function fundsForecast(views: readonly FundView[], skips: readonly FundSkip[] | undefined, months: readonly string[], _today: string): FundsForecast {
  const reservedNow = views.reduce((t, v) => add(t, v.reserved), 0)
  const out = months.map((month): FundsForecastMonth => ({ month, reserving: 0, planned: 0 }))
  const first = months[0]
  const last = months[months.length - 1]
  if (first === undefined || last === undefined) return { months: out, any: false, reservedNow }
  const index = new Map(months.map((m, i) => [m, i]))
  const handled = handledReserveKeys(views.flatMap((v) => v.entries), skips)
  const end = monthEndDate(last)
  let any = false
  for (const view of views) {
    const { fund } = view
    const schedule = fundSchedule(fund)
    const targetMonth = fund.target_date ? monthOf(fund.target_date) : null
    const planned = targetMonth !== null && index.has(targetMonth)
    if (schedule || planned) any = true
    const counted: { date: string; amount: Minor }[] = []
    if (schedule) {
      const target = fund.target_amount_minor
      let left: Minor | null = target === null ? null : Math.max(0, target - view.reserved)
      const dates = occurrencesUpTo({ frequency: schedule.frequency, interval: schedule.interval, startDate: schedule.startDate, endDate: schedule.endDate }, end)
      for (const date of dates) {
        if (date < first || handled.has(occurrenceKey(fund.id, date))) continue
        let amount = schedule.amountMinor
        if (left !== null) {
          if (left <= 0) break
          amount = Math.min(amount, left)
          left -= amount
        }
        counted.push({ date, amount })
        const i = index.get(monthOf(date))
        const row = i === undefined ? undefined : out[i]
        if (row) row.reserving = add(row.reserving, amount)
      }
    }
    if (planned && fund.target_date) {
      const row = out[index.get(targetMonth)!]
      if (row) row.planned = add(row.planned, counted.filter((c) => c.date <= fund.target_date!).reduce((t, c) => add(t, c.amount), view.reserved))
    }
  }
  return { months: out, any, reservedNow }
}
