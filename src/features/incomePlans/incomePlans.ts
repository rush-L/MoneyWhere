/**
 * Income plans (spec 12.4): types, rules and the monthly planned-vs-actual view. No React, no Supabase. Plans are advisory: nothing
 * here touches a balance, a budget or a reserve. Line amounts are computed from the income, never stored.
 */
import { assertMinor, formatMinor, formatPeso, parseMinor, type Minor } from '../../domain/finance'
import type { Budget } from '../budgets/budget'

export const PLAN_NAME_MAX = 60
export const LABEL_MAX = 40
export const MAX_LINES = 20
export const MAX_BP = 10000
export const MAX_MINOR = 9007199254740991

export const NEEDS_CONNECTION = 'Changing income plans needs an internet connection.'
export const PLANS_NEED_CONNECTION = 'Plans need a connection'
export const OVER_INCOME = 'The plan adds up to more than this income.'
export const ALREADY_PLANNED = 'This income already has a plan.'
export const DELETED_PLAN = 'From a deleted plan'
export const DELETED_CATEGORY = 'Deleted category'
export const DELETED_FUND = 'Deleted fund'
export const ZERO_BASED_HINT = 'Give every peso a job until Unallocated is ₱0'

export type DestKind = 'category' | 'fund' | 'other'

/** One line as stored (snake_case like the DB). Exactly one of pct_bp / fixed_minor is set. A NULL id is a deleted category / fund. */
export interface PlanLine {
  dest_kind: DestKind
  category_id: string | null
  fund_id: string | null
  other_label: string | null
  pct_bp: number | null
  fixed_minor: Minor | null
}

export interface IncomePlan {
  id: string
  wallet_id: string
  name: string
  created_by: string | null
  created_at: string
  lines: PlanLine[]
}

/** The income an allocation belongs to, with its CURRENT amount and date. */
export interface AllocatedIncome {
  id: string
  amount_minor: Minor
  date: string
  paid_by_user_id: string | null
}

export interface Allocation {
  id: string
  wallet_id: string
  transaction_id: string
  plan_id: string | null
  /** The plan's name when it was applied; null when started blank. A null plan_id with a name is "From a deleted plan". */
  plan_name: string | null
  created_by: string | null
  created_at: string
  /** Made by the server from a recurring income rule's plan (spec 9.3). Absent in a snapshot saved before this field: read as false. */
  auto_applied?: boolean
  lines: PlanLine[]
  income: AllocatedIncome
}

/** What the Dashboard snapshot saves for one wallet (spec 12.4). */
export interface IncomePlansBaseline {
  plans: IncomePlan[]
  allocations: Allocation[]
}

export const incomePlansKey = (userId: string, walletId: string) => `${userId}:income-plans:${walletId}`
export const incomePlansMonthKey = (userId: string, walletId: string, month: string) => `${userId}:income-plans:${walletId}:${month}`

export const PLAN_COLUMNS = 'id, wallet_id, name, created_by, created_at'
export const LINE_COLUMNS = 'position, dest_kind, category_id, fund_id, other_label, pct_bp, fixed_minor'

// ---------------------------------------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------------------------------------
const clamp = (n: bigint): Minor => (n > BigInt(MAX_MINOR) ? MAX_MINOR : n < -BigInt(MAX_MINOR) ? -MAX_MINOR : Number(n))

/** A fixed line is its amount; a percentage line is floor(income x bp / 10000), exact in BigInt (no float, no overflow at the largest amount). */
export function lineAmount(income: Minor, line: Pick<PlanLine, 'pct_bp' | 'fixed_minor'>): Minor {
  if (line.fixed_minor !== null) return assertMinor(line.fixed_minor)
  if (line.pct_bp === null) return 0
  return Number((BigInt(assertMinor(income)) * BigInt(line.pct_bp)) / 10000n) // both operands are non-negative, so division is floor
}

export interface AllocationFigures {
  /** Per line, in order. */
  amounts: Minor[]
  planned: Minor
  /** Income minus planned; negative when the lines add up to more than the income. */
  unallocated: Minor
  /** How much the lines exceed the income; 0 when they do not. */
  over: Minor
}

export function allocationFigures(income: Minor, lines: readonly Pick<PlanLine, 'pct_bp' | 'fixed_minor'>[]): AllocationFigures {
  const amounts = lines.map((l) => lineAmount(income, l))
  const total = amounts.reduce((n, a) => n + BigInt(a), 0n) // BigInt: twenty fixed lines can pass the safe-integer range
  const diff = BigInt(income) - total
  return { amounts, planned: clamp(total), unallocated: clamp(diff), over: diff < 0n ? clamp(-diff) : 0 }
}

