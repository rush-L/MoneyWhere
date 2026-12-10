import { describe, expect, it } from 'vitest'
import { formatPeso } from '../../domain/finance'
import {
  canConvertToPlan, canManagePlan, classifyPayments, defaultFirstPayment, handledPayments, inUseMessage, installmentLinkError, installmentMarker, installmentPrefill, installmentsLeftByAccount, isInstallmentPrefill,
  parseLoanForm, parsePlanForm, paymentAmounts, paymentDates, paymentKey, paymentStatus, paymentTitle, planProgress, planTitle, previewText, progressText, withInstallmentLink,
  type InstallmentPlan, type PaymentLink,
} from './installments'

const plan = (o: Partial<InstallmentPlan> & { id: string }): InstallmentPlan => ({
  wallet_id: 'w1', account_id: 'visa', pay_from_account_id: null, principal_minor: 1000000, fee_minor: 30000, payment_count: 3, first_payment_date: '2026-11-15', note: 'Laptop',
  purchase_transaction_id: 'tp', fee_transaction_id: 'tf', ended_at: null, created_by: 'me', ...o,
})
const accounts = [
  { id: 'visa', name: 'Visa', type: 'credit_card' },
  { id: 'car', name: 'Car loan', type: 'loan' },
  { id: 'cash', name: 'Cash', type: 'cash' },
]
const link = (planId: string, n: number): PaymentLink => ({ installment_plan_id: planId, installment_number: n })
const created = (planId: string, n: number, op: 'CREATE' | 'UPDATE' | 'DELETE' = 'CREATE') => ({ op, payload: { installment_plan_id: planId, installment_number: n } as never })

describe('payment amounts', () => {
  it('splits the total, rounds down, and puts the remainder on the last payment (spec 9.5 example)', () => {
    expect(paymentAmounts(1030000, 3)).toEqual([343333, 343333, 343334])
  })
  it('sums to the total exactly for any count, including N = 2 and N = 60', () => {
    for (const total of [1, 59, 60, 61, 100, 999999, 1030001, 9007199254740991]) {
      for (const n of [2, 3, 7, 12, 59, 60]) {
        if (total < 1) continue
        const a = paymentAmounts(total, n)
        expect(a).toHaveLength(n)
        expect(a.reduce((s, x) => s + x, 0)).toBe(total)
        expect(a.every((x) => Number.isSafeInteger(x))).toBe(true)
      }
    }
    expect(paymentAmounts(1000, 2)).toEqual([500, 500])
    expect(paymentAmounts(1001, 2)).toEqual([500, 501])
  })
  it('an amount that does not divide leaves the remainder last; a total smaller than the count has zero payments before the last', () => {
    expect(paymentAmounts(100, 7)).toEqual([14, 14, 14, 14, 14, 14, 16])
    expect(paymentAmounts(5, 60).slice(0, 59).every((x) => x === 0)).toBe(true)
  })
  it('refuses counts outside 2..60, a zero total and an unsafe total', () => {
    expect(() => paymentAmounts(1000, 1)).toThrow()
    expect(() => paymentAmounts(1000, 61)).toThrow()
    expect(() => paymentAmounts(1000, 2.5)).toThrow()
    expect(() => paymentAmounts(0, 3)).toThrow()
    expect(() => paymentAmounts(Number.MAX_SAFE_INTEGER + 2, 3)).toThrow()
  })
  it('overflow guard: principal plus fee beyond the safe range is refused by the form parser', () => {
    const ctx = { planId: 'p', feeId: 'f', accountId: 'visa', principal: Number.MAX_SAFE_INTEGER, purchaseDate: '2026-10-20', existingPurchaseId: null, newPurchase: null }
    const r = parsePlanForm({ fee: '0.01', feeCategoryId: 'c', count: '3', firstDate: '2026-11-15', payFromId: '', note: '' }, ctx)
    expect(r).toEqual({ ok: false, error: 'The price plus the fee is too large.' })
  })
})

