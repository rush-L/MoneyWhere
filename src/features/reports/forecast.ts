import { add, assertMinor, sub, type Minor } from '../../domain/finance'
import { currentMonth, shiftMonth, type Budget } from '../budgets/budget'
import { walletCategoryPlan } from './forecastCategories'
import type { FundsForecast } from './forecastFunds'
import type { PlannedLine, WalletScheduleResult } from './forecastSchedule'

/**
 * Forecast (spec 13.1 report 18): the current month and the next two, estimated from the last three full months of history plus what the schedules already know. Pure.
 * The per-month figures come from the caller (the same Monthly Income and Total Spent functions as the Dashboard), so there is no
 * second formula here: only averaging, the still-expected part of this month and the running Net Worth.
 */

/** The horizons of the Forecast: how many months are forecast, counting the current month. */
export const FORECAST_HORIZONS = [3, 6, 12] as const
export type ForecastHorizon = (typeof FORECAST_HORIZONS)[number]
export const DEFAULT_HORIZON: ForecastHorizon = 3
export const FORECAST_MONTHS = DEFAULT_HORIZON
export const BASIS_MONTHS = 3

/** A category as the forecast needs it. */
export interface ForecastCategory {
  id: string
  name: string
  parentId: string | null
}

/** One wallet's per-category inputs (top-level category ids, subcategories rolled up as in Budgets). */
export interface ForecastCategoryData {
  categories: ForecastCategory[]
  /** Spending per top-level category in each basis month (same order as `basis`): the unscheduled transactions only, and all of them. */
  usualByMonth: ReadonlyMap<string, Minor>[]
  allByMonth: ReadonlyMap<string, Minor>[]
  /** This month's spending so far per top-level category: all transactions, and the unscheduled ones. */
  soFar: ReadonlyMap<string, Minor>
  usualSoFar: ReadonlyMap<string, Minor>
  /** The wallet's budgets of every month, and the actual spending of a category in a month (for the carry-over of past months). */
  budgets: Budget[]
  spentOf: (month: string, categoryId: string) => Minor
}

export const NO_CATEGORY_DATA: ForecastCategoryData = { categories: [], usualByMonth: [], allByMonth: [], soFar: new Map(), usualSoFar: new Map(), budgets: [], spentOf: () => 0 }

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
  /** The per-category inputs (Spending by category, Use my budgets). Without them (empty) only Other scheduled is listed per category. */
  byCategory: ForecastCategoryData
  /** Today's Total Balance (the Net Worth report's current month: asset accounts, pending items included). */
  totalBalance: Minor
  /** Every credit card with what it owes today (minus its balance when negative, else 0). */
  cards: { id: string; name: string; owed: Minor }[]
  /** The wallet's loan accounts (their scheduled payments, not their balances, are counted by Can I afford this?). */
  loanAccountIds: string[]
  /** Today's balance of every asset account (not a credit card or a loan), pending items included: what Can I afford this? checks for one account. */
  assets: { id: string; name: string; balance: Minor }[]
  /** My share only (spec 13.1 report 18): the user's split balance today, already inside `netWorth`; absent (0) for whole wallets. Can I afford this? adds it to the user's free money. */
  splitToday?: Minor
}

/** Today's money of a wallet as Can I afford this? needs it. */
export interface WalletToday { totalBalance: Minor; cards: { id: string; name: string; owed: Minor }[]; loanAccountIds: string[]; assets: { id: string; name: string; balance: Minor }[] }
export const NO_TODAY: WalletToday = { totalBalance: 0, cards: [], loanAccountIds: [], assets: [] }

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

/** The forecast months: the current month and the following ones up to the horizon (default 3). */
export const forecastMonths = (now = new Date(), horizon: ForecastHorizon = DEFAULT_HORIZON): string[] => Array.from({ length: horizon }, (_, i) => shiftMonth(currentMonth(now), i))

/**
 * One wallet's forecast from its per-month figures (`figures(month)` = that month's Monthly Income and Total Spent). `usual` = the same figures
 * over the unscheduled transactions only, and whether the saved data has the links to tell them apart; without it the usual figures equal the
 * whole-history ones and `links` is false.
 */
export function walletForecast(firstMonth: string | null, figures: Figures, netWorth: Minor, now = new Date(), usual?: { figures: Figures; links: boolean }, byCategory: ForecastCategoryData = NO_CATEGORY_DATA, today: WalletToday = NO_TODAY): WalletForecast {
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
    byCategory,
    totalBalance: today.totalBalance,
    cards: today.cards,
    loanAccountIds: today.loanAccountIds,
    assets: today.assets,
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
  /** `payments` split by the plan's account: a credit card of the wallet (card installments) or anything else (loans). */
  cardPayments: Minor
  loanPayments: Minor
}

/** Planned-from-scheduled-income destinations of one wallet. */
export interface WalletPlanned {
  walletId: string
  walletName: string
  lines: PlannedLine[]
  notPlanned: Minor
  occurrences: number
}

