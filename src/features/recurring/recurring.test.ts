import { describe, expect, it } from 'vitest'
import { archiveBlockedByRule, ruleBlocksArchive, confirmPayer, confirmPrefill, frequencyText, handledKeys, inUseMessage, nextOccurrence, parseRule, recurringMarker, ruleName, ruleToInput, rulesUsingAccount, rulesUsingCategory, toRuleRef, withLink, type RecurringRule, type RuleInput } from './recurring'
import { parseTransaction } from '../transactions/transaction'
import { occurrenceKey } from '../../domain/finance'

const input = (o: Partial<RuleInput> = {}): RuleInput => ({
  type: 'expense', accountId: 'a1', destinationAccountId: '', categoryId: 'c1', amount: '1500', frequency: 'monthly', interval: '1',
  startDate: '2026-10-01', endDate: '', note: ' Rent ', paidByUserId: '', ...o,
})
const rule = (o: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 'r1', wallet_id: 'w1', type: 'expense', amount_minor: 150000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: 'bella', note: 'Rent',
  frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null, paused_at: null, created_by: 'me', ...o,
})

describe('parseRule mirrors the DB checks', () => {
  it('accepts a valid expense and normalises it', () => {
    expect(parseRule(input())).toEqual({
      ok: true,
      value: { type: 'expense', amount_minor: 150000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: null, note: 'Rent', frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null },
    })
  })
  it('amounts are integer minor units: two decimals at most, greater than zero, safe integers only', () => {
    expect(parseRule(input({ amount: '250.50' }))).toMatchObject({ ok: true, value: { amount_minor: 25050 } })
    expect(parseRule(input({ amount: '0' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ amount: '-5' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ amount: '1.234' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ amount: '99999999999999999' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ amount: '' }))).toMatchObject({ ok: false })
  })
  it('uses the same shape rules as a transaction (expense needs a category, transfer needs two different accounts and has no category or payer)', () => {
    expect(parseRule(input({ categoryId: '' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ type: 'income', categoryId: '' }))).toMatchObject({ ok: true, value: { category_id: null } })
    expect(parseRule(input({ type: 'transfer', destinationAccountId: '' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ type: 'transfer', destinationAccountId: 'a1' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ type: 'transfer', destinationAccountId: 'a2', categoryId: 'c1', paidByUserId: 'bella' }))).toMatchObject({ ok: true, value: { category_id: null, paid_by_user_id: null, destination_account_id: 'a2' } })
    expect(parseRule(input({ type: 'bogus' }))).toMatchObject({ ok: false })
  })
  it('a payer is optional (empty = whoever confirms) and passed through for income and expense', () => {
    expect(parseRule(input({ paidByUserId: 'bella' }))).toMatchObject({ ok: true, value: { paid_by_user_id: 'bella' } })
  })
  it('frequency, interval 1 to 12, start and end dates', () => {
    expect(parseRule(input({ frequency: 'daily' }))).toMatchObject({ ok: false })
    for (const i of ['0', '13', '', 'x', '1.5', '-1', '100']) expect(parseRule(input({ interval: i })), i).toMatchObject({ ok: false })
    for (const i of ['1', '12', ' 6 ']) expect(parseRule(input({ interval: i })), i).toMatchObject({ ok: true })
    expect(parseRule(input({ startDate: '' }))).toMatchObject({ ok: false, error: 'Choose the start date.' })
    expect(parseRule(input({ startDate: '2026-02-30' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ endDate: '2026-09-30' }))).toMatchObject({ ok: false })
    expect(parseRule(input({ endDate: '2026-10-01' }))).toMatchObject({ ok: true, value: { end_date: '2026-10-01' } })
    expect(parseRule(input({ endDate: 'soon' }))).toMatchObject({ ok: false })
  })
  it('the note is trimmed and limited to 500 characters', () => {
    expect(parseRule(input({ note: 'x'.repeat(501) }))).toMatchObject({ ok: false })
    expect(parseRule(input({ note: '   ' }))).toMatchObject({ ok: true, value: { note: null } })
  })
  it('round-trips a stored rule through the form', () => {
    const r = rule({ amount_minor: 25050, end_date: '2027-01-01', interval_count: 3 })
    const parsed = parseRule(ruleToInput(r))
    expect(parsed).toMatchObject({ ok: true, value: { amount_minor: 25050, end_date: '2027-01-01', interval_count: 3, paid_by_user_id: 'bella', note: 'Rent' } })
  })
})

