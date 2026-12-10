import { netBalances, positionOf, type Minor, type PairBalance, type Nets, type Payment, type Position, type SplitData, type SplitExpense, type SplitShare } from '../../domain/finance'
import { pendingEffect } from '../offline/outbox/projection'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { TransactionRow } from '../transactions/transaction'
import type { Member } from '../wallets/membership'
import { parseMinorStrict } from './splitForm'

/** A recorded settlement (spec 9.6): `payer` paid `receiver` outside the wallet's accounts. A null party is a deleted account. */
export interface Settlement {
  id: string
  payer_user_id: string | null
  receiver_user_id: string | null
  amount_minor: Minor
  date: string
  note: string | null
  /** The recorder; null once their account was deleted (only the owner can delete such a settlement). */
  created_by: string | null
  created_at: string
  /** The transfer recorded together with it (spec 9.6); null for a plain settlement. Absent in snapshots saved before the transfer existed. */
  transfer_transaction_id?: string | null
  /** The wallet of that transfer: this wallet or another one (spec 9.6). Absent in older snapshots, where it was always this wallet. */
  transfer_wallet_id?: string | null
}

export const SETTLEMENT_COLUMNS = 'id, payer_user_id, receiver_user_id, amount_minor, date, note, created_by, created_at, transfer_transaction_id, transfer_wallet_id'

/** What the server has for one wallet: every split expense and every settlement. Saved with the dashboard snapshot. */
export interface SplitBaseline {
  expenses: SplitExpense[]
  settlements: Settlement[]
}

export const NEEDS_CONNECTION = 'Balances need a connection'
export const PENDING_NOTE = 'Includes changes not yet synced'
export const SETTLE_OFFLINE = 'Recording or deleting a settlement needs an internet connection.'
export const DELETED_ACCOUNT = 'Deleted account'
export const FORMER_MEMBER = 'Former member'

/** A split expense or income with its method, as the server stores it, or a pending one from the outbox. */
export interface ProjectedSplits {
  expenses: SplitExpense[]
  /** True when a live outbox item (PENDING, SYNCING or FAILED) adds, changes or removes a split: the note "Includes changes not yet synced". */
  pending: boolean
}

type Ref = { id: string } | TransactionRow

/**
 * Server splits + the outbox, through the SAME pendingEffect every other figure uses: a live item counts, a BLOCKED or CONFLICT one never does,
 * and a pending create the server already has (`server`) is left to the server's row.
 *   create  -> its split (if any) is added. The payer is the chosen one, else the item's owner (the database does the same).
 *   update  -> replaces the row's split: payload.split object = that split, null = none, absent = the server's split is kept.
 *              A transfer never has one, and a type change (expense <-> income) removes the stored one unless the payload carries a split.
 *   delete  -> the split goes with the expense.
 * `server`: ids the server already has (any list of rows with ids; the split expenses themselves are added to it here).
 */
export function projectSplits(expenses: readonly SplitExpense[], server: readonly Ref[], items: readonly OutboxItem[], walletId: string): ProjectedSplits {
  const e = pendingEffect([...server, ...expenses.map((x) => ({ id: x.id }))], items, walletId)
  const byId = new Map(items.map((i) => [i.id, i]))
  const baseline = new Map(expenses.map((x) => [x.id, x]))
  const original = new Map(e.superseded.map((r) => [r.id, r]))
  let pending = false
  const gone = new Set<string>()
  for (const r of e.superseded) {
    if (baseline.has(r.id)) {
      gone.add(r.id)
      pending = true
    }
  }
  const out: SplitExpense[] = expenses.filter((x) => !gone.has(x.id))
  for (const r of e.added) {
    const p = byId.get(r.id)?.payload
    if ((r.type === 'expense' || r.type === 'income') && p?.split) {
      out.push({ id: r.id, type: r.type, method: p.split.method, shares: p.split.shares, payer: r.paid_by_user_id, date: r.date, note: r.note, category_id: r.category_id })
      pending = true
    }
  }
  for (const [id, r] of e.overlaid) {
    const p = byId.get(id)?.payload
    if (!p || (r.type !== 'expense' && r.type !== 'income')) continue
    const stored = baseline.get(id)
    const typeChanged = original.get(id)?.type !== r.type
    const next: SplitData | null = p.split === undefined ? (typeChanged ? null : (stored ?? null)) : p.split
    if (next) {
      out.push({ id, type: r.type, method: next.method, shares: next.shares, payer: r.paid_by_user_id, date: r.date, note: r.note, category_id: r.category_id })
      if (!stored || p.split !== undefined) pending = true
    }
  }
  return { expenses: out, pending }
}

