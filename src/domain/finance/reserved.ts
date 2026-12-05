import { add, assertMinor, sub, type Minor } from './money'

/**
 * Reserved funds (spec 12.3): pure money math. A fund sets money aside on one asset account without moving it; nothing here is
 * stored, every figure is computed from entries and linked expenses. Integer minor units only.
 */
export type EntryKind = 'reserve' | 'release'

export interface EntryLike {
  fund_id: string
  kind: EntryKind
  amount_minor: Minor
}

export interface FundLike {
  id: string
  account_id: string
}

/** A transaction that may be linked to a fund. Only expenses count; the link id is whatever the caller resolved. */
export interface LinkedExpenseLike {
  type: string
  amount_minor: Minor
  reserved_fund_id?: string | null
}

export interface FundBalance {
  /** Reserve - release - linked expenses, never below zero. */
  reserved: Minor
  /** What the fund is short when that sum is below zero (two devices spent from it at once); 0 otherwise. */
  overspent: Minor
}

/** Reserved of one fund from its entries and the total of its linked expenses. */
export function fundBalance(entries: readonly Pick<EntryLike, 'kind' | 'amount_minor'>[], spent: Minor): FundBalance {
  let net: Minor = 0
  for (const e of entries) net = e.kind === 'reserve' ? add(net, e.amount_minor) : sub(net, e.amount_minor)
  const raw = sub(net, assertMinor(spent))
  return raw >= 0 ? { reserved: raw, overspent: 0 } : { reserved: 0, overspent: -raw }
}

export interface FundProgress {
  /** Whole percent, rounded DOWN (99.99% shows 99), computed with integers. Can exceed 100. */
  percent: number
  /** Reserved >= target. */
  full: boolean
  /** Target - Reserved, never below zero. */
  left: Minor
}

/** null without a target (no progress is shown then). */
export function fundProgress(reserved: Minor, target: Minor | null | undefined): FundProgress | null {
  if (target === null || target === undefined || target <= 0) return null
  return { percent: Number((BigInt(Math.max(0, reserved)) * 100n) / BigInt(target)), full: reserved >= target, left: Math.max(0, target - reserved) }
}

/** Reserved and Overspent of every fund. Linked expenses are matched by `reserved_fund_id`; other rows are ignored. */
export function fundBalances(funds: readonly FundLike[], entries: readonly EntryLike[], linked: readonly LinkedExpenseLike[]): Map<string, FundBalance> {
  const spent = new Map<string, Minor>()
  for (const t of linked) if (t.type === 'expense' && t.reserved_fund_id) spent.set(t.reserved_fund_id, add(spent.get(t.reserved_fund_id) ?? 0, t.amount_minor))
  const byFund = new Map<string, EntryLike[]>()
  for (const e of entries) byFund.set(e.fund_id, [...(byFund.get(e.fund_id) ?? []), e])
  return new Map(funds.map((f) => [f.id, fundBalance(byFund.get(f.id) ?? [], spent.get(f.id) ?? 0)]))
}

/** Reserved on each account = the sum of the Reserved of its funds. Accounts without a fund are absent (read them as 0). */
export function reservedByAccount(funds: readonly FundLike[], balances: ReadonlyMap<string, FundBalance>): Map<string, Minor> {
  const out = new Map<string, Minor>()
  for (const f of funds) out.set(f.account_id, add(out.get(f.account_id) ?? 0, balances.get(f.id)?.reserved ?? 0))
  return out
}

/** Reserved of the wallet = the sum of the Reserved of every fund. */
export const walletReserved = (balances: ReadonlyMap<string, FundBalance>): Minor => {
  let n: Minor = 0
  for (const b of balances.values()) n = add(n, b.reserved)
  return n
}

/** Free money on an asset account = its balance - Reserved on it. Negative = over-reserved. */
export const accountFree = (balance: Minor, reservedOnAccount: Minor): Minor => sub(balance, reservedOnAccount)

/** Available to spend = Total Balance - Reserved. Can be negative; nothing is refused. */
export const availableToSpend = (totalBalance: Minor, reserved: Minor): Minor => sub(totalBalance, reserved)

export interface OverReserved {
  accountId: string
  name: string
  overBy: Minor
}

/** Accounts whose balance fell below what is reserved on them, in the order given. */
export function overReservedAccounts(accounts: readonly { id: string; name: string; currentBalanceMinor: Minor }[], byAccount: ReadonlyMap<string, Minor>): OverReserved[] {
  return accounts.flatMap((a) => {
    const free = accountFree(a.currentBalanceMinor, byAccount.get(a.id) ?? 0)
    return free < 0 ? [{ accountId: a.id, name: a.name, overBy: -free }] : []
  })
}
