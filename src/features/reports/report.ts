import {
  accountBalance, add, addTotals, carryInByCategory, computeRollover, hasCreditAccount, incomeByCategory, monthEndBalances, monthEndTotals, monthlyIncome, netBalances, spendingByBudgetCategory, spentLookup, sub, summarizeBudgets,
  type AccountMonthEnd, type BudgetLine, type Currency, type Minor, type Participant, type SettlementAmounts, type SplitExpense, transferDirection, type Transaction, type WalletTotals,
} from '../../domain/finance'
import { currentMonth, shiftMonth, toRolloverBudget, type Budget } from '../budgets/budget'
import { colorOf, isCategoryArchived, type Category, type CategoryColor } from '../categories/category'
import { FORMER_MEMBER, memberLabels } from '../wallets/membership'
import { basisMonths, combineForecast, DEFAULT_HORIZON, FORECAST_HORIZONS, walletForecast, type ForecastHorizon, type ForecastOptions, type ForecastReport, type ForecastStatus, type ForecastWalletInput, type WalletForecast, type WalletToday } from './forecast'
import type { MyWalletSchedule, WalletScheduleResult } from './forecastSchedule'
import { isArchived, type Wallet, type WalletMode, type WalletRole } from '../wallets/wallet'
import { combineMyForecast, type MyForecast } from './forecastShare'
import { equalShare, shareMap } from './share'

/** Server baseline of one wallet for Reports: its whole transaction history, categories and every budget. */
export interface ReportInputs {
  /** Allowlisted fields only (see reportsService). */
  transactions: ReportRow[]
  categories: Category[]
  budgets: Budget[]
  /**
   * The wallet's accounts, allowlisted (id, name, type, opening balance) for the Net Worth report. Absent in a snapshot
   * saved before the report existed: the report then names the wallet and leaves it out (see hasNetWorthData).
   */
  accounts?: ReportAccount[]
  /**
   * The wallet's CURRENT members, id and display name only (no email, no avatar, no role), for the member reports. Absent in a
   * snapshot saved before those reports existed: the report then names the wallet and leaves it out (see hasMemberData).
   */
  members?: ReportMember[]
  /**
   * The wallet's split expenses and incomes (spec 9.6) for *Whose share*, allowlisted: transaction id, its type, method and each share's participant, amount and
   * percentage. Absent in a snapshot saved before Whose share existed, and a split without a type means one saved before incomes could be split: that view then
   * names the wallet and leaves it out (projectReportSplits), never counting its split transactions as unsplit.
   */
  splits?: ReportSplit[]
  /**
   * The wallet's settlements (spec 13.1 report 14), allowlisted: payer, receiver, amount and date only (no note, no recorder), for the split balance of *My share* of
   * Net Worth. Absent in a snapshot saved before that report: *My share* of Net Worth then names the wallet and leaves it out. Settlements are never queued.
   */
  settlements?: ReportSettlement[]
  /** Unsynced outbox ids the server already has (counted once). */
  confirmed: string[]
}

/**
 * True when a saved snapshot's budgets predate the rollover setting (a budget without the field): their carry-over can't
 * be known until the wallet is read from the server again, so Reports says so instead of showing amounts as limits.
 */
export const lacksRollover = (budgets: readonly Budget[]): boolean => budgets.some((b) => typeof (b as { rollover?: unknown }).rollover !== 'boolean')

/** A split expense as Reports keeps it: no payer (the row has it), no creator. */
export type ReportSplit = Omit<SplitExpense, 'payer' | 'date'>

/** A settlement as Reports keeps it: who paid whom, how much and when. No note, no recorder, no id. */
export type ReportSettlement = SettlementAmounts & { date: string }

/** Adapts saved report splits to the split module's projection (the payer is not needed for shares). */
export const asSplitExpenses = (splits: readonly ReportSplit[]): SplitExpense[] => splits.map((s) => ({ ...s, payer: null }))

/** What the Net Worth report needs from an account. No holder, notes or creators. */
export interface ReportAccount {
  id: string
  name: string
  type: string
  openingBalanceMinor: Minor
}

/**
 * A current member of a wallet as the member reports need it: what memberLabels needs to name them like the rest of the app
 * (display name, else Owner / Member N by join order). `displayName` null = the profile has no name. No email, no avatar.
 */
export interface ReportMember {
  userId: string
  displayName: string | null
  role: WalletRole
  joinedAt: string
}

/**
 * What the domain functions read from a row (the Dashboard's rows after the pending projection). The account fields are
 * only for Net Worth and the account analysis; a snapshot saved before it lacks them (see hasNetWorthData). `paid_by_user_id`
 * is only for the member reports (Who Paid / Received by; null = anonymized payer, or a transfer); a snapshot saved before
 * them lacks the field entirely (see hasMemberData).
 */
export type ReportRow = Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'category_id' | 'date'> & Partial<Pick<Transaction, 'account_id' | 'destination_account_id' | 'wallet_transfer_leg'>> & {
  paid_by_user_id?: string | null
  /**
   * The transaction's note, only for the transactions CSV (spec 13.1 item 10). `undefined` = a snapshot saved before notes were kept
   * (see hasNoteData); pending outbox rows always carry theirs from the payload.
   */
  note?: string | null
  /**
   * The links the Forecast (report 18) uses to leave scheduled transactions out of the usual average: the recurring rule a transaction was
   * recorded from, and the payment an interest expense belongs to. `null` = none (also a rule deleted later); `undefined` = a snapshot saved
   * before the links were kept (see hasScheduleLinks). Pending outbox rows carry theirs from the payload.
   */
  recurring_rule_id?: string | null
  interest_for_transaction_id?: string | null
  /** Set by the pending projection while the row is an unsynced outbox item (PENDING, SYNCING, FAILED); absent on server rows. */
  sync?: string
}

/**
 * True when the saved data carries what the member reports need: the wallet's members and the payer field on every row.
 * `null` is a real value (a former member); `undefined` is a snapshot from before the field existed. Never counted as Former member.
 */
export const hasMemberData = (members: readonly ReportMember[] | undefined, rows: readonly ReportRow[]): members is readonly ReportMember[] =>
  Array.isArray(members) && members.every((m) => typeof m.joinedAt === 'string') && rows.every((r) => r.paid_by_user_id !== undefined)

/**
 * True when every server row of the saved data carries its note (`null` = no note; `undefined` = a snapshot from before notes were
 * kept). Pending rows come from the outbox payload and always have one. The transactions CSV never writes a wallet's rows without notes.
 */
export const hasNoteData = (rows: readonly ReportRow[]): boolean => rows.every((r) => r.sync !== undefined || r.note !== undefined)

/**
 * True when every server row of the saved data carries both schedule links (`null` = none; `undefined` = a snapshot from before they were
 * kept). Pending rows come from the outbox payload, where a missing link means none. Without them the Forecast can't tell scheduled
 * transactions from the rest, so it uses the whole history.
 */
export const hasScheduleLinks = (rows: readonly ReportRow[]): boolean => rows.every((r) => r.sync !== undefined || (r.recurring_rule_id !== undefined && r.interest_for_transaction_id !== undefined))

/** A transaction the Forecast adds from a schedule instead: recorded from a recurring rule, or a loan interest expense. */
export const isScheduledRow = (r: ReportRow): boolean => !!r.recurring_rule_id || !!r.interest_for_transaction_id

/** True when the saved data carries what Net Worth needs: the accounts, and the account of every transaction. Never counted as zero otherwise. */
export const hasNetWorthData = (accounts: readonly ReportAccount[] | undefined, rows: readonly ReportRow[]): accounts is readonly ReportAccount[] =>
  Array.isArray(accounts) && rows.every((r) => typeof r.account_id === 'string')

export const WINDOW_SIZE = 6
export const UNCATEGORIZED_INCOME = 'Uncategorized income'
export const OTHER_CATEGORIES = 'All other categories'
export const CHART_TOP = 5