/** Nets of one wallet: server baseline + live pending items. `expenses` are the projected split expenses (the pairwise view reads the same ones). */
export function projectBalances(b: SplitBaseline, server: readonly Ref[], items: readonly OutboxItem[], walletId: string): { nets: Nets; pending: boolean; expenses: SplitExpense[] } {
  const p = projectSplits(b.expenses, server, items, walletId)
  return { nets: netBalances(p.expenses, b.settlements), pending: p.pending, expenses: p.expenses }
}

// ---------------------------------------------------------------------------------------------------------
// Pairwise debts (spec 9.6)
// ---------------------------------------------------------------------------------------------------------

/** An open pair read as a debt: `debtor` owes `creditor` `amount` (> 0). A null party is a deleted account. */
export interface OpenPair {
  debtor: string | null
  creditor: string | null
  amount: Minor
}

export const asDebt = (p: PairBalance): OpenPair => (p.amount > 0 ? { debtor: p.b, creditor: p.a, amount: p.amount } : { debtor: p.a, creditor: p.b, amount: -p.amount })

/**
 * The open pairs split for the Balances view: `mine` involve the user, `others` do not. Each is largest first; ties by display name (of the other
 * person, or of debtor then creditor), then id. `label`: the page's one labeler.
 */
export function openPairs(pairs: readonly PairBalance[], userId: string, label: (id: string | null) => string): { mine: OpenPair[]; others: OpenPair[] } {
  const id = (x: string | null) => x ?? ''
  const cmp = (key: (p: OpenPair) => (string | null)[]) => (p: OpenPair, q: OpenPair) => {
    if (q.amount !== p.amount) return q.amount - p.amount
    const kp = key(p)
    const kq = key(q)
    for (const [i, x] of kp.entries()) {
      const n = label(x).localeCompare(label(kq[i]!))
      if (n) return n
    }
    for (const [i, x] of kp.entries()) {
      const n = id(x).localeCompare(id(kq[i]!))
      if (n) return n
    }
    return 0
  }
  const all = pairs.map(asDebt)
  const mine = all.filter((p) => p.debtor === userId || p.creditor === userId)
  const others = all.filter((p) => p.debtor !== userId && p.creditor !== userId)
  return { mine: mine.sort(cmp((p) => [p.debtor === userId ? p.creditor : p.debtor])), others: others.sort(cmp((p) => [p.debtor, p.creditor])) }
}

/** "You owe Bella ₱X", "Bella owes you ₱X", "Carl owes Bella ₱X". */
export const pairText = (p: OpenPair, label: (id: string | null) => string, userId: string, fmt: (m: Minor) => string): string =>
  p.debtor === userId ? `You owe ${label(p.creditor)} ${fmt(p.amount)}` : `${label(p.debtor)} owes ${p.creditor === userId ? 'you' : label(p.creditor)} ${fmt(p.amount)}`

/** Settle up on a pair: the payer, the receiver or the wallet owner, and never with a deleted account (nobody can settle with it). UX only; the database decides. */
export const canSettlePair = (p: OpenPair, userId: string, isOwner: boolean): boolean => p.debtor !== null && p.creditor !== null && (isOwner || p.debtor === userId || p.creditor === userId)

/** The title of a split expense or income in a pair's detail: its note, else its category name when known, else "Split expense" / "Split income" (also for a snapshot saved before notes were kept). */
export const splitExpenseTitle = (e: { note: string | null; category_id: string | null; type?: 'expense' | 'income' }, categoryNames: ReadonlyMap<string, string> | null): string =>
  e.note?.trim() || (e.category_id ? categoryNames?.get(e.category_id) : undefined) || (e.type === 'income' ? 'Split income' : 'Split expense')

