import { monthLabel } from '../budgets/budget'
import type { Category } from '../categories/category'
import { memberLabels, participantLabel } from '../wallets/membership'
import { buildCsv, moneyCell, type CsvCell } from './csv'
import { exceededLabel, hasMemberData, hasNetWorthData, hasNoteData, type CombinedReport, type ReportAccount, type ReportMember, type ReportRow, type Series } from './report'
import type { ShareReport } from './share'

/**
 * The CSV files of the Reports page (spec 13.1 item 10). Each report file holds the figures its on-screen table shows, built from
 * the same combined report, so the file and the screen can never disagree. The transactions file lists the selected wallets'
 * transactions of the period. Pure; the page only downloads the text.
 */

/** A report file: its name part (`moneywhere-<slug>-...`), header and rows. */
export interface CsvFile {
  slug: string
  header: string[]
  rows: CsvCell[][]
}

/** One row per month of the income-vs-spending table, whole wallets or My share (My income, My spending, Net). */
function incomeVsSpending(r: CombinedReport, mine: boolean): CsvFile {
  return {
    slug: mine ? 'income-vs-spending-my-share' : 'income-vs-spending',
    header: mine ? ['Month', 'My income', 'My spending', 'Net'] : ['Month', 'Income', 'Spent', 'Net'],
    rows: (mine ? r.mine.months : r.months).map((m) => [monthLabel(m.month), moneyCell(m.income), moneyCell(m.spent), moneyCell(m.net)]),
  }
}

/** One row per category (of its wallet) and month. */
function categoryFile(slug: string, series: readonly Series[], months: readonly string[]): CsvFile {
  return {
    slug,
    header: ['Wallet', 'Category', 'Month', 'Amount'],
    rows: series.flatMap((s) => months.map((m, i): CsvCell[] => [s.walletName ?? '', s.name ?? s.label, monthLabel(m), moneyCell(s.byMonth[i] ?? 0)])),
  }
}

/** One row per person and month (one line per person across the selected wallets, so no wallet column). */
function memberFile(slug: string, series: readonly Series[], months: readonly string[]): CsvFile {
  return {
    slug,
    header: ['Member', 'Month', 'Amount'],
    rows: series.flatMap((s) => months.map((m, i): CsvCell[] => [s.label, monthLabel(m), moneyCell(s.byMonth[i] ?? 0)])),
  }
}

/** The budget table: a month without budgets reads *No budgets* and has no amounts, as on screen. In My share a *My part* column follows *Budgeted spent* (report 17). */
function budgetFile(r: CombinedReport, mine: boolean): CsvFile {
  if (mine) {
    return {
      slug: 'budget-performance-my-share',
      header: ['Month', 'Budgeted', 'Budgeted spent', 'My part', 'Remaining', 'Exceeded'],
      rows: r.months.map((m, i): CsvCell[] => (m.budgetCount === 0
        ? [monthLabel(m.month), '', '', '', '', exceededLabel(m)]
        : [monthLabel(m.month), moneyCell(m.totalBudgeted), moneyCell(m.budgetedSpent), moneyCell(r.mine.budgeted[i] ?? 0), moneyCell(m.totalRemaining), exceededLabel(m)])),
    }
  }
  return {
    slug: 'budget-performance',
    header: ['Month', 'Budgeted', 'Budgeted spent', 'Remaining', 'Exceeded'],
    rows: r.months.map((m): CsvCell[] => (m.budgetCount === 0
      ? [monthLabel(m.month), '', '', '', exceededLabel(m)]
      : [monthLabel(m.month), moneyCell(m.totalBudgeted), moneyCell(m.budgetedSpent), moneyCell(m.totalRemaining), exceededLabel(m)])),
  }
}

/** The Net Worth table, whole wallets or My share (the same months the screen shows). Owed is there only when a credit account exists, as on screen. */
function netWorthFile(r: CombinedReport, share: ShareReport | null): CsvFile {
  const credit = r.netWorth.hasCredit
  const head = credit ? ['Month end', 'Total Balance', 'Owed', 'Net Worth'] : ['Month end', 'Total Balance', 'Net Worth']
  if (share) {
    // My share adds the Split balance column (the part of Net Worth that came from splits and settlements, spec 13.1 report 14).
    return {
      slug: 'net-worth-my-share',
      header: [...head, 'Split balance'],
      rows: share.months.map((m): CsvCell[] => (credit
        ? [monthLabel(m.month), moneyCell(m.totalBalance), moneyCell(m.owed), moneyCell(m.netWorth), moneyCell(m.splitBalance)]
        : [monthLabel(m.month), moneyCell(m.totalBalance), moneyCell(m.netWorth), moneyCell(m.splitBalance)])),
    }
  }
  return {
    slug: 'net-worth',
    header: head,
    rows: r.netWorth.months.map((m): CsvCell[] => (credit
      ? [monthLabel(m.month), moneyCell(m.totalBalance), moneyCell(m.owed), moneyCell(m.netWorth)]
      : [monthLabel(m.month), moneyCell(m.totalBalance), moneyCell(m.netWorth)])),
  }
}

