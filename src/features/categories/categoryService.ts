import type { SupabaseClient } from '@supabase/supabase-js'
import { createInstallmentService } from '../installments/installmentService'
import { createRecurringService } from '../recurring/recurringService'
import { createEventService } from '../events/eventService'
import { categoryFromRow, CATEGORY_COLUMNS, type Category, type CategoryColor, type CategoryKind, type CategoryRow } from './category'
import { ARCHIVE_BLOCKED_CODE, ARCHIVE_BLOCKED_GENERIC, archiveBlockedByBudget, duplicateMessage, parseArchiveBlock } from './categoryArchive'

/** Message is always safe to show to the user. */
export class CategoryError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[categories]', err)
  throw new CategoryError(message)
}

const isDuplicate = (e: { code?: string }) => e.code === '23505' // unique_violation on categories_wallet_name_key (name is unique per wallet AND kind)

export function createCategoryService(client: SupabaseClient) {
  /** The duplicate message: names the unarchive hint when an archived category has the name (spec 11.2). The list is read with the caller's own access. */
  async function duplicate(walletId: string, kind: CategoryKind, name: string, exceptId = ''): Promise<string> {
    const { data } = await client.from('categories').select(CATEGORY_COLUMNS).eq('wallet_id', walletId).returns<CategoryRow[]>()
    return duplicateMessage((data ?? []).map(categoryFromRow), kind, name, exceptId)
  }
  return {
    /** RLS limits rows to wallets the caller belongs to. */
    async list(walletId: string): Promise<Category[]> {
      const { data, error } = await client
        .from('categories')
        .select(CATEGORY_COLUMNS)
        .eq('wallet_id', walletId)
        .returns<CategoryRow[]>()
      if (error) fail('Could not load categories. Please try again.', error)
      return data.map(categoryFromRow)
    },
    /** `kind` is fixed at creation. An income category is flat (no parent); the database enforces it. */
    async create(walletId: string, name: string, parentId: string | null, kind: CategoryKind = 'expense', color: CategoryColor | null = null): Promise<void> {
      const { error } = await client
        .from('categories')
        .insert({ id: crypto.randomUUID(), wallet_id: walletId, parent_id: parentId, name, kind, ...(color && !parentId ? { color } : {}) })
      if (error) fail(isDuplicate(error) ? await duplicate(walletId, kind, name) : 'Could not create the category. Please try again.', error)
    },
    /** RLS hides rows from non-owners, so "no row updated" is reported as a permission problem. */
    async rename(c: Category, name: string): Promise<void> {
      const { data, error } = await client.from('categories').update({ name }).eq('id', c.id).select('id')
      if (error) fail(isDuplicate(error) ? await duplicate(c.walletId, c.kind, name, c.id) : 'Could not rename the category. Please try again.', error)
      if (data.length === 0) fail('Could not rename the category. Only the wallet owner can edit it.', 'no rows updated')
    },
    /**
     * Archive or unarchive (owner only; needs a connection, never queued). The database refuses an archive while a budget for this
     * month or later, or a recurring rule that has not ended, uses the category (MW004) and the message names it. Unarchiving is never refused.
     */
    async setArchived(c: Category, archived: boolean): Promise<void> {
      const { data, error } = await client.from('categories').update({ archived_at: archived ? new Date().toISOString() : null }).eq('id', c.id).select('id')
      if (error) {
        let msg = `Could not ${archived ? 'archive' : 'unarchive'} the category. Please try again.`
        if ((error as { code?: string }).code === ARCHIVE_BLOCKED_CODE) {
          const why = parseArchiveBlock((error as { details?: string }).details)
          msg = (why && 'budget' in why ? archiveBlockedByBudget(why.budget) : why ? await createRecurringService(client).archiveBlockMessage(why.rule) : null) ?? ARCHIVE_BLOCKED_GENERIC
        }
        fail(msg, error)
      }
      if (data.length === 0) fail(`Could not ${archived ? 'archive' : 'unarchive'} the category. Only the wallet owner can do that.`, 'no rows updated')
    },
    /** Owner only, top-level categories only (the database refuses a colour on a subcategory). null clears it. */
    async setColor(c: Category, color: CategoryColor | null): Promise<void> {
      const { data, error } = await client.from('categories').update({ color }).eq('id', c.id).select('id')
      if (error) fail('Could not change the colour. Please try again.', error)
      if (data.length === 0) fail('Could not change the colour. Only the wallet owner can do that.', 'no rows updated')
    },
    async remove(c: Category): Promise<void> {
      const { data, error } = await client.from('categories').delete().eq('id', c.id).select('id')
      if (error) {
        // 23503 = foreign_key_violation: a transaction, budget or recurring rule references it (or a subcategory of it). A rule (spec 9.3) or an event (spec 12.2) is named.
        const named = error.code === '23503' ? ((await createRecurringService(client).inUseMessage('category', c.id)) ?? (await createEventService(client).inUseMessage('category', c.id)) ?? (await createInstallmentService(client).categoryInUseMessage(c.id))) : null
        const msg = named ?? (error.code === '23503'
          ? 'This category has transaction history, a budget, an event limit or a recurring rule and cannot be deleted.'
          : 'Could not delete the category. Please try again.')
        fail(msg, error)
      }
      if (data.length === 0) fail('Could not delete the category. Only the wallet owner can delete it.', 'no rows deleted')
    },
  }
}
