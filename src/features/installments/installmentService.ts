import type { SupabaseClient } from '@supabase/supabase-js'
import { CATEGORY_KIND_CODE, splitRefusal, WALLET_ARCHIVED_CODE } from '../offline/sync/errors'
import { ARCHIVED_MESSAGE } from '../wallets/wallet'
import { TOO_LARGE, TOO_SMALL } from '../../domain/finance'
import { inUseMessage, PLAN_COLUMNS, type InstallmentPlan, type InstallmentSnapshot, type NewPlan, type PaymentLink } from './installments'

/** Message is always safe to show to the user. */
export class InstallmentError extends Error {}

function fail(message: string, err: unknown): never {
  console.error('[installments]', err)
  throw new InstallmentError(message, { cause: err })
}

const PAGE = 1000 // PostgREST's default row cap; a silent cut-off would hide handled payments
const code = (e: unknown) => (e as { code?: string } | null)?.code
const text = (e: unknown) => `${(e as { message?: string } | null)?.message ?? ''}`
const DENIED = 'Only the person who created this plan, or the wallet owner, can change it.'
const CONNECTION = 'Could not reach the server. Installment plans can only be created and changed while online. Check your connection and try again.'

/** Database refusals (MW006 and friends) as a sentence the person can act on. Anything unknown keeps the generic message. */
export function createMessage(e: unknown): string {
  const c = code(e)
  const m = text(e)
  if (c === WALLET_ARCHIVED_CODE) return ARCHIVED_MESSAGE
  if (c === CATEGORY_KIND_CODE) return 'That category cannot be used here. Choose an expense category.'
  if (c === '23514' && m.includes('annual_rate')) return 'The interest rate must be 0.01% to 100%.'
  const split = splitRefusal(e)
  if (split) return `${split.message}. Nothing was saved. Change the split and try again.`
  if (c === '42501') return 'Only members of the wallet can create installment plans, and Who Paid must be a current member.'
  if (c === 'MW006') {
    if (m.includes('already in an installment plan')) return 'This expense is already in an installment plan.'
    if (m.includes('first payment')) return 'The first payment cannot be before the purchase.'
    if (m.includes('only an expense on this card')) return 'Only an expense on this credit card can start a plan. It may belong to another wallet or account, or it may have been deleted.'
    if (m.includes('plan id is already used')) return 'This plan was already created with different details. Close the form and start again.'
    if (m.includes('needs a credit card or loan')) return 'Installment plans are for Credit Card and Loan accounts.'
    if (m.includes('loan schedule has no purchase')) return 'A loan schedule has no purchase and no fee.'
    if (m.includes('needs a loan account')) return 'A loan schedule is for a Loan account.'
    if (m.includes('too small')) return TOO_SMALL
    if (m.includes('too large')) return TOO_LARGE
    if (m.includes('interest category') || m.includes('interest rate')) return 'An interest rate needs an interest category, and a schedule without a rate has none.'
  }
  if (c === '23503') return 'That category cannot be used here. Choose an expense category of this wallet.'
  if (c === '23514') return 'Check the amounts: the price plus the fee must be a valid amount, and there can be 2 to 60 payments.'
  return 'Could not create the installment plan. Nothing was saved. Please try again.'
}