/** One row per account (of its wallet) and month. Balance is the signed month-end balance (negative = owed on a credit account). */
function accountFile(r: CombinedReport): CsvFile {
  return {
    slug: 'account-analysis',
    header: ['Wallet', 'Account', 'Month', 'Income', 'Expenses', 'Transfers in', 'Transfers out', 'Net change', 'Balance'],
    rows: r.accounts.flatMap((a) => a.months.map((m): CsvCell[] => [a.walletName, a.name, monthLabel(m.month), moneyCell(m.income), moneyCell(m.expenses), moneyCell(m.transfersIn), moneyCell(m.transfersOut), moneyCell(m.net), moneyCell(m.balance)])),
  }
}

export interface ReportFiles {
  incomeVsSpending: CsvFile
  spendingByCategory: CsvFile
  incomeByCategory: CsvFile
  spendingByMember: CsvFile
  incomeByMember: CsvFile
  budgetPerformance: CsvFile
  netWorth: CsvFile
  accountAnalysis: CsvFile
  forecast: CsvFile
  forecastByCategory: CsvFile
}

/** The Forecast table (report 18) with its scheduled items and the reserved-funds lines: one row per forecast month of the horizon, as on screen. No rule, plan, fund or destination names. */
export function forecastFile(r: CombinedReport, share = false): CsvFile {
  const f = share ? r.forecastMine.forecast : r.forecast
  return {
    slug: share ? 'forecast-my-share' : f.useBudgets ? 'forecast-budgets' : 'forecast',
    header: ['Month', 'Expected income', 'Expected spending', 'Expected net', 'Projected Net Worth', 'Recurring income', 'Recurring spending', 'Loan interest', 'Installment and loan payments', 'Scheduled reserving', 'Planned fund spending'],
    rows: f.months.map((m, i): CsvCell[] => {
      const s = f.scheduled[i]
      const u = f.funds[i]
      return [monthLabel(m.month), moneyCell(m.income), moneyCell(m.spent), moneyCell(m.net), moneyCell(m.netWorth), moneyCell(s?.income ?? 0), moneyCell(s?.spent ?? 0), moneyCell(s?.interest ?? 0), moneyCell(s?.payments ?? 0), moneyCell(u?.reserving ?? 0), moneyCell(u?.planned ?? 0)]
    }),
  }
}

/** The Spending by category table of the Forecast: a row per category (prefixed with its wallet when several are selected), a column per forecast month and Total, and the *Total* row last. */
export function forecastCategoryFile(r: CombinedReport, share = false): CsvFile {
  const f = share ? r.forecastMine.forecast : r.forecast
  const total = f.categoryTotals.reduce((t, v) => t + v, 0)
  return {
    slug: share ? 'forecast-by-category-my-share' : f.useBudgets ? 'forecast-by-category-budgets' : 'forecast-by-category',
    header: ['Category', ...f.months.map((m) => monthLabel(m.month)), 'Total'],
    rows: [
      ...f.categories.map((c): CsvCell[] => [r.multiWallet ? `${c.walletName} · ${c.name}` : c.name, ...c.months.map((v) => moneyCell(v)), moneyCell(c.total)]),
      ['Total', ...f.categoryTotals.map((v) => moneyCell(v)), moneyCell(total)],
    ],
  }
}

/**
 * Every report's file. `share` is the My share view of Net Worth, or null for whole wallets: the one Whole wallets / My share toggle, so a non-null `share`
 * also makes Income vs spending and the two category files My share (report 13). `whoseShare`: Spending by member and Income by member follow the one Whose share toggle.
 */
