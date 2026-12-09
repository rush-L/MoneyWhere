import { describe, expect, it } from 'vitest'
import {
  CardMathError, cardStatements, classifyInterest, computeStatement, interestKey, minimumPayment, mulBpsHalfUp, nextStatementDate,
  statementDates, statementDueDate, statementOnOrAfter, statementOnOrBefore, type CardTerms,
} from './cardStatement'

const CARD = 'card'
const card = (opening = 0, dueDay = 5) => ({ id: CARD, openingBalanceMinor: opening, dueDay })
const terms = (t: Partial<CardTerms> = {}): CardTerms => ({ statementDay: 15, trackFrom: '2026-01-01', rateBps: 300, minPctBps: 300, minAmount: 50000, ...t })
const exp = (date: string, amount: number) => ({ type: 'expense' as const, amount_minor: amount, account_id: CARD, destination_account_id: null, date })
const pay = (date: string, amount: number) => ({ type: 'transfer' as const, amount_minor: amount, account_id: 'bank', destination_account_id: CARD, date })
const refund = (date: string, amount: number) => ({ type: 'income' as const, amount_minor: amount, account_id: CARD, destination_account_id: null, date })

describe('mulBpsHalfUp', () => {
  it('rounds half up at exactly .5 and down just below', () => {
    expect(mulBpsHalfUp(50, 100)).toBe(1) // 0.5 -> 1
    expect(mulBpsHalfUp(49, 100)).toBe(0) // 0.49 -> 0
    expect(mulBpsHalfUp(1234567, 300)).toBe(37037) // 37037.01
    expect(mulBpsHalfUp(123456, 250)).toBe(3086) // 3086.4
    expect(mulBpsHalfUp(1000000, 300)).toBe(30000)
    expect(mulBpsHalfUp(0, 300)).toBe(0)
  })
  it('is exact beyond float precision and refuses an out-of-range result', () => {
    expect(mulBpsHalfUp(Number.MAX_SAFE_INTEGER, 10000)).toBe(Number.MAX_SAFE_INTEGER)
    expect(mulBpsHalfUp(Number.MAX_SAFE_INTEGER, 1000)).toBe(900719925474099)
    expect(() => mulBpsHalfUp(Number.MAX_SAFE_INTEGER, 10001)).toThrow(CardMathError)
    expect(() => mulBpsHalfUp(1.5, 100)).toThrow(CardMathError)
    expect(() => mulBpsHalfUp(-1, 100)).toThrow(CardMathError)
  })
})

describe('statement dates', () => {
  it('uses the month’s last day for 29-31 and goes back to the day', () => {
    expect(nextStatementDate(31, '2026-01-31')).toBe('2026-02-28')
    expect(nextStatementDate(31, '2026-02-28')).toBe('2026-03-31')
    expect(nextStatementDate(29, '2028-01-29')).toBe('2028-02-29')
    expect(nextStatementDate(15, '2026-12-15')).toBe('2027-01-15')
  })
  it('finds the statement on or before / after a date', () => {
    expect(statementOnOrBefore(15, '2026-12-09')).toBe('2026-11-15')
    expect(statementOnOrBefore(15, '2026-12-15')).toBe('2026-12-15')
    expect(statementOnOrBefore(31, '2026-03-01')).toBe('2026-02-28')
    expect(statementOnOrBefore(20, '2026-01-05')).toBe('2025-12-20')
    expect(statementOnOrAfter(15, '2026-12-16')).toBe('2027-01-15')
    expect(statementOnOrAfter(1, '2026-12-01')).toBe('2026-12-01')
  })
  it('lists statements from Track from to today', () => {
    expect(statementDates({ statementDay: 15, trackFrom: '2026-10-15' }, '2026-12-09')).toEqual(['2026-10-15', '2026-11-15'])
    expect(statementDates({ statementDay: 15, trackFrom: '2026-10-16' }, '2026-12-15')).toEqual(['2026-11-15', '2026-12-15'])
    expect(statementDates({ statementDay: 28, trackFrom: '2026-12-29' }, '2027-01-28')).toEqual(['2027-01-28'])
    expect(statementDates({ statementDay: 15, trackFrom: '2026-12-10' }, '2026-12-09')).toEqual([])
  })
  it('due date is the first due day after the statement date', () => {
    expect(statementDueDate('2026-11-15', 5)).toBe('2026-12-05') // due day before the statement day
    expect(statementDueDate('2026-11-05', 25)).toBe('2026-11-25') // after
    expect(statementDueDate('2026-11-15', 15)).toBe('2026-12-15') // equal
    expect(statementDueDate('2026-12-20', 10)).toBe('2027-01-10') // December to January
    expect(statementDueDate('2026-01-31', 30)).toBe('2026-02-28')
  })
})