describe('naming and display', () => {
  it('a rule is named by its note, else its type and amount', () => {
    expect(ruleName(rule())).toBe('Rent')
    expect(ruleName(rule({ note: null, amount_minor: 2500000, frequency: 'weekly', interval_count: 2 }))).toBe('Expense of ₱25,000.00 (every 2 weeks)')
    expect(ruleName(rule({ note: '  ', type: 'income', frequency: 'yearly' }))).toBe('Income of ₱1,500.00 (every year)')
  })
  it('frequency text', () => {
    expect(frequencyText(rule({ frequency: 'monthly', interval_count: 1 }))).toBe('Every month')
    expect(frequencyText(rule({ frequency: 'weekly', interval_count: 2 }))).toBe('Every 2 weeks')
    expect(frequencyText(rule({ frequency: 'yearly', interval_count: 5 }))).toBe('Every 5 years')
  })
  it('marks recurring transactions, and one whose rule was deleted', () => {
    expect(recurringMarker({ recurring_rule_id: 'r1', occurrence_date: '2026-10-01' })).toBe('Recurring')
    expect(recurringMarker({ recurring_rule_id: null, occurrence_date: '2026-10-01' })).toBe('From a deleted recurring rule')
    expect(recurringMarker({})).toBeNull()
    expect(recurringMarker({ recurring_rule_id: null, occurrence_date: null })).toBeNull()
  })
  it('the next occurrence ignores handled state and stops at the end date', () => {
    expect(nextOccurrence(rule({ start_date: '2026-10-31' }), '2026-11-01')).toBe('2026-11-30')
    expect(nextOccurrence(rule({ end_date: '2026-12-01' }), '2026-12-02')).toBeNull()
    expect(toRuleRef(rule({ paused_at: '2026-10-05T00:00:00Z' })).paused).toBe(true)
  })
})

describe('confirm', () => {
  it('carries an income rule plan for the hint; another type never does (spec 9.3)', () => {
    expect(confirmPrefill(rule({ type: 'income', category_id: null, income_plan_id: 'p1' }), '2026-11-01').incomePlanId).toBe('p1')
    expect(confirmPrefill(rule({ type: 'income', category_id: null }), '2026-11-01').incomePlanId).toBeNull()
    expect(confirmPrefill(rule({ income_plan_id: 'p1' }), '2026-11-01').incomePlanId).toBeNull()
  })
  it('pre-fills the form from the rule with the occurrence date as the date', () => {
    const p = confirmPrefill(rule({ amount_minor: 25050 }), '2026-11-01')
    expect(p).toEqual({ ruleId: 'r1', date: '2026-11-01', type: 'expense', accountId: 'a1', destinationAccountId: '', categoryId: 'c1', amount: '250.50', note: 'Rent', rulePayer: 'bella', splitTemplate: undefined, incomePlanId: null })
    const form = parseTransaction({ ...p, paidByUserId: 'me' })
    expect(form).toMatchObject({ ok: true, value: { amount_minor: 25050, date: '2026-11-01', category_id: 'c1' } })
    expect(form.ok && withLink(form.value, { ruleId: p.ruleId, date: p.date })).toMatchObject({ recurring_rule_id: 'r1', occurrence_date: '2026-11-01' })
  })
  it('carries the rule\'s split template; a rule from an older snapshot (no key) carries undefined, a rule without one null', () => {
    const t = { method: 'equal' as const, shares: [{ user_id: 'me', amount_minor: 25050 }] }
    expect(confirmPrefill(rule({ amount_minor: 25050, split_template: t }), '2026-11-01').splitTemplate).toEqual(t)
    expect(confirmPrefill(rule({ split_template: null }), '2026-11-01').splitTemplate).toBeNull()
    expect(confirmPrefill(rule(), '2026-11-01').splitTemplate).toBeUndefined()
  })
  it('a transfer pre-fills both accounts and no category', () => {
    const p = confirmPrefill(rule({ type: 'transfer', category_id: null, destination_account_id: 'a2', paid_by_user_id: null }), '2026-11-01')
    expect(p).toMatchObject({ type: 'transfer', accountId: 'a1', destinationAccountId: 'a2', categoryId: '', rulePayer: null })
  })
  it("the payer defaults to the rule's payer only while that person is a current member", () => {
    expect(confirmPayer('bella', new Set(['me', 'bella']))).toBe('bella')
    expect(confirmPayer('bella', new Set(['me']))).toBe('') // left: the person confirming
    expect(confirmPayer(null, new Set(['me']))).toBe('')
    expect(confirmPayer('bella', null)).toBe('') // member list unknown (offline): never a guess the server could refuse
  })
  it('the date may differ from the occurrence date: the link keeps the occurrence date', () => {
    const t = parseTransaction({ type: 'expense', accountId: 'a1', destinationAccountId: '', categoryId: 'c1', amount: '10', date: '2026-11-05', note: '' })
    expect(t.ok && withLink(t.value, { ruleId: 'r1', date: '2026-11-01' })).toMatchObject({ date: '2026-11-05', occurrence_date: '2026-11-01' })
  })
})