export function reportFiles(r: CombinedReport, share: ShareReport | null, whoseShare = false): ReportFiles {
  const months = r.months.map((m) => m.month)
  const mine = share !== null
  return {
    incomeVsSpending: incomeVsSpending(r, mine),
    spendingByCategory: mine ? categoryFile('spending-by-category-my-share', r.mine.expense, months) : categoryFile('spending-by-category', r.expense, months),
    incomeByCategory: mine ? categoryFile('income-by-category-my-share', r.mine.income, months) : categoryFile('income-by-category', r.income, months),
    spendingByMember: whoseShare ? memberFile('spending-by-member-whose-share', r.members.expenseByShare, months) : memberFile('spending-by-member', r.members.expense, months),
    incomeByMember: whoseShare ? memberFile('income-by-member-whose-share', r.members.incomeByShare, months) : memberFile('income-by-member', r.members.income, months),
    budgetPerformance: budgetFile(r, mine),
    netWorth: netWorthFile(r, share),
    accountAnalysis: accountFile(r),
    forecast: forecastFile(r, mine),
    forecastByCategory: forecastCategoryFile(r, mine),
  }
}

export const fileText = (f: CsvFile): string => buildCsv(f.header, f.rows)

// ---- transactions ------------------------------------------------------------------------------------------

/** Exactly these columns, in this order (spec 13.1 item 10): no ids, no recorded-by, no email or avatar. */
export const TRANSACTION_COLUMNS = ['date', 'wallet', 'account', 'destination_account', 'type', 'category', 'amount', 'currency', 'paid_or_received_by', 'note', 'status'] as const

/** One selected wallet as the transactions file needs it: its projected rows (pending outbox items applied, blocked and conflicted never) and its saved lookups. */
export interface TransactionsWallet {
  name: string
  currency: string
  rows: readonly ReportRow[]
  accounts?: readonly ReportAccount[]
  categories: readonly Category[]
  members?: readonly ReportMember[]
}

export interface TransactionsFile extends CsvFile {
  /** Wallets named and left out: their saved data lacks accounts, payers, members or notes, so their rows would be incomplete. */
  omitted: string[]
}

const canList = (w: TransactionsWallet): boolean => hasNetWorthData(w.accounts, w.rows) && hasMemberData(w.members, w.rows) && hasNoteData(w.rows)

/**
 * Every transaction of the wallets dated in the window's months, oldest first (then wallet order, then id, so the order is
 * stable). *status* is pending for an unsynced outbox item, synced otherwise. Payer is You / a current member's name /
 * Former member, via the same memberLabels and participantLabel as the rest of the app; empty for a transfer. A wallet whose
 * saved data predates accounts, payers, members or notes is left out and named in `omitted`, never written without them.
 */
export function transactionsFile(wallets: readonly TransactionsWallet[], months: readonly string[], userId: string): TransactionsFile {
  const first = (months[0] ?? '').slice(0, 7)
  const last = (months[months.length - 1] ?? '').slice(0, 7)
  const entries: { row: ReportRow; order: number; cells: CsvCell[] }[] = []
  wallets.forEach((w, order) => {
    if (!canList(w)) return
    const accountName = new Map((w.accounts ?? []).map((a) => [a.id, a.name]))
    const categoryName = new Map(w.categories.map((c) => [c.id, c.name]))
    const labels = memberLabels((w.members ?? []).map((m) => ({ ...m, avatarUrl: null })), userId)
    for (const row of w.rows) {
      const month = row.date.slice(0, 7)
      if (month < first || month > last) continue
      const transfer = row.type === 'transfer'
      entries.push({
        row,
        order,
        cells: [
          row.date,
          w.name,
          accountName.get(row.account_id ?? '') ?? '',
          transfer ? (accountName.get(row.destination_account_id ?? '') ?? '') : '',
          transfer && row.wallet_transfer_leg ? `transfer_${row.wallet_transfer_leg}` : row.type, // a transfer to another wallet reads transfer_out / transfer_in (spec 10.1)
          !transfer && row.category_id ? (categoryName.get(row.category_id) ?? '') : '',
          moneyCell(row.amount_minor),
          w.currency,
          transfer ? '' : participantLabel(row.paid_by_user_id ?? null, userId, labels),
          row.note ?? '',
          row.sync !== undefined ? 'pending' : 'synced',
        ],
      })
    }
  })
  entries.sort((a, b) => (a.row.date < b.row.date ? -1 : a.row.date > b.row.date ? 1 : a.order - b.order || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0)))
  return { slug: 'transactions', header: [...TRANSACTION_COLUMNS], rows: entries.map((e) => e.cells), omitted: wallets.filter((w) => !canList(w)).map((w) => w.name) }
}
