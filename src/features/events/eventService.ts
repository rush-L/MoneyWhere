import type { SupabaseClient } from '@supabase/supabase-js'
import { formatDate } from '../../ui/formatDate'
import type { Transaction } from '../../domain/finance'
import { ADJUSTMENT_COLUMNS, adjustmentFromRow, EVENT_COLUMNS, EVENT_LIMIT_COLUMNS, eventFromRow, type EventAdjustment, type EventAdjustmentRow, type EventCoverRow, type EventLimitRow, type EventRow, type ParsedEvent, type WalletEvent } from './events'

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
export const ARCHIVED_COVER_CODE = 'MWE04'
export const NOT_AN_EXPENSE_CODE = 'MWE05'
export const ALREADY_ADDED_CODE = 'MWE06'
export const ADDED_CANNOT_EXCLUDE_CODE = 'MWE07'
export const NO_REPEAT_CODE = 'MWE08'
export const NOT_ENDED_CODE = 'MWE09'
export const HAS_NEXT_CODE = 'MWE10'
const UNIQUE_VIOLATION = '23505'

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
    case ARCHIVED_COVER_CODE: return 'An archived category cannot be added to the cover. Choose another category.'
    case NO_REPEAT_CODE: return 'That event does not repeat, so there is no next event to create.'
    case NOT_ENDED_CODE: return 'That event has not ended yet.'
    case HAS_NEXT_CODE:
    case UNIQUE_VIOLATION: return 'That event already has a next event.'
    case '42501': return DENIED
    case '23514': return 'Check the event: the name, dates, budget, cover, repeat and category limits are not valid.'
    default: return fallback
  }
}

export const ADJUST_DENIED = 'Only the wallet owner, or a member the owner allowed, can adjust event expenses.'
export const CHOICE_NOT_EXPENSE = 'Only an expense can count toward an event.'
export const CHOICE_CONFLICT = "The event choice was not applied: this expense's event was changed by someone else first, or the event was deleted. The server's version was kept."

/** What set_event_choice did (spec 12.2, 14). APPLIED, UNCHANGED and GONE all count as done. */
export type ChoiceResult = 'APPLIED' | 'UNCHANGED' | 'CONFLICT' | 'GONE'
export interface ChoiceCall { walletId: string; transactionId: string; choice: 'date' | 'add' | 'none'; eventId: string | null; dateEventId: string | null; baseAddedTo: string | null; baseExcluded: boolean }
function adjustMessage(e: unknown, fallback: string): string {
  switch (((e ?? {}) as { code?: string }).code) {
    case NOT_AN_EXPENSE_CODE: return 'Only an expense of this wallet can be added to or excluded from an event.'
    case ALREADY_ADDED_CODE: return 'This expense is already added to this event.'
    case ADDED_CANNOT_EXCLUDE_CODE: return 'This expense is added to an event. Remove it from there first.'
    case UNIQUE_VIOLATION: return 'This expense was just changed by someone else. Reload and try again.'
    case '42501': return ADJUST_DENIED
    default: return fallback
  }
}

/** Expense and income rows an event needs (no transfers): the fields of the summary and nothing else. */
export type EventTxRow = Pick<Transaction, 'id' | 'type' | 'amount_minor' | 'category_id' | 'date'> & { paid_by_user_id: string | null; account_id: string }
export const EVENT_TX_COLUMNS = 'id, type, amount_minor, category_id, date, paid_by_user_id, account_id'