/**
 * Old snapshot rule (spec 9.6): a saved split without a transaction `type` predates split incomes, so its direction is unknown. Saved split data with
 * any untyped split is treated exactly like a snapshot without splits (undefined) until the next online load, never guessing a direction.
 * A snapshot with zero splits has no rows and is fine.
 */
export const splitsTyped = (splits: readonly Pick<SplitExpense, 'type'>[]): boolean => splits.every((s) => s.type === 'expense' || s.type === 'income')
export const typedBaseline = (b: SplitBaseline | undefined): SplitBaseline | undefined => (b && splitsTyped(b.expenses) ? b : undefined)

/** The wallet has anything to balance: a split or a settlement on the server, or live pending splits. */
export const hasSplitData = (b: SplitBaseline | undefined, pending: boolean) => !!b && (b.expenses.length > 0 || b.settlements.length > 0 || pending)

export type BalancesCard =
  | { kind: 'hidden' }
  | { kind: 'needs-connection' }
  | { kind: 'position'; position: Position; pending: boolean }

/**
 * What the Dashboard's Balances card says. A baseline saved before Split mode (undefined) never reads as settled: it needs a connection.
 * The card shows in a Split wallet, or in any wallet that has a split or settlement.
 */
export function balancesCard(mode: 'shared_log' | 'split', saved: SplitBaseline | undefined, server: readonly Ref[], items: readonly OutboxItem[], walletId: string, userId: string): BalancesCard {
  const baseline = typedBaseline(saved) // a snapshot from before split incomes has no types: it needs a connection too
  if (!baseline) return { kind: 'needs-connection' }
  const { nets, pending } = projectBalances(baseline, server, items, walletId)
  if (mode !== 'split' && !hasSplitData(baseline, pending)) return { kind: 'hidden' }
  return { kind: 'position', position: positionOf(nets, userId), pending }
}

/** Short text for a position: "You owe ₱X", "You are owed ₱X", "All settled up". `fmt` formats minor units. */
export const positionText = (p: Position, fmt: (m: Minor) => string): string => (p.state === 'settled' ? 'All settled up' : p.state === 'owes' ? `You owe ${fmt(p.amount)}` : `You are owed ${fmt(p.amount)}`)

// ---------------------------------------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------------------------------------

/** The name used for the leftover rule and ordering: the member's display name (never "You"), else Owner / Member. */
export const memberName = (m: Pick<Member, 'displayName' | 'role'>) => m.displayName?.trim() || (m.role === 'owner' ? 'Owner' : 'Member')

export interface BalanceRow {
  /** null = the deleted accounts, together. */
  id: string | null
  label: string
  net: Minor
  kind: 'member' | 'former' | 'deleted'
}

/**
 * Labels for everyone who appears in a balance. `current`: userId -> label of the wallet's CURRENT members (memberLabels: self is "You"), or null
 * when the member list is unknown (offline without a saved list): then nobody can be told from a former member, and others read "Another member".
 * Not a current member = a former member, numbered "Former member 1, 2…" when there are several (ordered by id, so the numbers are stable).
 * A null id is the deleted accounts: "Deleted account".
 */
export function partyLabeler(ids: readonly (string | null)[], current: ReadonlyMap<string, string> | null) {
  const former = [...new Set(ids.filter((x): x is string => x !== null && current !== null && !current.has(x)))].sort()
  return (id: string | null): string => {
    if (id === null) return DELETED_ACCOUNT
    if (current === null) return 'Another member'
    const label = current.get(id)
    if (label !== undefined) return label
    return former.length > 1 ? `${FORMER_MEMBER} ${former.indexOf(id) + 1}` : FORMER_MEMBER
  }
}

/**
 * Every current member (even at zero), then former members and the deleted accounts that still have a balance. Current members:
 * "You" first, then by name. Zero-net former members and a zero Deleted account are left out. `label`: pass the page's one labeler so a former member has the same number
 * here as in the settlement history.
 */
