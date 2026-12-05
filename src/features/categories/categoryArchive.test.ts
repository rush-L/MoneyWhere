import { describe, expect, it } from 'vitest'
import type { Category } from './category'
import { archiveBlock, archiveBlockedByBudget, ARCHIVED_DUPLICATE, DUPLICATE_NAME, duplicateMessage, parseArchiveBlock } from './categoryArchive'

const c = (id: string, name: string, parentId: string | null = null, o: Partial<Category> = {}): Category => ({ id, walletId: 'w', parentId, name, kind: 'expense', ...o })
const all = [c('food', 'Food'), c('groc', 'Groceries', 'food'), c('fun', 'Fun'), c('sal', 'Salary', null, { kind: 'income' })]
const rule = (category_id: string | null, o: Record<string, unknown> = {}) => ({ category_id, end_date: null, note: 'Gym', type: 'expense' as const, amount_minor: 1000, frequency: 'monthly' as const, interval_count: 1, ...o })
const TODAY = '2026-12-05'

describe('archiveBlock (device pre-check, local month)', () => {
  it('a budget this month or later blocks, and names the month', () => {
    expect(archiveBlock(all[0]!, all, [{ categoryId: 'food', month: '2026-12-01' }], [], TODAY)).toBe(archiveBlockedByBudget('2026-12-01'))
    expect(archiveBlockedByBudget('2026-12-01')).toContain('December 2026')
    expect(archiveBlock(all[0]!, all, [{ categoryId: 'food', month: '2027-03-01' }, { categoryId: 'food', month: '2027-01-01' }], [], TODAY)).toContain('January 2027')
  })
  it('past budgets and other categories do not block', () => {
    expect(archiveBlock(all[0]!, all, [{ categoryId: 'food', month: '2026-11-01' }, { categoryId: 'fun', month: '2026-12-01' }], [], TODAY)).toBeNull()
  })
  it('a rule that has not ended blocks (no end date, future end, ends today); an ended rule does not', () => {
    expect(archiveBlock(all[2]!, all, [], [rule('fun')], TODAY)).toContain('"Gym"')
    expect(archiveBlock(all[2]!, all, [], [rule('fun', { end_date: '2027-01-01' })], TODAY)).not.toBeNull()
    expect(archiveBlock(all[2]!, all, [], [rule('fun', { end_date: TODAY })], TODAY)).not.toBeNull()
    expect(archiveBlock(all[2]!, all, [], [rule('fun', { end_date: '2026-12-04' })], TODAY)).toBeNull()
    expect(archiveBlock(all[2]!, all, [], [rule(null, { type: 'transfer' })], TODAY)).toBeNull()
  })
  it('a top-level category is blocked through its subcategory; a subcategory is not blocked by its parent', () => {
    expect(archiveBlock(all[0]!, all, [], [rule('groc')], TODAY)).toContain('"Gym"')
    expect(archiveBlock(all[1]!, all, [{ categoryId: 'food', month: '2026-12-01' }], [rule('food')], TODAY)).toBeNull()
  })
})

describe('server refusal detail', () => {
  it('parses the budget month and the rule id', () => {
    expect(parseArchiveBlock('budget:2026-12-01')).toEqual({ budget: '2026-12-01' })
    expect(parseArchiveBlock('rule:7f1c')).toEqual({ rule: '7f1c' })
    expect(parseArchiveBlock('something else')).toBeNull()
    expect(parseArchiveBlock(undefined)).toBeNull()
  })
})

describe('duplicateMessage', () => {
  it('says to unarchive when an archived category (or a subcategory of one) has the name, else the plain message', () => {
    const t = [c('a', 'Gym', null, { archivedAt: 'x' }), c('b', 'Pets'), c('k', 'Vet', 'a'), c('i', 'Gym', null, { kind: 'income' })]
    expect(duplicateMessage(t, 'expense', ' gym ')).toBe(ARCHIVED_DUPLICATE)
    expect(ARCHIVED_DUPLICATE).toBe('An archived category has that name. Unarchive it instead.')
    expect(duplicateMessage(t, 'expense', 'Vet')).toBe(ARCHIVED_DUPLICATE) // hidden with its archived parent
    expect(duplicateMessage(t, 'expense', 'PETS')).toBe(DUPLICATE_NAME)
    expect(duplicateMessage(t, 'income', 'Gym')).toBe(DUPLICATE_NAME) // the income "Gym" is active
    expect(duplicateMessage(t, 'expense', 'Gym', 'a')).toBe(DUPLICATE_NAME) // renaming the category itself
  })
})