describe('payment dates', () => {
  it('are monthly from the first payment date', () => {
    expect(paymentDates('2026-11-15', 3)).toEqual(['2026-11-15', '2026-12-15', '2027-01-15'])
  })
  it('apply the day 29-31 rule and go back to the original day (Jan 31 -> Feb 28 -> Mar 31)', () => {
    expect(paymentDates('2027-01-31', 4)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
    expect(paymentDates('2027-01-30', 3)).toEqual(['2027-01-30', '2027-02-28', '2027-03-30'])
  })
  it('handle Feb 29 and a leap year', () => {
    expect(paymentDates('2028-01-29', 3)).toEqual(['2028-01-29', '2028-02-29', '2028-03-29'])
    expect(paymentDates('2027-12-31', 3)).toEqual(['2027-12-31', '2028-01-31', '2028-02-29'])
  })
  it('cross a year change and run to 60 payments', () => {
    const d = paymentDates('2026-12-10', 60)
    expect(d[0]).toBe('2026-12-10')
    expect(d[1]).toBe('2027-01-10')
    expect(d[59]).toBe('2031-11-10')
    expect(new Set(d).size).toBe(60)
  })
})

describe('default first payment date', () => {
  it('is the card due date after the purchase when it has a due day', () => {
    expect(defaultFirstPayment('2026-10-20', 25)).toBe('2026-10-25')
    expect(defaultFirstPayment('2026-10-26', 25)).toBe('2026-11-25')
    expect(defaultFirstPayment('2026-10-25', 25)).toBe('2026-11-25') // strictly after the purchase
    expect(defaultFirstPayment('2026-12-28', 5)).toBe('2027-01-05')
    expect(defaultFirstPayment('2027-01-20', 31)).toBe('2027-01-31')
    expect(defaultFirstPayment('2027-02-01', 31)).toBe('2027-02-28')
  })
  it('is one month after the purchase without a due day', () => {
    expect(defaultFirstPayment('2026-10-20', null)).toBe('2026-11-20')
    expect(defaultFirstPayment('2026-10-20', undefined)).toBe('2026-11-20')
    expect(defaultFirstPayment('2027-01-31', null)).toBe('2027-02-28')
  })
})

describe('handled payments', () => {
  it('counts server links and outbox CREATEs in every status; other ops do not count', () => {
    const h = handledPayments([link('p', 1)], [created('p', 2), created('p', 3, 'UPDATE'), created('p', 4, 'DELETE'), { op: 'CREATE', payload: null }, { op: 'CREATE', payload: { type: 'expense' } as never }])
    expect([...h].sort()).toEqual([paymentKey('p', 1), paymentKey('p', 2)])
  })
})

describe('classifying payments', () => {
  const p = plan({ id: 'p', first_payment_date: '2026-11-15', payment_count: 4 })
  it('lists due (today or earlier, overdue before today), upcoming within 7 days, and nothing beyond', () => {
    const none = new Set<string>()
    expect(classifyPayments([p], none, '2026-11-10').due).toEqual([])
    const up = classifyPayments([p], none, '2026-11-10').upcoming
    expect(up.map((x) => [x.number, x.date])).toEqual([[1, '2026-11-15']])
    expect(classifyPayments([p], none, '2026-11-07').upcoming).toEqual([]) // 8 days away
    const l = classifyPayments([p], none, '2026-12-15')
    expect(l.due.map((x) => [x.number, x.overdue])).toEqual([[1, true], [2, false]])
    expect(l.upcoming).toEqual([])
  })
  it('carries the scheduled amount and number', () => {
    const l = classifyPayments([p], new Set(), '2026-11-15')
    expect(l.due[0]).toEqual({ planId: 'p', number: 1, date: '2026-11-15', amount: 257500, overdue: false })
  })
  it('a handled payment (server link or any outbox item) is not listed and payments cannot be skipped: the rest stay due', () => {
    const h = handledPayments([link('p', 1)], [created('p', 2)])
    const l = classifyPayments([p], h, '2027-02-15')
    expect(l.due.map((x) => x.number)).toEqual([3, 4])
  })
  it('deleting a confirmed payment (the link disappears) makes it due again', () => {
    const l = classifyPayments([p], handledPayments([link('p', 1)], []), '2026-12-01').due
    expect(l).toEqual([])
    expect(classifyPayments([p], handledPayments([], []), '2026-12-01').due.map((x) => x.number)).toEqual([1])
  })
  it('an ended plan produces nothing, resuming brings the unhandled ones back; a completed plan produces nothing', () => {
    const ended = { ...p, ended_at: '2026-12-01T00:00:00Z' }
    expect(classifyPayments([ended], new Set(), '2027-01-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
    expect(classifyPayments([p], new Set(), '2027-01-01').due.map((x) => x.number)).toEqual([1, 2])
    const all = handledPayments([1, 2, 3, 4].map((n) => link('p', n)), [])
    expect(classifyPayments([p], all, '2030-01-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
  })
  it('lists at most 12 due payments per plan and counts the earlier ones', () => {
    const long = plan({ id: 'long', first_payment_date: '2025-01-10', payment_count: 24 })
    const l = classifyPayments([long], new Set(), '2027-06-01')
    expect(l.due).toHaveLength(12)
    expect(l.earlierTotal).toBe(12)
    expect(l.due[0]!.number).toBe(13)
  })
  it('merges several plans oldest first', () => {
    const a = plan({ id: 'a', first_payment_date: '2026-11-20', payment_count: 2 })
    const b = plan({ id: 'b', first_payment_date: '2026-11-18', payment_count: 2 })
    expect(classifyPayments([a, b], new Set(), '2026-11-25').due.map((x) => x.planId + x.number)).toEqual(['b1', 'a1'])
  })
})

describe('progress and remaining', () => {
  const p = plan({ id: 'p', payment_count: 12, principal_minor: 1200000, fee_minor: 0 })
  it('remaining is the sum of the scheduled amounts not yet handled, as "left · k of N payments"', () => {
    const h = handledPayments([1, 2, 3, 4, 5].map((n) => link('p', n)), [])
    const g = planProgress(p, h)
    expect(g).toMatchObject({ state: 'active', handled: 5, count: 12, left: 700000 })
    expect(g.next).toEqual({ number: 6, date: '2027-04-15', amount: 100000 })
    expect(progressText(g, formatPeso)).toBe('₱7,000.00 left · 5 of 12 payments')
  })
  it('completed when all N are handled; ended keeps the figure but is no longer active', () => {
    expect(planProgress(p, handledPayments(Array.from({ length: 12 }, (_, i) => link('p', i + 1)), []))).toMatchObject({ state: 'completed', left: 0, next: null })
    expect(planProgress({ ...p, ended_at: '2026-12-01T00:00:00Z' }, new Set())).toMatchObject({ state: 'ended', left: 1200000 })
  })
  it('a completed plan that was ended stays completed', () => {
    expect(planProgress({ ...p, ended_at: 'x' }, handledPayments(Array.from({ length: 12 }, (_, i) => link('p', i + 1)), [])).state).toBe('completed')
  })
  it('the left figure uses the last, larger payment too', () => {
    const q = plan({ id: 'q', principal_minor: 1000000, fee_minor: 30000, payment_count: 3 })
    expect(planProgress(q, handledPayments([link('q', 1), link('q', 2)], [])).left).toBe(343334)
  })
  it('accounts show Installments: left only for an active plan', () => {
    const a = plan({ id: 'a', account_id: 'visa', principal_minor: 1000, fee_minor: 0, payment_count: 2 })
    const b = plan({ id: 'b', account_id: 'visa', principal_minor: 500, fee_minor: 0, payment_count: 2 })
    const c = plan({ id: 'c', account_id: 'car', principal_minor: 800, fee_minor: 0, payment_count: 2, ended_at: 'x' })
    const d = plan({ id: 'd', account_id: 'car', principal_minor: 800, fee_minor: 0, payment_count: 2 })
    const h = handledPayments([link('d', 1), link('d', 2)], [])
    const m = installmentsLeftByAccount([a, b, c, d], h)
    expect(m.get('visa')).toBe(1500)
    expect(m.has('car')).toBe(false)
  })
})

describe('payment status for the plan view', () => {
  const p = plan({ id: 'p' })
  it('maps recorded, due, upcoming, scheduled and not due', () => {
    expect(paymentStatus(p, '2026-11-15', true, '2026-12-01')).toBe('recorded')
    expect(paymentStatus(p, '2026-11-15', false, '2026-11-15')).toBe('due')
    expect(paymentStatus(p, '2026-11-20', false, '2026-11-15')).toBe('upcoming')
    expect(paymentStatus(p, '2026-12-20', false, '2026-11-15')).toBe('scheduled')
    expect(paymentStatus({ ...p, ended_at: 'x' }, '2026-12-20', false, '2026-11-15')).toBe('not_due')
    expect(paymentStatus({ ...p, ended_at: 'x' }, '2026-11-01', true, '2026-11-15')).toBe('recorded')
  })
})

describe('names and labels', () => {
  it('titles: account and note, with fallbacks for a plan without a note', () => {
    expect(planTitle(plan({ id: 'p' }), accounts)).toBe('Visa: Laptop')
    expect(planTitle(plan({ id: 'p', note: null }), accounts)).toBe('Visa: Installments')
    expect(planTitle(plan({ id: 'p', note: ' ', account_id: 'car' }), accounts)).toBe('Car loan: Loan schedule')
    expect(planTitle(plan({ id: 'p', account_id: 'gone' }), accounts)).toBe('Unknown account: Laptop')
    expect(paymentTitle(plan({ id: 'p', payment_count: 12 }), 3, accounts)).toBe('Visa: Laptop · payment 3 of 12')
  })
  it('transaction markers: purchase and fee, payment, and a deleted plan', () => {
    const plans = [plan({ id: 'p', payment_count: 12 })]
    expect(installmentMarker({ id: 'tp' }, plans, accounts)).toBe('Installment · Laptop')
    expect(installmentMarker({ id: 'tf' }, plans, accounts)).toBe('Installment · Laptop')
    expect(installmentMarker({ id: 'x', installment_plan_id: 'p', installment_number: 3 }, plans, accounts)).toBe('Payment 3/12 · Laptop')
    expect(installmentMarker({ id: 'x', installment_plan_id: null, installment_number: 3 }, plans, accounts)).toBe('From a deleted installment plan')
    expect(installmentMarker({ id: 'x' }, plans, accounts)).toBeNull()
    expect(installmentMarker({ id: 'x', installment_plan_id: null, installment_number: null }, plans, accounts)).toBeNull()
  })
  it('a plan without a note is labelled by its account; plans not loaded fall back to a plain label', () => {
    const plans = [plan({ id: 'p', note: null })]
    expect(installmentMarker({ id: 'x', installment_plan_id: 'p', installment_number: 1 }, plans, accounts)).toBe('Payment 1/3 · Visa')
    expect(installmentMarker({ id: 'x', installment_plan_id: 'p', installment_number: 2 }, undefined, accounts)).toBe('Payment 2')
    expect(installmentMarker({ id: 'tp' }, undefined, accounts)).toBeNull()
  })
  it('the in-use message names the plan', () => {
    expect(inUseMessage([{ note: 'Laptop' }])).toBe('This account is used by the installment plan "Laptop". Change or delete it first.')
    expect(inUseMessage([{ note: null }, { note: 'A' }, { note: 'B' }, { note: 'C' }])).toContain('and 1 more')
  })
})

describe('converting an existing expense', () => {
  const plans = [plan({ id: 'p', purchase_transaction_id: 'tp', fee_transaction_id: 'tf' })]
  const e = (o: Record<string, unknown> = {}) => ({ id: 'tx', type: 'expense', account_id: 'visa', ...o })
  it('is offered for a synced card expense that is not in a plan', () => {
    expect(canConvertToPlan(e(), plans, accounts)).toBe(true)
  })
  it('is not offered for a pending item, an income, a transfer, another account type, a purchase or fee already planned, or when plans are unknown', () => {
    expect(canConvertToPlan(e({ sync: 'PENDING' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ sync: 'BLOCKED' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ type: 'income' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ type: 'transfer' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ account_id: 'cash' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ account_id: 'car' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ id: 'tp' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e({ id: 'tf' }), plans, accounts)).toBe(false)
    expect(canConvertToPlan(e(), undefined, accounts)).toBe(false)
  })
})

describe('plan form parsing', () => {
  const ctx = { planId: 'plan-1', feeId: 'fee-1', accountId: 'visa', principal: 1000000, purchaseDate: '2026-10-20', existingPurchaseId: null, newPurchase: { id: 'buy-1', categoryId: 'c1', date: '2026-10-20', note: 'Laptop', paidBy: null } }
  const form = { fee: '300', feeCategoryId: 'c2', count: '3', firstDate: '2026-11-15', payFromId: 'cash', note: ' Laptop ' }
  it('builds the call arguments with the ids, trimmed note and the fee in minor units', () => {
    const r = parsePlanForm(form, ctx)
    expect(r).toEqual({ ok: true, value: { planId: 'plan-1', accountId: 'visa', payFromId: 'cash', principal: 1000000, fee: 30000, count: 3, firstDate: '2026-11-15', note: 'Laptop', existingPurchaseId: null, newPurchase: ctx.newPurchase, feeTransactionId: 'fee-1', feeCategoryId: 'c2', purchaseSplit: null, feeSplit: null } })
  })
  it('no fee: no fee expense id or category; an empty fee is zero', () => {
    const r = parsePlanForm({ ...form, fee: '', feeCategoryId: '' }, ctx)
    expect(r).toMatchObject({ ok: true, value: { fee: 0, feeTransactionId: null, feeCategoryId: null, payFromId: 'cash' } })
  })
  it('an existing expense sends no principal (the server uses the expense amount)', () => {
    const r = parsePlanForm(form, { ...ctx, existingPurchaseId: 'tx9', newPurchase: null })
    expect(r).toMatchObject({ ok: true, value: { principal: null, existingPurchaseId: 'tx9', newPurchase: null } })
  })
  it('rejects a bad fee, a missing fee category, counts outside 2..60, a bad or early first date and a long note', () => {
    expect(parsePlanForm({ ...form, fee: 'abc' }, ctx)).toMatchObject({ ok: false })
    expect(parsePlanForm({ ...form, fee: '-5' }, ctx)).toMatchObject({ ok: false })
    expect(parsePlanForm({ ...form, fee: '1.234' }, ctx)).toMatchObject({ ok: false })
    expect(parsePlanForm({ ...form, feeCategoryId: '' }, ctx)).toEqual({ ok: false, error: 'Choose a category for the fee.' })
    for (const count of ['1', '61', '0', '', 'x', '2.5', '-3']) expect(parsePlanForm({ ...form, count }, ctx)).toMatchObject({ ok: false })
    for (const count of ['2', '60']) expect(parsePlanForm({ ...form, count }, ctx)).toMatchObject({ ok: true })
    expect(parsePlanForm({ ...form, firstDate: '' }, ctx)).toMatchObject({ ok: false })
    expect(parsePlanForm({ ...form, firstDate: '2026-02-30' }, ctx)).toMatchObject({ ok: false })
    expect(parsePlanForm({ ...form, firstDate: '2026-10-19' }, ctx)).toEqual({ ok: false, error: 'The first payment cannot be before the purchase.' })
    expect(parsePlanForm({ ...form, firstDate: '2026-10-20' }, ctx)).toMatchObject({ ok: true })
    expect(parsePlanForm({ ...form, note: 'x'.repeat(501) }, ctx)).toMatchObject({ ok: false })
  })
  it('a loan schedule: amount, count, first date, no fee, no purchase', () => {
    const l = { accountId: 'car', principal: '50000', count: '12', firstDate: '2026-12-01', payFromId: '', note: '' }
    expect(parseLoanForm(l, 'plan-2')).toEqual({
      ok: true,
      value: { planId: 'plan-2', accountId: 'car', payFromId: null, principal: 5000000, fee: 0, count: 12, firstDate: '2026-12-01', note: null, existingPurchaseId: null, newPurchase: null, feeTransactionId: null, feeCategoryId: null, purchaseSplit: null, feeSplit: null, rateBp: 0, interestCategoryId: null, interestMethod: 'annuity' },
    })
    expect(parseLoanForm({ ...l, accountId: '' }, 'p')).toMatchObject({ ok: false })
    expect(parseLoanForm({ ...l, principal: '0' }, 'p')).toMatchObject({ ok: false })
    expect(parseLoanForm({ ...l, principal: 'abc' }, 'p')).toMatchObject({ ok: false })
    expect(parseLoanForm({ ...l, count: '1' }, 'p')).toMatchObject({ ok: false })
    expect(parseLoanForm({ ...l, firstDate: '' }, 'p')).toMatchObject({ ok: false })
  })
  it('previews the payment amounts', () => {
    expect(previewText(1000000, 30000, 3, formatPeso)).toBe('2 payments of ₱3,433.33, then ₱3,433.34 (total ₱10,300.00)')
    expect(previewText(1000000, 0, 2, formatPeso)).toBe('2 payments of ₱5,000.00 (total ₱10,000.00)')
    expect(previewText(0, 0, 3, formatPeso)).toBeNull()
    expect(previewText(100, 0, 1, formatPeso)).toBeNull()
    expect(previewText(Number.MAX_SAFE_INTEGER, 1, 3, formatPeso)).toBeNull()
  })
})

describe('confirm', () => {
  const p = plan({ id: 'p', principal_minor: 1000000, fee_minor: 30000, payment_count: 3, pay_from_account_id: 'cash' })
  it('pre-fills a transfer: source = Pay from, destination = the plan account, the scheduled amount and the payment date', () => {
    const f = installmentPrefill(p, 3, accounts)
    expect(f).toEqual({ planId: 'p', number: 3, count: 3, planName: 'Visa: Laptop', date: '2027-01-15', type: 'transfer', accountId: 'cash', destinationAccountId: 'visa', categoryId: '', amount: '3433.34', note: '' })
    expect(isInstallmentPrefill(f)).toBe(true)
    expect(isInstallmentPrefill({ ruleId: 'r' })).toBe(false)
  })
  it('leaves the source empty when the plan has no Pay from', () => {
    expect(installmentPrefill({ ...p, pay_from_account_id: null }, 1, accounts).accountId).toBe('')
  })
  it('refuses a payment number outside the plan', () => {
    expect(() => installmentPrefill(p, 0, accounts)).toThrow()
    expect(() => installmentPrefill(p, 4, accounts)).toThrow()
  })
  it('the saved transaction carries the two link fields; the form must keep the plan account as destination', () => {
    const tx = { type: 'transfer' as const, account_id: 'cash', destination_account_id: 'visa', category_id: null, amount_minor: 100, date: '2027-01-15', note: null }
    expect(withInstallmentLink(tx, { planId: 'p', number: 3 })).toMatchObject({ installment_plan_id: 'p', installment_number: 3, amount_minor: 100 })
    const f = installmentPrefill(p, 1, accounts)
    expect(installmentLinkError(f, tx)).toBeNull()
    expect(installmentLinkError(f, { ...tx, destination_account_id: 'car' })).toMatch(/transfer into that account/)
    expect(installmentLinkError(f, { ...tx, type: 'expense' as never })).toMatch(/transfer into that account/)
  })
})

describe('permissions mirror', () => {
  it('the owner manages every plan; a member only their own; an anonymized plan only the owner', () => {
    expect(canManagePlan(true, { created_by: 'x' }, 'me')).toBe(true)
    expect(canManagePlan(true, { created_by: null }, 'me')).toBe(true)
    expect(canManagePlan(false, { created_by: 'me' }, 'me')).toBe(true)
    expect(canManagePlan(false, { created_by: 'x' }, 'me')).toBe(false)
    expect(canManagePlan(false, { created_by: null }, 'me')).toBe(false)
  })
})
