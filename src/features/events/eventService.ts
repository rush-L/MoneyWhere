import type { SupabaseClient } from '@supabase/supabase-js'
import { WALLET_ARCHIVED_CODE } from '../offline/sync/errors'
import { formatDate } from '../../ui/formatDate'
import type { Transaction } from '../../domain/finance'
import { EVENT_COLUMNS, EVENT_LIMIT_COLUMNS, eventFromRow, type EventLimitRow, type EventRow, type EventTx, type ParsedEvent, type WalletEvent } from './events'

/** Message is always safe to show to the user. */
export class EventError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[events]', err)
  throw new EventError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would understate spending
export const OVERLAP_CODE = 'MWE01'
export const ARCHIVED_CATEGORY_CODE = 'MWE02'
export const NOT_ACTIVE_CODE = 'MWE03'

export const ARCHIVED_MESSAGE = 'This wallet is archived. The owner can unarchive it to change events.'
const DENIED = 'Only the wallet owner can manage events.'

/** The overlap refusal names the other event (the database puts {name, start, end} in the error's details). */
export function overlapMessage(details: string | undefined): string {
  try {
    const o = JSON.parse(details ?? '') as { name?: string; start?: string; end?: string }
    if (o.name && o.start && o.end) return `These dates overlap "${o.name}" (${formatDate(o.start)} to ${formatDate(o.end)}). Events of a wallet cannot share a day.`
  } catch {
    /* fall through to the generic message */
  }
  return 'These dates overlap another event of this wallet. Events of a wallet cannot share a day.'
}

function writeMessage(e: unknown, fallback: string): string {
  const { code, details } = (e ?? {}) as { code?: string; details?: string }
  switch (code) {
    case OVERLAP_CODE: return overlapMessage(details)
    case ARCHIVED_CATEGORY_CODE: return 'An archived category cannot get a new limit. Choose another category.'
    case NOT_ACTIVE_CODE: return 'Only an active event can be ended.'
    case WALLET_ARCHIVED_CODE: return ARCHIVED_MESSAGE
    case '42501': return DENIED
    case '23514': return 'Check the event: the name, dates, budget and category limits are not valid.'
    default: return fallback
  }
}

/** Expense and income rows an event needs (no transfers): the fields of the summary and nothing else. */
export type EventTxRow = Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'category_id' | 'date'> & { paid_by_user_id: string | null }
export const EVENT_TX_COLUMNS = 'id, type, amount_minor, category_id, date, paid_by_user_id'

/** Event writes need a connection (spec 14): nothing here is queued. The database generates ids; every write is an owner-checked RPC. */
export function createEventService(client: SupabaseClient) {
  async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, message: string): Promise<T[]> {
    const all: T[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await read(from, from + PAGE - 1)
      if (error || !data) fail(message, error)
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }
  const payload = (v: ParsedEvent) => ({ p_name: v.name, p_start: v.start_date, p_end: v.end_date, p_limit: v.limit_minor, p_category_limits: v.category_limits })

  return {
    /** Every event of the wallet with its category limits, oldest start first. RLS limits rows to current members. */
    async list(walletId: string): Promise<WalletEvent[]> {
      const [rows, limits] = await Promise.all([
        pageAll<EventRow>((a, b) => client.from('events').select(EVENT_COLUMNS).eq('wallet_id', walletId).order('start_date').order('id').range(a, b).returns<EventRow[]>(), 'Could not load events. Please try again.'),
        pageAll<EventLimitRow>((a, b) => client.from('event_category_limits').select(EVENT_LIMIT_COLUMNS).eq('wallet_id', walletId).order('event_id').order('category_id').range(a, b).returns<EventLimitRow[]>(), 'Could not load events. Please try again.'),
      ])
      return rows.map((r) => eventFromRow(r, limits))
    },
    /** Expenses and income of one wallet dated from..to, both included (the span of its events). Filtered and paged by the database. */
    spending(walletId: string, from: string, to: string): Promise<EventTx[]> {
      return pageAll<EventTxRow>(
        (a, b) =>
          client.from('transactions').select(EVENT_TX_COLUMNS).eq('wallet_id', walletId).in('type', ['expense', 'income']).gte('date', from).lte('date', to).order('id').range(a, b).returns<EventTxRow[]>(),
        'Could not load spending. Please try again.',
      )
    },
    async create(walletId: string, v: ParsedEvent): Promise<string> {
      const { data, error } = await client.rpc('create_event', { p_wallet_id: walletId, ...payload(v) })
      if (error) fail(writeMessage(error, 'Could not create the event. Please try again.'), error)
      return data as string
    },
    async update(id: string, v: ParsedEvent): Promise<void> {
      const { error } = await client.rpc('update_event', { p_event_id: id, ...payload(v) })
      if (error) fail(writeMessage(error, 'Could not save the event. Please try again.'), error)
    },
    /** Sets the end date to `today` (the device's local date). Active events only. */
    async endNow(id: string, today: string): Promise<void> {
      const { error } = await client.rpc('end_event_now', { p_event_id: id, p_today: today })
      if (error) fail(writeMessage(error, 'Could not end the event. Please try again.'), error)
    },
    /** Removes the event and its category limits only; never a transaction. */
    async remove(id: string): Promise<void> {
      const { error } = await client.rpc('delete_event', { p_event_id: id })
      if (error) fail(writeMessage(error, 'Could not delete the event. Please try again.'), error)
    },
  }
}