/** An expense as the Add expense picker needs it (it searches the note and the category). */
export type PickRow = Pick<Transaction, 'id' | 'amount_minor' | 'category_id' | 'date'> & { account_id: string; note: string | null }
export const PICK_COLUMNS = 'id, amount_minor, category_id, date, note, account_id'
const ID_CHUNK = 100 // ids per request: keeps the URL short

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
  const payload = (v: ParsedEvent) => ({
    p_name: v.name, p_start: v.start_date, p_end: v.end_date, p_limit: v.limit_minor, p_category_limits: v.category_limits,
    p_cover_accounts: v.cover_accounts, p_cover_categories: v.cover_categories,
    p_repeat_kind: v.repeat ? v.repeat.kind : null, p_repeat_months: v.repeat?.kind === 'months' ? v.repeat.months : null,
  })

  return {
    /** Every event of the wallet with its category limits, cover and repeat, oldest start first. RLS limits rows to current members. */
    async list(walletId: string): Promise<WalletEvent[]> {
      const msg = 'Could not load events. Please try again.'
      const [rows, limits, accounts, categories] = await Promise.all([
        pageAll<EventRow>((a, b) => client.from('events').select(EVENT_COLUMNS).eq('wallet_id', walletId).order('start_date').order('id').range(a, b).returns<EventRow[]>(), msg),
        pageAll<EventLimitRow>((a, b) => client.from('event_category_limits').select(EVENT_LIMIT_COLUMNS).eq('wallet_id', walletId).order('event_id').order('category_id').range(a, b).returns<EventLimitRow[]>(), msg),
        pageAll<EventCoverRow>((a, b) => client.from('event_cover_accounts').select('event_id, account_id').eq('wallet_id', walletId).order('event_id').order('account_id').range(a, b).returns<EventCoverRow[]>(), msg),
        pageAll<EventCoverRow>((a, b) => client.from('event_cover_categories').select('event_id, category_id').eq('wallet_id', walletId).order('event_id').order('category_id').range(a, b).returns<EventCoverRow[]>(), msg),
      ])
      return rows.map((r) => eventFromRow(r, limits, accounts, categories))
    },
    /** The wallet's adjustments (transaction id and added / excluded; nobody's identity). */
    async adjustments(walletId: string): Promise<EventAdjustment[]> {
      const rows = await pageAll<EventAdjustmentRow>(
        (a, b) => client.from('event_adjustments').select(ADJUSTMENT_COLUMNS).eq('wallet_id', walletId).order('event_id').order('transaction_id').range(a, b).returns<EventAdjustmentRow[]>(),
        'Could not load events. Please try again.',
      )
      return rows.map(adjustmentFromRow)
    },
    /** User ids of the members the owner allowed to adjust event expenses. */
    async adjusters(walletId: string): Promise<string[]> {
      const rows = await pageAll<{ user_id: string }>(
        (a, b) => client.from('event_adjusters').select('user_id').eq('wallet_id', walletId).order('user_id').range(a, b).returns<{ user_id: string }[]>(),
        'Could not load who may adjust events. Please try again.',
      )
      return rows.map((r) => r.user_id)
    },
    /** The wallet's accounts, id and name only (the cover pickers and the cover text). */
    async accounts(walletId: string): Promise<{ id: string; name: string }[]> {
      return pageAll<{ id: string; name: string }>(
        (a, b) => client.from('accounts').select('id, name').eq('wallet_id', walletId).order('name').order('id').range(a, b).returns<{ id: string; name: string }[]>(),
        'Could not load events. Please try again.',
      )
    },
    /** Expenses and income of one wallet dated from..to, both included (the span of its events). Filtered and paged by the database. */
    spending(walletId: string, from: string, to: string): Promise<EventTxRow[]> {
      return pageAll<EventTxRow>(
        (a, b) =>
          client.from('transactions').select(EVENT_TX_COLUMNS).eq('wallet_id', walletId).in('type', ['expense', 'income']).gte('date', from).lte('date', to).order('id').range(a, b).returns<EventTxRow[]>(),
        'Could not load spending. Please try again.',
      )
    },
    /** Rows of the wallet by id (the expenses added to an event from outside the loaded days). Missing or unreadable ids are simply absent. */
    async byIds(walletId: string, ids: readonly string[]): Promise<EventTxRow[]> {
      const out: EventTxRow[] = []
      for (let i = 0; i < ids.length; i += ID_CHUNK) {
        out.push(...(await pageAll<EventTxRow>(
          (a, b) => client.from('transactions').select(EVENT_TX_COLUMNS).eq('wallet_id', walletId).in('id', ids.slice(i, i + ID_CHUNK)).order('id').range(a, b).returns<EventTxRow[]>(),
          'Could not load spending. Please try again.',
        )))
      }
      return out
    },
    /** The wallet's expenses dated from..to (both included), newest first: one month of the Add expense picker. */
    pickable(walletId: string, from: string, to: string): Promise<PickRow[]> {
      return pageAll<PickRow>(
        (a, b) => client.from('transactions').select(PICK_COLUMNS).eq('wallet_id', walletId).eq('type', 'expense').gte('date', from).lte('date', to).order('date', { ascending: false }).order('id').range(a, b).returns<PickRow[]>(),
        'Could not load expenses. Please try again.',
      )
    },
    /** `previous` makes this the next event of that one ("Create next"): the server checks it ended, repeats and has no next yet. `today` is the device's local date. */
    async create(walletId: string, v: ParsedEvent, previous?: { eventId: string; today: string }): Promise<string> {
      const { data, error } = await client.rpc('create_event', { p_wallet_id: walletId, ...payload(v), ...(previous ? { p_previous_event_id: previous.eventId, p_today: previous.today } : {}) })
      if (error) fail(writeMessage(error, 'Could not create the event. Please try again.'), error)
      return data as string
    },
    async update(id: string, v: ParsedEvent): Promise<void> {
      // The form always sends the whole cover and repeat ('none' turns the repeat off), so an edit never leaves a stale value behind.
      const { error } = await client.rpc('update_event', { p_event_id: id, ...payload(v), p_repeat_kind: v.repeat ? v.repeat.kind : 'none' })
      if (error) fail(writeMessage(error, 'Could not save the event. Please try again.'), error)
    },
    /** Sets the end date to `today` (the device's local date). Active events only. */
    async endNow(id: string, today: string): Promise<void> {
      const { error } = await client.rpc('end_event_now', { p_event_id: id, p_today: today })
      if (error) fail(writeMessage(error, 'Could not end the event. Please try again.'), error)
    },
    /** Count the expense toward this event; one added to another event moves here. Online only, never queued. */
    async addExpense(eventId: string, transactionId: string): Promise<void> {
      const { error } = await client.rpc('add_event_expense', { p_event_id: eventId, p_transaction_id: transactionId })
      if (error) fail(adjustMessage(error, 'Could not add the expense. Please try again.'), error)
    },
    /** Take the expense out of the event (and so out of every event). */
    async excludeExpense(eventId: string, transactionId: string): Promise<void> {
      const { error } = await client.rpc('exclude_event_expense', { p_event_id: eventId, p_transaction_id: transactionId })
      if (error) fail(adjustMessage(error, 'Could not exclude the expense. Please try again.'), error)
    },
    /**
     * The transaction form's Event choice: one declarative call that sets the expense's event state, safe to replay (spec 12.2, 14).
     * Errors are EventError with the raw error as `cause` (the sync engine classifies it); a refusal message is safe to show.
     */
    async setChoice(c: ChoiceCall): Promise<ChoiceResult> {
      const { data, error } = await client.rpc('set_event_choice', {
        p_wallet_id: c.walletId, p_transaction_id: c.transactionId, p_choice: c.choice, p_event_id: c.eventId, p_date_event_id: c.dateEventId, p_base_added_to: c.baseAddedTo, p_base_excluded: c.baseExcluded,
      })
      if (error) fail((error as { code?: string }).code === NOT_AN_EXPENSE_CODE ? CHOICE_NOT_EXPENSE : adjustMessage(error, 'Could not change the event. Please try again.'), error)
      const r = data as string
      return r === 'APPLIED' || r === 'UNCHANGED' || r === 'CONFLICT' || r === 'GONE' ? r : fail('Could not change the event. Please try again.', new Error(`unexpected set_event_choice result ${String(r)}`))
    },
    /** Remove (undo an add) and Include again (undo an exclusion). */
    async removeAdjustment(eventId: string, transactionId: string): Promise<void> {
      const { error } = await client.rpc('remove_event_adjustment', { p_event_id: eventId, p_transaction_id: transactionId })
      if (error) fail(adjustMessage(error, 'Could not change the expense. Please try again.'), error)
    },
    /** Owner only: allow or stop a member adjusting event expenses. */
    async setAdjuster(walletId: string, userId: string, allowed: boolean): Promise<void> {
      const { error } = await client.rpc('set_event_adjuster', { p_wallet_id: walletId, p_user_id: userId, p_allowed: allowed })
      if (error) {
        const code = (error as { code?: string }).code
        fail(code === '42501' ? 'Only the wallet owner can allow members to adjust event expenses.' : code === 'P0002' ? 'That person is no longer a member of this wallet.' : 'Could not change the permission. Please try again.', error)
      }
    },
    /**
     * A message that names the event(s) whose cover (or category limit) uses this account or category, for a refused delete (23503), or null
     * when none does. Spec 12.2.
     */
    async inUseMessage(kind: 'account' | 'category', id: string): Promise<string | null> {
      const ids: string[] = []
      const cover = await client.from(kind === 'account' ? 'event_cover_accounts' : 'event_cover_categories').select('event_id').eq(kind === 'account' ? 'account_id' : 'category_id', id).returns<{ event_id: string }[]>()
      if (cover.data) ids.push(...cover.data.map((r) => r.event_id))
      if (kind === 'category') {
        const limits = await client.from('event_category_limits').select('event_id').eq('category_id', id).returns<{ event_id: string }[]>()
        if (limits.data) ids.push(...limits.data.map((r) => r.event_id))
      }
      if (ids.length === 0) return null
      const { data } = await client.from('events').select('name').in('id', [...new Set(ids)]).order('start_date').returns<{ name: string }[]>()
      if (!data || data.length === 0) return null
      const names = data.map((e) => `"${e.name}"`)
      const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      const many = names.length > 1
      return `The ${many ? 'events' : 'event'} ${list} ${many ? 'use' : 'uses'} this ${kind}${kind === 'account' ? ' in the cover' : ' (in the cover or as a category limit)'}, so it cannot be deleted. Change ${many ? 'them' : 'the event'} first.`
    },
    /** Removes the event and its category limits only; never a transaction. */
    async remove(id: string): Promise<void> {
      const { error } = await client.rpc('delete_event', { p_event_id: id })
      if (error) fail(writeMessage(error, 'Could not delete the event. Please try again.'), error)
    },
  }
}

