// Split mode (spec 9.6). Pure integer math: shares, member balances and suggested payments. Money is integer minor units;
// percentages are integer basis points (3333 = 33.33%). BigInt is used only where amount * basis points could pass 2^53.
import { assertMinor, formatPeso, type Minor } from './money'

export type SplitMethod = 'equal' | 'exact' | 'percentage'

/** One participant's stored share. `user_id` is null for a deleted account. `percentage_bp` is set for the Percentage method only. */
export interface SplitShare {
  user_id: string | null
  amount_minor: Minor
  percentage_bp?: number | null
}

/** A split as it is sent to and stored by the server. */
export interface SplitData {
  method: SplitMethod
  shares: SplitShare[]
}

/**
 * A split expense or income for balances: the payer (null = deleted account) and the stored shares. For an income the "payer" is who
 * received it (spec 9.6): the receiver owes the other participants their shares, the opposite direction of an expense.
 */
export interface SplitExpense extends SplitData {
  id: string
  payer: string | null
  /** The transaction's type. Absent in a snapshot saved before incomes could be split: the direction is then unknown (never guessed, spec 9.6). */
  type?: 'expense' | 'income'
  /** The expense's own date (YYYY-MM-DD): only the split notifications' open-since date reads it. Absent in a snapshot saved before it was kept. */
  date?: string
  /** The expense's note and category, kept for the pairwise detail (spec 9.6). Absent in a snapshot saved before they were kept. */
  note?: string | null
  category_id?: string | null
}

export interface SettlementAmounts {
  payer_user_id: string | null
  receiver_user_id: string | null
  amount_minor: Minor
}

/** Who takes the leftover centavos: the payer when they take part, else the first participant by display name (then id). */
export interface Participant {
  id: string
  name: string
}

const byName = (a: Participant, b: Participant) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The participant who receives the leftover of an Equal or Percentage split. null when there are no participants. */
export function leftoverRecipient(participants: readonly Participant[], payerId: string | null): string | null {
  if (participants.length === 0) return null
  if (payerId !== null && participants.some((p) => p.id === payerId)) return payerId
  return [...participants].sort(byName)[0]!.id
}

export type SplitResult = { ok: true; split: SplitData; leftover: { userId: string; minor: Minor } | null } | { ok: false; error: string }

