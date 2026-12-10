import { add, assertMinor, sub, type Minor } from '../../domain/finance'
import { currentMonth, shiftMonth } from '../budgets/budget'
import type { PlannedLine, WalletScheduleResult } from './forecastSchedule'

/**
 * Forecast (spec 13.1 report 18): the current month and the next two, estimated from the last three full months of history plus what the schedules already know. Pure.
 * The per-month figures come from the caller (the same Monthly Income and Total Spent functions as the Dashboard), so there is no
 * second formula here: only averaging, the still-expected part of this month and the running Net Worth.
 */

export const FORECAST_MONTHS = 3
export const BASIS_MONTHS = 3

/** One wallet's inputs to the forecast. */
export interface WalletForecast {
  /** The full months averaged (oldest first): up to three before the current month, none before the wallet's first transaction. */
  basis: string[]
  /** Average Monthly Income / Total Spent over `basis` of ALL transactions (the history-only fallback); 0 without a basis month. */
  income: Minor
  spent: Minor
  /** Monthly Income and Total Spent already recorded in the current month. */
  soFarIncome: Minor
  soFarSpent: Minor
  /** The same average over the transactions that are NOT scheduled (not from a recurring rule, not loan interest): the schedules add those separately. */
  usualIncome: Minor
  usualSpent: Minor
  /** The unscheduled part of this month's so far. */
  usualSoFarIncome: Minor
  usualSoFarSpent: Minor
  /** True when the saved data carries the links that tell scheduled transactions apart; without them only the history-only figures are usable. */
  links: boolean
  /** Today's Net Worth (the Net Worth report's current month). */
  netWorth: Minor
}

type Figures = (month: string) => { income: Minor; spent: Minor }

/** Sum ÷ count, rounded down to the centavo (BigInt, so a large sum is never rounded by floating point). Amounts are non-negative. */
export const averageDown = (values: readonly Minor[]): Minor => {
  if (values.length === 0) return 0
  const sum = values.reduce((t, v) => add(t, v), 0)
  return assertMinor(Number(BigInt(sum) / BigInt(values.length)))
}

/** The basis months: up to BASIS_MONTHS full months before the current month, on or after `firstMonth` (null = no transaction: none). */
export function basisMonths(firstMonth: string | null, now = new Date()): string[] {
  if (firstMonth === null) return []
  const cur = currentMonth(now)
  return Array.from({ length: BASIS_MONTHS }, (_, i) => shiftMonth(cur, i - BASIS_MONTHS)).filter((m) => m >= firstMonth)
}

/** The forecast months: the current month and the next two. */
export const forecastMonths = (now = new Date()): string[] => Array.from({ length: FORECAST_MONTHS }, (_, i) => shiftMonth(currentMonth(now), i))

/**
 * One wallet's forecast from its per-month figures (`figures(month)` = that month's Monthly Income and Total Spent). `usual` = the same figures
 * over the unscheduled transactions only, and whether the saved data has the links to tell them apart; without it the usual figures equal the
 * whole-history ones and `links` is false.
 */
export function walletForecast(firstMonth: string | null, figures: Figures, netWorth: Minor, now = new Date(), usual?: { figures: Figures; links: boolean }): WalletForecast {
  const basis = basisMonths(firstMonth, now)
  const cur = currentMonth(now)
  const u = usual?.figures ?? figures
  const avg = (f: Figures) => {
    const past = basis.map(f)
    return { income: averageDown(past.map((p) => p.income)), spent: averageDown(past.map((p) => p.spent)) }
  }
  const all = avg(figures)
  const un = avg(u)
  const now0 = figures(cur)
  const usual0 = u(cur)
  return {
    basis,
    income: all.income,
    spent: all.spent,
    soFarIncome: now0.income,
    soFarSpent: now0.spent,
    usualIncome: un.income,
    usualSpent: un.spent,
    usualSoFarIncome: usual0.income,
    usualSoFarSpent: usual0.spent,
    links: usual?.links ?? false,
    netWorth,
  }
}

export interface ForecastMonth {
  month: string
  /** Expected income / spending / net of the whole month (this month: So far + Still expected). */
  income: Minor
  spent: Minor
  net: Minor
  /** Projected Net Worth at the month's end. */
  netWorth: Minor
}

/** Scheduled items of one forecast month summed over the wallets forecast from their schedules (this month: what is still to come). */
export interface ScheduledMonth {
  month: string
  income: Minor
  spent: Minor
  interest: Minor
  payments: Minor
}

/** Planned-from-scheduled-income destinations of one wallet. */
export interface WalletPlanned {
  walletId: string
  walletName: string
  lines: PlannedLine[]
  notPlanned: Minor
  occurrences: number
}