describe('minimumPayment', () => {
  it('percentage only, amount only, both, capped at the balance, none without terms', () => {
    expect(minimumPayment(1234567, { minPctBps: 300, minAmount: null })).toBe(37037)
    expect(minimumPayment(1234567, { minPctBps: null, minAmount: 50000 })).toBe(50000)
    expect(minimumPayment(1234567, { minPctBps: 300, minAmount: 50000 })).toBe(50000)
    expect(minimumPayment(3000000, { minPctBps: 300, minAmount: 50000 })).toBe(90000)
    expect(minimumPayment(30000, { minPctBps: 300, minAmount: 50000 })).toBe(30000)
    expect(minimumPayment(0, { minPctBps: 300, minAmount: 50000 })).toBe(0)
    expect(minimumPayment(1234567, { minPctBps: null, minAmount: null })).toBeNull()
  })
})

describe('computeStatement', () => {
  const t = terms()
  it('counts only transactions on or before the statement date; payments after it up to the due date', () => {
    const rows = [exp('2026-11-01', 1000000), exp('2026-11-15', 234567), exp('2026-11-16', 99999), pay('2026-11-15', 0 + 1), pay('2026-11-20', 500000), pay('2026-12-06', 700000)]
    const s = computeStatement(card(), t, rows, '2026-11-15', '2026-12-01')
    expect(s.balance).toBe(1234566) // 1,000,000 + 234,567 - 1 (the payment on the statement date is in this statement)
    expect(s.paid).toBe(500000) // the Dec 6 payment is after the due date; the Nov 16 expense never subtracts
    expect(s.left).toBe(734566)
    expect(s.minimum).toBe(50000)
    expect(s.status).toBe('minimum_paid')
    expect(s.periodStart).toBe('2026-10-16')
    expect(s.dueDate).toBe('2026-12-05')
    expect(s.chargeDate).toBe('2026-12-15')
    expect(s.interest).toBe(22037) // 734,566 × 3% = 22,036.98
    expect(s.closed).toBe(false)
  })
  it('a card in credit gives a ₱0 statement with nothing to pay', () => {
    const s = computeStatement(card(10000), t, [exp('2026-11-01', 5000)], '2026-11-15', '2026-12-09')
    expect(s).toMatchObject({ balance: 0, left: 0, minimum: 0, status: 'nothing', interest: 0 })
  })
  it('refunds count as paid; paid in full means no interest', () => {
    const s = computeStatement(card(-100000), t, [refund('2026-11-20', 40000), pay('2026-12-05', 60000)], '2026-11-15', '2026-12-09')
    expect(s).toMatchObject({ balance: 100000, paid: 100000, left: 0, status: 'paid_in_full', interest: 0, closed: true })
  })
  it('open before the due date, not paid after it', () => {
    const rows = [exp('2026-11-01', 100000)]
    expect(computeStatement(card(), terms({ minPctBps: null, minAmount: null }), rows, '2026-11-15', '2026-12-05').status).toBe('open')
    expect(computeStatement(card(), terms({ minPctBps: null, minAmount: null }), rows, '2026-11-15', '2026-12-06').status).toBe('not_paid')
    expect(computeStatement(card(), terms({ minPctBps: null, minAmount: null }), rows, '2026-11-15', '2026-12-06').minimum).toBeNull()
  })
  it('no interest without a rate', () => {
    expect(computeStatement(card(), terms({ rateBps: null }), [exp('2026-11-01', 100000)], '2026-11-15', '2026-12-09').interest).toBeNull()
  })
  it('the charge is dated the day after the due date when that is after the next statement date', () => {
    // statement day 29, due day 30: the Feb 28 statement is due Mar 30, the next statement is Mar 29
    const s = computeStatement(card(0, 30), terms({ statementDay: 29 }), [exp('2027-02-01', 100000)], '2027-02-28', '2027-04-01')
    expect(s.dueDate).toBe('2027-03-30')
    expect(s.nextStatementDate).toBe('2027-03-29')
    expect(s.chargeDate).toBe('2027-03-31')
  })
  it('a confirmed charge counts in the next statement', () => {
    const rows = [exp('2026-11-01', 1000000), exp('2026-12-15', 30000)]
    const [first, second] = cardStatements(card(), terms({ trackFrom: '2026-11-15' }), rows, '2026-12-20')
    expect(first!.interest).toBe(30000)
    expect(second!.balance).toBe(1030000)
  })
  it('refuses figures out of range', () => {
    expect(() => computeStatement(card(-Number.MAX_SAFE_INTEGER), t, [exp('2026-11-01', 10)], '2026-11-15', '2026-12-09')).toThrow(CardMathError)
  })
})