describe('handled keys', () => {
  it('combine server links, skips and every CREATE in the outbox that carries a link', () => {
    const keys = handledKeys(
      { links: [{ recurring_rule_id: 'r1', occurrence_date: '2026-10-01' }], skips: [{ rule_id: 'r1', occurrence_date: '2026-11-01' }] },
      [
        { op: 'CREATE', payload: { type: 'expense', account_id: 'a', destination_account_id: null, category_id: 'c', amount_minor: 1, date: '2026-12-01', note: null, recurring_rule_id: 'r1', occurrence_date: '2026-12-01' } },
        { op: 'CREATE', payload: { type: 'expense', account_id: 'a', destination_account_id: null, category_id: 'c', amount_minor: 1, date: '2026-12-02', note: null } },
        { op: 'DELETE', payload: null },
      ],
    )
    expect([...keys].sort()).toEqual([occurrenceKey('r1', '2026-10-01'), occurrenceKey('r1', '2026-11-01'), occurrenceKey('r1', '2026-12-01')].sort())
  })
})

describe('in-use messages', () => {
  it('name the rule and say what to do', () => {
    expect(inUseMessage('account', [rule()])).toBe('This account is used by the recurring rule "Rent". Change or delete it first.')
    expect(inUseMessage('category', [rule({ note: null }), rule({ note: 'Gym' })])).toContain('"Gym"')
    expect(inUseMessage('category', [rule(), rule({ note: 'A' }), rule({ note: 'B' }), rule({ note: 'C' }), rule({ note: 'D' })])).toContain('and 2 more')
  })
  it('finds the rules that use an account (either side) or a category', () => {
    const rules = [rule({ id: 'x', account_id: 'a1' }), rule({ id: 'y', type: 'transfer', account_id: 'a2', destination_account_id: 'a1', category_id: null }), rule({ id: 'z', account_id: 'a3', category_id: 'c9' })]
    expect(rulesUsingAccount(rules, 'a1').map((r) => r.id)).toEqual(['x', 'y'])
    expect(rulesUsingCategory(rules, 'c9').map((r) => r.id)).toEqual(['z'])
  })
})

describe('archiving a category a rule uses (spec 11.2)', () => {
  it('names the rule and says what to do', () => {
    expect(archiveBlockedByRule(rule())).toBe('This category is used by the recurring rule "Rent", which has not ended. End or delete the rule first, then archive the category.')
    expect(archiveBlockedByRule(rule({ note: null }))).toContain('Expense of')
  })
  it('a rule blocks until its end date has passed; no end date and a paused rule always count', () => {
    expect(ruleBlocksArchive({ end_date: null }, '2026-12-05')).toBe(true)
    expect(ruleBlocksArchive({ end_date: '2026-12-05' }, '2026-12-05')).toBe(true)
    expect(ruleBlocksArchive({ end_date: '2026-12-04' }, '2026-12-05')).toBe(false)
  })
})
