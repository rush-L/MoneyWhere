/** Set at creation, never changes (spec 11.1). Income categories are flat: no parent, never a parent. */
export type CategoryKind = 'expense' | 'income'

/** The fixed palette (spec 11.2). Stored as the name; each maps to a `--c-cat-<name>` token in index.css. */
export const CATEGORY_COLORS = ['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'grey'] as const
export type CategoryColor = (typeof CATEGORY_COLORS)[number]
export const COLOR_LABEL: Record<CategoryColor, string> = { blue: 'Blue', teal: 'Teal', green: 'Green', amber: 'Amber', orange: 'Orange', pink: 'Pink', purple: 'Purple', grey: 'Grey' }
export const isCategoryColor = (v: unknown): v is CategoryColor => typeof v === 'string' && (CATEGORY_COLORS as readonly string[]).includes(v)

export interface Category {
  id: string
  walletId: string
  parentId: string | null
  name: string
  kind: CategoryKind
  /** Set when archived (spec 11.2). Missing or null (a snapshot saved before archive existed) reads as active. */
  archivedAt?: string | null
  /** A palette name on a top-level category. Missing or null reads as uncoloured. */
  color?: CategoryColor | null
}

export interface CategoryRow {
  id: string
  wallet_id: string
  parent_id: string | null
  name: string
  kind: CategoryKind
  archived_at?: string | null
  color?: string | null
}

export const CATEGORY_COLUMNS = 'id, wallet_id, parent_id, name, kind, archived_at, color'

export function categoryFromRow(r: CategoryRow): Category {
  return {
    id: r.id, walletId: r.wallet_id, parentId: r.parent_id, name: r.name, kind: r.kind === 'income' ? 'income' : 'expense',
    archivedAt: r.archived_at ?? null, color: isCategoryColor(r.color) ? r.color : null,
  }
}

// ---- archive and colour (spec 11.2). Pure rules; the pages only call them. ----

/**
 * Archived as the person sees it: the category itself, or its parent. Only the parent's own flag is stored, so a
 * subcategory of an archived parent reads as archived and comes back when the parent is unarchived (unless archived itself).
 */
export function isCategoryArchived(c: Pick<Category, 'archivedAt' | 'parentId'>, all: readonly Pick<Category, 'id' | 'archivedAt'>[]): boolean {
  if (c.archivedAt) return true
  if (!c.parentId) return false
  return !!all.find((p) => p.id === c.parentId)?.archivedAt
}

/** The categories a NEW entry may use: everything not archived. */
export const activeCategories = <T extends Category>(all: readonly T[]): T[] => all.filter((c) => !isCategoryArchived(c, all))

/** The colour shown for a category: its own when top-level, else its parent's. null = uncoloured (neutral default). */
export function colorOf(c: Pick<Category, 'color' | 'parentId'>, all: readonly Pick<Category, 'id' | 'color'>[]): CategoryColor | null {
  const own = c.parentId ? all.find((p) => p.id === c.parentId) : c
  return isCategoryColor(own?.color) ? own.color : null
}

/** The CSS colour of a swatch. Uncoloured uses the neutral default token. */
export const swatchColor = (color: CategoryColor | null | undefined) => `var(--c-cat-${isCategoryColor(color) ? color : 'none'})`

export const ARCHIVED_MARK = '(archived)'

/** "Food" or "Food (archived)": the label in an edit picker that still offers an archived current choice. */
export const pickerLabel = (c: Category, all: readonly Category[]) => (isCategoryArchived(c, all) ? `${c.name} ${ARCHIVED_MARK}` : c.name)

/**
 * The categories a picker offers: not archived, plus the one already chosen (editing a transaction, rule or budget that
 * uses an archived category keeps it as the current choice). Once the person picks another, the archived one is no longer
 * the current choice and so is no longer offered: they cannot change back to it.
 */
export const isSelectable = (c: Category, all: readonly Category[], currentId = '') => c.id === currentId || !isCategoryArchived(c, all)

/** Income categories for a picker: flat, by name. */
export const incomePickerOptions = (all: readonly Category[], currentId = ''): Category[] => incomeCategories(all).filter((c) => isSelectable(c, all, currentId))

/** Expense categories for a picker, two levels. A group whose parent is not selectable still lists its selectable children. */
export interface PickerGroup {
  category: Category
  /** The parent itself can be chosen (it is active, or it is the current choice). */
  selectable: boolean
  children: Category[]
}
export function expensePickerGroups(all: readonly Category[], currentId = ''): PickerGroup[] {
  return groupCategories([...all])
    .map((g) => ({ category: g.category, selectable: isSelectable(g.category, all, currentId), children: g.children.filter((c) => isSelectable(c, all, currentId)) }))
    .filter((g) => g.selectable || g.children.length > 0)
}

/** What the Categories page offers for one category: archive it, unarchive it, or (a child of an archived parent) unarchive the parent first. */
export function archiveAction(c: Category, all: readonly Category[]): 'archive' | 'unarchive' | 'unarchive-parent-first' {
  if (!c.archivedAt) return isCategoryArchived(c, all) ? 'unarchive-parent-first' : 'archive'
  return 'unarchive'
}

/** Display order: active first, then archived, each by name. Stable for equal keys. */
export const activeFirst = <T extends { name: string }>(items: readonly T[], archived: (x: T) => boolean): T[] =>
  [...items].sort((a, b) => Number(archived(a)) - Number(archived(b)) || a.name.localeCompare(b.name))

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
export const budgetableCategories = (all: readonly Category[], currentId = ''): Category[] =>
  categoriesOfKind(all, 'expense').filter((c) => c.parentId === null && isSelectable(c, all, currentId)).sort((a, b) => a.name.localeCompare(b.name))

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

/**
 * What the Categories page lists under "Archived": archived top-level categories (either kind, their subcategories ride along),
 * and subcategories archived on their own under an active parent. `count` is the number shown in "Archived (N)".
 */
export function archivedListing(all: readonly Category[]): { roots: Category[]; subs: Category[]; count: number } {
  const byName = (a: Category, b: Category) => a.name.localeCompare(b.name)
  const roots = all.filter((c) => c.parentId === null && !!c.archivedAt).sort(byName)
  const subs = all.filter((c) => c.parentId !== null && !!c.archivedAt && !all.find((p) => p.id === c.parentId)?.archivedAt).sort(byName)
  return { roots, subs, count: roots.length + subs.length }
}
