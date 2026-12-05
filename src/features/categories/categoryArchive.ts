import { monthLabel } from '../budgets/budget'
import { archiveBlockedByRule, ruleBlocksArchive, type RecurringRule } from '../recurring/recurring'
import type { Category } from './category'

/** SQLSTATE the database raises when archiving a category a current budget or a live recurring rule uses (spec 11.2). */
export const ARCHIVE_BLOCKED_CODE = 'MW004'

export const archiveBlockedByBudget = (month: string) =>
  `This category has a budget for ${monthLabel(month)}. Delete the budgets for this month and later first, then archive the category.`
export const ARCHIVE_BLOCKED_GENERIC = 'This category is used by a budget for this month or later, or by a recurring rule that has not ended. Change or delete it first, then archive the category.'
export const ARCHIVED_DUPLICATE = 'An archived category has that name. Unarchive it instead.'
export const DUPLICATE_NAME = 'A category with that name already exists in this wallet.'

/**
 * UX pre-check before asking the server (the server checks again with its own date; either refusing is enough). Looks at
 * the category and, for a top-level one, its subcategories. `today` is the device's local day, YYYY-MM-DD. Returns the
 * message to show, or null when nothing blocks.
 */
export function archiveBlock(
  c: Category,
  all: readonly Category[],
  budgets: readonly { categoryId: string; month: string }[],
  rules: readonly Pick<RecurringRule, 'category_id' | 'end_date' | 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>[],
  today: string,
): string | null {
  const ids = new Set([c.id, ...all.filter((x) => x.parentId === c.id).map((x) => x.id)])
  const month = `${today.slice(0, 7)}-01`
  const budget = budgets.filter((b) => ids.has(b.categoryId) && b.month >= month).sort((a, b) => (a.month < b.month ? -1 : 1))[0]
  if (budget) return archiveBlockedByBudget(budget.month)
  const rule = rules.find((r) => r.category_id !== null && ids.has(r.category_id) && ruleBlocksArchive(r, today))
  return rule ? archiveBlockedByRule(rule) : null
}

/** What a server refusal (MW004) says: the budget month or the rule, from the error's detail ('budget:YYYY-MM-01' | 'rule:<id>'). */
export const parseArchiveBlock = (details: string | undefined): { budget: string } | { rule: string } | null => {
  const m = /^(budget|rule):(.+)$/.exec((details ?? '').trim())
  return m ? (m[1] === 'budget' ? { budget: m[2]! } : { rule: m[2]! }) : null
}

/** The error for a name that is already taken: the unarchive hint when an archived category (or a subcategory of one) has it. */
export function duplicateMessage(all: readonly Category[], kind: string, name: string, exceptId = ''): string {
  const norm = (s: string) => s.trim().toLowerCase()
  const hit = all.find((x) => x.id !== exceptId && (x.kind ?? 'expense') === kind && norm(x.name) === norm(name))
  const archived = !!hit && (!!hit.archivedAt || !!all.find((p) => p.id === hit.parentId)?.archivedAt)
  return archived ? ARCHIVED_DUPLICATE : DUPLICATE_NAME
}