/** One line of the Spending by category table. */
export interface ForecastCategoryRow {
  key: string
  walletId: string
  walletName: string
  /** null = Other scheduled. */
  categoryId: string | null
  name: string
  /** Forecast from a budget in at least one month (Use my budgets). */
  budget: boolean
  /** Expected spending per forecast month; this month = So far + Still expected. */
  months: Minor[]
  total: Minor
}

/** The reserved-funds lines of one forecast month, summed over the wallets with funds data (advisory: never in income, spending, net or Net Worth). */
export interface ForecastFundsMonth {
  month: string
  reserving: Minor
  planned: Minor
}

export interface ForecastReport {
  /** The forecast months: the current month and the following ones up to the horizon. */
  months: ForecastMonth[]
  horizon: ForecastHorizon
  /** Whether categories with a budget were forecast from it. */
  useBudgets: boolean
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
  /** Expected spending per top-level category (and Other scheduled) and wallet; rows with nothing expected are left out. */
  categories: ForecastCategoryRow[]
  /** Per forecast month the sum of `categories`: always equal to `months[i].spent`. */
  categoryTotals: Minor[]
  /** Reserved funds lines per forecast month (advisory), summed over the included wallets with funds data. */
  funds: ForecastFundsMonth[]
  /** Some included wallet has a fund with a schedule or a target date in the horizon. */
  hasFunds: boolean
  /** Included wallets whose funds can't be loaded and have no snapshot (named; not those still loading). */
  fundsMissing: string[]
  /** Today's Total Balance over the included wallets (asset accounts). */
  todayTotalBalance: Minor
  /** Today's Reserved over the included wallets with funds data. */
  reservedNow: Minor
  /** Credit card balances to pay in full: per card what it owes minus its unhandled card-installment payments (scheduled mode), never below zero. */
  cardsToPay: Minor
  /** The same with each card at what is left of its latest statement's minimum (never above its in-full amount); a card with no known minimum counts in full. */
  cardsAtMinimum: Minor
  /** Cards owing something that count in full under the minimum because no minimum payment is known (named). */
  cardsInFullAtMinimum: string[]
  /** Some included wallet's funds are still loading (their Reserved may be missing). */
  loadingFunds: boolean
  /** My share only: the user's split balance today summed over the included wallets (inside `todayNetWorth`); 0 for whole wallets. */
  splitToday: Minor
}

/** Loading flags and funds of a wallet's data: a wallet still loading is forecast from history but not named. */
export interface ForecastStatus {
  scheduleLoading?: boolean
  plansLoading?: boolean
  /** The wallet's reserved-funds lines (see fundsForecast); null = its funds are not known (named unless still loading). */
  funds?: FundsForecast | null
  fundsLoading?: boolean
  /** Per card id: what is left of the latest statement's minimum payment. A card absent from the map (or a null map) has no known minimum. */
  cardMinimums?: ReadonlyMap<string, Minor> | null
}

export interface ForecastWalletInput extends ForecastStatus {
  id?: string
  name: string
  forecast: WalletForecast | null
  schedule?: WalletScheduleResult | null
}

export interface ForecastOptions {
  /** How many months are forecast, the current one included (default 3). */
  horizon?: ForecastHorizon
  /** Forecast a category with a budget from its budget (default false: usual spending). */
  useBudgets?: boolean
}

const clampZero = (n: Minor): Minor => (n < 0 ? 0 : n)

/**
 * The forecast of the included wallets, per-wallet figures summed.
 *
 * A wallet in scheduled mode (its schedule and links are known) per forecast month: expected = usual + scheduled (income; spending + loan interest).
 * Otherwise (history only) expected = the whole-history average. This month's Still expected = max(0, usual − the usual part of So far) + this month's
 * unhandled scheduled items (history only: max(0, average − So far)), and its Expected = So far + Still expected. Spending is worked out per top-level
 * category (see walletCategoryPlan: the never-below-zero is applied per category) and added up; with `useBudgets` a category with a budget is forecast
 * from it. Projected Net Worth = today's Net Worth + this month's still-expected net, then each later month's expected net. Installment and loan
 * payments and the reserved-funds lines are shown only.
 */
