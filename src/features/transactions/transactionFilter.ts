import { KIND_LABEL, kindOf, type Category } from '../categories/category'
import type { TransactionRow } from './transaction'

/** Search and filter state. Empty strings / arrays mean "not set". Dates are 'YYYY-MM-DD' (the stored transaction date, no timezone). */
export interface TxFilters {
  search: string
  from: string
  to: string
  categoryIds: string[]
  payerIds: string[]
  accountIds: string[]
  types: string[]
}

export const EMPTY_FILTERS: TxFilters = { search: '', from: '', to: '', categoryIds: [], payerIds: [], accountIds: [], types: [] }

/** Names as the page displays them. The payer label is whatever the client can resolve now (offline: "You" / "Another member"). */
export interface FilterLookup {
  accountName: (id: string) => string
  categoryName: (id: string) => string
  parentCategoryName: (id: string) => string | null
  parentCategoryId: (id: string) => string | null
  payerLabel: (id: string | null) => string
}

/**
 * Payer-filter value for an income/expense whose payer was anonymized by account deletion (`paid_by_user_id` null).
 * Not a user id (ids are uuids), so it never collides. All anonymized rows share it: there is no id to tell them apart.
 */
export const ANONYMIZED_PAYER = 'former:anonymized'

const matchesPayer = (t: TransactionRow, ids: string[]) =>
  t.paid_by_user_id !== null ? ids.includes(t.paid_by_user_id) : t.type !== 'transfer' && ids.includes(ANONYMIZED_PAYER)

export const TYPE_LABEL: Record<string, string> = { expense: 'Expense', income: 'Income', transfer: 'Transfer' }

export const hasFilters = (f: TxFilters) =>
  f.search.trim() !== '' || f.from !== '' || f.to !== '' || f.categoryIds.length > 0 || f.payerIds.length > 0 || f.accountIds.length > 0 || f.types.length > 0

/**
 * Category filter options: expense categories as "Parent › Child", then flat income categories. When both kinds exist
 * each label starts with its kind ("Expense · Food", "Income · Salary"), because the same name can exist in both.
 */
export function categoryFilterOptions(all: readonly Category[]): { value: string; label: string }[] {
  const byName = (a: Category, b: Category) => a.name.localeCompare(b.name)
  const expense = all.filter((c) => kindOf(c) === 'expense')
  const income = all.filter((c) => kindOf(c) === 'income').sort(byName)
  const out: { value: string; label: string }[] = []
  for (const p of expense.filter((c) => c.parentId === null).sort(byName)) {
    out.push({ value: p.id, label: p.name })
    for (const c of expense.filter((x) => x.parentId === p.id).sort(byName)) out.push({ value: c.id, label: `${p.name} › ${c.name}` })
  }
  const both = out.length > 0 && income.length > 0
  const tag = (kind: 'expense' | 'income', label: string) => (both ? `${KIND_LABEL[kind]} · ${label}` : label)
  return [...out.map((o) => ({ ...o, label: tag('expense', o.label) })), ...income.map((c) => ({ value: c.id, label: tag('income', c.name) }))]
}

/** Case-insensitive substring over note, account name(s), category and parent category, payer / recipient label and type label. Never ids. */
export function matchesSearch(t: TransactionRow, q: string, lk: FilterLookup): boolean {
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  const fields: (string | null)[] = [t.note, TYPE_LABEL[t.type] ?? t.type, lk.accountName(t.account_id)]
  if (t.type === 'transfer') {
    if (t.destination_account_id) fields.push(lk.accountName(t.destination_account_id))
  } else {
    fields.push(lk.payerLabel(t.paid_by_user_id))
    if (t.category_id) fields.push(lk.categoryName(t.category_id), lk.parentCategoryName(t.category_id))
  }
  return fields.some((f) => !!f && f.toLowerCase().includes(needle))
}

/** A selected category matches itself and its children (a child's parent id is selected); selecting a child never matches siblings. */
const matchesCategory = (t: TransactionRow, ids: string[], lk: FilterLookup) => {
  if (!t.category_id) return false
  const parent = lk.parentCategoryId(t.category_id)
  return ids.includes(t.category_id) || (parent !== null && ids.includes(parent))
}

/** AND between criteria, OR within one. A transfer matches an account filter by its source or its destination. Order is preserved. */
export function applyFilters<T extends TransactionRow>(rows: readonly T[], f: TxFilters, lk: FilterLookup): T[] {
  return rows.filter(
    (t) =>
      (!f.from || t.date >= f.from) &&
      (!f.to || t.date <= f.to) &&
      (f.types.length === 0 || f.types.includes(t.type)) &&
      (f.categoryIds.length === 0 || matchesCategory(t, f.categoryIds, lk)) &&
      (f.payerIds.length === 0 || matchesPayer(t, f.payerIds)) &&
      (f.accountIds.length === 0 || f.accountIds.includes(t.account_id) || (!!t.destination_account_id && f.accountIds.includes(t.destination_account_id))) &&
      matchesSearch(t, f.search, lk),
  )
}
