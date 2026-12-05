import { describe, expect, it } from 'vitest'
import { activeCategories, activeFirst, archiveAction, archivedListing, budgetableCategories, CATEGORY_COLORS, colorOf, expensePickerGroups, incomePickerOptions, isCategoryArchived, isCategoryColor, pickerLabel, swatchColor, categoriesOfKind, categoryCounts, categoryFromRow, countLine, groupCategories, incomeCategories, kindForType, kindOf, parseCategoryName, pendingDeleteBlock, PENDING_DELETE_MESSAGE, type Category } from './category'

describe('categoryFromRow', () => {
  it('maps snake_case columns and keeps a null parent', () => {
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Food', kind: 'expense' })).toEqual({ id: 'c', walletId: 'w', parentId: null, name: 'Food', kind: 'expense', archivedAt: null, color: null })
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: 'p', name: 'Coffee', kind: 'expense' })).toMatchObject({ parentId: 'p' })
  })
})

describe('parseCategoryName', () => {
  it('trims', () => expect(parseCategoryName('  Pets ')).toEqual({ ok: true, name: 'Pets' }))
  it('rejects empty and whitespace-only', () => {
    expect(parseCategoryName('').ok).toBe(false)
    expect(parseCategoryName('   ').ok).toBe(false)
  })
  it('allows 50 characters, rejects 51', () => {
    expect(parseCategoryName('x'.repeat(50)).ok).toBe(true)
    expect(parseCategoryName('x'.repeat(51)).ok).toBe(false)
  })
})

describe('groupCategories', () => {
  const c = (id: string, name: string, parentId: string | null = null): Category => ({ id, walletId: 'w', parentId, name, kind: 'expense' })
  it('nests children under parents, each sorted by name', () => {
    const g = groupCategories([c('2', 'Food'), c('3', 'Coffee', '2'), c('1', 'Bills'), c('4', 'Groceries', '2')])
    expect(g.map((x) => x.category.name)).toEqual(['Bills', 'Food'])
    expect(g[1]!.children.map((x) => x.name)).toEqual(['Coffee', 'Groceries'])
    expect(g[0]!.children).toEqual([])
  })
})

const cat = (id: string, name: string, parentId: string | null = null, kind: Category['kind'] = 'expense'): Category => ({ id, walletId: 'w', parentId, name, kind })
const DEFAULTS = [
  cat('food', 'Food'), cat('g', 'Groceries', 'food'), cat('r', 'Restaurants', 'food'), cat('c', 'Coffee', 'food'),
  cat('tr', 'Transportation'), cat('f', 'Fuel', 'tr'), cat('p', 'Public Transportation', 'tr'), cat('s', 'Ride Sharing', 'tr'),
  cat('bills', 'Bills'), cat('e', 'Electricity', 'bills'), cat('w', 'Water', 'bills'), cat('i', 'Internet', 'bills'), cat('ph', 'Phone', 'bills'),
  cat('life', 'Lifestyle'), cat('en', 'Entertainment', 'life'), cat('sh', 'Shopping', 'life'), cat('h', 'Hobbies', 'life'),
]

describe('categoryCounts / countLine', () => {
  it('counts the starter set as 4 categories and 13 subcategories', () => {
    expect(categoryCounts(DEFAULTS)).toEqual({ categories: 4, subcategories: 13 })
    expect(countLine(categoryCounts(DEFAULTS))).toBe('4 categories · 13 subcategories')
  })
  it('handles none, one of each, and top-level only', () => {
    expect(countLine(categoryCounts([]))).toBe('0 categories · 0 subcategories')
    expect(countLine(categoryCounts([cat('a', 'A'), cat('b', 'B', 'a')]))).toBe('1 category · 1 subcategory')
    expect(categoryCounts([cat('a', 'A'), cat('b', 'B')])).toEqual({ categories: 2, subcategories: 0 })
  })
  it('the groups agree with the counts and keep every category exactly once', () => {
    const groups = groupCategories(DEFAULTS)
    const counts = categoryCounts(DEFAULTS)
    expect(groups).toHaveLength(counts.categories)
    expect(groups.reduce((n, g) => n + g.children.length, 0)).toBe(counts.subcategories)
    expect(groups.map((g) => g.category.name)).toEqual(['Bills', 'Food', 'Lifestyle', 'Transportation']) // name order, as before
    expect(groups.find((g) => g.category.id === 'food')!.children.map((c) => c.name)).toEqual(['Coffee', 'Groceries', 'Restaurants'])
  })
})

