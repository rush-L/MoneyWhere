// Loan follow-ups (spec 9.5): add-on interest, extra and early payments, terms up to 360. Pure helpers only. All amounts are made up.
import { describe, expect, it } from 'vitest'
import { EXTRA_REST_TOO_SMALL, EXTRA_TOO_LARGE, formatPeso, loanSchedule } from '../../domain/finance'
import {
  canRecordExtra, classifyPayments, EXTRA_QUEUED, extraPreviewText, handledPayments, installmentMarker, installmentsLeftByAccount, loanPreviewText, parseExtraForm, parseLoanForm, paymentStatus, planAmortization, planAmounts, planOwed, planProgress, planSchedule,
  progressText, serverHandled, sortedExtras, PAYMENT_STATUS_LABEL, type InstallmentPlan, type LoanExtraRow, type PaymentLink,
} from './installments'

const extra = (id: string, after: number, amount: number, o: Partial<LoanExtraRow> = {}): LoanExtraRow => ({ id, transaction_id: `tx-${id}`, after_payment: after, amount_minor: amount, created_at: '2026-12-01T00:00:00+00:00', created_by: 'me', ...o })
const loan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'p1', wallet_id: 'w1', account_id: 'car', pay_from_account_id: 'cash', principal_minor: 10_000_000, fee_minor: 0, payment_count: 12, first_payment_date: '2026-12-15', note: 'Car',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', annual_rate_bp: 1200, interest_category_id: 'int', ...o,
})
const accounts = [{ id: 'car', name: 'Car loan', type: 'loan' }, { id: 'cash', name: 'Cash', type: 'cash' }, { id: 'visa', name: 'Visa', type: 'credit_card' }]
const links = (planId: string, ...n: number[]): PaymentLink[] => n.map((x) => ({ installment_plan_id: planId, installment_number: x }))
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)

describe('one schedule helper', () => {
  it('a card plan without a rate keeps the equal split of principal + fee', () => {
    const card = loan({ account_id: 'visa', annual_rate_bp: undefined, interest_category_id: undefined, principal_minor: 1_000_000, fee_minor: 30_000, payment_count: 3 })
    expect(planAmounts(card)).toEqual([343_333, 343_333, 343_334])
    expect(planAmortization(card)).toBeNull()
  })
  it('a 360-payment loan works for each method and sums to the principal plus interest', () => {
    for (const method of ['annuity', 'add_on'] as const) {
      const p = loan({ payment_count: 360, interest_method: method, principal_minor: 500_000_000 })
      const amounts = planAmounts(p)
      expect(amounts).toHaveLength(360)
      expect(sum(amounts)).toBe(loanSchedule({ principal: 500_000_000, rateBp: 1200, count: 360, method }).total)
    }
    const plain = loan({ payment_count: 360, annual_rate_bp: 0, interest_category_id: null, principal_minor: 3_600_001 })
    expect(planAmounts(plain)).toHaveLength(360)
    expect(sum(planAmounts(plain))).toBe(3_600_001)
  })
  it('an add-on plan pays the spec example', () => {
    const p = loan({ principal_minor: 10_000_000, interest_method: 'add_on' })
    const amounts = planAmounts(p)
    expect(amounts.slice(0, 11).every((a) => a === 933_333)).toBe(true)
    expect(amounts[11]).toBe(933_337)
    expect(planAmortization(p)!.reduce((s, r) => s + r.interest, 0)).toBe(1_200_000)
  })
  it('an old snapshot without the new fields behaves as before', () => {
    expect(planAmounts(loan())).toEqual([...Array(11).fill(888_488), 888_485])
  })
  it('extras recalculate the rest and keep the term (sorted by position, time, id)', () => {
    const p = loan({ extras: [extra('b', 3, 100_000, { created_at: '2026-12-02T00:00:00+00:00' }), extra('a', 3, 50_000), extra('z', 0, 200_000)] })
    expect(sortedExtras(p).map((x) => x.id)).toEqual(['z', 'a', 'b'])
    const rows = planAmortization(p)!
    expect(rows).toHaveLength(12)
    expect(rows[0]!.payment).toBeLessThan(888_488)
    expect(planAmounts(p)).toEqual(loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 0, amount: 200_000 }, { after: 3, amount: 50_000 }, { after: 3, amount: 100_000 }] }).rows.map((r) => r.payment))
  })
  it('a snapshot that cannot be computed falls back instead of throwing', () => {
    const bad = loan({ extras: [extra('x', 0, 99_999_999)] })
    expect(() => planAmounts(bad)).not.toThrow()
    expect(planAmounts(bad)).toHaveLength(12)
    expect(planAmortization(bad)).toBeNull()
  })
})