export function createInstallmentService(client: SupabaseClient) {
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
    list(walletId: string): Promise<InstallmentPlan[]> {
      return pageAll<InstallmentPlan>(
        (a, b) => client.from('installment_plans').select(PLAN_COLUMNS).eq('wallet_id', walletId).order('created_at').order('id').range(a, b).returns<InstallmentPlan[]>(),
        'Could not load installment plans. Please try again.',
      )
    },
    /** The (plan, payment) pairs that already have a server transaction. Pairs only, never the history itself. */
    listLinks(walletId: string): Promise<PaymentLink[]> {
      return pageAll<PaymentLink>(
        (a, b) => client.from('transactions').select('installment_plan_id, installment_number').eq('wallet_id', walletId).not('installment_plan_id', 'is', null).order('installment_plan_id').order('installment_number').range(a, b).returns<PaymentLink[]>(),
        'Could not load installment payments. Please try again.',
      )
    },
    /** Plans and links together (all-or-nothing, so a half-loaded snapshot never marks a payment due that is handled). */
    async load(walletId: string): Promise<InstallmentSnapshot> {
      const [plans, planLinks] = await Promise.all([this.list(walletId), this.listLinks(walletId)])
      return { plans, planLinks }
    },
    /**
     * Creates the plan (and, on a card, the purchase and fee expenses) in ONE server call: all or nothing. The ids are the ones
     * in `a`, so a retry after a lost response finds the plan and returns it. Needs a connection; never queued.
     */
    async create(a: NewPlan): Promise<InstallmentPlan> {
      // A loan schedule (it carries rateBp, 0 included) goes through create_loan_schedule, which also takes the rate (spec 9.5).
      const { data, error } = a.rateBp !== undefined
        ? await client.rpc('create_loan_schedule', {
          p_plan_id: a.planId,
          p_account_id: a.accountId,
          p_principal_minor: a.principal,
          p_payment_count: a.count,
          p_first_payment_date: a.firstDate,
          p_annual_rate_bp: a.rateBp,
          p_interest_category_id: a.interestCategoryId ?? null,
          p_pay_from_account_id: a.payFromId,
          p_note: a.note,
        })
        : await client.rpc('create_installment_plan', {
        p_plan_id: a.planId,
        p_account_id: a.accountId,
        p_principal_minor: a.principal,
        p_payment_count: a.count,
        p_first_payment_date: a.firstDate,
        p_fee_minor: a.fee,
        p_pay_from_account_id: a.payFromId,
        p_note: a.note,
        p_existing_purchase_id: a.existingPurchaseId,
        p_new_purchase_id: a.newPurchase?.id ?? null,
        p_purchase_category_id: a.newPurchase?.categoryId ?? null,
        p_purchase_date: a.newPurchase?.date ?? null,
        p_purchase_note: a.newPurchase?.note ?? null,
        p_purchase_paid_by: a.newPurchase?.paidBy ?? null,
        p_fee_transaction_id: a.feeTransactionId,
        p_fee_category_id: a.feeCategoryId,
        p_purchase_split: a.purchaseSplit,
        p_fee_split: a.feeSplit,
        })
      if (error) fail(error.code === undefined || /fetch|network/i.test(error.message) ? CONNECTION : createMessage(error), error)
      return data as InstallmentPlan
    },
    /** Note and Pay from only (the schedule is fixed). RLS hides rows the caller cannot manage, so "no row updated" is a permission problem. */
    async update(id: string, v: { note: string | null; pay_from_account_id: string | null; interest_category_id?: string }): Promise<void> {
      const { data, error } = await client.from('installment_plans').update(v).eq('id', id).select('id')
      if (error) {
        const c = code(error)
        fail(
          c === CATEGORY_KIND_CODE || c === '23503' ? 'Choose an expense category of this wallet for the interest.' : c === '23514' ? 'Pay from must be a cash, e-wallet or bank account.' : 'Could not save the plan. Please try again.',
          error,
        )
      }
      if (data.length === 0) fail(DENIED, 'no rows updated')
    },
    /** End plan stamps the time on the server; Resume plan clears it. */
    async setEnded(id: string, ended: boolean): Promise<void> {
      const { data, error } = await client.from('installment_plans').update({ ended_at: ended ? new Date().toISOString() : null }).eq('id', id).select('id')
      if (error) fail(`Could not ${ended ? 'end' : 'resume'} the plan. Please try again.`, error)
      if (data.length === 0) fail(DENIED, 'no rows updated')
    },
    /** Deleting a plan never deletes or changes a transaction. */
    async remove(id: string): Promise<void> {
      const { data, error } = await client.from('installment_plans').delete().eq('id', id).select('id')
      if (error) fail('Could not delete the plan. Please try again.', error)
      if (data.length === 0) fail(DENIED, 'no rows deleted')
    },
    /** Plans that use this category for their interest (spec 9.5), as the message for a refused category delete; null = none or unknown. */
    async categoryInUseMessage(categoryId: string): Promise<string | null> {
      const { data, error } = await client.from('installment_plans').select('note').eq('interest_category_id', categoryId).order('created_at').returns<Pick<InstallmentPlan, 'note'>[]>()
      if (error || !data || data.length === 0) return null
      const names = data.slice(0, 3).map((p) => `"${p.note?.trim() || 'Loan schedule'}"`).join(', ') + (data.length > 3 ? ` and ${data.length - 3} more` : '')
      return `This category is the interest category of the loan ${data.length === 1 ? 'schedule' : 'schedules'} ${names}. Change ${data.length === 1 ? 'its' : 'their'} interest category first.`
    },
    /** Plans that block deleting an account (as its account or Pay from), as the message to show; null = none, or the lookup failed (the caller falls back). */
    async inUseMessage(accountId: string): Promise<string | null> {
      const { data, error } = await client.from('installment_plans').select('note').or(`account_id.eq.${accountId},pay_from_account_id.eq.${accountId}`).order('created_at').returns<Pick<InstallmentPlan, 'note'>[]>()
      if (error || !data || data.length === 0) return null
      return inUseMessage(data)
    },
  }
}