export const pctOf = (lines: readonly Pick<PlanLine, 'pct_bp'>[]): number => lines.reduce((n, l) => n + (l.pct_bp ?? 0), 0)
export const fixedOf = (lines: readonly Pick<PlanLine, 'fixed_minor'>[]): Minor => clamp(lines.reduce((n, l) => n + BigInt(l.fixed_minor ?? 0), 0n))

/** 2500 -> "25%", 1250 -> "12.5%", 1 -> "0.01%". */
export function formatBp(bp: number): string {
  const whole = Math.floor(bp / 100)
  const frac = String(bp % 100).padStart(2, '0').replace(/0+$/, '')
  return `${whole}${frac ? `.${frac}` : ''}%`
}

/** "12.5" -> 1250. 0.01% to 100%, at most two decimals; null when it is not that. */
export function parsePercent(raw: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw.trim().replace(/%$/, '').trim())
  if (!m) return null
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  return bp >= 1 && bp <= MAX_BP ? bp : null
}

/** "25%" or "₱3,000.00". */
export const lineValueLabel = (l: Pick<PlanLine, 'pct_bp' | 'fixed_minor'>): string => (l.fixed_minor !== null ? formatPeso(l.fixed_minor) : formatBp(l.pct_bp ?? 0))

// ---------------------------------------------------------------------------------------------------------
// Form drafts and validation (mirrors the server; the server decides)
// ---------------------------------------------------------------------------------------------------------
export interface LineDraft {
  key: string
  kind: DestKind
  categoryId: string
  fundId: string
  label: string
  mode: 'percent' | 'fixed'
  value: string
  /** The destination was deleted (kept as is). Cannot be added, only kept. */
  deleted?: boolean
}

let draftSeq = 0
export const newDraft = (o: Partial<LineDraft> = {}): LineDraft => ({ key: `d${++draftSeq}`, kind: 'category', categoryId: '', fundId: '', label: '', mode: 'percent', value: '', ...o })

export const draftFromLine = (l: PlanLine): LineDraft =>
  newDraft({
    kind: l.dest_kind,
    categoryId: l.category_id ?? '',
    fundId: l.fund_id ?? '',
    label: l.other_label ?? '',
    mode: l.fixed_minor !== null ? 'fixed' : 'percent',
    value: l.fixed_minor !== null ? formatMinor(l.fixed_minor) : formatBp(l.pct_bp ?? 0).replace('%', ''),
    deleted: (l.dest_kind === 'category' && !l.category_id) || (l.dest_kind === 'fund' && !l.fund_id),
  })

export interface DraftContext {
  /** Top-level expense categories that may start a line (not archived). */
  categoryIds: ReadonlySet<string>
  /** Archived categories already in the thing being edited: they may stay. */
  keptCategoryIds?: ReadonlySet<string>
  fundIds: ReadonlySet<string>
}

export type LineResult = { ok: true; value: PlanLine[] } | { ok: false; error: string }

export function parseDrafts(drafts: readonly LineDraft[], ctx: DraftContext): LineResult {
  if (drafts.length < 1) return { ok: false, error: 'Add at least one line.' }
  if (drafts.length > MAX_LINES) return { ok: false, error: `A plan has at most ${MAX_LINES} lines.` }
  const out: PlanLine[] = []
  const cats = new Set<string>()
  const funds = new Set<string>()
  const labels = new Set<string>()
  let bpSum = 0
  for (const [i, d] of drafts.entries()) {
    const n = i + 1
    let category_id: string | null = null
    let fund_id: string | null = null
    let other_label: string | null = null
    if (d.kind === 'category') {
      if (!d.deleted) {
        if (!d.categoryId) return { ok: false, error: `Line ${n}: choose a category.` }
        if (!ctx.categoryIds.has(d.categoryId) && !ctx.keptCategoryIds?.has(d.categoryId)) return { ok: false, error: `Line ${n}: choose a category that is not archived.` }
        if (cats.has(d.categoryId)) return { ok: false, error: `Line ${n}: each category can appear once.` }
        cats.add(d.categoryId)
        category_id = d.categoryId
      }
    } else if (d.kind === 'fund') {
      if (!d.deleted) {
        if (!d.fundId || !ctx.fundIds.has(d.fundId)) return { ok: false, error: `Line ${n}: choose a fund.` }
        if (funds.has(d.fundId)) return { ok: false, error: `Line ${n}: each fund can appear once.` }
        funds.add(d.fundId)
        fund_id = d.fundId
      }
    } else {
      const label = d.label.trim()
      if (label.length < 1 || label.length > LABEL_MAX) return { ok: false, error: `Line ${n}: the label is 1 to ${LABEL_MAX} characters.` }
      if (labels.has(label.toLowerCase())) return { ok: false, error: `Line ${n}: each label can appear once.` }
      labels.add(label.toLowerCase())
      other_label = label
    }
    let pct_bp: number | null = null
    let fixed_minor: Minor | null = null
    if (d.mode === 'percent') {
      pct_bp = parsePercent(d.value)
      if (pct_bp === null) return { ok: false, error: `Line ${n}: enter a percentage from 0.01 to 100.` }
      bpSum += pct_bp
    } else {
      try {
        fixed_minor = assertMinor(parseMinor(d.value.trim()))
      } catch {
        return { ok: false, error: `Line ${n}: enter a valid amount, e.g. 3000 or 250.50.` }
      }
      if (fixed_minor <= 0) return { ok: false, error: `Line ${n}: the amount must be greater than zero.` }
    }
    out.push({ dest_kind: d.kind, category_id, fund_id, other_label, pct_bp, fixed_minor })
  }
  if (bpSum > MAX_BP) return { ok: false, error: `The percentages add up to ${formatBp(bpSum)}. They can be 100% at most.` }
  return { ok: true, value: out }
}

