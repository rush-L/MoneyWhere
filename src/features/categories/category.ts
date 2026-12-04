/** Set at creation, never changes (spec 11.1). Income categories are flat: no parent, never a parent. */
export type CategoryKind = 'expense' | 'income'

export interface Category {
  id: string
  walletId: string
  parentId: string | null
  name: string
  kind: CategoryKind
}

export interface CategoryRow {
  id: string
  wallet_id: string
  parent_id: string | null
  name: string
  kind: CategoryKind
}

export const CATEGORY_COLUMNS = 'id, wallet_id, parent_id, name, kind'

export function categoryFromRow(r: CategoryRow): Category {
  return { id: r.id, walletId: r.wallet_id, parentId: r.parent_id, name: r.name, kind: r.kind === 'income' ? 'income' : 'expense' }
}

/**
 * The kind of a category. Snapshots saved on the device before income categories existed have no `kind`; every
 * category back then was an expense category, so a missing kind reads as 'expense'.
 */
export const kindOf = (c: { kind?: CategoryKind }): CategoryKind => (c.kind === 'income' ? 'income' : 'expense')

export const KIND_LABEL: Record<CategoryKind, string> = { expense: 'Expense', income: 'Income' }

/** The category kind a transaction type may use: expense -> expense, income -> income, transfer -> none. */
export const kindForType = (type: string): CategoryKind | null => (type === 'expense' ? 'expense' : type === 'income' ? 'income' : null)

export const categoriesOfKind = <T extends { kind?: CategoryKind }>(all: readonly T[], kind: CategoryKind): T[] => all.filter((c) => kindOf(c) === kind)

/** Income categories are flat: a plain list sorted by name. */
export const incomeCategories = (all: readonly Category[]): Category[] => categoriesOfKind(all, 'income').sort((a, b) => a.name.localeCompare(b.name))

/** Top-level expense categories sorted by name: what a budget may use. */
export const budgetableCategories = (all: readonly Category[]): Category[] =>
  categoriesOfKind(all, 'expense').filter((c) => c.parentId === null).sort((a, b) => a.name.localeCompare(b.name))

/** Mirrors the DB CHECK (1-50 characters after trim). Uniqueness is enforced by the DB index only. */
export function parseCategoryName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim()
  if (!name) return { ok: false, error: 'Enter a category name.' }
  if (name.length > 50) return { ok: false, error: 'Category name must be 50 characters or fewer.' }
  return { ok: true, name }
}

export interface CategoryGroup {
  category: Category
  children: Category[]
}

const byName = (a: Category, b: Category) => a.name.localeCompare(b.name)

/** Expense categories only: two levels, each sorted by name. Income categories are flat (see incomeCategories). */
export function groupCategories(all: Category[]): CategoryGroup[] {
  const expense = categoriesOfKind(all, 'expense')
  return expense
    .filter((c) => c.parentId === null)
    .sort(byName)
    .map((category) => ({ category, children: expense.filter((c) => c.parentId === category.id).sort(byName) }))
}

/** Top-level categories and subcategories, counted from the loaded list. Display only. */
export function categoryCounts(all: readonly Category[]): { categories: number; subcategories: number } {
  const subcategories = all.filter((c) => c.parentId !== null).length
  return { categories: all.length - subcategories, subcategories }
}

/** "4 categories · 13 subcategories". */
export function countLine(c: { categories: number; subcategories: number }): string {
  return `${c.categories} ${c.categories === 1 ? 'category' : 'categories'} · ${c.subcategories} ${c.subcategories === 1 ? 'subcategory' : 'subcategories'}`
}

/**
 * Whether a pending transaction stops this category being deleted: 'self' when it uses the category, 'subcategory' when it
 * uses one that deleting a parent would also delete, otherwise null. `pendingIds` comes from pendingCategoryUse.
 */
export function pendingDeleteBlock(c: Category, all: readonly Category[], pendingIds: ReadonlySet<string>): 'self' | 'subcategory' | null {
  if (pendingIds.has(c.id)) return 'self'
  return all.some((x) => x.parentId === c.id && pendingIds.has(x.id)) ? 'subcategory' : null
}

export const PENDING_DELETE_MESSAGE = {
  self: "This category is used by a transaction that hasn't synced yet. Sync or discard the pending transaction before deleting this category.",
  subcategory: "A subcategory of this category is used by a transaction that hasn't synced yet. Sync or discard the pending transaction before deleting this category.",
} as const
