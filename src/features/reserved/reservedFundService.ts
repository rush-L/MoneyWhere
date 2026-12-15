import type { SupabaseClient } from '@supabase/supabase-js'
import type { SendFailure } from '../offline/sync/errors'
import { TRANSACTION_COLUMNS, type TransactionRow } from '../transactions/transaction'
import { accountInUseMessage, ALREADY_RESERVED, ENTRY_COLUMNS, FUND_COLUMNS, type FundEntry, type FundSkip, type FundsBaseline, type NewEntry, type NewFund, type ReservedFund } from './reserved'

/** Message is always safe to show to the user. */
export class ReservedFundError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[reserved funds]', err)
  throw new ReservedFundError(message, { cause: err })
}

const code = (e: unknown) => (e as { code?: string } | null)?.code
const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would understate what is spent from a fund
export const DENIED = 'Only the person who created this fund, or the wallet owner, can delete it.'
export const CREDIT_MESSAGE = 'A reserved fund must be held on a cash, e-wallet or bank account.'
export const ACCOUNT_LOCKED_MESSAGE = 'The account cannot change while expenses have been spent from this fund.'
export const LINK_TAKEN_MESSAGE = 'That wishlist item or event already has a reserved fund.'
export const ENTRY_FUND_GONE = 'This fund was deleted, so the entry was not recorded.'
export const ENTRY_INVALID = 'Check the entry: the amount, date or note is not valid.'
export const ENTRY_NOT_MEMBER = 'Only members of this wallet can reserve or release money.'

/** What add_fund_entry answers (spec 14): APPLIED and ALREADY_APPLIED are success, the rest write nothing. */
export type FundEntryOutcome = { status: 'APPLIED' | 'ALREADY_APPLIED' | 'FORBIDDEN' | 'FUND_GONE' | 'OCCURRENCE_TAKEN' }

/** The sentence for a refused entry, or null on success. */
export function entryRefusal(status: FundEntryOutcome['status']): string | null {
  switch (status) {
    case 'APPLIED':
    case 'ALREADY_APPLIED': return null
    case 'FUND_GONE': return ENTRY_FUND_GONE
    case 'FORBIDDEN': return ENTRY_NOT_MEMBER
    case 'OCCURRENCE_TAKEN': return ALREADY_RESERVED
    default: return 'Could not save the entry. Please try again.'
  }
}
const SKIP_REFUSED_CODE = 'MW010' // the database refuses a skip when a reserve entry is already linked to the occurrence

/** Database refusals as a sentence the person can act on. Anything unknown keeps the fallback. */
export function writeMessage(e: unknown, fallback: string): string {
  const { code, message, details } = (e ?? {}) as { code?: string; message?: string; details?: string }
  const text = `${message ?? ''} ${details ?? ''}`
  switch (code) {
    case 'MW008': return /linked expenses/.test(text) ? ACCOUNT_LOCKED_MESSAGE : CREDIT_MESSAGE
    case '23505': return LINK_TAKEN_MESSAGE
    case '23514': return 'Check the fund: the name, target, schedule and amounts are not valid, or it links to both a wishlist item and an event.'
    case '23503': return 'The account, wishlist item or event must belong to the fund\'s wallet.'
    case '42501': return 'You cannot change this fund, or the wishlist item or event belongs to another wallet.'
    default: return fallback
  }
}