// ---- period -------------------------------------------------------------------------------------------------

/** Six (by default) YYYY-MM-01 months, oldest first, ending with `endMonth`. */
export const reportWindow = (endMonth: string, size = WINDOW_SIZE): string[] =>
  Array.from({ length: size }, (_, i) => shiftMonth(endMonth, i - (size - 1)))

/** The window never reaches past the current month. YYYY-MM-01 strings compare in calendar order. */
export const clampEndMonth = (endMonth: string, now = new Date()): string => {
  const cur = currentMonth(now)
  return endMonth > cur ? cur : endMonth
}

export const canStepForward = (endMonth: string, now = new Date()): boolean => shiftMonth(endMonth, 1) <= currentMonth(now)

// ---- period selector (spec 13.1) ----

export type ReportPeriod = '6m' | '12m' | 'year' | 'custom'
export const DEFAULT_PERIOD: ReportPeriod = '6m'
export const PERIOD_OPTIONS = [['6m', '6 months'], ['12m', '12 months'], ['year', 'Year'], ['custom', 'Custom']] as const satisfies readonly (readonly [ReportPeriod, string])[]
const PERIOD_SIZE = { '6m': 6, '12m': 12 } as const

/** A custom range: From and To months (YYYY-MM-01), both included. */
export interface CustomRange { from: string; to: string }
export const MAX_CUSTOM_MONTHS = 24
export const CUSTOM_TOO_LONG = `Choose ${MAX_CUSTOM_MONTHS} months or fewer.`

const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1
const isMonthString = (m: unknown): m is string => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])-01$/.test(m)

/** Number of months in the range, both ends included. */
export const rangeMonths = (r: CustomRange): number => monthIndex(r.to) - monthIndex(r.from) + 1

/** Why a custom range is refused (a message safe to show), or null when it is valid at `now`. */
export function customRangeError(r: CustomRange, now = new Date()): string | null {
  if (!isMonthString(r.from) || !isMonthString(r.to)) return 'Choose a start and an end month.'
  if (r.to < r.from) return 'Choose an end month on or after the start month.'
  if (r.to > currentMonth(now)) return 'Choose an end month up to the current month.'
  if (rangeMonths(r) > MAX_CUSTOM_MONTHS) return CUSTOM_TOO_LONG
  return null
}

/** What is remembered on this device for this user: the period, the last custom range, the Net Worth share toggle, the Spending by member *Whose share* toggle (false = Who paid), and the Forecast's horizon and *Use my budgets* choice. */
export interface ReportView { period: ReportPeriod; range: CustomRange | null; share: boolean; whoseShare: boolean; forecastHorizon: ForecastHorizon; forecastBudgets: boolean; affordBuffer: AffordBuffer }
/** The Can I afford this? safety buffer (report 20): none, or one month of spending (default). */
export type AffordBuffer = 'none' | 'month'
export const DEFAULT_VIEW: ReportView = { period: DEFAULT_PERIOD, range: null, share: false, whoseShare: false, forecastHorizon: DEFAULT_HORIZON, forecastBudgets: false, affordBuffer: 'month' }

export const periodKey = (userId: string) => `moneywhere.reportPeriod:${userId}`

/** Stored value -> a plain period, or null when absent or anything else (then the default applies). 'custom' needs a range: see parseReportView. */
export const parsePeriod = (raw: string | null): ReportPeriod | null => (raw === '6m' || raw === '12m' || raw === 'year' ? raw : null)

/**
 * Stored value -> view. A bare '6m' / '12m' / 'year' (written before custom ranges existed) is still read. A custom range that
 * is no longer valid at `now`, or a 'custom' period without one, falls back to the default period (the share toggle is kept).
 * Anything unreadable gives the default view.
 */
export function parseReportView(raw: string | null, now = new Date()): ReportView {
  const plain = parsePeriod(raw)
  if (plain) return { ...DEFAULT_VIEW, period: plain }
  if (raw === null) return DEFAULT_VIEW
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return DEFAULT_VIEW
  }
  if (typeof v !== 'object' || v === null) return DEFAULT_VIEW
  const o = v as { period?: unknown; from?: unknown; to?: unknown; share?: unknown; whoseShare?: unknown; forecastHorizon?: unknown; forecastBudgets?: unknown; affordBuffer?: unknown }
  const range = isMonthString(o.from) && isMonthString(o.to) && customRangeError({ from: o.from, to: o.to }, now) === null ? { from: o.from, to: o.to } : null
  const period = o.period === '6m' || o.period === '12m' || o.period === 'year' ? o.period : o.period === 'custom' && range ? 'custom' : DEFAULT_PERIOD
  const forecastHorizon = FORECAST_HORIZONS.find((h) => h === o.forecastHorizon) ?? DEFAULT_HORIZON
  return { period, range, share: o.share === true, whoseShare: o.whoseShare === true, forecastHorizon, forecastBudgets: o.forecastBudgets === true, affordBuffer: o.affordBuffer === 'none' ? 'none' : 'month' }
}

/** The stored form: a bare period when there is nothing else to keep (the format before custom ranges), else JSON. */
export const serializeReportView = (v: ReportView): string =>
  v.period !== 'custom' && !v.range && !v.share && !v.whoseShare && v.forecastHorizon === DEFAULT_HORIZON && !v.forecastBudgets && v.affordBuffer === 'month'
    ? v.period
    : JSON.stringify({
      period: v.period,
      ...(v.range ? { from: v.range.from, to: v.range.to } : {}),
      share: v.share,
      ...(v.whoseShare ? { whoseShare: true } : {}),
      ...(v.forecastHorizon !== DEFAULT_HORIZON ? { forecastHorizon: v.forecastHorizon } : {}),
      ...(v.forecastBudgets ? { forecastBudgets: true } : {}),
      ...(v.affordBuffer === 'none' ? { affordBuffer: 'none' } : {}),
    })

/**
 * The window's months, oldest first. 6 / 12 months end with `endMonth` (never past the current month). Year is January to
 * December of `endMonth`'s year; the current year ends with the current month. Custom is `length` months ending with `endMonth`.
 */