export interface ForecastReport {
  /** The current month and the next two. */
  months: ForecastMonth[]
  /** Every basis month used by any included wallet, oldest first; empty = not enough history (the empty state). */
  basis: string[]
  /** The current month: recorded so far, and what is still expected. */
  soFar: { income: Minor; spent: Minor }
  remaining: { income: Minor; spent: Minor }
  todayNetWorth: Minor
  /** Selected wallets left out because they are left out of Net Worth. Never counted as zero. */
  omitted: string[]
  /** Wallets forecast from their whole history because their schedules or links aren't saved here (named; not those still loading). */
  historyOnly: string[]
  /** True while some wallet's recurring data is still loading (it is forecast from history meanwhile). */
  loadingSchedules: boolean
  /** The scheduled items per forecast month, over the wallets in scheduled mode. */
  scheduled: ScheduledMonth[]
  hasScheduled: boolean
  /** Income plans applied to scheduled income, per wallet in scheduled mode whose plans are known. */
  planned: WalletPlanned[]
  /** Wallets in scheduled mode whose plans couldn't be loaded (named; not those still loading). */
  plansMissing: string[]
}

/** Loading flags of a wallet's schedule data: a wallet still loading is forecast from history but not named. */
export interface ForecastStatus {
  scheduleLoading?: boolean
  plansLoading?: boolean
}

export interface ForecastWalletInput extends ForecastStatus {
  id?: string
  name: string
  forecast: WalletForecast | null
  schedule?: WalletScheduleResult | null
}

const clampZero = (n: Minor): Minor => (n < 0 ? 0 : n)

/**
 * The forecast of the included wallets, per-wallet figures summed.
 *
 * A wallet in scheduled mode (its schedule and links are known) per forecast month: expected = usual + scheduled (income; spending + loan interest).
 * Otherwise (history only) expected = the whole-history average. This month's Still expected = max(0, usual − the usual part of So far) + this month's
 * unhandled scheduled items (history only: max(0, average − So far)), and its Expected = So far + Still expected. Projected Net Worth = today's Net Worth
 * + this month's still-expected net, then each later month's expected net. Installment and loan payments are shown only.
 */
export function combineForecast(wallets: readonly ForecastWalletInput[], now = new Date()): ForecastReport {
  const months = forecastMonths(now)
  const included = wallets.flatMap((w) => (w.forecast ? [{ w, f: w.forecast }] : []))
  const sumOf = (pick: (x: (typeof included)[number]) => Minor) => included.reduce((t, x) => add(t, pick(x)), 0)
  const scheduledMode = (x: (typeof included)[number]) => (x.w.schedule && x.f.links ? x.w.schedule : null)
  const at = (x: (typeof included)[number], i: number) => scheduledMode(x)?.months[i] ?? null

  const remaining = {
    income: sumOf((x) => {
      const s = scheduledMode(x)
      return s ? add(clampZero(sub(x.f.usualIncome, x.f.usualSoFarIncome)), at(x, 0)?.income ?? 0) : clampZero(sub(x.f.income, x.f.soFarIncome))
    }),
    spent: sumOf((x) => {
      const s = scheduledMode(x)
      const m = at(x, 0)
      return s ? add(clampZero(sub(x.f.usualSpent, x.f.usualSoFarSpent)), add(m?.spent ?? 0, m?.interest ?? 0)) : clampZero(sub(x.f.spent, x.f.soFarSpent))
    }),
  }
  const soFar = { income: sumOf((x) => x.f.soFarIncome), spent: sumOf((x) => x.f.soFarSpent) }
  const todayNetWorth = sumOf((x) => x.f.netWorth)
  let running = add(todayNetWorth, sub(remaining.income, remaining.spent))
  const out = months.map((month, i): ForecastMonth => {
    let income: Minor
    let spent: Minor
    if (i === 0) {
      income = add(soFar.income, remaining.income)
      spent = add(soFar.spent, remaining.spent)
    } else {
      income = sumOf((x) => (scheduledMode(x) ? add(x.f.usualIncome, at(x, i)?.income ?? 0) : x.f.income))
      spent = sumOf((x) => {
        const m = at(x, i)
        return scheduledMode(x) ? add(x.f.usualSpent, add(m?.spent ?? 0, m?.interest ?? 0)) : x.f.spent
      })
    }
    const net = sub(income, spent)
    if (i > 0) running = add(running, net)
    return { month, income, spent, net, netWorth: running }
  })

  const scheduledWallets = included.filter((x) => scheduledMode(x))
  const planned = scheduledWallets.flatMap((x): WalletPlanned[] => {
    const p = x.w.schedule?.planned
    return p ? [{ walletId: x.w.id ?? x.w.name, walletName: x.w.name, lines: p.lines, notPlanned: p.notPlanned, occurrences: p.occurrences }] : []
  })
  return {
    months: out,
    basis: [...new Set(included.flatMap((x) => x.f.basis))].sort(),
    soFar,
    remaining,
    todayNetWorth,
    omitted: wallets.filter((w) => !w.forecast).map((w) => w.name),
    historyOnly: included.filter((x) => !scheduledMode(x) && !x.w.scheduleLoading).map((x) => x.w.name),
    loadingSchedules: included.some((x) => !scheduledMode(x) && x.w.scheduleLoading),
    scheduled: months.map((month, i): ScheduledMonth => ({
      month,
      income: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.income ?? 0), 0),
      spent: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.spent ?? 0), 0),
      interest: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.interest ?? 0), 0),
      payments: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.payments ?? 0), 0),
    })),
    hasScheduled: scheduledWallets.length > 0,
    planned,
    plansMissing: scheduledWallets.filter((x) => !x.w.schedule?.planned && !x.w.plansLoading).map((x) => x.w.name),
  }
}