/** Fund writes need a connection (spec 14): nothing here is queued. The database generates the ids. */
export function createReservedFundService(client: SupabaseClient) {
  async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, message: string): Promise<T[]> {
    const all: T[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await read(from, from + PAGE - 1)
      if (error || !data) fail(message, error)
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }
  const LOAD = 'Could not load reserved funds. Please try again.'

  return {
    /** Every fund of the wallet (RLS limits rows to current members). */
    list(walletId: string): Promise<ReservedFund[]> {
      return pageAll<ReservedFund>((a, b) => client.from('reserved_funds').select(FUND_COLUMNS).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<ReservedFund[]>(), LOAD)
    },
    listEntries(walletId: string): Promise<FundEntry[]> {
      return pageAll<FundEntry>((a, b) => client.from('reserved_fund_entries').select(ENTRY_COLUMNS).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<FundEntry[]>(), LOAD)
    },
    /** Every transaction of the wallet that carries a fund link (expenses spent from a fund). */
    listLinked(walletId: string): Promise<TransactionRow[]> {
      return pageAll<TransactionRow>((a, b) => client.from('transactions').select(TRANSACTION_COLUMNS).eq('wallet_id', walletId).not('reserved_fund_id', 'is', null).order('date').order('id').range(a, b).returns<TransactionRow[]>(), LOAD)
    },
    /** Skipped scheduled reserves of the wallet (RLS limits rows to current members). */
    listSkips(walletId: string): Promise<FundSkip[]> {
      return pageAll<FundSkip>((a, b) => client.from('reserved_fund_skips').select('fund_id, occurrence_date').eq('wallet_id', walletId).order('occurrence_date').order('fund_id').range(a, b).returns<FundSkip[]>(), 'Could not load skipped reserves. Please try again.')
    },
    /** What the Dashboard, Accounts, Wishlist and Events need: funds, entries, skips and linked expenses. All-or-nothing. */
    async baseline(walletId: string): Promise<FundsBaseline> {
      const [funds, entries, linked, skips] = await Promise.all([this.list(walletId), this.listEntries(walletId), this.listLinked(walletId), this.listSkips(walletId)])
      return { funds, entries, linked, skips }
    },
    /** Fund names of one wallet, for labelling its transactions. A failure is thrown for the caller to decide. */
    async names(walletId: string): Promise<Record<string, string>> {
      const rows = await pageAll<{ id: string; name: string }>((a, b) => client.from('reserved_funds').select('id, name').eq('wallet_id', walletId).order('id').range(a, b).returns<{ id: string; name: string }[]>(), 'Could not load fund names.')
      return Object.fromEntries(rows.map((r) => [r.id, r.name]))
    },
    /** Wishlist items of this wallet that already have a purchase (they cannot be bought twice). */
    async boughtItemIds(walletId: string): Promise<string[]> {
      const rows = await pageAll<{ wishlist_item_id: string }>((a, b) => client.from('transactions').select('wishlist_item_id').eq('wallet_id', walletId).eq('type', 'expense').not('wishlist_item_id', 'is', null).order('id').range(a, b).returns<{ wishlist_item_id: string }[]>(), LOAD)
      return rows.map((r) => r.wishlist_item_id)
    },
    async create(walletId: string, v: NewFund): Promise<string> {
      const { data, error } = await client.from('reserved_funds').insert({ wallet_id: walletId, ...v }).select('id').single<{ id: string }>()
      if (error) fail(writeMessage(error, 'Could not create the fund. Please try again.'), error)
      return data.id
    },
    /** RLS hides rows the caller cannot see, so "no row updated" is reported as a missing fund. */
    async update(id: string, v: NewFund): Promise<void> {
      const { data, error } = await client.from('reserved_funds').update(v).eq('id', id).select('id')
      if (error) fail(writeMessage(error, 'Could not save the fund. Please try again.'), error)
      if (data.length === 0) fail('This fund no longer exists, or you are not a member of the wallet.', 'no rows updated')
    },
    /**
     * The one write path for an entry (online and offline replay, spec 14): add_fund_entry with the entry's client UUID, so a replay
     * never writes a second entry. Outcomes are data; real failures are thrown raw ({code, message, status}) for the sync engine.
     */
    async entryMutate(m: { id: string; walletId: string; fundId: string; entry: NewEntry }): Promise<FundEntryOutcome> {
      const { data, error, status } = await client.rpc('add_fund_entry', {
        p_id: m.id, p_wallet_id: m.walletId, p_fund_id: m.fundId, p_kind: m.entry.kind, p_amount_minor: m.entry.amount_minor, p_entry_date: m.entry.entry_date, p_note: m.entry.note, p_occurrence_date: m.entry.occurrence_date ?? null,
      })
      if (error) throw { code: error.code, message: error.message, status } satisfies SendFailure
      return data as FundEntryOutcome
    },
    /**
     * Entries are never edited. A mistake is corrected by an opposite entry. `id` is made once by the caller (an offline item keeps
     * it). Throws ReservedFundError with the raw failure as `cause` (the caller queues on a network failure).
     */
    async addEntry(walletId: string, fundId: string, v: NewEntry, id: string = crypto.randomUUID()): Promise<void> {
      const fallback = v.kind === 'reserve' ? 'Could not reserve the money. Please try again.' : 'Could not release the money. Please try again.'
      const r = await this.entryMutate({ id, walletId, fundId, entry: v }).catch((e) => fail(/^(22|23)/.test(code(e) ?? '') ? ENTRY_INVALID : fallback, e))
      const message = entryRefusal(r.status)
      if (message) fail(message, r)
    },
    /** Marks one scheduled occurrence handled without reserving. Any member may. Already skipped counts as done. */
    async skip(fundId: string, date: string): Promise<void> {
      const { error } = await client.from('reserved_fund_skips').insert({ fund_id: fundId, occurrence_date: date })
      if (!error || code(error) === '23505') return
      fail(code(error) === SKIP_REFUSED_CODE ? ALREADY_RESERVED : 'Could not skip this reserve. Please try again.', error)
    },
    async unskip(fundId: string, date: string): Promise<void> {
      const { error } = await client.from('reserved_fund_skips').delete().eq('fund_id', fundId).eq('occurrence_date', date)
      if (error) fail('Could not undo the skip. Please try again.', error)
    },
    /** Removes the fund and its entries only; never a transaction. Creator or wallet owner only (the database decides). */
    async remove(id: string): Promise<void> {
      const { data, error } = await client.from('reserved_funds').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the fund. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
    /** The message for deleting an account that a fund is held on; it names the fund. null when none (or unreadable). */
    async inUseMessage(accountId: string): Promise<string | null> {
      const { data, error } = await client.from('reserved_funds').select('name').eq('account_id', accountId).order('created_at').returns<Pick<ReservedFund, 'name'>[]>()
      if (error || !data || data.length === 0) return null
      return accountInUseMessage(data)
    },
  }
}