describe('payoff: a paid-off row is never due, upcoming, listed or counted', () => {
  const paidOff = loan({ extras: [extra('x', 3, loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[2]!.balance)] })
  const handled = handledPayments(links('p1', 1, 2, 3), [])
  it('its later payments are 0 and the plan is completed, paid off', () => {
    expect(planAmounts(paidOff).slice(3)).toEqual(Array(9).fill(0))
    const g = planProgress(paidOff, handled)
    expect(g).toMatchObject({ state: 'completed', paidOff: true, handled: 3, left: 0, next: null })
    expect(progressText(g, formatPeso)).toBe('Paid off early · 3 of 12 payments')
    expect(planSchedule(paidOff).notNeededRows.slice(3).every(Boolean)).toBe(true)
  })
  it('classifyPayments lists nothing, far in the future or overdue', () => {
    expect(classifyPayments([paidOff], handled, '2027-01-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
    expect(classifyPayments([paidOff], handled, '2030-01-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
  })
  it('does not count in Installments left, and an ordinary plan does', () => {
    expect(installmentsLeftByAccount([paidOff], handled).size).toBe(0)
    expect(installmentsLeftByAccount([loan()], new Set()).get('car')).toBeGreaterThan(0)
  })
  it('a payoff before any payment is paid off at 0 of 12', () => {
    const p = loan({ extras: [extra('x', 0, 10_000_000)] })
    expect(planProgress(p, new Set())).toMatchObject({ state: 'completed', paidOff: true, handled: 0 })
  })
  it('paymentStatus: Paid off for an unrecorded 0 row, Recorded wins', () => {
    expect(paymentStatus(paidOff, '2027-06-15', false, '2026-12-10', true, true)).toBe('paid_off')
    expect(paymentStatus(paidOff, '2027-06-15', true, '2026-12-10', true, true)).toBe('recorded')
    expect(PAYMENT_STATUS_LABEL.paid_off).toBe('Paid off')
  })
  it('an ordinary card plan with 0 amounts (total below the count) is not treated as paid off', () => {
    const card = loan({ account_id: 'visa', annual_rate_bp: undefined, principal_minor: 5, payment_count: 12 })
    expect(planProgress(card, new Set()).paidOff).toBe(false)
  })
})

describe('parseLoanForm: 360 payments and the method', () => {
  const form = (o: Partial<Parameters<typeof parseLoanForm>[0]> = {}) => ({ accountId: 'car', principal: '100000', count: '12', firstDate: '2026-12-15', payFromId: '', note: '', rate: '12', interestCategoryId: 'int', ...o })
  it('accepts 2 to 360 and refuses 1 and 361', () => {
    for (const count of ['2', '60', '61', '360']) expect(parseLoanForm(form({ count }), 'i')).toMatchObject({ ok: true, value: { count: Number(count) } })
    for (const count of ['1', '361', '1000', 'x']) expect(parseLoanForm(form({ count }), 'i')).toEqual({ ok: false, error: 'Number of payments must be 2 to 360.' })
    expect(parseLoanForm(form({ count: '120', rate: '' }), 'i')).toMatchObject({ ok: true, value: { count: 120, rateBp: 0 } })
  })
  it('add_on only with a rate; default annuity', () => {
    expect(parseLoanForm(form(), 'i')).toMatchObject({ ok: true, value: { interestMethod: 'annuity' } })
    expect(parseLoanForm(form({ method: 'add_on' }), 'i')).toMatchObject({ ok: true, value: { interestMethod: 'add_on' } })
    expect(parseLoanForm(form({ method: 'add_on', rate: '' }), 'i')).toMatchObject({ ok: true, value: { interestMethod: 'annuity', rateBp: 0 } })
  })
  it('validates with the add-on rules (principal smaller than the count)', () => {
    expect(parseLoanForm(form({ method: 'add_on', principal: '0.05', count: '12' }), 'i')).toMatchObject({ ok: false, error: expect.stringMatching(/too small/) })
  })
  it('previews, with ", add-on" for add-on (spec example) and no limit of 60', () => {
    expect(loanPreviewText(10_000_000, 1200, 12, formatPeso, 'add_on')).toBe('11 payments of ₱9,333.33, then ₱9,333.37 (total ₱112,000.00, interest ₱12,000.00, add-on)')
    expect(loanPreviewText(10_000_000, 1200, 12, formatPeso)).not.toMatch(/add-on/)
    expect(loanPreviewText(10_000_000, 0, 12, formatPeso, 'add_on')).not.toMatch(/add-on/)
    expect(loanPreviewText(10_000_000, 0, 120, formatPeso)).toMatch(/^119 payments of ₱833\.33, then ₱[\d,.]+ \(total ₱100,000\.00\)$/)
    expect(loanPreviewText(10_000_000, 1200, 360, formatPeso)).not.toBeNull()
  })
})

describe('marker', () => {
  it('labels the transfer of an extra payment of a known plan', () => {
    const p = loan({ extras: [extra('x', 0, 1000)] })
    expect(installmentMarker({ id: 'tx-x' }, [p], accounts)).toBe('Extra payment · Car')
    expect(installmentMarker({ id: 'other' }, [p], accounts)).toBeNull()
    expect(installmentMarker({ id: 'tx-x' }, undefined, accounts)).toBeNull()
  })
})

describe('extra payment helpers', () => {
  it('serverHandled follows the contiguous rule', () => {
    expect(serverHandled('p1', [])).toEqual({ k: 0, missing: null })
    expect(serverHandled('p1', links('p1', 1, 2, 3))).toEqual({ k: 3, missing: null })
    expect(serverHandled('p1', links('p1', 1, 3, 4))).toEqual({ k: 3, missing: 2 })
    expect(serverHandled('p1', [...links('p1', 2), ...links('other', 1)])).toEqual({ k: 1, missing: 1 })
  })
  it('planOwed: principal before any payment, the balance after k, minus extras placed there', () => {
    expect(planOwed(loan(), 0)).toBe(10_000_000)
    const bal3 = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[2]!.balance
    expect(planOwed(loan(), 3)).toBe(bal3)
    expect(planOwed(loan({ extras: [extra('x', 3, 1_000)] }), 3)).toBe(bal3 - 1_000)
  })
  it('parseExtraForm', () => {
    const ctx = { owed: 500_000, accounts }
    const ok = { amount: '1000', fromId: 'cash', date: '2026-12-10', note: ' hi ' }
    expect(parseExtraForm(ok, ctx)).toEqual({ ok: true, value: { amount: 100_000, fromAccountId: 'cash', date: '2026-12-10', note: 'hi' } })
    expect(parseExtraForm({ ...ok, amount: '5000' }, ctx)).toMatchObject({ ok: true })
    expect(parseExtraForm({ ...ok, amount: '5000.01' }, ctx)).toEqual({ ok: false, error: EXTRA_TOO_LARGE })
    expect(parseExtraForm({ ...ok, amount: '0' }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, amount: 'abc' }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, fromId: '' }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, fromId: 'visa' }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, date: '2026-02-30' }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, note: 'x'.repeat(201) }, ctx)).toMatchObject({ ok: false })
    expect(parseExtraForm({ ...ok, note: '' }, ctx)).toMatchObject({ ok: true, value: { note: null } })
  })
  it('extraPreviewText: the new payments and the interest saved', () => {
    const t = extraPreviewText(loan(), 2, 2_000_000, 'lower', formatPeso)!
    expect(t).toMatch(/^Then 9 payments of ₱[\d,.]+, then ₱[\d,.]+ \(interest ₱[\d,.]+ less than before\)\.$/)
    const before = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 })
    const after = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 2, amount: 2_000_000 }] })
    expect(t).toContain(`interest ${formatPeso(before.totalInterest - after.totalInterest)} less`)
  })
  it('extraPreviewText: all equal payments, payoff, no rate, refusals, invalid', () => {
    const plain = loan({ annual_rate_bp: 0, interest_category_id: null, principal_minor: 1_200_000 })
    expect(extraPreviewText(plain, 0, 120_000, 'lower', formatPeso)).toBe('Then 12 payments of ₱900.00.')
    expect(extraPreviewText(plain, 0, 1, 'lower', formatPeso)).toBe('Then 11 payments of ₱999.99, then ₱1,000.10.')
    const owed = planOwed(loan(), 5)
    expect(extraPreviewText(loan(), 5, owed, 'lower', formatPeso)).toBe('This pays off the loan. The 7 remaining payments are no longer due.')
    expect(extraPreviewText(loan(), 5, owed + 1, 'lower', formatPeso)).toBeNull()
    expect(extraPreviewText(loan(), 5, 0, 'lower', formatPeso)).toBeNull()
    expect(extraPreviewText(loan({ principal_minor: 1200, annual_rate_bp: 0, interest_category_id: null }), 0, 1195, 'lower', formatPeso)).toBe(EXTRA_REST_TOO_SMALL)
  })
  describe('canRecordExtra', () => {
    const p = loan()
    it('allows a loan with the contiguous payments handled', () => {
      expect(canRecordExtra(p, accounts, links('p1', 1, 2), [])).toBeNull()
      expect(canRecordExtra(p, accounts, [], [])).toBeNull()
    })
    it('gives the reason otherwise', () => {
      expect(canRecordExtra(loan({ account_id: 'visa' }), accounts, [], [])).toMatch(/loan schedules/)
      expect(canRecordExtra(loan({ ended_at: '2026-12-01T00:00:00Z' }), accounts, [], [])).toBe('This plan has ended.')
      expect(canRecordExtra(p, accounts, links('p1', ...Array.from({ length: 12 }, (_, i) => i + 1)), [])).toMatch(/already recorded/)
      expect(canRecordExtra(loan({ extras: [extra('x', 0, 10_000_000)] }), accounts, [], [])).toBe('This loan is already paid off.')
      expect(canRecordExtra(p, accounts, links('p1', 1, 3), [])).toBe('Record payment 2 first.')
    })
    it('a queued confirmation of the plan in any status blocks it; other plans and other ops do not', () => {
      const q = (planId: string, status: string, op: 'CREATE' | 'UPDATE' = 'CREATE') => ({ op, status, payload: { installment_plan_id: planId, installment_number: 2 } as never })
      for (const status of ['PENDING', 'FAILED', 'BLOCKED', 'CONFLICT', 'SYNCING']) expect(canRecordExtra(p, accounts, links('p1', 1), [q('p1', status)])).toBe(EXTRA_QUEUED)
      expect(canRecordExtra(p, accounts, links('p1', 1), [q('other', 'PENDING')])).toBeNull()
      expect(canRecordExtra(p, accounts, links('p1', 1), [q('p1', 'PENDING', 'UPDATE')])).toBeNull()
    })
  })
})