export function periodWindow(period: ReportPeriod, endMonth: string, now = new Date(), length = WINDOW_SIZE): string[] {
  const end = clampEndMonth(endMonth, now)
  if (period === 'custom') return reportWindow(end, Math.min(MAX_CUSTOM_MONTHS, Math.max(1, length)))
  if (period !== 'year') return reportWindow(end, PERIOD_SIZE[period])
  const year = end.slice(0, 4)
  const cur = currentMonth(now)
  const count = year === cur.slice(0, 4) ? Number(cur.slice(5, 7)) : 12
  return Array.from({ length: count }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}-01`)
}

/** The `endMonth` after pressing ‹ (-1) or › (+1): one month for 6 / 12 months, one year for Year, the range's own length for Custom; never into the future. */
export const stepPeriod = (period: ReportPeriod, endMonth: string, by: 1 | -1, now = new Date(), length = WINDOW_SIZE): string =>
  clampEndMonth(shiftMonth(endMonth, period === 'year' ? 12 * by : period === 'custom' ? length * by : by), now)

/** › is disabled when a step would reach past the current month (6 / 12 months), the current year (Year) or when the next Custom window would end after the current month. */
export const canStepPeriod = (period: ReportPeriod, endMonth: string, now = new Date(), length = WINDOW_SIZE): boolean =>
  period === 'year' ? Number(endMonth.slice(0, 4)) < Number(currentMonth(now).slice(0, 4)) : period === 'custom' ? shiftMonth(endMonth, length) <= currentMonth(now) : canStepForward(endMonth, now)

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const shortMonth = (month: string) => SHORT[Number(month.slice(5, 7)) - 1] ?? ''
/** "Jul – Dec 2026", or "Nov 2026 – Apr 2027" across a year change. */
export function windowLabel(months: readonly string[]): string {
  const first = months[0] ?? ''
  const last = months[months.length - 1] ?? ''
  if (first === last) return `${shortMonth(first)} ${first.slice(0, 4)}`
  return first.slice(0, 4) === last.slice(0, 4) ? `${shortMonth(first)} – ${shortMonth(last)} ${last.slice(0, 4)}` : `${shortMonth(first)} ${first.slice(0, 4)} – ${shortMonth(last)} ${last.slice(0, 4)}`
}

// ---- wallet selection (remembered per user on this device) --------------------------------------------------

export const selectionKey = (userId: string) => `moneywhere.reportWallets:${userId}`

/** Stored value -> ids, or null when absent or unreadable (then the default applies). An empty list is a real choice. */
export function parseSelection(raw: string | null): string[] | null {
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  } catch {
    return null
  }
}

/** Saved ids the user still has (others are dropped); with nothing saved, every active wallet. Archived wallets are never default. */
export function resolveSelection(saved: readonly string[] | null, wallets: readonly Wallet[]): string[] {
  if (saved === null) return wallets.filter((w) => !isArchived(w)).map((w) => w.id)
  const have = new Set(wallets.map((w) => w.id))
  return saved.filter((id) => have.has(id))
}

// ---- per wallet ---------------------------------------------------------------------------------------------

export interface MonthFigures {
  month: string
  income: Minor
  spent: Minor
  /** income - spent; negative when spending is higher. */
  net: Minor
  budgetedSpent: Minor
  totalBudgeted: Minor
  totalRemaining: Minor
  exceededCount: number
  budgetCount: number
}

export interface BudgetResult {
  walletId: string
  walletName: string
  categoryId: string
  name: string
  line: BudgetLine
  /**
   * *My part* (spec 13.1 report 17): the user's report-13 spending in this budget's category (subcategories included) that month; null when the wallet's
   * data has no payers or no usable splits (or no user was given): the wallet is then named and left out of My part.
   */
  mine: Minor | null
}

/** One category of one wallet over the window. `categoryId` is null for the Uncategorized income bucket. */
export interface RawSeries {
  walletId: string
  walletName: string
  categoryId: string | null
  name: string
  byMonth: Minor[]
  /** The category is archived (itself or its parent). Figures are unchanged; the row is only marked (spec 11.2). */
  archived: boolean
  /** The category's colour (its parent's for a subcategory); null = uncoloured. Absent for the Uncategorized income bucket, which has no swatch. */
  color?: CategoryColor | null
}

/** `mode` decides how *My share* of the Forecast is worked out (spec 13.1 report 18); absent = Shared Log. */
export interface ReportWallet { id: string; name: string; currency: Currency; mode?: WalletMode }

export interface WalletReport {
  wallet: ReportWallet
  months: MonthFigures[]
  expense: RawSeries[]
  income: RawSeries[]
  /** Per window month, every budget set that month with its result (most urgent first). */
  budgets: BudgetResult[][]
  /** Month-end balances (spec 8.1); null when the wallet's data predates the report. */
  netWorth: WalletNetWorth | null
  /** The same month one year earlier for each window month (spec 13.1 report 6), from the same rows and formulas. */
  lastYear: LastYearFigures[]
  /** First month (YYYY-MM-01) with any transaction of this wallet; null for a wallet with none. Decides *No data*. */
  firstMonth: string | null
  /** Per-payer series (report 7); null when the wallet's data predates the report (it is then named and left out). */
  members: WalletMembers | null
  /** Per-account, per-month figures (report 8); null together with netWorth. */
  accounts: AccountAnalysis[] | null
  /** Number of the wallet's CURRENT members (owner included), the N of My share; null when the snapshot has no member list (the wallet is then left out of My share). */
  memberCount: number | null
  /**
   * The signed-in user's own figures (spec 13.1 report 13) from the same functions over *my rows*; null when the wallet's data has no payers or no usable splits
   * (or no user was given): it is then named and left out of *My share* in Income vs spending and the category reports.
   */
  mine: MyFigures | null
  /**
   * The user's split balance (spec 9.6 net) at the end of each window month (report 14); null when the saved data has no settlements or no usable splits (the wallet is then
   * named and left out of *My share* of Net Worth), or no user was given.
   */
  splitNet: Minor[] | null
  /** The same split balance today (the current month's end counts everything, as the Balances view does); null under the same condition as `splitNet`. Can I afford this? adds it to My share. */
  splitToday: Minor | null
  /** Inputs of the Forecast (report 18); null together with netWorth (the wallet is then named and left out of the forecast). */
  forecast: WalletForecast | null
  /**
   * The user's own Forecast inputs (*My share*, report 18); null when `forecast` is null, or the saved data has no member list or split balance, or (Split mode) no payers
   * or usable splits: the wallet is then named and left out of *My share* of the Forecast, never counted in full.
   */
  forecastMine: MyForecastWallet | null
}

/** One wallet's *My share* of the Forecast (spec 13.1 report 18): the wallet's mode and N, today's members (for recurring split templates) and the inputs over the user's share. */
export interface MyForecastWallet {
  mode: WalletMode
  memberCount: number
  /** The wallet's current members as split participants (id = user id, name = display name, else Member). */
  people: Participant[]
  forecast: WalletForecast
}

/** The user's share of a wallet over the window: monthly figures, category series and the same months a year earlier. */
export interface MyFigures {
  months: { month: string; income: Minor; spent: Minor; net: Minor }[]
  expense: RawSeries[]
  income: RawSeries[]
  lastYear: LastYearFigures[]
  /** Per window month, the user's spending per top-level category (spendingByBudgetCategory over *my rows*): My part of each budget reads it. */
  spendByCategory: Map<string, Minor>[]
  /** Per window month, *My part* of Budget performance: the sum of My part over that month's budgets. */
  budgeted: Minor[]
}

/** Income, spending and net of one month, for the same-month-last-year comparison. `month` is that earlier month. */
export interface LastYearFigures {
  month: string
  income: Minor
  spent: Minor
  net: Minor
}

/** One payer of one wallet over the window. `payerId` null = anonymized (a former member). */
export interface RawMemberSeries {
  payerId: string | null
  byMonth: Minor[]
}
export interface WalletMembers {
  /** The wallet's current members. */
  current: ReportMember[]
  expense: RawMemberSeries[]
  income: RawMemberSeries[]
  /**
   * Spending by *Whose share* (spec 13.1 report 12): split expenses counted per participant by their stored share, unsplit ones under their payer.
   * null when the wallet's saved data has no splits (it is then named and left out of that view, never counted as unsplit).
   */
  expenseByShare: RawMemberSeries[] | null
  /** Income by *Whose share* (spec 13.1 report 12): split incomes counted per participant by stored share, unsplit ones under who received them. null like expenseByShare. */
  incomeByShare: RawMemberSeries[] | null
}

/** One account over the window (spec 13.1 report 8). */
export interface AccountMonthFigures {
  month: string
  income: Minor
  expenses: Minor
  transfersIn: Minor
  transfersOut: Minor
  /** income - expenses + transfers in - transfers out, from the domain accountBalance over that month's rows. */
  net: Minor
  /** The Net Worth report's month-end balance. */
  balance: Minor
}
export interface AccountAnalysis {
  walletId: string
  walletName: string
  id: string
  name: string
  type: string
  months: AccountMonthFigures[]
}

export interface WalletNetWorth {
  /** One entry per window month: the wallet's totals and every account's month-end balance. */
  months: { month: string; totals: WalletTotals; accounts: AccountMonthEnd<ReportAccount>[] }[]
}

/**
 * Month-end Total Balance, Owed and Net Worth of one wallet. Same walletTotals and accountBalance as the Dashboard: no
 * second formula. The current month is today's balance (spec 13.1), so it counts every transaction like the Dashboard,
 * including any dated later in the month or after it; past months stop at their last day.
 */
export function buildWalletNetWorth(accounts: readonly ReportAccount[], rows: readonly ReportRow[], months: readonly string[], now = new Date()): WalletNetWorth {
  const txs = rows as readonly (ReportRow & Pick<Transaction, 'account_id'>)[]
  const cur = currentMonth(now)
  return {
    months: months.map((month) => {
      const list: AccountMonthEnd<ReportAccount>[] = month >= cur
        ? accounts.map((a) => ({ ...a, balanceMinor: accountBalance(a.id, a.openingBalanceMinor, txs as readonly Transaction[]) }))
        : monthEndBalances(accounts, txs, month)
      return { month, totals: monthEndTotals(list), accounts: list }
    }),
  }
}

/**
 * One wallet's report. Every figure comes from the same domain functions as the Dashboard and Budgets
 * (spendingByBudgetCategory, monthlyIncome, computeRollover, summarizeBudgets); this only loops over months and adds.
 * `rows` must already be this wallet's rows with pending outbox items applied (see projectReportRows).
 */
export function buildWalletReport(wallet: ReportWallet, rows: readonly ReportRow[], categories: readonly Category[], budgets: readonly Budget[], months: readonly string[], accounts?: readonly ReportAccount[], members?: readonly ReportMember[], splits?: readonly SplitExpense[], userId?: string, settlements?: readonly ReportSettlement[], now = new Date()): WalletReport {
  const { nameOf, expense, income, bump } = categorySeriesBuilder(wallet, categories, months)
  const budgetsByMonth: BudgetResult[][] = []
  // Every budget of the wallet is here (all months) and so is its whole transaction history, so the carry chain is complete.
  const rolloverBudgets = budgets.map(toRolloverBudget)
  const spentOf = spentLookup(rows, categories)
  const memberData = hasMemberData(members, rows)
  // My share (spec 13.1 reports 13, 14 and 17): needs a user, payers and usable splits; the split balance also needs the settlements.
  const mineBase = userId && memberData && splits ? buildMyFigures(wallet, rows, categories, months, splits, userId) : null
  const myBudgeted: Minor[] = []
  const figures = months.map((month, i): MonthFigures => {
    const spend = spendingByBudgetCategory(rows, categories, month)
    // Limits include carry-over, from the same domain function the Dashboard and Budgets use (spec 12.1).
    const sum = summarizeBudgets(budgets.filter((b) => b.month === month), spend, carryInByCategory(computeRollover(rolloverBudgets, spentOf, month)))
    const inc = incomeByCategory(rows, month)
    for (const [id, amount] of spend) bump(expense, id, nameOf.get(id) ?? 'Category', i, amount)
    for (const [id, amount] of inc.byCategory) bump(income, id, nameOf.get(id) ?? 'Category', i, amount)
    if (inc.uncategorized !== 0) bump(income, null, UNCATEGORIZED_INCOME, i, inc.uncategorized)
    const mySpend = mineBase?.spendByCategory[i]
    const lines = sum.lines.map((line): BudgetResult => ({ walletId: wallet.id, walletName: wallet.name, categoryId: line.categoryId, name: nameOf.get(line.categoryId) ?? 'Category', line, mine: mySpend ? (mySpend.get(line.categoryId) ?? 0) : null }))
    budgetsByMonth.push(lines)
    myBudgeted.push(lines.reduce((t, l) => add(t, l.mine ?? 0), 0))
    const incomeTotal = monthlyIncome(rows, month)
    return {
      month,
      income: incomeTotal,
      spent: sum.totalSpent,
      net: sub(incomeTotal, sum.totalSpent),
      budgetedSpent: sum.budgetedSpent,
      totalBudgeted: sum.totalBudgeted,
      totalRemaining: sum.totalRemaining,
      exceededCount: sum.lines.filter((l) => l.over).length,
      budgetCount: sum.lines.length,
    }
  })
  const netWorth = hasNetWorthData(accounts, rows) ? buildWalletNetWorth(accounts, rows, months, now) : null
  const lastYear = lastYearFigures(rows, categories, months)
  const mine = mineBase ? { ...mineBase, budgeted: myBudgeted } : null
  const splitNet = userId && splits && settlements ? buildSplitNet(rows, splits, settlements, months, userId, now) : null
  const firstDate = rows.reduce<string | null>((min, r) => (min === null || r.date < min ? r.date : min), null)
  const forecast = netWorth && accounts ? buildForecast(rows, categories, budgets, accounts, firstDate, now) : null
  const splitToday = userId && splits && settlements ? (buildSplitNet(rows, splits, settlements, [currentMonth(now)], userId, now)[0] ?? 0) : null
  const memberCount = Array.isArray(members) && members.length > 0 ? members.length : null
  const mode = wallet.mode ?? 'shared_log'
  const forecastMine = forecast && userId && members && splits && memberCount !== null && splitToday !== null && (mode === 'shared_log' || mine !== null)
    ? buildMyForecast({ rows, categories, firstDate, now, mode, userId, splits, splitToday, whole: forecast, memberCount, people: members.map((m) => ({ id: m.userId, name: m.displayName?.trim() || 'Member' })) })
    : null
  return {
    wallet,
    months: figures,
    expense: [...expense.values()],
    income: [...income.values()],
    budgets: budgetsByMonth,
    netWorth,
    lastYear,
    firstMonth: firstDate === null ? null : `${firstDate.slice(0, 7)}-01`,
    members: memberData ? buildWalletMembers(rows, categories, months, members, splits) : null,
    accounts: netWorth ? buildAccountAnalysis(wallet, netWorth, rows, months) : null,
    memberCount,
    mine,
    splitNet,
    splitToday,
    forecast,
    forecastMine,
  }
}

/**
 * The Forecast inputs of one wallet (report 18): Monthly Income and Total Spent through the same functions as every other figure, today's Net Worth, and the
 * per-category spending (spendingByBudgetCategory, so subcategories roll up as in Budgets) of the basis months and this month, the wallet's budgets and its actual spending lookup.
 */
function buildForecast(rows: readonly ReportRow[], categories: readonly Category[], budgets: readonly Budget[], accounts: readonly ReportAccount[], firstDate: string | null, now: Date): WalletForecast {
  const current = buildWalletNetWorth(accounts, rows, [currentMonth(now)], now).months[0]
  const todayMoney: WalletToday = {
    totalBalance: current?.totals.totalBalance ?? 0,
    cards: (current?.accounts ?? []).filter((a) => a.type === 'credit_card').map((a) => ({ id: a.id, name: a.name, owed: a.balanceMinor < 0 ? sub(0, a.balanceMinor) : 0 })),
    loanAccountIds: (current?.accounts ?? []).filter((a) => a.type === 'loan').map((a) => a.id),
    assets: (current?.accounts ?? []).filter((a) => a.type !== 'credit_card' && a.type !== 'loan').map((a) => ({ id: a.id, name: a.name, balance: a.balanceMinor })),
  }
  return forecastOver({
    rows, links: hasScheduleLinks(rows), firstMonth: monthOfDate(firstDate), categories, budgets: [...budgets], spentOf: spentLookup(rows, categories), netWorth: current?.totals.netWorth ?? 0, today: todayMoney, now,
  })
}

const monthOfDate = (date: string | null): string | null => (date === null ? null : `${date.slice(0, 7)}-01`)

/**
 * The one path of the Forecast inputs, whole wallet and *My share* alike: `rows` are the rows the figures are worked out over (the wallet's, or the user's share rows) and
 * `equal` (Shared Log My share) divides each month's income equally and each category's spending by largest remainder, the month's Total Spent being the sum of the shared
 * categories so they add up exactly. No second formula.
 */
function forecastOver(o: { rows: readonly ReportRow[]; links: boolean; firstMonth: string | null; categories: readonly Category[]; budgets: Budget[]; spentOf: (month: string, categoryId: string) => Minor; netWorth: Minor; today: WalletToday; now: Date; equal?: number }): WalletForecast {
  const { rows, categories, now, equal } = o
  const usual = rows.filter((r) => !isScheduledRow(r)) // what the schedules do not already cover
  const basis = basisMonths(o.firstMonth, now)
  const cur = currentMonth(now)
  const spendMap = (rs: readonly ReportRow[], m: string): Map<string, Minor> => {
    const raw = spendingByBudgetCategory(rs, categories, m)
    return equal === undefined ? raw : shareMap(raw, equal)
  }
  const spentOfMonth = (rs: readonly ReportRow[], m: string): Minor => [...spendMap(rs, m).values()].reduce((t, v) => add(t, v), 0)
  const incomeOf = (rs: readonly ReportRow[], m: string): Minor => (equal === undefined ? monthlyIncome(rs, m) : equalShare(monthlyIncome(rs, m), equal).share)
  const byCategory = {
    categories: categories.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId })),
    usualByMonth: basis.map((m) => spendMap(usual, m)),
    allByMonth: basis.map((m) => spendMap(rows, m)),
    soFar: spendMap(rows, cur),
    usualSoFar: spendMap(usual, cur),
    budgets: o.budgets,
    spentOf: o.spentOf,
  }
  return walletForecast(
    o.firstMonth,
    (m) => ({ income: incomeOf(rows, m), spent: spentOfMonth(rows, m) }),
    o.netWorth,
    now,
    { figures: (m) => ({ income: incomeOf(usual, m), spent: spentOfMonth(usual, m) }), links: o.links },
    byCategory,
    o.today,
  )
}

/**
 * The user's own Forecast inputs (spec 13.1 report 18, *My share*) through the same forecastOver as the whole wallet. Shared Log: each month's whole figure divided equally among
 * the N current members (per-category by largest remainder). Split: the user's share rows of report 13 (`myRows`), the usual ones those not scheduled. In both: the basis months,
 * first month and schedule links are the WALLET's; budgets never apply (no budgets, nothing spent); Net Worth today is the equal share plus the user's split balance; Total Balance
 * and the card balances are the equal share (cards by largest remainder); loan accounts stay, asset accounts are not listed (One account is never My share).
 */
function buildMyForecast(o: { rows: readonly ReportRow[]; categories: readonly Category[]; firstDate: string | null; now: Date; mode: WalletMode; userId: string; splits: readonly Pick<SplitExpense, 'id' | 'shares'>[]; splitToday: Minor; whole: WalletForecast; memberCount: number; people: Participant[] }): MyForecastWallet {
  const { whole, memberCount: n } = o
  const cards = shareMap(new Map(whole.cards.map((c) => [c.id, c.owed])), n)
  const forecast = forecastOver({
    rows: o.mode === 'split' ? myRows(o.rows, o.splits, o.userId) : o.rows,
    links: whole.links,
    firstMonth: monthOfDate(o.firstDate),
    categories: o.categories,
    budgets: [],
    spentOf: () => 0,
    netWorth: add(equalShare(whole.netWorth, n).share, o.splitToday),
    today: { totalBalance: equalShare(whole.totalBalance, n).share, cards: whole.cards.map((c) => ({ ...c, owed: cards.get(c.id) ?? 0 })), loanAccountIds: whole.loanAccountIds, assets: [] },
    now: o.now,
    equal: o.mode === 'split' ? undefined : n,
  })
  return { mode: o.mode, memberCount: n, people: o.people, forecast: { ...forecast, splitToday: o.splitToday } }
}

/** Total Spent of one month: the sum of spendingByBudgetCategory, exactly what summarizeBudgets reports as totalSpent. */
const spentIn = (rows: readonly ReportRow[], categories: readonly Category[], month: string): Minor =>
  [...spendingByBudgetCategory(rows, categories, month).values()].reduce((t, v) => add(t, v), 0)

/** The same month one year earlier for each window month, from the same rows and formulas as the months themselves. */
const lastYearFigures = (rows: readonly ReportRow[], categories: readonly Category[], months: readonly string[]): LastYearFigures[] =>
  months.map((month): LastYearFigures => {
    const earlier = shiftMonth(month, -12)
    const inc = monthlyIncome(rows, earlier)
    const spent = spentIn(rows, categories, earlier) // the same function as Total Spent
    return { month: earlier, income: inc, spent, net: sub(inc, spent) }
  })

/** The per-category series of one wallet over the window, filled with `bump` (shared by the whole-wallet and the My share figures: one bump logic). */
function categorySeriesBuilder(wallet: ReportWallet, categories: readonly Category[], months: readonly string[]) {
  const nameOf = new Map(categories.map((c) => [c.id, c.name]))
  const expense = new Map<string, RawSeries>()
  const income = new Map<string, RawSeries>()
  const catById = new Map(categories.map((c) => [c.id, c]))
  const bump = (into: Map<string, RawSeries>, categoryId: string | null, name: string, i: number, amount: Minor) => {
    const key = categoryId ?? ''
    let s = into.get(key)
    if (!s) {
      const cat = categoryId ? catById.get(categoryId) : undefined
      const mark = cat ? { archived: isCategoryArchived(cat, categories), color: colorOf(cat, categories) } : { archived: false }
      into.set(key, (s = { walletId: wallet.id, walletName: wallet.name, categoryId, name, byMonth: months.map(() => 0), ...mark }))
    }
    s.byMonth[i] = add(s.byMonth[i] ?? 0, amount)
  }
  return { nameOf, expense, income, bump }
}

/**
 * The user's rows for *My share* (spec 13.1 report 13): a split expense or income becomes one row with the user's stored share (nothing when the user is not a
 * participant or the share is 0), an unsplit one stays whole when the user paid or received it, otherwise it is left out; transfers never count. These are the
 * user's "You" rows of *Whose share* (buildShareSeries), so they go through the same spendingByBudgetCategory / incomeByCategory / monthlyIncome.
 */
function myRows(rows: readonly ReportRow[], splits: readonly Pick<SplitExpense, 'id' | 'shares'>[], userId: string): ReportRow[] {
  const byId = new Map(splits.map((s) => [s.id, s]))
  const out: ReportRow[] = []
  for (const r of rows) {
    if (r.type === 'transfer') continue
    const split = byId.get(r.id)
    if (!split) {
      if (r.paid_by_user_id === userId) out.push(r)
      continue
    }
    for (const s of split.shares) if (s.user_id === userId && s.amount_minor !== 0) out.push({ ...r, amount_minor: s.amount_minor, paid_by_user_id: userId })
  }
  return out
}

/** My income, My spending, Net and the category series of one wallet for the user: the whole-wallet formulas over the user's own rows. */
function buildMyFigures(wallet: ReportWallet, rows: readonly ReportRow[], categories: readonly Category[], months: readonly string[], splits: readonly Pick<SplitExpense, 'id' | 'shares'>[], userId: string): Omit<MyFigures, 'budgeted'> {
  const mine = myRows(rows, splits, userId)
  const { nameOf, expense, income, bump } = categorySeriesBuilder(wallet, categories, months)
  const spendByCategory: Map<string, Minor>[] = []
  const figures = months.map((month, i) => {
    const spend = spendingByBudgetCategory(mine, categories, month)
    spendByCategory.push(spend)
    for (const [id, amount] of spend) bump(expense, id, nameOf.get(id) ?? 'Category', i, amount)
    const inc = incomeByCategory(mine, month)
    for (const [id, amount] of inc.byCategory) bump(income, id, nameOf.get(id) ?? 'Category', i, amount)
    if (inc.uncategorized !== 0) bump(income, null, UNCATEGORIZED_INCOME, i, inc.uncategorized)
    const incomeTotal = monthlyIncome(mine, month)
    const spent = spentIn(mine, categories, month)
    return { month, income: incomeTotal, spent, net: sub(incomeTotal, spent) }
  })
  return { months: figures, expense: [...expense.values()], income: [...income.values()], lastYear: lastYearFigures(mine, categories, months), spendByCategory }
}

/**
 * The user's net (section 9.6: positive = is owed, negative = owes) at the end of each window month, from the SAME netBalances as Balances: the split
 * expenses and incomes dated on or before the month's last day and the settlements dated on or before it. The current month (and any later one) counts
 * everything, like buildWalletNetWorth's today's balance and the Balances view. A split whose transaction is not in `rows` is ignored (it has no date).
 * The payer of a split is its transaction's payer (null = anonymized). Never rounded.
 */
function buildSplitNet(rows: readonly ReportRow[], splits: readonly Pick<SplitExpense, 'id' | 'shares' | 'type'>[], settlements: readonly ReportSettlement[], months: readonly string[], userId: string, now: Date): Minor[] {
  const cur = currentMonth(now)
  const rowById = new Map(rows.map((r) => [r.id, r]))
  const dated = splits.flatMap((s) => {
    const r = rowById.get(s.id)
    return r ? [{ date: r.date, payer: r.paid_by_user_id ?? null, shares: s.shares, type: s.type }] : []
  })
  return months.map((month) => {
    // YYYY-MM-DD strings compare in calendar order, so "<= YYYY-MM-31" is "on or before the month's last day".
    const last = `${month.slice(0, 7)}-31`
    const all = month >= cur
    const nets = netBalances(dated.filter((d) => all || d.date <= last), settlements.filter((s) => all || s.date <= last))
    return nets.get(userId) ?? 0
  })
}

/**
 * Spending (Who Paid) and income (Received by) per payer over the window. Rows are split by `paid_by_user_id` and each part goes
 * through the same spendingByBudgetCategory / monthlyIncome as the totals, so the payers always add up to Total Spent and
 * Monthly Income. Never `created_by` (not even in the data). Transfers have no payer and are skipped.
 */
function buildWalletMembers(rows: readonly ReportRow[], categories: readonly Category[], months: readonly string[], current: readonly ReportMember[], splits?: readonly Pick<SplitExpense, 'id' | 'shares'>[]): WalletMembers {
  const byPayer = new Map<string | null, ReportRow[]>()
  for (const r of rows) {
    if (r.type === 'transfer') continue
    const key = r.paid_by_user_id ?? null
    byPayer.set(key, [...(byPayer.get(key) ?? []), r])
  }
  const expense: RawMemberSeries[] = []
  const income: RawMemberSeries[] = []
  for (const [payerId, list] of byPayer) {
    const spent = months.map((m) => spentIn(list, categories, m))
    const received = months.map((m) => monthlyIncome(list, m))
    if (spent.some((v) => v !== 0)) expense.push({ payerId, byMonth: spent })
    if (received.some((v) => v !== 0)) income.push({ payerId, byMonth: received })
  }
  return { current: [...current], expense, income, expenseByShare: splits ? buildShareSeries(rows, categories, months, splits, 'expense') : null, incomeByShare: splits ? buildShareSeries(rows, categories, months, splits, 'income') : null }
}

/**
 * Spending by *Whose share* (spec 13.1 report 12). Each split expense is replaced by one synthetic row per share (same date and category, the
 * stored share amount, the participant as payer; a null participant is the Former member line); an unsplit expense stays under its payer. A
 * payer who is not a participant gets nothing. The rows go through the same spendingByBudgetCategory, so the lines add up to Total Spent every
 * month. The income equivalent does the same for incomes (who received them) through monthlyIncome, so its lines add up to Monthly Income. `splits` are already projected with the outbox (projectSplits): blocked and conflicted items never count. Settlements are not in the data.
 */
function buildShareSeries(rows: readonly ReportRow[], categories: readonly Category[], months: readonly string[], splits: readonly Pick<SplitExpense, 'id' | 'shares'>[], kind: 'expense' | 'income'): RawMemberSeries[] {
  const byId = new Map(splits.map((s) => [s.id, s]))
  const byPerson = new Map<string | null, ReportRow[]>()
  const put = (key: string | null, r: ReportRow) => byPerson.set(key, [...(byPerson.get(key) ?? []), r])
  for (const r of rows) {
    if (r.type !== kind) continue
    const split = byId.get(r.id)
    if (!split) {
      put(r.paid_by_user_id ?? null, r)
      continue
    }
    for (const s of split.shares) if (s.amount_minor !== 0) put(s.user_id, { ...r, amount_minor: s.amount_minor, paid_by_user_id: s.user_id })
  }
  const out: RawMemberSeries[] = []
  for (const [payerId, list] of byPerson) {
    const figure = months.map((m) => (kind === 'expense' ? spentIn(list, categories, m) : monthlyIncome(list, m)))
    if (figure.some((v) => v !== 0)) out.push({ payerId, byMonth: figure })
  }
  return out
}

/**
 * Per account and month: Income, Expenses, Transfers in/out, Net change (domain accountBalance from 0 over the month's rows)
 * and the month-end balance taken from the Net Worth computation (no second balance formula). A transfer, including an
 * installment payment (spec 9.5), is Transfers out of its source and Transfers in of its destination. For the current month
 * the balance is today's (spec 13.1), so it can differ from last month's balance plus Net change only by rows dated after the month.
 */
function buildAccountAnalysis(wallet: ReportWallet, nw: WalletNetWorth, rows: readonly ReportRow[], months: readonly string[]): AccountAnalysis[] {
  const txs = rows as readonly Transaction[] // hasNetWorthData guarantees account ids
  const perMonth = months.map((m) => txs.filter((t) => t.date.startsWith(m.slice(0, 7))))
  const list = nw.months[0]?.accounts ?? []
  return list.map((a, k) => ({
    walletId: wallet.id,
    walletName: wallet.name,
    id: a.id,
    name: a.name,
    type: a.type,
    months: months.map((month, i): AccountMonthFigures => {
      const monthRows = perMonth[i] ?? []
      let inc: Minor = 0, exp: Minor = 0, tin: Minor = 0, tout: Minor = 0
      for (const t of monthRows) {
        if (t.type === 'income' && t.account_id === a.id) inc = add(inc, t.amount_minor)
        else if (t.type === 'expense' && t.account_id === a.id) exp = add(exp, t.amount_minor)
        else if (t.type === 'transfer') {
          const d = transferDirection(t, a.id) // also the sides of a transfer to another wallet (spec 10.1)
          if (d === 'out') tout = add(tout, t.amount_minor)
          else if (d === 'in') tin = add(tin, t.amount_minor)
        }
      }
      return { month, income: inc, expenses: exp, transfersIn: tin, transfersOut: tout, net: accountBalance(a.id, 0, monthRows), balance: nw.months[i]?.accounts[k]?.balanceMinor ?? 0 }
    }),
  }))
}

// ---- several wallets ----------------------------------------------------------------------------------------

/** A category of one wallet, labelled for display. `key` is wallet + category: never merged across wallets. */
export interface Series {
  key: string
  label: string
  /** The plain name and, for a category, its wallet (the CSV has them as columns; `label` adds the wallet when several are selected). Member lines have no wallet. */
  name?: string
  walletName?: string
  byMonth: Minor[]
  total: Minor
  archived: boolean
  color?: CategoryColor | null
}

export interface NetWorthMonth extends WalletTotals { month: string }
export interface NetWorthWalletDetail {
  walletId: string
  walletName: string
  /** Per window month, every account's month-end balance. */
  byMonth: AccountMonthEnd<ReportAccount>[][]
  /** Per window month, the wallet's own totals (the whole-wallet figures My share divides). */
  totals: WalletTotals[]
  /** The wallet's current member count (N of My share), or null without a saved member list. */
  memberCount: number | null
  /** Per window month, the user's split balance in this wallet (report 14), or null without settlements or usable splits (then left out of My share of Net Worth). */
  splitNet: Minor[] | null
}
export interface NetWorthReport {
  /** Sums of the per-wallet figures over the wallets that could be included. */
  months: NetWorthMonth[]
  wallets: NetWorthWalletDetail[]
  /** Names of selected wallets left out because their saved data predates this report. Never counted as zero. */
  omitted: string[]
  hasAccounts: boolean
  hasCredit: boolean
}

export interface CombinedReport {
  kind: 'ok'
  currency: Currency
  months: MonthFigures[]
  expense: Series[]
  income: Series[]
  budgets: BudgetResult[][]
  netWorth: NetWorthReport
  /** Same month one year earlier, per window month (report 6). */
  lastYear: CombinedLastYear[]
  members: MemberReport
  /** The user's own figures (report 13), summed over the wallets that have them. */
  mine: MyShareReport
  /** Every account of the selected wallets that could be included, with its months (report 8). Names of wallets left out are in netWorth.omitted. */
  accounts: AccountAnalysis[]
  /** The Forecast (report 18): the current month and the following ones up to the horizon, from the included wallets' history. */
  forecast: ForecastReport
  /** *My share* of the Forecast (report 18): the user's own forecast from each wallet's `forecastMine` inputs and `mySchedules`. */
  forecastMine: MyForecast
  multiWallet: boolean
  hasTransactions: boolean
  hasBudgets: boolean
}
/** The earlier month's figures summed over the wallets. `noData`: that month is before the selected wallets' first transaction. */
export interface CombinedLastYear extends LastYearFigures {
  noData: boolean
}
/** *My share* in Income vs spending and the category reports (spec 13.1 report 13). */
export interface MyShareReport {
  /** My income, My spending and Net per window month, summed over the wallets that could be included. */
  months: { month: string; income: Minor; spent: Minor; net: Minor }[]
  expense: Series[]
  income: Series[]
  /** The same month one year earlier by the same rule. */
  lastYear: CombinedLastYear[]
  /** *My part* of Budget performance per window month (report 17), summed over the wallets that have it. */
  budgeted: Minor[]
  /** Names of selected wallets left out: their saved data has no payers or no usable splits. Never counted as unsplit or as the user's. */
  omitted: string[]
}
export interface MemberReport {
  /** One line per person (Who Paid) / (Received by). */
  expense: Series[]
  income: Series[]
  /** Spending by *Whose share*: one line per person by stored split shares (report 12). */
  expenseByShare: Series[]
  /** Income by *Whose share*: one line per person by stored split shares of incomes, unsplit ones under who received them (report 12). */
  incomeByShare: Series[]
  /** Names of selected wallets left out because their saved data predates the member reports. Never counted as Former member. */
  omitted: string[]
  /** Names of wallets that have member data but whose saved data has no splits (or splits without a type): left out of *Whose share* in BOTH member reports, never counted as unsplit. */
  shareOmitted: string[]
}
export type Combined = { kind: 'none' } | { kind: 'mixed-currency'; currencies: Currency[] } | CombinedReport

const sumMonths = (a: MonthFigures, b: MonthFigures): MonthFigures => ({
  month: a.month,
  income: add(a.income, b.income),
  spent: add(a.spent, b.spent),
  net: add(a.net, b.net),
  budgetedSpent: add(a.budgetedSpent, b.budgetedSpent),
  totalBudgeted: add(a.totalBudgeted, b.totalBudgeted),
  totalRemaining: add(a.totalRemaining, b.totalRemaining),
  exceededCount: a.exceededCount + b.exceededCount,
  budgetCount: a.budgetCount + b.budgetCount,
})

function toSeries(raw: readonly RawSeries[], multi: boolean): Series[] {
  return raw.map((s) => ({
    key: `${s.walletId}:${s.categoryId ?? 'uncategorized'}`,
    label: multi ? `${s.name} · ${s.walletName}` : s.name,
    name: s.name,
    walletName: s.walletName,
    byMonth: s.byMonth,
    total: s.byMonth.reduce((t, v) => add(t, v), 0),
    archived: s.archived,
    color: s.color,
  }))
}

function combineNetWorth(reports: readonly WalletReport[], months: readonly string[]): NetWorthReport {
  const included = reports.filter((r): r is WalletReport & { netWorth: WalletNetWorth } => r.netWorth !== null)
  const zero: WalletTotals = { totalBalance: 0, owed: 0, netWorth: 0 }
  const rows = months.map((month, i): NetWorthMonth => ({ month, ...included.reduce((t, r) => addTotals(t, r.netWorth.months[i]?.totals ?? zero), zero) }))
  const all = included.flatMap((r) => r.netWorth.months.flatMap((m) => m.accounts))
  return {
    months: rows,
    wallets: included.map((r) => ({ walletId: r.wallet.id, walletName: r.wallet.name, byMonth: r.netWorth.months.map((m) => m.accounts), totals: r.netWorth.months.map((m) => m.totals), memberCount: r.memberCount, splitNet: r.splitNet })),
    omitted: reports.filter((r) => r.netWorth === null).map((r) => r.wallet.name),
    hasAccounts: all.length > 0,
    hasCredit: hasCreditAccount(all),
  }
}

const MEMBER_KEY_FORMER = 'member:former'

/**
 * One line per person across the wallets that could be included. The current user is "You"; another payer is named by the
 * app's memberLabels (display name, else Owner / Member N by join order) in the first included wallet (selection order) where
 * they are a current member; anyone not currently in any of these wallets, and an anonymized payer (null), is one
 * "Former member" line (spec 6.5, 13.1).
 */
function combineMembers(reports: readonly WalletReport[], userId: string): MemberReport {
  const included = reports.filter((r): r is WalletReport & { members: WalletMembers } => r.members !== null)
  const names = new Map<string, string>() // current member id -> label from the first wallet they are a current member of
  for (const r of included) {
    const labels = memberLabels(r.members.current.map((m) => ({ ...m, avatarUrl: null })), userId)
    for (const [id, label] of labels) if (!names.has(id)) names.set(id, label)
  }
  const keyOf = (payer: string | null) => (payer === userId ? 'member:you' : payer !== null && names.has(payer) ? `member:${payer}` : MEMBER_KEY_FORMER)
  const labelOf = (payer: string | null) => {
    if (payer === userId) return 'You'
    return (payer !== null ? names.get(payer) : undefined) ?? FORMER_MEMBER
  }
  const merge = (pick: (m: WalletMembers) => RawMemberSeries[] | null): Series[] => {
    const out = new Map<string, Series>()
    for (const r of included) {
      for (const s of pick(r.members) ?? []) {
        const key = keyOf(s.payerId)
        const have = out.get(key)
        const byMonth = have ? have.byMonth.map((v, i) => add(v, s.byMonth[i] ?? 0)) : [...s.byMonth]
        out.set(key, { key, label: labelOf(s.payerId), byMonth, total: byMonth.reduce((t, v) => add(t, v), 0), archived: false })
      }
    }
    return [...out.values()]
  }
  return {
    expense: merge((m) => m.expense),
    income: merge((m) => m.income),
    expenseByShare: merge((m) => m.expenseByShare),
    incomeByShare: merge((m) => m.incomeByShare),
    omitted: reports.filter((r) => r.members === null).map((r) => r.wallet.name),
    shareOmitted: included.filter((r) => r.members.expenseByShare === null).map((r) => r.wallet.name),
  }
}

/** The wallets' My share figures (report 13): summed over the wallets that have them; the others are named in `omitted`. */
function combineMine(reports: readonly WalletReport[], months: readonly string[], multi: boolean): MyShareReport {
  const included = reports.filter((r): r is WalletReport & { mine: MyFigures } => r.mine !== null)
  return {
    months: months.map((month, i) => {
      const income = included.reduce((t, r) => add(t, r.mine.months[i]?.income ?? 0), 0)
      const spent = included.reduce((t, r) => add(t, r.mine.months[i]?.spent ?? 0), 0)
      return { month, income, spent, net: sub(income, spent) }
    }),
    expense: toSeries(included.flatMap((r) => r.mine.expense), multi),
    income: toSeries(included.flatMap((r) => r.mine.income), multi),
    lastYear: combineLastYear(included, months, (r) => r.mine.lastYear),
    budgeted: months.map((_, i) => included.reduce((t, r) => add(t, r.mine.budgeted[i] ?? 0), 0)),
    omitted: reports.filter((r) => r.mine === null).map((r) => r.wallet.name),
  }
}

function combineLastYear<R extends WalletReport>(reports: readonly R[], months: readonly string[], pick: (r: R) => readonly LastYearFigures[] = (r) => r.lastYear): CombinedLastYear[] {
  const firsts = reports.map((r) => r.firstMonth).filter((m): m is string => m !== null)
  const first = firsts.reduce<string | null>((min, m) => (min === null || m < min ? m : min), null)
  return months.map((month, i) => {
    const earlier = shiftMonth(month, -12)
    const income = reports.reduce((t, r) => add(t, pick(r)[i]?.income ?? 0), 0)
    const spent = reports.reduce((t, r) => add(t, pick(r)[i]?.spent ?? 0), 0)
    // YYYY-MM-01 strings compare in calendar order. No transaction anywhere = nothing to compare with.
    return { month: earlier, income, spent, net: sub(income, spent), noData: first === null || earlier < first }
  })
}

/** Difference of the detail month to the same month last year (this year minus last year), or null for *No data*. */
export function compareLastYear(m: Pick<MonthFigures, 'income' | 'spent' | 'net'>, last: CombinedLastYear | undefined): { income: Minor; spent: Minor; net: Minor } | null {
  if (!last || last.noData) return null
  return { income: sub(m.income, last.income), spent: sub(m.spent, last.spent), net: sub(m.net, last.net) }
}

/** The per-wallet inputs of combineForecast (also used by Can I afford this? to forecast a single wallet with the same schedules and status). */
export const forecastInputs = (reports: readonly WalletReport[], schedules: Readonly<Record<string, WalletScheduleResult | null>> = {}, status: Readonly<Record<string, ForecastStatus>> = {}): ForecastWalletInput[] =>
  reports.map((r) => ({ id: r.wallet.id, name: r.wallet.name, forecast: r.forecast, schedule: schedules[r.wallet.id] ?? null, ...status[r.wallet.id] }))

/** Sum of per-wallet figures (never a second formula). Different currencies are never added. `userId` is the signed-in user ("You" in the member reports); `now` sets the forecast's months; `forecast` its horizon and Use my budgets choice. */
export function combineReports(reports: readonly WalletReport[], userId = '', now = new Date(), schedules: Readonly<Record<string, WalletScheduleResult | null>> = {}, status: Readonly<Record<string, ForecastStatus>> = {}, forecast: ForecastOptions = {}, mySchedules: Readonly<Record<string, MyWalletSchedule | null>> = {}): Combined {
  const [first, ...rest] = reports
  if (!first) return { kind: 'none' }
  const currencies = [...new Set(reports.map((r) => r.wallet.currency))]
  if (currencies.length > 1) return { kind: 'mixed-currency', currencies }
  const multi = reports.length > 1
  const months = rest.reduce((acc, r) => acc.map((x, i) => { const y = r.months[i]; return y ? sumMonths(x, y) : x }), first.months)
  const budgets = first.budgets.map((_, i) => reports.flatMap((r) => r.budgets[i] ?? []))
  return {
    kind: 'ok',
    currency: first.wallet.currency,
    months: months.map((m) => ({ ...m })),
    expense: toSeries(reports.flatMap((r) => r.expense), multi),
    income: toSeries(reports.flatMap((r) => r.income), multi),
    budgets,
    netWorth: combineNetWorth(reports, months.map((m) => m.month)),
    lastYear: combineLastYear(reports, months.map((m) => m.month)),
    members: combineMembers(reports, userId),
    mine: combineMine(reports, months.map((m) => m.month), multi),
    accounts: reports.flatMap((r) => r.accounts ?? []),
    forecast: combineForecast(forecastInputs(reports, schedules, status), now, forecast),
    forecastMine: combineMyForecast(reports, mySchedules, status, now, { horizon: forecast.horizon }),
    multiWallet: multi,
    hasTransactions: months.some((m) => m.income !== 0 || m.spent !== 0),
    hasBudgets: budgets.some((b) => b.length > 0),
  }
}

// ---- category views -----------------------------------------------------------------------------------------

const byLargest = (a: { label: string; key: string }, b: { label: string; key: string }) => a.label.localeCompare(b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

export interface BreakdownRow { key: string; label: string; amount: Minor; total: Minor; archived: boolean; color?: CategoryColor | null }

/**
 * Every category (with any amount in the window): the detail month's amount and the whole-period total, largest first.
 * Archived categories are listed too, marked, after the active ones (spec 11.2). Amounts are never changed by archiving.
 */
export function breakdown(series: readonly Series[], detailIndex: number): BreakdownRow[] {
  return series
    .map((s) => ({ key: s.key, label: s.label, amount: s.byMonth[detailIndex] ?? 0, total: s.total, archived: s.archived, color: s.color }))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || b.amount - a.amount || byLargest(a, b))
}

export interface ChartColumn { dataKey: string; label: string }
export interface ChartData {
  columns: ChartColumn[]
  /** One row per month: `month` (YYYY-MM-01), `name` (short label) and one integer minor amount per column. */
  rows: Record<string, string | number>[]
}

/** Display grouping only: the CHART_TOP categories with the largest period total, the rest summed as "All other categories". */
export function chartSeries(series: readonly Series[], months: readonly string[], top = CHART_TOP): ChartData {
  const ranked = [...series].sort((a, b) => b.total - a.total || byLargest(a, b))
  const shown = ranked.slice(0, top)
  const rest = ranked.slice(top)
  const columns: ChartColumn[] = shown.map((s, i) => ({ dataKey: `c${i}`, label: s.label }))
  if (rest.length > 0) columns.push({ dataKey: 'other', label: OTHER_CATEGORIES })
  const rows = months.map((month, i) => {
    const row: Record<string, string | number> = { month, name: shortMonth(month) }
    shown.forEach((s, k) => { row[`c${k}`] = s.byMonth[i] ?? 0 })
    if (rest.length > 0) row.other = rest.reduce((t, s) => add(t, s.byMonth[i] ?? 0), 0)
    return row
  })
  return { columns, rows }
}

// ---- display ------------------------------------------------------------------------------------------------

/**
 * Compact axis label for a minor amount, DISPLAY ONLY (truncated, integer math, no floats): 1250000 -> "₱12.5k".
 * Exact amounts always come from formatPeso in the tables.
 */
export function abbreviateMinor(n: Minor): string {
  const abs = Math.abs(n)
  const pesos = Math.floor(abs / 100)
  const sign = n < 0 ? '-' : ''
  const scaled = (unit: number, suffix: string) => {
    const tenths = Math.floor(pesos / (unit / 10))
    return `${sign}₱${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ''}${suffix}`
  }
  if (pesos >= 1_000_000_000) return scaled(1_000_000_000, 'B')
  if (pesos >= 1_000_000) return scaled(1_000_000, 'M')
  if (pesos >= 1_000) return scaled(1_000, 'k')
  return `${sign}₱${pesos}`
}

/** "3 of 5 exceeded" / "No budgets". */
export const exceededLabel = (m: Pick<MonthFigures, 'exceededCount' | 'budgetCount'>) => (m.budgetCount === 0 ? 'No budgets' : `${m.exceededCount} of ${m.budgetCount} exceeded`)
