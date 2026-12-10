import { describe, expect, it } from 'vitest'
import { formatPeso, TOO_SMALL } from '../../domain/finance'
import {
  handledPayments, installmentMarker, installmentPrefill, installmentPrefillNote, LOAN_INTEREST_LABEL, loanPreviewText, parseLoanForm, planAmortization, planAmounts, planProgress, planRate, PLAN_COLUMNS,
  type InstallmentPlan,
} from './installments'

const loanPlan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'p1', wallet_id: 'w1', account_id: 'car', pay_from_account_id: 'cash', principal_minor: 10_000_000, fee_minor: 0, payment_count: 12, first_payment_date: '2026-12-15', note: 'Car',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', annual_rate_bp: 1200, interest_category_id: 'int', ...o,
})
const accounts = [{ id: 'car', name: 'Car loan', type: 'loan' }, { id: 'cash', name: 'Cash', type: 'cash' }]
const form = (o: Partial<Parameters<typeof parseLoanForm>[0]> = {}) => ({ accountId: 'car', principal: '100000', count: '12', firstDate: '2026-12-15', payFromId: '', note: '', rate: '12', interestCategoryId: 'int', ...o })

describe('loan plans with a rate (spec 9.5)', () => {
  it('pay their amortized amounts; Remaining includes the interest still scheduled', () => {
    const p = loanPlan()
    expect(planAmounts(p)).toEqual([...Array(11).fill(888_488), 888_485])
    expect(planProgress(p, handledPayments([{ installment_plan_id: 'p1', installment_number: 1 }], [])).left).toBe(10_661_853 - 888_488)
  })
  it('a plan without a rate (or from an old snapshot without the field) keeps the plain schedule', () => {
    const old = loanPlan({ annual_rate_bp: undefined, interest_category_id: undefined, principal_minor: 1_000_000, payment_count: 3 })
    expect(planRate(old)).toBe(0)
    expect(planAmortization(old)).toBeNull()
    expect(planAmounts(old)).toEqual([333_333, 333_333, 333_334])
    expect(planAmounts(loanPlan({ annual_rate_bp: 0, interest_category_id: null, principal_minor: 1_000_000, payment_count: 3 }))).toEqual([333_333, 333_333, 333_334])
  })
  it('loads the rate and category with the plan', () => expect(PLAN_COLUMNS).toMatch(/annual_rate_bp, interest_category_id, interest_method$/))
})

describe('parseLoanForm with a rate', () => {
  it('parses the rate and keeps the category', () => {
    const r = parseLoanForm(form({ rate: '12.5' }), 'id1')
    expect(r).toMatchObject({ ok: true, value: { rateBp: 1250, interestCategoryId: 'int', principal: 10_000_000, count: 12, fee: 0 } })
  })
  it('no rate means rate 0 and no category, even when one was picked', () => {
    expect(parseLoanForm(form({ rate: '' }), 'id1')).toMatchObject({ ok: true, value: { rateBp: 0, interestCategoryId: null } })
    expect(parseLoanForm(form({ rate: '0' }), 'id1')).toMatchObject({ ok: true, value: { rateBp: 0, interestCategoryId: null } })
  })
  it('refuses a bad rate, a missing category and a schedule that is too small', () => {
    expect(parseLoanForm(form({ rate: '100.5' }), 'id1')).toMatchObject({ ok: false, error: expect.stringMatching(/interest rate/) })
    expect(parseLoanForm(form({ rate: 'abc' }), 'id1')).toMatchObject({ ok: false })
    expect(parseLoanForm(form({ interestCategoryId: '' }), 'id1')).toEqual({ ok: false, error: 'Choose a category for the interest.' })
    expect(parseLoanForm(form({ principal: '0.01', count: '2' }), 'id1')).toEqual({ ok: false, error: TOO_SMALL })
  })
  it('the usual loan checks still come first', () => {
    expect(parseLoanForm(form({ count: '361' }), 'id1')).toEqual({ ok: false, error: 'Number of payments must be 2 to 360.' })
    expect(parseLoanForm(form({ count: '1234' }), 'id1')).toMatchObject({ ok: false })
  })
})

describe('preview, prefill and labels', () => {
  it('previews the payments, total and interest', () => {
    expect(loanPreviewText(10_000_000, 1200, 12, formatPeso)).toBe('11 payments of ₱8,884.88, then ₱8,884.85 (total ₱106,618.53, interest ₱6,618.53)')
    expect(loanPreviewText(1_000_000, 0, 3, formatPeso)).toBe('2 payments of ₱3,333.33, then ₱3,333.34 (total ₱10,000.00)')
    expect(loanPreviewText(1, 1200, 2, formatPeso)).toBeNull()
  })
  it('the confirm prefill carries the scheduled interest and principal part, and its note says how interest is recorded', () => {
    const f = installmentPrefill(loanPlan(), 1, accounts)
    expect(f).toMatchObject({ amount: '8884.88', interest: 100_000, principalPart: 788_488 })
    expect(installmentPrefillNote(f, formatPeso)).toBe(
      'Confirming payment 1 of 12 for Car loan: Car. ₱1,000.00 interest + ₱7,884.88 principal. The interest is recorded as an expense on the loan when this payment is saved (offline: when it syncs). Change the source, amount, date or note if this one differs.',
    )
    const plain = installmentPrefill(loanPlan({ annual_rate_bp: 0, interest_category_id: null }), 1, accounts)
    expect(plain.interest).toBeUndefined()
    expect(installmentPrefillNote(plain, formatPeso)).not.toMatch(/interest/)
  })
  it('labels the interest expense', () => {
    expect(installmentMarker({ id: 't1', interest_for_transaction_id: 'pay' }, [loanPlan()], accounts)).toBe(LOAN_INTEREST_LABEL)
    expect(installmentMarker({ id: 't1', interest_for_transaction_id: null }, [loanPlan()], accounts)).toBeNull()
  })
})
