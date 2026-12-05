import { isCategoryArchived, kindOf, type Category } from '../categories/category'
import type { TxType } from './transaction'

/**
 * Up to `limit` distinct categories of the most recent transactions of `type`, newest first. Only categories that still
 * exist in `categories`, match `type`'s kind and are not archived (spec 11.2). Transfers have no category, so they yield none. Input order breaks ties on the same date.
 */
export function recentCategories(
  txs: readonly { type: TxType; category_id: string | null; date: string }[],
  categories: readonly Category[],
  type: string,
  limit = 5,
): Category[] {
  if (type !== 'expense' && type !== 'income') return []
  const byId = new Map(categories.map((c) => [c.id, c]))
  const out: Category[] = []
  const seen = new Set<string>()
  const sorted = txs.filter((t) => t.type === type && t.category_id).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  for (const t of sorted) {
    const id = t.category_id!
    const c = byId.get(id)
    if (!c || seen.has(id) || kindOf(c) !== type || isCategoryArchived(c, categories)) continue // a legacy row whose category is of the other kind is not a suggestion
    seen.add(id)
    out.push(c)
    if (out.length >= limit) break
  }
  return out
}