export function parsePlanName(raw: string): string | { error: string } {
  const name = raw.trim()
  return name.length >= 1 && name.length <= PLAN_NAME_MAX ? name : { error: `The name is 1 to ${PLAN_NAME_MAX} characters.` }
}

/** The amount a draft would be for this income, or null while the draft is not a valid amount yet. For the live preview. */
export function draftAmount(income: Minor, d: LineDraft): Minor | null {
  if (d.mode === 'percent') {
    const bp = parsePercent(d.value)
    return bp === null ? null : lineAmount(income, { pct_bp: bp, fixed_minor: null })
  }
  try {
    const m = assertMinor(parseMinor(d.value.trim()))
    return m > 0 ? m : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------
// Starters
// ---------------------------------------------------------------------------------------------------------
export interface Starter {
  id: 'rule-50-30-20' | 'pay-yourself-first' | 'zero-based' | 'blank'
  label: string
  description: string
  /** Shown above the lines of a plan started from it. */
  hint?: string
  lines: () => LineDraft[]
}

const other = (label: string, pct: string) => newDraft({ kind: 'other', label, mode: 'percent', value: pct })

export const STARTERS: readonly Starter[] = [
  { id: 'rule-50-30-20', label: '50/30/20', description: 'Needs 50%, Wants 30%, Savings 20%', lines: () => [other('Needs', '50'), other('Wants', '30'), other('Savings', '20')] },
  { id: 'pay-yourself-first', label: 'Pay yourself first', description: 'Savings 20%; the rest stays Unallocated', lines: () => [other('Savings', '20')] },
  { id: 'zero-based', label: 'Zero-based', description: 'Start empty and give every peso a job', hint: ZERO_BASED_HINT, lines: () => [] },
  { id: 'blank', label: 'Blank', description: 'Start empty', lines: () => [] },
]

// ---------------------------------------------------------------------------------------------------------
// Monthly view (planned vs actual)
// ---------------------------------------------------------------------------------------------------------
export interface MonthlyIncomeRow {
  id: string
  amount_minor: Minor
  date: string
}

export interface FundEntryRef {
  fund_id: string
  kind: 'reserve' | 'release'
  amount_minor: Minor
  entry_date: string
}

export interface MonthlyRow {
  kind: DestKind
  key: string
  label: string
  /** The destination was deleted (one row per kind; planned only). */
  deleted: boolean
  planned: Minor
  /** Category: the month's expenses in it and its subcategories. Null for Fund, Other and deleted destinations. */
  spent: Minor | null
  /** Category: planned - spent (negative = over). */
  left: Minor | null
  /** Category: the month's budget for reference, when one exists. */
  budget: Minor | null
  /** Fund: reserve - release entries dated in the month (can be negative). */
  reserved: Minor | null
  /** Fund: planned - reserved while positive, else 0 (Reserved as planned). */
  leftToReserve: Minor | null
}

export interface MonthlyView {
  income: Minor
  planned: Minor
  unallocated: Minor
  allocationCount: number
  noPlanCount: number
  noPlanTotal: Minor
  rows: MonthlyRow[]
}

export interface MonthlyInput {
  month: string
  /** Projected income rows (pending outbox items included). Rows outside the month are ignored. */
  incomes: readonly MonthlyIncomeRow[]
  allocations: readonly Allocation[]
  /** Top-level category id -> the month's expenses including its subcategories (spendingByBudgetCategory). */
  spentByCategory: ReadonlyMap<string, Minor>
  categoryNames: ReadonlyMap<string, string>
  budgets: readonly Pick<Budget, 'categoryId' | 'month' | 'amountMinor'>[]
  funds: readonly { id: string; name: string }[]
  entries: readonly FundEntryRef[]
}

export const inMonth = (date: string, month: string) => date.startsWith(month.slice(0, 7))

export function buildMonthlyView(i: MonthlyInput): MonthlyView {
  const incomes = i.incomes.filter((r) => inMonth(r.date, i.month))
  const income = clamp(incomes.reduce((n, r) => n + BigInt(r.amount_minor), 0n))
  const allocatedIds = new Set(i.allocations.map((a) => a.transaction_id))
  const mine = i.allocations.filter((a) => inMonth(a.income.date, i.month))
  const unplanned = incomes.filter((r) => !allocatedIds.has(r.id))

  let planned = 0n
  let unallocated = 0n
  const acc = new Map<string, { kind: DestKind; label: string; deleted: boolean; id: string | null; planned: bigint }>()
  for (const a of mine) {
    const f = allocationFigures(a.income.amount_minor, a.lines)
    planned += BigInt(f.planned)
    unallocated += BigInt(f.unallocated)
    a.lines.forEach((l, idx) => {
      const amount = BigInt(f.amounts[idx]!)
      let key: string
      let label: string
      let id: string | null = null
      let deleted = false
      if (l.dest_kind === 'category') {
        deleted = !l.category_id
        id = l.category_id
        key = deleted ? 'deleted-category' : `category:${l.category_id}`
        label = deleted ? DELETED_CATEGORY : i.categoryNames.get(l.category_id!) ?? 'Category'
      } else if (l.dest_kind === 'fund') {
        deleted = !l.fund_id
        id = l.fund_id
        key = deleted ? 'deleted-fund' : `fund:${l.fund_id}`
        label = deleted ? DELETED_FUND : i.funds.find((x) => x.id === l.fund_id)?.name ?? 'Fund'
      } else {
        const text = (l.other_label ?? '').trim()
        key = `other:${text.toLowerCase()}`
        label = text
      }
      const cur = acc.get(key)
      if (cur) cur.planned += amount
      else acc.set(key, { kind: l.dest_kind, label, deleted, id, planned: amount })
    })
  }

  const prefix = i.month.slice(0, 7)
  const reservedIn = (fundId: string): Minor =>
    clamp(i.entries.reduce((n, e) => (e.fund_id === fundId && e.entry_date.startsWith(prefix) ? n + BigInt(e.kind === 'reserve' ? e.amount_minor : -e.amount_minor) : n), 0n))

  const rows: MonthlyRow[] = [...acc.entries()].map(([key, r]) => {
    const p = clamp(r.planned)
    const base: MonthlyRow = { kind: r.kind, key, label: r.label, deleted: r.deleted, planned: p, spent: null, left: null, budget: null, reserved: null, leftToReserve: null }
    if (r.kind === 'category' && !r.deleted) {
      const spent = i.spentByCategory.get(r.id!) ?? 0
      const budget = i.budgets.find((b) => b.categoryId === r.id && b.month === i.month)
      return { ...base, spent, left: clamp(BigInt(p) - BigInt(spent)), budget: budget ? budget.amountMinor : null }
    }
    if (r.kind === 'fund' && !r.deleted) {
      const reserved = reservedIn(r.id!)
      return { ...base, reserved, leftToReserve: reserved < p ? p - reserved : 0 }
    }
    return base
  })
  const order: Record<DestKind, number> = { category: 0, fund: 1, other: 2 }
  rows.sort((a, b) => order[a.kind] - order[b.kind] || b.planned - a.planned || a.label.localeCompare(b.label))

  return {
    income,
    planned: clamp(planned),
    unallocated: clamp(unallocated),
    allocationCount: mine.length,
    noPlanCount: unplanned.length,
    noPlanTotal: clamp(unplanned.reduce((n, r) => n + BigInt(r.amount_minor), 0n)),
    rows,
  }
}

/** "3 incomes without a plan (₱X)". */
export const noPlanNote = (count: number, total: Minor) => `${count} ${count === 1 ? 'income' : 'incomes'} without a plan (${formatPeso(total)})`

// ---------------------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------------------
export interface LineNames {
  categories: ReadonlyMap<string, string>
  archivedCategoryIds?: ReadonlySet<string>
  funds: ReadonlyMap<string, string>
}

/** The destination of a line as the person reads it. */
export function destLabel(l: PlanLine, names: LineNames): string {
  if (l.dest_kind === 'category') return l.category_id ? `${names.categories.get(l.category_id) ?? 'Category'}${names.archivedCategoryIds?.has(l.category_id) ? ' (Archived)' : ''}` : DELETED_CATEGORY
  if (l.dest_kind === 'fund') return l.fund_id ? names.funds.get(l.fund_id) ?? 'Fund' : DELETED_FUND
  return l.other_label ?? ''
}

/** "Plan · Normal Salary", "Plan" when started blank, "Plan · From a deleted plan" when the plan is gone; "· automatic" from a recurring rule. */
export function allocationBadge(a: Pick<Allocation, 'plan_id' | 'plan_name'> & { auto_applied?: boolean }): string {
  const base = a.plan_name === null ? 'Plan' : a.plan_id === null ? `Plan · ${DELETED_PLAN}` : `Plan · ${a.plan_name}`
  return a.auto_applied ? `${base} · automatic` : base
}

// ---------------------------------------------------------------------------------------------------------
// Reserve now (spec 12.4): opt-in reserve entries written with the allocation. UI rules only; the server computes the amounts.
// ---------------------------------------------------------------------------------------------------------
export interface ReserveFundInfo {
  name: string
  accountId: string
  accountName: string
}

/** A fund line that can be reserved now: its fund still exists, its account's Free money is known, and it comes to more than ₱0. */
export interface ReserveRow {
  fundId: string
  name: string
  accountId: string
  accountName: string
  amount: Minor
}

/** The fund lines of the preview that may get a Reserve now box, in line order. */
export function reserveRows(income: Minor, drafts: readonly LineDraft[], funds: ReadonlyMap<string, ReserveFundInfo>, free: ReadonlyMap<string, Minor>): ReserveRow[] {
  const rows: ReserveRow[] = []
  const seen = new Set<string>()
  for (const d of drafts) {
    if (d.kind !== 'fund' || d.deleted || !d.fundId || seen.has(d.fundId)) continue
    const f = funds.get(d.fundId)
    const amount = draftAmount(income, d)
    if (!f || !free.has(f.accountId) || amount === null || amount <= 0) continue
    seen.add(d.fundId)
    rows.push({ fundId: d.fundId, name: f.name, accountId: f.accountId, accountName: f.accountName, amount })
  }
  return rows
}

export interface ReserveCheck {
  /** The ticked rows that still exist, in line order. */
  ticked: ReserveRow[]
  total: Minor
  /** Accounts whose ticked amounts add up to more than their Free money, with that Free money (never below 0). */
  short: Map<string, Minor>
}

/** Sums the ticked rows and checks them against each account's Free money (the reserve form's cap, spec 12.3). */
export function reserveCheck(rows: readonly ReserveRow[], ticked: ReadonlySet<string>, free: ReadonlyMap<string, Minor>): ReserveCheck {
  const chosen = rows.filter((r) => ticked.has(r.fundId))
  const perAccount = new Map<string, bigint>()
  for (const r of chosen) perAccount.set(r.accountId, (perAccount.get(r.accountId) ?? 0n) + BigInt(r.amount))
  const short = new Map<string, Minor>()
  for (const [acc, sum] of perAccount) {
    const f = free.get(acc) ?? 0
    if (sum > BigInt(f)) short.set(acc, Math.max(0, f))
  }
  return { ticked: chosen, total: clamp(chosen.reduce((n, r) => n + BigInt(r.amount), 0n)), short }
}

export const shortNote = (accountName: string, free: Minor) => `Only ${formatPeso(free)} free on ${accountName}`
export const reserveKeepNote = (amount: Minor) => `The ${formatPeso(amount)} reserved from this income stays reserved. Release it from the fund if you need to.`

/** What the reserve entries linked to one allocation add up to (entries are only ever reserves). */
export const reservedFromAllocation = (entries: readonly { allocation_id?: string | null; kind: string; amount_minor: Minor }[], allocationId: string): Minor =>
  clamp(entries.reduce((n, e) => (e.allocation_id === allocationId && e.kind === 'reserve' ? n + BigInt(e.amount_minor) : n), 0n))

/** The confirm form's hint for a recurring income rule with a plan (spec 9.3). null = the plan's name is not known on this device. */
export const rulePlanHint = (planName: string | null) =>
  `${planName === null ? "The rule's income plan" : `Plan "${planName}"`} will be applied to this income when it is saved, if it fits the amount.`