describe('pendingDeleteBlock', () => {
  const food = DEFAULTS[0]!
  const coffee = DEFAULTS[3]!
  it('is clear when nothing is pending', () => expect(pendingDeleteBlock(food, DEFAULTS, new Set())).toBeNull())
  it('blocks a category a pending expense uses directly', () => expect(pendingDeleteBlock(food, DEFAULTS, new Set(['food']))).toBe('self'))
  it('blocks a subcategory a pending expense uses', () => expect(pendingDeleteBlock(coffee, DEFAULTS, new Set(['c']))).toBe('self'))
  it('blocks a parent when a pending expense uses one of the subcategories deleting it would also delete', () => {
    expect(pendingDeleteBlock(food, DEFAULTS, new Set(['c']))).toBe('subcategory')
  })
  it('prefers "self" when both the parent and a child are in use', () => expect(pendingDeleteBlock(food, DEFAULTS, new Set(['food', 'c']))).toBe('self'))
  it('does not block on unrelated categories, or on a sibling or the parent when deleting a subcategory', () => {
    expect(pendingDeleteBlock(food, DEFAULTS, new Set(['tr', 'f', 'bills']))).toBeNull()
    expect(pendingDeleteBlock(coffee, DEFAULTS, new Set(['food', 'g']))).toBeNull() // the parent stays; a sibling is untouched
  })
  it('explains each case, and never promises the delete will work', () => {
    expect(PENDING_DELETE_MESSAGE.self).toBe("This category is used by a transaction that hasn't synced yet. Sync or discard the pending transaction before deleting this category.")
    expect(PENDING_DELETE_MESSAGE.subcategory).toMatch(/^A subcategory of this category is used by a transaction that hasn't synced yet\./)
  })
})

describe('category kinds', () => {
  const mixed: Category[] = [
    cat('food', 'Food'), cat('coffee', 'Coffee', 'food'), cat('exOther', 'Other'),
    cat('sal', 'Salary', null, 'income'), cat('biz', 'Business', null, 'income'), cat('inOther', 'Other', null, 'income'),
  ]
  it('maps the kind from the row, and a row without one is expense', () => {
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Salary', kind: 'income' }).kind).toBe('income')
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Old' } as never).kind).toBe('expense')
    expect(kindOf({})).toBe('expense')
  })
  it('groupCategories is expense-only; income is a flat sorted list', () => {
    expect(groupCategories(mixed).map((g) => g.category.name)).toEqual(['Food', 'Other'])
    expect(incomeCategories(mixed).map((c) => c.name)).toEqual(['Business', 'Other', 'Salary'])
  })
  it('the same name can exist once per kind', () => {
    expect(categoriesOfKind(mixed, 'expense').filter((c) => c.name === 'Other')).toHaveLength(1)
    expect(categoriesOfKind(mixed, 'income').filter((c) => c.name === 'Other')).toHaveLength(1)
  })
  it('the expense counts ignore income categories', () => {
    expect(categoryCounts(categoriesOfKind(mixed, 'expense'))).toEqual({ categories: 2, subcategories: 1 })
  })
  it('budgets may use top-level expense categories only', () => {
    expect(budgetableCategories(mixed).map((c) => c.id)).toEqual(['food', 'exOther'])
  })
  it('which category kind each transaction type may use', () => {
    expect(kindForType('expense')).toBe('expense')
    expect(kindForType('income')).toBe('income')
    expect(kindForType('transfer')).toBeNull()
  })
  it('a pending income blocks deleting its income category', () => {
    expect(pendingDeleteBlock(mixed[3]!, mixed, new Set(['sal']))).toBe('self')
    expect(pendingDeleteBlock(mixed[3]!, mixed, new Set(['biz']))).toBeNull()
  })
})

describe('archive and colour (spec 11.2)', () => {
  const c = (id: string, name: string, parentId: string | null = null, o: Partial<Category> = {}): Category => ({ id, walletId: 'w', parentId, name, kind: 'expense', ...o })
  const ARCH = '2026-11-01T00:00:00Z'
  const tree = [c('food', 'Food', null, { color: 'blue' }), c('groc', 'Groceries', 'food'), c('cof', 'Coffee', 'food'), c('fun', 'Fun'), c('inc', 'Salary', null, { kind: 'income', color: 'green' }), c('inc2', 'Gifts', null, { kind: 'income' })]

  it('maps archived_at and color from a row; a row or snapshot without them reads as active and uncoloured; an unknown colour is dropped', () => {
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Food', kind: 'expense', archived_at: ARCH, color: 'teal' })).toMatchObject({ archivedAt: ARCH, color: 'teal' })
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Food', kind: 'expense' })).toMatchObject({ archivedAt: null, color: null })
    expect(categoryFromRow({ id: 'c', wallet_id: 'w', parent_id: null, name: 'Food', kind: 'expense', color: 'red' })).toMatchObject({ color: null })
    const old = { id: 'c', walletId: 'w', parentId: null, name: 'Food', kind: 'expense' } as Category // saved before this change
    expect(isCategoryArchived(old, [old])).toBe(false)
    expect(colorOf(old, [old])).toBeNull()
    expect(activeCategories([old])).toEqual([old])
  })
  it('the palette has the eight names and each maps to its own token', () => {
    expect([...CATEGORY_COLORS]).toEqual(['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'grey'])
    expect(CATEGORY_COLORS.every(isCategoryColor)).toBe(true)
    expect(isCategoryColor('red')).toBe(false)
    expect(swatchColor('teal')).toBe('var(--c-cat-teal)')
    expect(swatchColor(null)).toBe('var(--c-cat-none)')
    expect(swatchColor(undefined)).toBe('var(--c-cat-none)')
  })
  it('an archived parent also hides its subcategories, and unarchiving it restores those not archived on their own', () => {
    const archivedParent = tree.map((x) => (x.id === 'food' ? { ...x, archivedAt: ARCH } : x.id === 'cof' ? { ...x, archivedAt: ARCH } : x))
    expect(archivedParent.filter((x) => isCategoryArchived(x, archivedParent)).map((x) => x.id)).toEqual(['food', 'groc', 'cof'])
    const restored = archivedParent.map((x) => (x.id === 'food' ? { ...x, archivedAt: null } : x))
    expect(restored.filter((x) => isCategoryArchived(x, restored)).map((x) => x.id)).toEqual(['cof']) // Coffee was archived on its own
  })
  it('a subcategory can be archived on its own without touching its parent or siblings', () => {
    const t = tree.map((x) => (x.id === 'cof' ? { ...x, archivedAt: ARCH } : x))
    expect(activeCategories(t).map((x) => x.id)).toEqual(['food', 'groc', 'fun', 'inc', 'inc2'])
  })
  it('pickers leave archived categories out, and offer an archived current choice marked (archived)', () => {
    const t = tree.map((x) => (x.id === 'fun' || x.id === 'cof' ? { ...x, archivedAt: ARCH } : x))
    const names = (groups: ReturnType<typeof expensePickerGroups>) => groups.map((g) => [g.category.name, g.selectable, g.children.map((k) => k.name)])
    expect(names(expensePickerGroups(t))).toEqual([['Food', true, ['Groceries']]])
    expect(names(expensePickerGroups(t, 'fun'))).toEqual([['Food', true, ['Groceries']], ['Fun', true, []]]) // editing a transaction that uses Fun
    expect(names(expensePickerGroups(t, 'cof'))).toEqual([['Food', true, ['Coffee', 'Groceries']]])
    expect(pickerLabel(t.find((x) => x.id === 'fun')!, t)).toBe('Fun (archived)')
    expect(pickerLabel(t.find((x) => x.id === 'food')!, t)).toBe('Food')
    // once another category is chosen the archived one is no longer the current choice: it cannot be picked again
    expect(expensePickerGroups(t, 'groc').flatMap((g) => [g.category.id, ...g.children.map((k) => k.id)])).not.toContain('fun')
  })
  it('a current choice under an archived parent keeps its group, with only the choice selectable', () => {
    const t = tree.map((x) => (x.id === 'food' ? { ...x, archivedAt: ARCH } : x))
    expect(expensePickerGroups(t)).toEqual([{ category: t[3], selectable: true, children: [] }])
    const g = expensePickerGroups(t, 'groc')
    expect(g.map((x) => [x.category.id, x.selectable, x.children.map((k) => k.id)])).toEqual([['food', false, ['groc']], ['fun', true, []]])
  })
  it('income pickers and budgets leave archived categories out too', () => {
    const t = tree.map((x) => (x.id === 'inc' ? { ...x, archivedAt: ARCH } : x.id === 'fun' ? { ...x, archivedAt: ARCH } : x))
    expect(incomePickerOptions(t).map((x) => x.id)).toEqual(['inc2'])
    expect(incomePickerOptions(t, 'inc').map((x) => x.id)).toEqual(['inc2', 'inc'])
    expect(budgetableCategories(t).map((x) => x.id)).toEqual(['food'])
    expect(budgetableCategories(t, 'fun').map((x) => x.id)).toEqual(['food', 'fun'])
  })
  it('colour: a top-level category has its own, a subcategory shows its parent\'s, none is null', () => {
    expect(colorOf(tree[0]!, tree)).toBe('blue')
    expect(colorOf(tree[1]!, tree)).toBe('blue')
    expect(colorOf(tree[3]!, tree)).toBeNull()
    expect(colorOf(tree[4]!, tree)).toBe('green')
    expect(colorOf(c('x', 'Orphan', 'gone'), tree)).toBeNull()
  })
  it('archiveAction: archive, unarchive, or unarchive the parent first', () => {
    const t = tree.map((x) => (x.id === 'food' ? { ...x, archivedAt: ARCH } : x))
    expect(archiveAction(t[3]!, t)).toBe('archive')
    expect(archiveAction(t[0]!, t)).toBe('unarchive')
    expect(archiveAction(t[1]!, t)).toBe('unarchive-parent-first')
    expect(archiveAction({ ...t[1]!, archivedAt: ARCH }, t)).toBe('unarchive')
  })
  it('archivedListing counts archived top-level categories and own-archived subcategories under an active parent', () => {
    const t = tree.map((x) => (x.id === 'food' || x.id === 'groc' || x.id === 'inc' ? { ...x, archivedAt: ARCH } : x))
    expect(archivedListing(t).roots.map((x) => x.id)).toEqual(['food', 'inc'])
    expect(archivedListing(t).count).toBe(2) // Groceries is archived under an archived parent: it rides with Food
    const u = tree.map((x) => (x.id === 'cof' ? { ...x, archivedAt: ARCH } : x))
    expect(archivedListing(u)).toMatchObject({ roots: [], count: 1 })
    expect(archivedListing(u).subs.map((x) => x.id)).toEqual(['cof'])
  })
  it('activeFirst puts archived after active, each by name', () => {
    const items = [{ name: 'B', a: true }, { name: 'C', a: false }, { name: 'A', a: true }, { name: 'D', a: false }]
    expect(activeFirst(items, (x) => x.a).map((x) => x.name)).toEqual(['C', 'D', 'A', 'B'])
  })
})
