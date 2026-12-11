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

/**
 * The equal share of a map of amounts (a category or an account breakdown, spec 13.1 report 18 *My share*): the values are divided among `n` members by
 * **largest remainder**, so the shares add up exactly to the equal share of the total (`equalShare(sum, n).share`). Each entry gets its floor of value / n and the
 * leftover centavos go one each to the entries with the largest remainders (ties by key, ascending as text). Values must not be negative (RangeError);
 * entries with 0 are kept. BigInt, so a large sum is never rounded by floating point.
 */
export function shareMap<K>(m: ReadonlyMap<K, Minor>, n: number): Map<K, Minor> {
  let sum: Minor = 0
  for (const v of m.values()) {
    assertMinor(v)
    if (v < 0) throw new RangeError(`A share needs a non-negative amount: ${v}`)
    sum = add(sum, v)
  }
  const target = equalShare(sum, n).share
  const count = BigInt(n)
  const items = [...m].map(([key, v]) => ({ key, floor: BigInt(v) / count, rem: BigInt(v) % count }))
  let left = BigInt(target) - items.reduce((t, i) => t + i.floor, 0n)
  const order = [...items].sort((a, b) => (a.rem === b.rem ? 0 : a.rem > b.rem ? -1 : 1) || (String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0))
  const extra = new Map<K, bigint>()
  for (const i of order) {
    if (left <= 0n) break
    extra.set(i.key, 1n)
    left -= 1n
  }
  return new Map(items.map((i) => [i.key, Number(i.floor + (extra.get(i.key) ?? 0n))]))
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
  /** The user's share: Total Balance and Owed are the equal shares; Net Worth is the equal share of Net Worth plus `splitBalance` (spec 13.1 report 14). */
  share: WalletTotals
  /** The user's split balance in this wallet at the detail month's end (positive = is owed), already inside `share.netWorth`. */
  splitBalance: Minor
}

/** One window month of My share: the sums over the included wallets, with the split balance that was added to Net Worth. */
export interface ShareMonth extends NetWorthMonth {
  splitBalance: Minor
}

/** Centavos that did not divide evenly for one wallet in the detail month (a figure's leftover), never dropped silently. */
export interface ShareLeftover {
  walletName: string
  figure: 'Total Balance' | 'Owed' | 'Net Worth'
  amount: Minor // magnitude, always positive
}

export interface ShareReport {
  /** Per window month, the sum over the included wallets of each wallet's share. */
  months: ShareMonth[]
  /** Wallets included, detail month. */
  wallets: ShareWallet[]
  /** Wallets named and left out: their saved data has no member list. */
  omitted: string[]
  /** Wallets named and left out: they have a member list but their saved data has no settlements or no usable splits, so the split balance is unknown (report 14). */
  splitOmitted: string[]
  /** Leftover centavos of the EQUAL division only; the split balance is never divided. */
  leftovers: ShareLeftover[]
}

const ZERO: WalletTotals = { totalBalance: 0, owed: 0, netWorth: 0 }
const addTo = (a: WalletTotals, b: WalletTotals): WalletTotals => ({ totalBalance: add(a.totalBalance, b.totalBalance), owed: add(a.owed, b.owed), netWorth: add(a.netWorth, b.netWorth) })

/** `t` with the split balance added to Net Worth (Total Balance and Owed stay the equal shares). */
const withSplit = (t: WalletTotals, split: Minor): WalletTotals => ({ ...t, netWorth: add(t.netWorth, split) })

/**
 * My share (reports 9 and 14): per wallet the equal share of each figure, plus the user's split balance on Net Worth. A wallet is included only with a member
 * list AND a split balance (settlements and usable splits saved); the others are named, never shown as the equal share without their balance.
 */
export function shareReport(nw: NetWorthReport, detailIndex: number): ShareReport {
  const included = nw.wallets.flatMap((w) => (w.memberCount !== null && w.splitNet !== null ? [{ ...w, memberCount: w.memberCount, splitNet: w.splitNet }] : []))
  const months = nw.months.map((m, i): ShareMonth => {
    const split = included.reduce((t, w) => add(t, w.splitNet[i] ?? 0), 0)
    return { month: m.month, ...included.reduce((t, w) => addTo(t, withSplit(shareOfTotals(w.totals[i] ?? ZERO, w.memberCount).share, w.splitNet[i] ?? 0)), ZERO), splitBalance: split }
  })
  const wallets: ShareWallet[] = []
  const leftovers: ShareLeftover[] = []
  for (const w of included) {
    const whole = w.totals[detailIndex] ?? ZERO
    const { share: equal, remainder } = shareOfTotals(whole, w.memberCount)
    const splitBalance = w.splitNet[detailIndex] ?? 0
    wallets.push({ walletId: w.walletId, walletName: w.walletName, memberCount: w.memberCount, whole, share: withSplit(equal, splitBalance), splitBalance })
    if (remainder.totalBalance !== 0) leftovers.push({ walletName: w.walletName, figure: 'Total Balance', amount: Math.abs(remainder.totalBalance) })
    if (remainder.owed !== 0) leftovers.push({ walletName: w.walletName, figure: 'Owed', amount: Math.abs(remainder.owed) })
    if (remainder.netWorth !== 0) leftovers.push({ walletName: w.walletName, figure: 'Net Worth', amount: Math.abs(remainder.netWorth) })
  }
  return {
    months,
    wallets,
    omitted: nw.wallets.filter((w) => w.memberCount === null).map((w) => w.walletName),
    splitOmitted: nw.wallets.filter((w) => w.memberCount !== null && w.splitNet === null).map((w) => w.walletName),
    leftovers,
  }
}

export const SPLIT_BALANCE_NOTE = 'My share of Net Worth adds what you are owed and subtracts what you owe in split wallets.'

export const SHARE_TODAYS_MEMBERS = "Shares use today's members for every month."

/** "₱0.01 of Family could not be split evenly (Net Worth, December 2026)." */
export const leftoverNote = (l: ShareLeftover, month: string): string => `${formatPeso(l.amount)} of ${l.walletName} could not be split evenly (${l.figure}, ${monthLabel(month)}).`
