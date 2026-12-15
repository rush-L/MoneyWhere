import { add, availableToSpend, fundBalances, monthEndDate, type Minor } from '../../domain/finance'
import { currentMonth, monthLabel } from '../budgets/budget'
import { sortFunds, type FundsBaseline } from '../reserved/reserved'
import type { TransactionRow } from '../transactions/transaction'
import { moneyCell } from './csv'
import type { CsvFile } from './reportCsv'

/**
 * Reserved funds report (spec 13.1 report 16). Pure: it reads the funds, entries and linked expenses that already exist and the
 * Net Worth report's month-end Total Balance, and writes nothing. Reserved of a fund is the same `fundBalances` rule as the
 * Dashboard (never below zero per fund); only the cut-off date differs. Past months stop at their last day, the current month
 * (and later) counts everything, like today's balance in Net Worth.
 */

export interface ReservedWalletInput {
  walletId: string
  walletName: string
  /** The funds baseline (server or device snapshot); null while loading or when it could not be loaded and is not saved. */
  baseline: FundsBaseline | null
  /** The wallet's linked expenses as this device sees them (`linkedExpenses`: pending count, blocked and conflicted never). */
  linked: readonly TransactionRow[]
  /** Month-end Total Balance per window month from the Net Worth report; null when the wallet is left out of Net Worth. */
  totals: readonly Minor[] | null
  accountNames: Readonly<Record<string, string>>
  /** Still loading: left out silently (named only once it has failed). */
  loading?: boolean
}

export interface ReservedMonth {
  month: string
  reserved: Minor
  released: Minor
  spent: Minor
  reservedAtEnd: Minor
  available: Minor
}

export interface ReservedFundLine {
  walletId: string
  walletName: string
  fundId: string
  name: string
  accountName: string | null
  reserved: Minor
  released: Minor
  spent: Minor
  /** Reserved at month end, never below zero. */
  atEnd: Minor
  /** What the fund is short at month end (entries and expenses below zero); 0 otherwise. */
  overspent: Minor
}

export interface ReservedReport {
  months: ReservedMonth[]
  /** Per window month: the funds worth listing (an entry or linked expense that month, money held at its end, or overspent). */
  funds: ReservedFundLine[][]
  /** At least one included wallet has a fund. */
  hasFunds: boolean
  multiWallet: boolean
  /** Names of wallets left out: funds or balances unavailable. Never counted as zero. */
  omitted: string[]
}

export const reservedOmittedNote = (names: readonly string[]): string =>
  `Reserved funds leaves out ${names.join(', ')}: its funds or balances couldn't be loaded and aren't saved on this device, so they aren't counted as zero. Connect to the internet to refresh it.`

const sameMonth = (date: string, month: string) => date.slice(0, 7) === month.slice(0, 7)

export function buildReservedReport(input: { months: readonly string[]; now: Date; wallets: readonly ReservedWalletInput[] }): ReservedReport {
  const cur = currentMonth(input.now)
  const included: (ReservedWalletInput & { baseline: FundsBaseline; totals: readonly Minor[] })[] = []
  const omitted: string[] = []
  for (const w of input.wallets) {
    if (w.loading && !w.baseline) continue
    if (w.baseline && w.totals) included.push({ ...w, baseline: w.baseline, totals: w.totals })
    else omitted.push(w.walletName)
  }

  const months: ReservedMonth[] = []
  const funds: ReservedFundLine[][] = []
  input.months.forEach((month, i) => {
    const all = month >= cur
    const end = monthEndDate(month)
    const total = { reserved: 0, released: 0, spent: 0, reservedAtEnd: 0, available: 0 }
    const lines: ReservedFundLine[] = []
    for (const w of included) {
      const ids = new Set(w.baseline.funds.map((f) => f.id))
      const expenses = w.linked.filter((t) => t.type === 'expense' && !!t.reserved_fund_id && ids.has(t.reserved_fund_id))
      const balances = fundBalances(w.baseline.funds, w.baseline.entries.filter((e) => all || e.entry_date <= end), expenses.filter((t) => all || t.date <= end))
      let atEnd: Minor = 0
      const own: ReservedFundLine[] = []
      for (const f of sortFunds(w.baseline.funds)) {
        let reserved: Minor = 0
        let released: Minor = 0
        let spent: Minor = 0
        let active = false
        for (const e of w.baseline.entries) {
          if (e.fund_id !== f.id || !sameMonth(e.entry_date, month)) continue
          active = true
          if (e.kind === 'reserve') reserved = add(reserved, e.amount_minor)
          else released = add(released, e.amount_minor)
        }
        for (const t of expenses) {
          if (t.reserved_fund_id !== f.id || !sameMonth(t.date, month)) continue
          active = true
          spent = add(spent, t.amount_minor)
        }
        const bal = balances.get(f.id) ?? { reserved: 0, overspent: 0 }
        atEnd = add(atEnd, bal.reserved)
        total.reserved = add(total.reserved, reserved)
        total.released = add(total.released, released)
        total.spent = add(total.spent, spent)
        if (active || bal.reserved > 0 || bal.overspent > 0) {
          own.push({ walletId: w.walletId, walletName: w.walletName, fundId: f.id, name: f.name, accountName: w.accountNames[f.account_id] ?? null, reserved, released, spent, atEnd: bal.reserved, overspent: bal.overspent })
        }
      }
      total.reservedAtEnd = add(total.reservedAtEnd, atEnd)
      total.available = add(total.available, availableToSpend(w.totals[i] ?? 0, atEnd))
      lines.push(...own)
    }
    months.push({ month, ...total })
    funds.push(lines)
  })

  return {
    months,
    funds,
    hasFunds: included.some((w) => w.baseline.funds.length > 0),
    multiWallet: input.wallets.length > 1,
    omitted,
  }
}

/** The monthly table as a CSV file: the same figures as on screen, no fund names, notes or creators. */
export function reservedFundsFile(r: ReservedReport): CsvFile {
  return {
    slug: 'reserved-funds',
    header: ['Month', 'Reserved', 'Released', 'Spent from funds', 'Reserved at month end', 'Available to spend'],
    rows: r.months.map((m) => [monthLabel(m.month), moneyCell(m.reserved), moneyCell(m.released), moneyCell(m.spent), moneyCell(m.reservedAtEnd), moneyCell(m.available)]),
  }
}
