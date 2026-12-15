import type { SupabaseClient } from '@supabase/supabase-js'
import { CARD_TERMS_CODE, WALLET_ARCHIVED_CODE } from '../offline/sync/errors'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { CARD_TERMS_COLUMNS, CARD_TX_COLUMNS, type CardSnapshot, type CardTermsRow, type CardTx, type InterestSkip } from './cards'

/** Message is always safe to show to the user. */
export class CardError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[cards]', err)
  throw new CardError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would change a statement
const code = (e: unknown) => (e as { code?: string } | null)?.code
const SKIP_TAKEN_CODE = 'MWC02' // the database refuses Not charged when an interest expense is linked
export const INTEREST_ALREADY_RECORDED = 'This interest charge was already recorded.'
const DENIED = 'Only the wallet owner can change card terms.'

export function createCardService(client: SupabaseClient) {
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
    /**
     * Terms, Not charged marks and every transaction of the cards with terms, all together (all-or-nothing, so a half-loaded
     * snapshot never shows a statement or a charge that is wrong). RLS limits rows to the caller's wallets.
     */
    listTerms(walletId: string): Promise<CardTermsRow[]> {
      return pageAll<CardTermsRow>((a, b) => client.from('card_terms').select(CARD_TERMS_COLUMNS).eq('wallet_id', walletId).order('account_id').range(a, b).returns<CardTermsRow[]>(), 'Could not load card terms. Please try again.')
    },
    listSkips(walletId: string): Promise<InterestSkip[]> {
      return pageAll<InterestSkip>((a, b) => client.from('card_interest_skips').select('account_id, statement_date').eq('wallet_id', walletId).order('statement_date').order('account_id').range(a, b).returns<InterestSkip[]>(), 'Could not load card terms. Please try again.')
    },
    async load(walletId: string): Promise<CardSnapshot> {
      const [terms, skips] = await Promise.all([this.listTerms(walletId), this.listSkips(walletId)])
      if (terms.length === 0) return { terms, skips, txs: [] }
      const ids = terms.map((t) => t.account_id).join(',')
      const txs = await pageAll<CardTx>(
        (a, b) => client.from('transactions').select(CARD_TX_COLUMNS).eq('wallet_id', walletId).or(`account_id.in.(${ids}),destination_account_id.in.(${ids})`).order('date').order('id').range(a, b).returns<CardTx[]>(),
        'Could not load card statements. Please try again.',
      )
      return { terms, skips, txs: txs.map((t) => ({ ...t, amount_minor: Number(t.amount_minor) })) }
    },
    /** Sets or changes the card's terms (owner only; RLS decides). */
    async save(accountId: string, v: Omit<CardTermsRow, 'account_id'>, exists: boolean): Promise<void> {
      const { data, error } = exists
        ? await client.from('card_terms').update(v).eq('account_id', accountId).select('account_id')
        : await client.from('card_terms').insert({ account_id: accountId, ...v }).select('account_id')
      if (code(error) === CARD_TERMS_CODE) fail('Card terms need a credit card with a due day. Set the due day first.', error)
      if (error) fail(code(error) === '42501' ? DENIED : 'Could not save the card terms. Please try again.', error)
      if (!data || data.length === 0) fail(DENIED, 'no rows written')
    },
    /** Turns card terms off. Recorded interest expenses are never changed. */
    async remove(accountId: string): Promise<void> {
      const { data, error } = await client.from('card_terms').delete().eq('account_id', accountId).select('account_id')
      if (error) fail('Could not turn off the card terms. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
    /** Not charged: marks one charge handled without recording money. Any member may. Already marked counts as done. */
    async skip(accountId: string, statementDate: string): Promise<void> {
      const { error } = await client.from('card_interest_skips').insert({ account_id: accountId, statement_date: statementDate })
      if (!error || code(error) === '23505') return
      fail(code(error) === SKIP_TAKEN_CODE ? INTEREST_ALREADY_RECORDED : code(error) === WALLET_ARCHIVED_CODE ? ARCHIVED_MESSAGE : 'Could not mark the interest as not charged. Please try again.', error)
    },
    async unskip(accountId: string, statementDate: string): Promise<void> {
      const { error } = await client.from('card_interest_skips').delete().eq('account_id', accountId).eq('statement_date', statementDate)
      if (error) fail(code(error) === WALLET_ARCHIVED_CODE ? ARCHIVED_MESSAGE : 'Could not undo. Please try again.', error)
    },
  }
}
