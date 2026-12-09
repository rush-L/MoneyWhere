import { add, assertMinor, sub, type Minor } from '../../domain/finance'
import { currentMonth, shiftMonth } from '../budgets/budget'

/**
 * Forecast (spec 13.1 report 18): the current month and the next two, estimated from the last three full months of history. Pure.
 * The per-month figures come from the caller (the same Monthly Income and Total Spent functions as the Dashboard), so there is no
 * second formula here: only averaging, the still-expected part of this month and the running Net Worth.
 */

export const FORECAST_MONTHS = 3
export const BASIS_MONTHS = 3

/** One wallet's inputs to the forecast. */
export interface WalletForecast {
  /** The full months averaged (oldest first): up to three before the current month, none before the wallet's first transaction. */
  basis: string[]
  /** Average Monthly Income / Total Spent over `basis`, rounded down to the centavo; 0 without a basis month. */
  income: Minor
  spent: Minor
  /** Monthly Income and Total Spent already recorded in the current month. */
  soFarIncome: Minor
  soFarSpent: Minor
  /** Today's Net Worth (the Net Worth report's current month). */
  netWorth: Minor
}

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

/** One wallet's forecast from its per-month figures (`figures(month)` = that month's Monthly Income and Total Spent). */
export function walletForecast(firstMonth: string | null, figures: (month: string) => { income: Minor; spent: Minor }, netWorth: Minor, now = new Date()): WalletForecast {
  const basis = basisMonths(firstMonth, now)
  const past = basis.map(figures)
  const cur = figures(currentMonth(now))
  return {
    basis,
    income: averageDown(past.map((p) => p.income)),
    spent: averageDown(past.map((p) => p.spent)),
    soFarIncome: cur.income,
    soFarSpent: cur.spent,
    netWorth,
  }
}

export interface ForecastMonth {
  month: string
  /** Expected income / spending / net of the whole month. */
  income: Minor
  spent: Minor
  net: Minor
  /** Projected Net Worth at the month's end. */
  netWorth: Minor
}

export interface ForecastReport {
  /** The current month and the next two. */
  months: ForecastMonth[]
  /** Every basis month used by any included wallet, oldest first; empty = not enough history (the empty state). */
  basis: string[]
  /** The current month: recorded so far, and what is still expected (expected − so far, never below zero). */
  soFar: { income: Minor; spent: Minor }
  remaining: { income: Minor; spent: Minor }
  todayNetWorth: Minor
  /** Selected wallets left out because they are left out of Net Worth. Never counted as zero. */
  omitted: string[]
}

const clampZero = (n: Minor): Minor => (n < 0 ? 0 : n)

/**
 * The forecast of the included wallets: per-wallet figures summed. Still expected this month = expected − so far, never below zero, for income
 * and spending separately (per wallet, then summed). Projected Net Worth = today's Net Worth + this month's still-expected net, then each later
 * month's whole expected net.
 */
export function combineForecast(wallets: readonly { name: string; forecast: WalletForecast | null }[], now = new Date()): ForecastReport {
  const included = wallets.flatMap((w) => (w.forecast ? [w.forecast] : []))
  const sum = (pick: (f: WalletForecast) => Minor) => included.reduce((t, f) => add(t, pick(f)), 0)
  const income = sum((f) => f.income)
  const spent = sum((f) => f.spent)
  const net = sub(income, spent)
  const remaining = { income: sum((f) => clampZero(sub(f.income, f.soFarIncome))), spent: sum((f) => clampZero(sub(f.spent, f.soFarSpent))) }
  const todayNetWorth = sum((f) => f.netWorth)
  const cur = currentMonth(now)
  let running = add(todayNetWorth, sub(remaining.income, remaining.spent))
  const months = Array.from({ length: FORECAST_MONTHS }, (_, i): ForecastMonth => {
    if (i > 0) running = add(running, net)
    return { month: shiftMonth(cur, i), income, spent, net, netWorth: running }
  })
  return {
    months,
    basis: [...new Set(included.flatMap((f) => f.basis))].sort(),
    soFar: { income: sum((f) => f.soFarIncome), spent: sum((f) => f.soFarSpent) },
    remaining,
    todayNetWorth,
    omitted: wallets.filter((w) => !w.forecast).map((w) => w.name),
  }
}
