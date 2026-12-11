// Loan safety and shortening the term (spec 9.5): the pure helpers on the device. All amounts are made up.
import { describe, expect, it } from 'vitest'
import { formatPeso, loanSchedule } from '../../domain/finance'
import { duePayments } from '../reports/forecastSchedule'
import {
  canRecordExtra, classifyPayments, extraDeleteEffect, extraPreviewText, handledPayments, installmentsLeftByAccount, LOAN_PAID_OFF_DELETE_BLOCKED, paymentStatus, PAYMENT_STATUS_LABEL, planOwed, planProgress, planSchedule, progressText,
  type InstallmentPlan, type LoanExtraRow, type PaymentLink,
} from './installments'

const extra = (id: string, after: number, amount: number, o: Partial<LoanExtraRow> = {}): LoanExtraRow => ({ id, transaction_id: `tx-${id}`, after_payment: after, amount_minor: amount, created_at: `2026-12-0${id.length}T00:00:00+00:00`, created_by: 'me', ...o })
const loan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'p1', wallet_id: 'w1', account_id: 'car', pay_from_account_id: 'cash', principal_minor: 10_000_000, fee_minor: 0, payment_count: 12, first_payment_date: '2026-12-15', note: 'Car',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', annual_rate_bp: 1200, interest_category_id: 'int', ...o,
})
const accounts = [{ id: 'car', name: 'Car loan', type: 'loan' }, { id: 'cash', name: 'Cash', type: 'cash' }]
const links = (...n: number[]): PaymentLink[] => n.map((x) => ({ installment_plan_id: 'p1', installment_number: x }))
const sched = (extras: { after: number; amount: number; mode?: 'lower' | 'shorten' }[], count = 12, rateBp = 1200) => loanSchedule({ principal: 10_000_000, rateBp, count, extras })
const P = formatPeso

describe('extraPreviewText by choice', () => {
  const p = loan()
  it('lower: the old wording, over the payments up to the last needed one', () => {
    expect(extraPreviewText(p, 2, 2_000_000, 'lower', P)).toMatch(/^Then 9 payments of ₱[\d,.]+, then ₱[\d,.]+ \(interest ₱[\d,.]+ less than before\)\.$/)
  })
  it('shorten: payments kept, fewer payments and where the loan ends', () => {
    const t = extraPreviewText(p, 2, 2_000_000, 'shorten', P)!
    const after = sched([{ after: 2, amount: 2_000_000, mode: 'shorten' }])
    const before = sched([])
    const fewer = 12 - after.lastPayment
    expect(fewer).toBeGreaterThan(0)
    const rows = after.rows.slice(2, after.lastPayment)
    expect(t).toBe(`Then ${rows.length - 1} payments of ${P(rows[0]!.payment)}, then ${P(rows[rows.length - 1]!.payment)}. ${fewer} fewer payments: the loan ends with payment ${after.lastPayment} (interest ${P(before.totalInterest - after.totalInterest)} less than before).`)
  })
  it('shorten that leaves one payment, and exactly one fewer payment', () => {
    const owed = planOwed(p, 10)
    const one = extraPreviewText(p, 10, owed - 1_000, 'shorten', P)!
    expect(one).toMatch(/^This leaves 1 payment of ₱[\d,.]+\. 1 fewer payment: the loan ends with payment 11/)
  })
  it('shorten that shortens nothing says the term stays the same', () => {
    expect(extraPreviewText(p, 2, 1, 'shorten', P)).toBe('The term stays the same: the rest still needs every remaining payment.')
    expect(extraPreviewText(p, 2, 1, 'lower', P)).toMatch(/^Then 9 payments/)
  })
  it('a payoff is the same for either choice; invalid amounts give null; a lone lower payment', () => {
    const owed = planOwed(p, 5)
    const text = 'This pays off the loan. The 7 remaining payments are no longer due.'
    expect(extraPreviewText(p, 5, owed, 'lower', P)).toBe(text)
    expect(extraPreviewText(p, 5, owed, 'shorten', P)).toBe(text)
    expect(extraPreviewText(p, 5, owed + 1, 'shorten', P)).toBeNull()
    expect(extraPreviewText(p, 11, planOwed(p, 11) - 1, 'lower', P)).toMatch(/^Then 1 payment of/)
  })
  it('counts only the payments still in an earlier shortened term', () => {
    const shortened = loan({ extras: [extra('a', 2, 3_000_000, { term_mode: 'shorten' })] })
    const lastNumber = planSchedule(shortened).lastNumber
    expect(lastNumber).toBeLessThan(12)
    const t = extraPreviewText(shortened, 3, 500_000, 'lower', P)!
    const n = Number(/^Then (\d+) payment/.exec(t)![1]) + 1
    expect(n).toBe(lastNumber - 3)
    const payoff = extraPreviewText(shortened, 3, planOwed(shortened, 3), 'lower', P)
    expect(payoff).toBe(`This pays off the loan. The ${lastNumber - 3} remaining payments are no longer due.`)
  })
})