/** Equal: the amount divided equally, rounded down to the centavo; the leftover goes by the leftover rule. */
export function computeEqual(amount: Minor, participants: readonly Participant[], payerId: string | null): SplitResult {
  assertMinor(amount)
  if (participants.length === 0) return { ok: false, error: 'Choose at least one person to split with.' }
  if (amount <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  const each = Math.floor(amount / participants.length)
  const left = amount - each * participants.length
  const to = leftoverRecipient(participants, payerId)
  return {
    ok: true,
    split: { method: 'equal', shares: participants.map((p) => ({ user_id: p.id, amount_minor: each + (p.id === to ? left : 0) })) },
    leftover: left > 0 && to ? { userId: to, minor: left } : null,
  }
}

/** Percentage: each share is amount x percentage, rounded down; the leftover goes by the leftover rule. Percentages must be 0..100% and add up to exactly 100%. */
export function computePercentage(amount: Minor, entries: readonly (Participant & { bp: number })[], payerId: string | null): SplitResult {
  assertMinor(amount)
  if (entries.length === 0) return { ok: false, error: 'Choose at least one person to split with.' }
  if (amount <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (entries.some((e) => !Number.isInteger(e.bp) || e.bp < 0 || e.bp > 10000)) return { ok: false, error: 'Each percentage must be between 0 and 100.' }
  const total = entries.reduce((s, e) => s + e.bp, 0)
  if (total !== 10000) return { ok: false, error: `Percentages must add up to 100% (now ${formatBp(total)}%).` }
  const floors = entries.map((e) => Number((BigInt(amount) * BigInt(e.bp)) / 10000n))
  const left = amount - floors.reduce((s, x) => s + x, 0)
  const to = leftoverRecipient(entries, payerId)
  return {
    ok: true,
    split: { method: 'percentage', shares: entries.map((e, i) => ({ user_id: e.id, amount_minor: floors[i]! + (e.id === to ? left : 0), percentage_bp: e.bp })) },
    leftover: left > 0 && to ? { userId: to, minor: left } : null,
  }
}

/** Exact: an amount per participant; they must add up to the expense amount exactly and none is negative. */
export function computeExact(amount: Minor, entries: readonly { id: string; amount: Minor }[]): SplitResult {
  assertMinor(amount)
  if (entries.length === 0) return { ok: false, error: 'Choose at least one person to split with.' }
  if (amount <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (entries.some((e) => !Number.isSafeInteger(e.amount) || e.amount < 0)) return { ok: false, error: 'Each share must be zero or more.' }
  const total = entries.reduce((s, e) => s + e.amount, 0)
  if (!Number.isSafeInteger(total) || total !== amount) return { ok: false, error: `The shares add up to ${formatPeso(Number.isSafeInteger(total) ? total : 0)}, but the amount is ${formatPeso(amount)}.` }
  return { ok: true, split: { method: 'exact', shares: entries.map((e) => ({ user_id: e.id, amount_minor: e.amount })) }, leftover: null }
}

/** Shares add up to the amount, none is negative, no participant twice (a null participant may repeat: several deleted accounts). */
export function splitIsConsistent(amount: Minor, split: SplitData): boolean {
  const ids = split.shares.map((s) => s.user_id).filter((x): x is string => x !== null)
  return split.shares.length > 0 && new Set(ids).size === ids.length && split.shares.every((s) => Number.isSafeInteger(s.amount_minor) && s.amount_minor >= 0) && split.shares.reduce((t, s) => t + s.amount_minor, 0) === amount
}

/** "33.33" -> 3333. Up to two decimals, 0..100. null when it is not a valid percentage. */
export function parsePercentBp(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!m) return null
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  return bp <= 10000 ? bp : null
}

/** 3333 -> "33.33", 5000 -> "50", 5050 -> "50.5" (no trailing zeros; the round-trip format for parsePercentBp). */
export function formatBp(bp: number): string {
  const whole = Math.floor(bp / 100)
  const frac = String(bp % 100).padStart(2, '0').replace(/0$/, '')
  return frac === '' || frac === '0' ? String(whole) : `${whole}.${frac}`
}

/** Two splits mean the same thing (order of the shares does not matter). */
export function sameSplit(a: SplitData | null | undefined, b: SplitData | null | undefined): boolean {
  if (!a || !b) return !a && !b
  const key = (s: SplitShare) => `${s.user_id ?? ''}|${s.amount_minor}|${s.percentage_bp ?? ''}`
  const ka = a.shares.map(key).sort()
  const kb = b.shares.map(key).sort()
  return a.method === b.method && ka.length === kb.length && ka.every((k, i) => k === kb[i])
}

// ---------------------------------------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------------------------------------

/** Net balance per person: positive = is owed, negative = owes. The key null is the deleted accounts, together. The values add up to zero. */
export type Nets = Map<string | null, Minor>

/**
 * net = shares of split expenses they paid that belong to others - their shares of split expenses others paid
 *       - shares of split incomes they received that belong to others + their shares of split incomes others received
 *       + settlements they paid - settlements they received.
 * A payer's (or receiver's) own share is their own spending or income and moves nothing. Unsplit transactions never appear here.
 * An item without a type counts as an expense; callers never pass an untyped split they cannot trust (spec 9.6, old snapshots).
 */
export function netBalances(expenses: readonly Pick<SplitExpense, 'payer' | 'shares' | 'type'>[], settlements: readonly SettlementAmounts[]): Nets {
  const nets: Nets = new Map()
  const bump = (id: string | null, by: Minor) => nets.set(id, assertMinor((nets.get(id) ?? 0) + by))
  for (const e of expenses) {
    for (const s of e.shares) {
      if (s.user_id === e.payer || s.amount_minor === 0) continue
      const sign = e.type === 'income' ? -1 : 1 // an income reverses the direction: the receiver owes the participant
      bump(e.payer, sign * s.amount_minor)
      bump(s.user_id, -sign * s.amount_minor)
    }
  }
  for (const s of settlements) {
    bump(s.payer_user_id, s.amount_minor)
    bump(s.receiver_user_id, -s.amount_minor)
  }
  return nets
}

export interface Payment {
  from: string
  to: string
  amount: Minor
}

/**
 * The payments that bring every net to zero, found by repeatedly matching the largest debtor with the largest creditor
 * (ties by display name, then user id). A deleted account (null) is left out: nobody can settle with it.
 */
export function suggestPayments(nets: Nets, nameOf: (id: string) => string): Payment[] {
  const debtors: { id: string; left: Minor }[] = []
  const creditors: { id: string; left: Minor }[] = []
  for (const [id, n] of nets) {
    if (id === null || n === 0) continue
    ;(n < 0 ? debtors : creditors).push({ id, left: Math.abs(n) })
  }
  const largest = (xs: { id: string; left: Minor }[]) =>
    xs.reduce((best, x) => (x.left > best.left || (x.left === best.left && (nameOf(x.id).localeCompare(nameOf(best.id)) || (x.id < best.id ? -1 : 1)) < 0) ? x : best))
  const out: Payment[] = []
  while (debtors.length > 0 && creditors.length > 0) {
    const d = largest(debtors)
    const c = largest(creditors)
    const amount = Math.min(d.left, c.left)
    out.push({ from: d.id, to: c.id, amount })
    d.left -= amount
    c.left -= amount
    if (d.left === 0) debtors.splice(debtors.indexOf(d), 1)
    if (c.left === 0) creditors.splice(creditors.indexOf(c), 1)
  }
  return out
}

export type Position = { state: 'settled' } | { state: 'owes'; amount: Minor } | { state: 'owed'; amount: Minor }

/** One person's position: what they owe, are owed, or all settled up. */
export function positionOf(nets: Nets, userId: string): Position {
  const n = nets.get(userId) ?? 0
  return n < 0 ? { state: 'owes', amount: -n } : n > 0 ? { state: 'owed', amount: n } : { state: 'settled' }
}

/** True when every net is zero: "All settled up". */
export const allSettled = (nets: Nets): boolean => [...nets.values()].every((n) => n === 0)

// ---------------------------------------------------------------------------------------------------------
// Pairwise debts (spec 9.6): what is open between each two people, before netting across the wallet
// ---------------------------------------------------------------------------------------------------------

/**
 * One pair, in a deterministic order (`a` sorts before `b`; a null party, the deleted accounts, sorts first).
 * `amount` > 0: b owes a. < 0: a owes b. pairBalances never returns a zero pair.
 */
export interface PairBalance {
  a: string | null
  b: string | null
  amount: Minor
}

const partyCmp = (x: string | null, y: string | null) => (x === y ? 0 : x === null ? -1 : y === null ? 1 : x < y ? -1 : 1)
const pairKey = (a: string | null, b: string | null) => `${a ?? ''}|${b ?? ''}`

/**
 * pair(X, Y) = Y's shares of split expenses X paid - X's shares of split expenses Y paid
 *            + X's shares of split incomes Y received - Y's shares of split incomes X received
 *            + settlements X paid Y - settlements Y paid X.
 * Same inputs and same skips as netBalances (a payer's own share and zero shares count nowhere), so each person's pairs add up to their net.
 */
export function pairBalances(expenses: readonly Pick<SplitExpense, 'payer' | 'shares' | 'type'>[], settlements: readonly SettlementAmounts[]): PairBalance[] {
  const pairs = new Map<string, PairBalance>()
  /** y owes x `by` more. */
  const owe = (x: string | null, y: string | null, by: Minor) => {
    const flip = partyCmp(x, y) > 0
    const a = flip ? y : x
    const b = flip ? x : y
    const p = pairs.get(pairKey(a, b)) ?? { a, b, amount: 0 }
    p.amount = assertMinor(p.amount + (flip ? -by : by))
    pairs.set(pairKey(a, b), p)
  }
  for (const e of expenses) {
    for (const s of e.shares) {
      if (s.user_id === e.payer || s.amount_minor === 0) continue
      if (e.type === 'income') owe(s.user_id, e.payer, s.amount_minor) // the receiver owes the participant
      else owe(e.payer, s.user_id, s.amount_minor)
    }
  }
  for (const s of settlements) {
    if (s.payer_user_id === s.receiver_user_id) continue
    owe(s.payer_user_id, s.receiver_user_id, s.amount_minor)
  }
  return [...pairs.values()].filter((p) => p.amount !== 0).sort((p, q) => partyCmp(p.a, q.a) || partyCmp(p.b, q.b))
}

/** One line of a pair's detail. `creditor` is owed `amount`, `debtor` owes it. */
export type PairDetailItem =
  | { kind: 'expense'; type: 'expense' | 'income'; id: string; date: string | null; note: string | null; category_id: string | null; creditor: string | null; debtor: string | null; amount: Minor }
  | { kind: 'settlement'; id: string; date: string | null; payer: string | null; receiver: string | null; amount: Minor }

/**
 * What makes up the pair (a, b), newest first (by date; no date last; ties by id): each split expense between the two with the share that
 * counts (several shares of the same person in one expense add up), and each settlement between them. Anything involving other people is left out.
 */
export function pairDetail(expenses: readonly SplitExpense[], settlements: readonly (SettlementAmounts & { id: string; date?: string | null })[], a: string | null, b: string | null): PairDetailItem[] {
  const out: PairDetailItem[] = []
  for (const e of expenses) {
    const other = e.payer === a ? b : e.payer === b ? a : undefined
    if (other === undefined || e.payer === other) continue
    const amount = e.shares.reduce((t, s) => (s.user_id === other && s.user_id !== e.payer ? t + s.amount_minor : t), 0)
    if (amount === 0) continue
    out.push({ kind: 'expense', type: e.type === 'income' ? 'income' : 'expense', id: e.id, date: e.date ?? null, note: e.note ?? null, category_id: e.category_id ?? null, ...(e.type === 'income' ? { creditor: other, debtor: e.payer } : { creditor: e.payer, debtor: other }), amount: assertMinor(amount) })
  }
  for (const s of settlements) {
    const between = (s.payer_user_id === a && s.receiver_user_id === b) || (s.payer_user_id === b && s.receiver_user_id === a)
    if (!between || s.payer_user_id === s.receiver_user_id) continue
    out.push({ kind: 'settlement', id: s.id, date: s.date ?? null, payer: s.payer_user_id, receiver: s.receiver_user_id, amount: s.amount_minor })
  }
  return out.sort((x, y) => (x.date === y.date ? 0 : x.date === null ? 1 : y.date === null ? -1 : x.date < y.date ? 1 : -1) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
}
