import type { SupabaseClient } from '@supabase/supabase-js'
import type { SplitExpense, SplitShare, SplitMethod } from '../../domain/finance'
import { SETTLEMENT_COLUMNS, type Settlement, type SplitBaseline } from './split'

/** Message is always safe to show to the user. */
export class SplitError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[split]', err)
  throw new SplitError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would corrupt balances
const LOAD = 'Could not load balances. Please try again.'

interface TxPart {
  paid_by_user_id: string | null
  date?: string
  note?: string | null
  category_id?: string | null
  type?: 'expense' | 'income' | 'transfer'
}

interface SplitRow {
  transaction_id: string
  method: SplitMethod
  transactions: TxPart | TxPart[] | null
  shares: { user_id: string | null; amount_minor: number; percentage_bp: number | null }[]
}

const txOf = (t: SplitRow['transactions']) => (Array.isArray(t) ? t[0] : t)
const payerOf = (t: SplitRow['transactions']) => txOf(t)?.paid_by_user_id ?? null

/** Settlements and the split expenses behind balances. Writes need a connection (spec 14): nothing here is queued. */
export function createSplitService(client: SupabaseClient) {
  async function pageAll<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
    const all: T[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await read(from, from + PAGE - 1)
      if (error || !data) fail(LOAD, error)
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }
  return {
    /** Every split expense and income of the wallet (RLS limits rows to current members), with its type, payer and shares. */
    async expenses(walletId: string): Promise<SplitExpense[]> {
      const rows = await pageAll<SplitRow>((a, b) =>
        client.from('transaction_splits').select('transaction_id, method, transactions(paid_by_user_id, date, note, category_id, type), shares:transaction_split_shares(user_id, amount_minor, percentage_bp)').eq('wallet_id', walletId).order('transaction_id').range(a, b).returns<SplitRow[]>())
      return rows.map((r) => ({
        id: r.transaction_id,
        method: r.method,
        payer: payerOf(r.transactions),
        ...(txOf(r.transactions)?.type === 'expense' || txOf(r.transactions)?.type === 'income' ? { type: txOf(r.transactions)!.type as 'expense' | 'income' } : {}), // the direction of the debt (spec 9.6)
        ...(txOf(r.transactions)?.date ? { date: txOf(r.transactions)!.date } : {}), // the expense's date: the split notifications' open-since date (spec 16)
        ...(txOf(r.transactions)?.note ? { note: txOf(r.transactions)!.note } : {}), // the pairwise detail (spec 9.6)
        ...(txOf(r.transactions)?.category_id ? { category_id: txOf(r.transactions)!.category_id } : {}),
        shares: r.shares.map((s): SplitShare => ({ user_id: s.user_id, amount_minor: s.amount_minor, ...(r.method === 'percentage' ? { percentage_bp: s.percentage_bp } : {}) })),
      }))
    },
    /** Newest first. */
    settlements(walletId: string): Promise<Settlement[]> {
      return pageAll<Settlement>((a, b) => client.from('split_settlements').select(SETTLEMENT_COLUMNS).eq('wallet_id', walletId).order('date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(a, b).returns<Settlement[]>())
    },
    /** What the Dashboard, Balances and the transaction list need. All-or-nothing: a partial result would show wrong balances. */
    async baseline(walletId: string): Promise<SplitBaseline> {
      const [expenses, settlements] = await Promise.all([this.expenses(walletId), this.settlements(walletId)])
      return { expenses, settlements }
    },
    /** The server checks who may record it, the parties and the amount. The recorder is set by the database. */
    async record(walletId: string, v: { payer: string; receiver: string; amount_minor: number; date: string; note: string | null }): Promise<void> {
      const { error } = await client.rpc('record_settlement', { p_wallet_id: walletId, p_payer: v.payer, p_receiver: v.receiver, p_amount_minor: v.amount_minor, p_date: v.date, p_note: v.note })
      if (error) fail(error.code === '42501' ? 'You can only record a settlement you pay or receive, unless you are the wallet owner.' : error.code === '22023' ? 'Check the settlement: two different people of this wallet, an amount above zero, and a note of up to 200 characters.' : 'Could not record the settlement. Please try again.', error)
    },
    /** The recorder or the wallet owner (the database decides). RLS hides other rows, so "no row deleted" is reported as not allowed. */
    async remove(id: string): Promise<void> {
      const { data, error } = await client.from('split_settlements').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the settlement. Please try again.', error)
      if (data.length === 0) fail('Only the person who recorded this settlement, or the wallet owner, can delete it. It may also be gone already.', 'no rows deleted')
    },
  }
}

export type SplitService = ReturnType<typeof createSplitService>