describe('a shortened plan: not needed rows are never due, listed or counted', () => {
  const p = loan({ extras: [extra('a', 2, 3_000_000, { term_mode: 'shorten' })] })
  const s = planSchedule(p)
  const last = s.lastNumber
  it('rows after the last payment are not needed (and the plan is not paid off)', () => {
    expect(s.paidOff).toBe(false)
    expect(last).toBeGreaterThan(3)
    expect(last).toBeLessThan(12)
    expect(s.notNeededRows.map((x, i) => (x ? i + 1 : 0)).filter(Boolean)).toEqual(Array.from({ length: 12 - last }, (_, i) => last + i + 1))
    expect(s.amounts.slice(last).every((a) => a === 0)).toBe(true)
    expect(s.rows!.slice(last).every((r) => r.interest === 0)).toBe(true)
  })
  it('progress counts the payments in the term and left excludes the rest', () => {
    const g = planProgress(p, handledPayments(links(1, 2), []))
    expect(g).toMatchObject({ state: 'active', paidOff: false, count: last, shortenedTo: last, handled: 2 })
    expect(g.left).toBe(s.amounts.slice(2).reduce((a, b) => a + b, 0))
    expect(progressText(g, P)).toBe(`${P(g.left)} left · 2 of ${last} payments`)
    expect(installmentsLeftByAccount([p], handledPayments(links(1, 2), [])).get('car')).toBe(g.left)
  })
  it('completed (not paid off) once every payment up to the new last one is handled', () => {
    const all = Array.from({ length: last }, (_, i) => i + 1)
    const g = planProgress(p, handledPayments(links(...all), []))
    expect(g).toMatchObject({ state: 'completed', paidOff: false, left: 0, next: null, handled: last, count: last })
    expect(classifyPayments([p], handledPayments(links(...all), []), '2030-01-01')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
    expect(canRecordExtra(p, accounts, links(...all), [])).toBe('Every payment of this plan is already recorded.')
  })
  it('classifyPayments never lists a not needed payment, far later or overdue', () => {
    const h = handledPayments(links(1, 2), [])
    const lists = classifyPayments([p], h, '2030-01-01')
    expect(lists.due.map((d) => d.number)).toEqual(Array.from({ length: last - 2 }, (_, i) => i + 3))
  })
  it('a queued confirmation of a not needed payment does not raise the handled count', () => {
    const g = planProgress(p, handledPayments(links(1, 2, 12), []))
    expect(g.handled).toBe(2)
  })
  it('the forecast adds up only needed payments', () => {
    const handled = handledPayments([], [])
    const total = ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09', '2027-10', '2027-11'].reduce((a, m) => a + duePayments([p], handled, m), 0)
    expect(total).toBe(s.amounts.reduce((a, b) => a + b, 0))
    expect(total).toBe(sched([{ after: 2, amount: 3_000_000, mode: 'shorten' }]).total)
  })
  it('status labels', () => {
    expect(paymentStatus(p, '2027-12-15', false, '2026-12-10', true, false)).toBe('not_needed')
    expect(paymentStatus(p, '2027-12-15', false, '2026-12-10', true, true)).toBe('paid_off')
    expect(paymentStatus(p, '2027-12-15', true, '2026-12-10', true, false)).toBe('recorded')
    expect(PAYMENT_STATUS_LABEL.not_needed).toBe('Not needed')
  })
  it('an older snapshot row without term_mode is lower', () => {
    const lowered = loan({ extras: [extra('a', 2, 3_000_000)] })
    expect(planSchedule(lowered).lastNumber).toBe(12)
    expect(planSchedule(loan({ extras: [extra('a', 2, 3_000_000, { term_mode: 'lower' })] })).amounts).toEqual(planSchedule(lowered).amounts)
    expect(planSchedule(lowered).amounts).not.toEqual(s.amounts)
  })
})

describe('canRecordExtra', () => {
  it('paid off is "already paid off"', () => {
    const owed = planOwed(loan(), 3)
    const p = loan({ extras: [extra('a', 3, owed)] })
    expect(canRecordExtra(p, accounts, links(1, 2, 3), [])).toBe('This loan is already paid off.')
  })
})

describe('extraDeleteEffect', () => {
  const amount = (m: number) => P(m)
  it('not an extra payment: null', () => {
    expect(extraDeleteEffect(loan({ extras: [extra('a', 2, 1_000_000)] }), 'other', P)).toBeNull()
    expect(extraDeleteEffect(loan(), 'tx-a', P)).toBeNull()
  })
  it('a generic extra names the schedule that comes back', () => {
    const p = loan({ extras: [extra('a', 2, 1_000_000)] })
    const e = extraDeleteEffect(p, 'tx-a', P)!
    const back = sched([])
    expect(e.blocked).toBeNull()
    expect(e.text).toBe(`Deleting it undoes the extra payment: then 9 payments of ${amount(back.rows[2]!.payment)}, then ${amount(back.rows[11]!.payment)}.`)
  })
  it('deleting a shortening extra counts the payments that come back', () => {
    const p = loan({ extras: [extra('a', 2, 3_000_000, { term_mode: 'shorten' })] })
    const e = extraDeleteEffect(p, 'tx-a', P)!
    expect(e.text).toMatch(/^Deleting it undoes the extra payment: then 9 payments of ₱[\d,.]+, then ₱[\d,.]+\.$/)
  })
  it('the payoff names the payments that fall due again', () => {
    const owed = planOwed(loan({ extras: [extra('a', 1, 500_000)] }), 3)
    const p = loan({ extras: [extra('a', 1, 500_000), extra('bb', 3, owed)] })
    expect(planSchedule(p).paidOff).toBe(true)
    const e = extraDeleteEffect(p, 'tx-bb', P)!
    const without = planSchedule(loan({ extras: [extra('a', 1, 500_000)] }))
    expect(e.blocked).toBeNull()
    expect(e.text).toBe(`This loan will no longer be paid off: 8 payments of ${amount(without.amounts[3]!)}, then ${amount(without.amounts[11]!)} will be due again.`)
  })
  it('a payoff leaving one payment says "payment 12 of"', () => {
    const owed = planOwed(loan(), 11)
    const p = loan({ extras: [extra('bb', 11, owed)] })
    const e = extraDeleteEffect(p, 'tx-bb', P)!
    expect(e.text).toBe(`This loan will no longer be paid off: payment 12 of ${amount(planSchedule(loan()).amounts[11]!)} will be due again.`)
  })
  it('an earlier extra of a paid-off loan is blocked', () => {
    const owed = planOwed(loan({ extras: [extra('a', 1, 500_000)] }), 3)
    const p = loan({ extras: [extra('a', 1, 500_000), extra('bb', 3, owed)] })
    expect(extraDeleteEffect(p, 'tx-a', P)).toEqual({ blocked: 'This loan is paid off. Delete the payoff payment first.', text: LOAN_PAID_OFF_DELETE_BLOCKED })
  })
  it('a loan that is not paid off never blocks', () => {
    const p = loan({ extras: [extra('a', 1, 500_000), extra('bb', 3, 100_000)] })
    expect(extraDeleteEffect(p, 'tx-a', P)!.blocked).toBeNull()
  })
})
