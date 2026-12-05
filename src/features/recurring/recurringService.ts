import type { SupabaseClient } from '@supabase/supabase-js'
import { CATEGORY_KIND_CODE, WALLET_ARCHIVED_CODE } from '../offline/sync/errors'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { ALREADY_RECORDED, RULE_COLUMNS, archiveBlockedByRule, inUseMessage, type NewRule, type OccurrenceLink, type RecurringRule, type RecurringSkip, type RecurringSnapshot } from './recurring'

/** Message is always safe to show to the user. */
export class RecurringError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[recurring]', err)
  throw new RecurringError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would hide handled occurrences
const code = (e: unknown) => (e as { code?: string } | null)?.code
const DENIED = 'Only the person who created this rule, or the wallet owner, can change it.'
const SKIP_CODE_TAKEN = 'MW003' // the database refuses a skip when a transaction is linked to the occurrence

export function createRecurringService(client: SupabaseClient) {
  async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, message: string): Promise<T[]> {
    const all: T[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await read(from, from + PAGE - 1)
      if (error || !data) fail(message, error)
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }

  return {
    /** RLS limits rows to wallets the caller belongs to. Oldest first. */
    list(walletId: string): Promise<RecurringRule[]> {
      return pageAll<RecurringRule>(
        (a, b) => client.from('recurring_rules').select(RULE_COLUMNS).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<RecurringRule[]>(),
        'Could not load recurring rules. Please try again.',
      )
    },
    listSkips(walletId: string): Promise<RecurringSkip[]> {
      return pageAll<RecurringSkip>(
        (a, b) => client.from('recurring_skips').select('rule_id, occurrence_date').eq('wallet_id', walletId).order('occurrence_date').order('rule_id').range(a, b).returns<RecurringSkip[]>(),
        'Could not load skipped occurrences. Please try again.',
      )
    },
    /** The (rule, occurrence) pairs that already have a server transaction. Pairs only, never the history itself. */
    listLinks(walletId: string): Promise<OccurrenceLink[]> {
      return pageAll<OccurrenceLink>(
        (a, b) => client.from('transactions').select('recurring_rule_id, occurrence_date').eq('wallet_id', walletId).not('recurring_rule_id', 'is', null).order('occurrence_date').order('id').range(a, b).returns<OccurrenceLink[]>(),
        'Could not load recurring transactions. Please try again.',
      )
    },
    /** Rules, skips and links together (all-or-nothing, so a half-loaded snapshot never marks an occurrence due that is handled). */
    async load(walletId: string): Promise<RecurringSnapshot> {
      const [rules, skips, links] = await Promise.all([this.list(walletId), this.listSkips(walletId), this.listLinks(walletId)])
      return { rules, skips, links }
    },
    async create(a: NewRule): Promise<void> {
      const { error } = await client.from('recurring_rules').insert({ id: crypto.randomUUID(), ...a })
      if (error) fail(writeMessage(error, 'Could not create the recurring rule. Please try again.'), error)
    },
    /** RLS hides rows the caller cannot manage, so "no row updated" is reported as a permission problem. */
    async update(id: string, a: NewRule): Promise<void> {
      const { data, error } = await client.from('recurring_rules').update(a).eq('id', id).select('id')
      if (error) fail(writeMessage(error, 'Could not save the recurring rule. Please try again.'), error)
      if (data.length === 0) fail(DENIED, 'no rows updated')
    },
    /** Pause stamps the time on the server; resume clears it. */
    async setPaused(id: string, paused: boolean): Promise<void> {
      const { data, error } = await client.from('recurring_rules').update({ paused_at: paused ? new Date().toISOString() : null }).eq('id', id).select('id')
      if (error) fail(`Could not ${paused ? 'pause' : 'resume'} the rule. Please try again.`, error)
      if (data.length === 0) fail(DENIED, 'no rows updated')
    },
    /** Deleting a rule never deletes or changes a transaction; its skips go with it. */
    async remove(id: string): Promise<void> {
      const { data, error } = await client.from('recurring_rules').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the recurring rule. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
    /** Marks one occurrence handled without recording money. Any member may. Already skipped counts as done. */
    async skip(ruleId: string, date: string): Promise<void> {
      const { error } = await client.from('recurring_skips').insert({ rule_id: ruleId, occurrence_date: date })
      if (!error || code(error) === '23505') return
      fail(code(error) === SKIP_CODE_TAKEN ? ALREADY_RECORDED : code(error) === WALLET_ARCHIVED_CODE ? ARCHIVED_MESSAGE : 'Could not skip this occurrence. Please try again.', error)
    },
    async unskip(ruleId: string, date: string): Promise<void> {
      const { error } = await client.from('recurring_skips').delete().eq('rule_id', ruleId).eq('occurrence_date', date)
      if (error) fail(code(error) === WALLET_ARCHIVED_CODE ? ARCHIVED_MESSAGE : 'Could not undo the skip. Please try again.', error)
    },
    /**
     * Rules that block deleting an account or a category, as the message to show (null = none use it, or the lookup
     * failed: the caller falls back to its generic message). Read with the caller's own access, so RLS applies.
     */
    async inUseMessage(what: 'account' | 'category', id: string): Promise<string | null> {
      const q = client.from('recurring_rules').select('note, type, amount_minor, frequency, interval_count')
      const { data, error } = await (what === 'account' ? q.or(`account_id.eq.${id},destination_account_id.eq.${id}`) : q.eq('category_id', id)).order('created_at').returns<Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>[]>()
      if (error || !data || data.length === 0) return null
      return inUseMessage(what, data)
    },
    /** The message for a category archive the server refused because this rule has not ended (null = lookup failed: the caller falls back). */
    async archiveBlockMessage(ruleId: string): Promise<string | null> {
      const { data, error } = await client.from('recurring_rules').select('note, type, amount_minor, frequency, interval_count').eq('id', ruleId).returns<Pick<RecurringRule, 'note' | 'type' | 'amount_minor' | 'frequency' | 'interval_count'>[]>()
      if (error || !data || data.length === 0) return null
      return archiveBlockedByRule(data[0]!)
    },
  }
}

function writeMessage(e: unknown, fallback: string): string {
  const c = code(e)
  if (c === CATEGORY_KIND_CODE) return 'That category cannot be used for this type of rule. Choose an expense category for an expense, or an income category (or none) for an income.'
  if (c === '42501') return 'Who paid must be a current member of the wallet, and only members can create rules.'
  return fallback
}