export function combineForecast(wallets: readonly ForecastWalletInput[], now = new Date(), options: ForecastOptions = {}): ForecastReport {
  const horizon = options.horizon ?? DEFAULT_HORIZON
  const useBudgets = options.useBudgets === true
  const months = forecastMonths(now, horizon)
  const included = wallets.flatMap((w) => (w.forecast ? [{ w, f: w.forecast }] : []))
  const sumOf = (pick: (x: (typeof included)[number]) => Minor) => included.reduce((t, x) => add(t, pick(x)), 0)
  const scheduledMode = (x: (typeof included)[number]) => (x.w.schedule && x.f.links ? x.w.schedule : null)
  const at = (x: (typeof included)[number], i: number) => scheduledMode(x)?.months[i] ?? null
  const plans = included.map((x) => ({ x, plan: walletCategoryPlan(x.f, scheduledMode(x), months, useBudgets) }))

  const remaining = {
    income: sumOf((x) => {
      const s = scheduledMode(x)
      return s ? add(clampZero(sub(x.f.usualIncome, x.f.usualSoFarIncome)), at(x, 0)?.income ?? 0) : clampZero(sub(x.f.income, x.f.soFarIncome))
    }),
    spent: plans.reduce((t, p) => add(t, p.plan.still), 0),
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
      spent = plans.reduce((t, p) => p.plan.rows.reduce((u, r) => add(u, r.months[i] ?? 0), t), 0)
    }
    const net = sub(income, spent)
    if (i > 0) running = add(running, net)
    return { month, income, spent, net, netWorth: running }
  })

  const categories = plans
    .flatMap(({ x, plan }) => plan.rows.map((r): ForecastCategoryRow => {
      const walletId = x.w.id ?? x.w.name
      return { key: `${walletId}|${r.categoryId ?? ''}`, walletId, walletName: x.w.name, categoryId: r.categoryId, name: r.name, budget: r.budget, months: months.map((_, i) => r.months[i] ?? 0), total: r.months.reduce((t, v) => add(t, v), 0) }
    }))
    .filter((r) => r.total !== 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.walletName.localeCompare(b.walletName) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  const scheduledWallets = included.filter((x) => scheduledMode(x))
  const planned = scheduledWallets.flatMap((x): WalletPlanned[] => {
    const p = x.w.schedule?.planned
    return p ? [{ walletId: x.w.id ?? x.w.name, walletName: x.w.name, lines: p.lines, notPlanned: p.notPlanned, occurrences: p.occurrences }] : []
  })
  const withFunds = included.flatMap((x) => (x.w.funds ? [x.w.funds] : []))
  // Per card: what it owes in full (minus its unhandled installment payments in scheduled mode, never below zero) and what the minimum asks, if known.
  const cardTerms = included.flatMap((x) => {
    const s = scheduledMode(x)
    return x.f.cards.map((c) => {
      const inFull = s ? clampZero(sub(c.owed, s.leftByAccount.get(c.id) ?? 0)) : c.owed
      const minLeft = x.w.cardMinimums?.get(c.id)
      return { name: c.name, inFull, known: minLeft !== undefined, atMinimum: minLeft === undefined ? inFull : Math.min(inFull, minLeft) }
    })
  })
  return {
    months: out,
    horizon,
    useBudgets,
    basis: [...new Set(included.flatMap((x) => x.f.basis))].sort(),
    soFar,
    remaining,
    todayNetWorth,
    omitted: wallets.filter((w) => !w.forecast).map((w) => w.name),
    historyOnly: included.filter((x) => !scheduledMode(x) && !x.w.scheduleLoading).map((x) => x.w.name),
    loadingSchedules: included.some((x) => !scheduledMode(x) && x.w.scheduleLoading),
    scheduled: months.map((month, i): ScheduledMonth => {
      let cardPayments: Minor = 0
      let loanPayments: Minor = 0
      for (const x of scheduledWallets) {
        const cards = new Set(x.f.cards.map((c) => c.id))
        for (const [account, v] of at(x, i)?.paymentsByAccount ?? []) {
          if (cards.has(account)) cardPayments = add(cardPayments, v)
          else loanPayments = add(loanPayments, v)
        }
      }
      return {
        month,
        income: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.income ?? 0), 0),
        spent: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.spent ?? 0), 0),
        interest: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.interest ?? 0), 0),
        payments: scheduledWallets.reduce((t, x) => add(t, at(x, i)?.payments ?? 0), 0),
        cardPayments,
        loanPayments,
      }
    }),
    hasScheduled: scheduledWallets.length > 0,
    planned,
    plansMissing: scheduledWallets.filter((x) => !x.w.schedule?.planned && !x.w.plansLoading).map((x) => x.w.name),
    categories,
    categoryTotals: out.map((m) => m.spent),
    funds: months.map((month): ForecastFundsMonth => ({
      month,
      reserving: withFunds.reduce((t, f) => add(t, f.months.find((m) => m.month === month)?.reserving ?? 0), 0),
      planned: withFunds.reduce((t, f) => add(t, f.months.find((m) => m.month === month)?.planned ?? 0), 0),
    })),
    hasFunds: withFunds.some((f) => f.any),
    fundsMissing: included.filter((x) => x.w.funds === null && !x.w.fundsLoading).map((x) => x.w.name),
    todayTotalBalance: sumOf((x) => x.f.totalBalance),
    reservedNow: withFunds.reduce((t, f) => add(t, f.reservedNow), 0),
    cardsToPay: cardTerms.reduce((t, c) => add(t, c.inFull), 0),
    cardsAtMinimum: cardTerms.reduce((t, c) => add(t, c.atMinimum), 0),
    cardsInFullAtMinimum: cardTerms.filter((c) => c.inFull > 0 && !c.known).map((c) => c.name),
    loadingFunds: included.some((x) => x.w.fundsLoading === true),
    splitToday: sumOf((x) => x.f.splitToday ?? 0),
  }
}
