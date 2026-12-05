import { add, assertMinor, formatPeso, type Minor, type WalletTotals } from '../../domain/finance'
import { monthLabel } from '../budgets/budget'
import type { NetWorthMonth, NetWorthReport } from './report'

/**
 * My share (spec 13.1 item 9): the Net Worth figures divided equally among a wallet's current members. Pure, integer minor
 * units, no floats; the share is a display figure and is never stored.
 */

/**
 * `amount` / `n` rounded toward zero to a whole centavo (-5 / 2 = -2, not -3), and the leftover centavos that did not divide
 * (same sign as `amount`, magnitude below n), so share * n + remainder = amount. BigInt keeps it exact up to the safe-integer bound.
 */
export function equalShare(amount: Minor, n: number): { share: Minor; remainder: Minor } {
  assertMinor(amount)
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`A share needs at least one member: ${n}`)
  const big = BigInt(amount)
  const count = BigInt(n)
  const share = big / count // BigInt division truncates toward zero
  return { share: Number(share), remainder: Number(big - share * count) }
}

export const shareOfTotals = (t: WalletTotals, n: number): { share: WalletTotals; remainder: WalletTotals } => {
  const b = equalShare(t.totalBalance, n)
  const o = equalShare(t.owed, n)
  const w = equalShare(t.netWorth, n)
  return {
    share: { totalBalance: b.share, owed: o.share, netWorth: w.share },
    remainder: { totalBalance: b.remainder, owed: o.remainder, netWorth: w.remainder },
  }
}

/** One wallet in the My share detail list, for the detail month. */
export interface ShareWallet {
  walletId: string
  walletName: string
  memberCount: number
  whole: WalletTotals
  share: WalletTotals
}

/** Centavos that did not divide evenly for one wallet in the detail month (a figure's leftover), never dropped silently. */
export interface ShareLeftover {
  walletName: string
  figure: 'Total Balance' | 'Owed' | 'Net Worth'
  amount: Minor // magnitude, always positive
}

export interface ShareReport {
  /** Per window month, the sum over the included wallets of each wallet's share. */
  months: NetWorthMonth[]
  /** Wallets included, detail month. */
  wallets: ShareWallet[]
  /** Wallets named and left out: their saved data has no member list. */
  omitted: string[]
  leftovers: ShareLeftover[]
}

const ZERO: WalletTotals = { totalBalance: 0, owed: 0, netWorth: 0 }
const addTo = (a: WalletTotals, b: WalletTotals): WalletTotals => ({ totalBalance: add(a.totalBalance, b.totalBalance), owed: add(a.owed, b.owed), netWorth: add(a.netWorth, b.netWorth) })

export function shareReport(nw: NetWorthReport, detailIndex: number): ShareReport {
  const included = nw.wallets.flatMap((w) => (w.memberCount !== null ? [{ ...w, memberCount: w.memberCount }] : []))
  const months = nw.months.map((m, i): NetWorthMonth => ({
    month: m.month,
    ...included.reduce((t, w) => addTo(t, shareOfTotals(w.totals[i] ?? ZERO, w.memberCount).share), ZERO),
  }))
  const wallets: ShareWallet[] = []
  const leftovers: ShareLeftover[] = []
  for (const w of included) {
    const whole = w.totals[detailIndex] ?? ZERO
    const { share, remainder } = shareOfTotals(whole, w.memberCount)
    wallets.push({ walletId: w.walletId, walletName: w.walletName, memberCount: w.memberCount, whole, share })
    if (remainder.totalBalance !== 0) leftovers.push({ walletName: w.walletName, figure: 'Total Balance', amount: Math.abs(remainder.totalBalance) })
    if (remainder.owed !== 0) leftovers.push({ walletName: w.walletName, figure: 'Owed', amount: Math.abs(remainder.owed) })
    if (remainder.netWorth !== 0) leftovers.push({ walletName: w.walletName, figure: 'Net Worth', amount: Math.abs(remainder.netWorth) })
  }
  return { months, wallets, omitted: nw.wallets.filter((w) => w.memberCount === null).map((w) => w.walletName), leftovers }
}

export const SHARE_TODAYS_MEMBERS = "Shares use today's members for every month."

/** "₱0.01 of Family could not be split evenly (Net Worth, December 2026)." */
export const leftoverNote = (l: ShareLeftover, month: string): string => `${formatPeso(l.amount)} of ${l.walletName} could not be split evenly (${l.figure}, ${monthLabel(month)}).`