describe('classifyInterest', () => {
  const rows = [exp('2026-09-01', 1000000)] // never paid
  const all = cardStatements(card(), terms({ trackFrom: '2026-09-15' }), rows, '2026-12-20')
  it('lists closed, unpaid statements: due when the charge date has come, upcoming within 7 days', () => {
    const today = '2026-12-10'
    const sts = cardStatements(card(), terms({ trackFrom: '2026-09-15' }), rows, today)
    const r = classifyInterest(CARD, sts, new Set(), today)
    expect(r.due.map((c) => c.statementDate)).toEqual(['2026-09-15', '2026-10-15']) // charged Oct 15, Nov 15
    expect(r.due[0]).toMatchObject({ date: '2026-10-15', amount: 30000, overdue: true })
    expect(r.upcoming.map((c) => c.statementDate)).toEqual(['2026-11-15']) // due Dec 5, charged Dec 15
    expect(r.earlierTotal).toBe(0)
  })
  it('handled charges (linked or Not charged) are left out', () => {
    const r = classifyInterest(CARD, all, new Set([interestKey(CARD, '2026-09-15')]), '2026-12-20')
    expect(r.due.map((c) => c.statementDate)).toEqual(['2026-10-15', '2026-11-15'])
  })
  it('nothing for a statement paid in full or before the due date has passed', () => {
    const paid = cardStatements(card(), terms({ trackFrom: '2026-09-15' }), [...rows, pay('2026-10-01', 1000000)], '2026-12-20')
    expect(classifyInterest(CARD, paid, new Set(), '2026-12-20').due).toEqual([])
    const early = cardStatements(card(), terms({ trackFrom: '2026-11-15' }), rows, '2026-12-05')
    expect(classifyInterest(CARD, early, new Set(), '2026-12-05')).toEqual({ due: [], upcoming: [], earlierTotal: 0 })
  })
  it('caps the due list at 12 and counts the rest', () => {
    const today = '2028-06-20'
    const sts = cardStatements(card(), terms({ trackFrom: '2026-09-15', rateBps: 100 }), rows, today)
    const r = classifyInterest(CARD, sts, new Set(), today)
    expect(r.due).toHaveLength(12)
    expect(r.earlierTotal).toBe(sts.filter((s) => s.chargeDate <= today).length - 12)
    expect(r.due[11]!.statementDate).toBe('2028-05-15')
  })
})