export function balanceRows(nets: Nets, members: readonly Member[], current: ReadonlyMap<string, string>, userId: string, label: (id: string | null) => string = partyLabeler([...nets].filter(([, n]) => n !== 0).map(([id]) => id), current)): BalanceRow[] {
  const memberIds = new Set(members.map((m) => m.userId))
  const rows: BalanceRow[] = members.map((m) => ({ id: m.userId, label: current.get(m.userId) ?? memberName(m), net: nets.get(m.userId) ?? 0, kind: 'member' }))
  rows.sort((a, b) => (a.id === userId ? -1 : b.id === userId ? 1 : a.label.localeCompare(b.label) || String(a.id).localeCompare(String(b.id))))
  const former = [...nets].filter(([id, n]) => id !== null && !memberIds.has(id) && n !== 0).sort(([a], [b]) => String(a).localeCompare(String(b)))
  for (const [id, n] of former) rows.push({ id, label: label(id), net: n, kind: 'former' })
  const deleted = nets.get(null) ?? 0
  if (deleted !== 0) rows.push({ id: null, label: DELETED_ACCOUNT, net: deleted, kind: 'deleted' })
  return rows
}

/** "Bella pays Alice ₱X" for a suggested payment (self is "You pay…"). */
export const paymentText = (p: Payment, label: (id: string) => string, userId: string, fmt: (m: Minor) => string): string =>
  p.from === userId ? `You pay ${label(p.to)} ${fmt(p.amount)}` : `${label(p.from)} pays ${p.to === userId ? 'you' : label(p.to)} ${fmt(p.amount)}`

/** Who the leave / remove confirmation warns about: the member's open balance, or null when zero or unknown. */
export function openBalanceNote(net: Minor | undefined, name: string, isSelf: boolean, fmt: (m: Minor) => string): string | null {
  if (!net) return null
  if (net < 0) return isSelf ? `You owe ${fmt(-net)} in this wallet. Leaving does not settle it: the balance stays with you as a former member and can be settled afterwards.` : `${name} owes ${fmt(-net)} in this wallet. Removing them does not settle it: the balance stays with them as a former member and can be settled afterwards.`
  return isSelf ? `You are owed ${fmt(net)} in this wallet. Leaving does not settle it: the balance stays with you as a former member and can be settled afterwards.` : `${name} is owed ${fmt(net)} in this wallet. Removing them does not settle it: the balance stays with them as a former member and can be settled afterwards.`
}

// ---------------------------------------------------------------------------------------------------------
// Settlement form
// ---------------------------------------------------------------------------------------------------------
export interface SettlementInput {
  payer: string
  receiver: string
  amount: string
  date: string
  note: string
}

export type ParsedSettlement = { ok: true; value: { payer: string; receiver: string; amount_minor: Minor; date: string; note: string | null } } | { ok: false; error: string }

const isRealDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/** Mirrors the server's checks (it is the real guard): two different people, amount > 0, a real date, a note of up to 200 characters. */
export function parseSettlement(i: SettlementInput): ParsedSettlement {
  if (!i.payer) return { ok: false, error: 'Choose who pays.' }
  if (!i.receiver) return { ok: false, error: 'Choose who receives the money.' }
  if (i.payer === i.receiver) return { ok: false, error: 'Choose two different people.' }
  const amount = parseMinorStrict(i.amount)
  if (amount === null) return { ok: false, error: 'Enter a valid amount, e.g. 500 or 250.50.' }
  if (amount <= 0) return { ok: false, error: 'Amount must be greater than zero.' }
  if (!isRealDate(i.date)) return { ok: false, error: 'Choose the date.' }
  const note = i.note.trim() || null
  if (note && note.length > 200) return { ok: false, error: 'Note must be 200 characters or fewer.' }
  return { ok: true, value: { payer: i.payer, receiver: i.receiver, amount_minor: amount, date: i.date, note } }
}

/** Owner or the person who recorded it (UX only; the database decides). An anonymized settlement is the owner's alone. */
export const canDeleteSettlement = (s: Pick<Settlement, 'created_by'>, isOwner: boolean, userId: string) => isOwner || (s.created_by !== null && s.created_by === userId)

/** A share row for display, labelled. */
export const shareLine = (s: SplitShare, label: (id: string | null) => string) => ({ label: label(s.user_id), amount: s.amount_minor, bp: s.percentage_bp ?? null })
