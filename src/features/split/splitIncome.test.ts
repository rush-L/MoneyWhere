// Split incomes (spec 9.6, 14): projection of pending outbox items, type changes, and the old-snapshot rule for splits without a type.
import { describe, expect, it } from 'vitest'
import type { SplitExpense } from '../../domain/finance'
import type { OutboxItem } from '../offline/outbox/outbox'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'
import { balancesCard, projectBalances, projectSplits, splitExpenseTitle, splitsTyped, typedBaseline, type SplitBaseline } from './split'

const W = 'w1'
const split = (id: string, type: 'expense' | 'income' | undefined, payer: string, ...s: [string, number][]): SplitExpense => ({ id, ...(type ? { type } : {}), method: 'exact', payer, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const payload = (o: Partial<NewTransaction>): NewTransaction => ({ type: 'income', account_id: 'a', destination_account_id: null, category_id: 'c', amount_minor: 1000, date: '2026-12-01', note: null, ...o })
const item = (id: string, p: NewTransaction, o: Partial<OutboxItem> = {}): OutboxItem => ({ seq: 1, id, user_id: 'A', wallet_id: W, created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, op: 'CREATE', expected_version: null, mutation_id: null, base: null, payload: p, ...o })
const row = (id: string, type: TransactionRow['type'], payer: string | null): TransactionRow => ({ id, wallet_id: W, type, amount_minor: 1000, account_id: 'a', destination_account_id: null, category_id: 'c', date: '2026-12-01', note: null, paid_by_user_id: payer, created_by: 'A', version: 1, created_at: '', updated_at: '' }) as unknown as TransactionRow
const exact = (...s: [string, number][]) => ({ method: 'exact' as const, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const edit = (id: string, from: TransactionRow, p: NewTransaction, o: Partial<OutboxItem> = {}) => item(id, p, { op: 'UPDATE', expected_version: 1, mutation_id: 'm1', base: from, ...o })

describe('projectSplits with pending incomes', () => {
  it('a pending income create carries its split and its type (the receiver owes the participants)', () => {
    const p = projectSplits([], [], [item('n1', payload({ paid_by_user_id: 'B', split: exact(['A', 600], ['B', 400]) }))], W)
    expect(p.pending).toBe(true)
    expect(p.expenses).toMatchObject([{ id: 'n1', type: 'income', payer: 'B' }])
    expect(projectBalances({ expenses: [], settlements: [] }, [], [item('n1', payload({ paid_by_user_id: 'B', split: exact(['A', 600], ['B', 400]) }))], W).nets.get('A')).toBe(600) // A is owed by B
  })
  it('an unsplit pending income adds nothing; a pending transfer never carries a split', () => {
    expect(projectSplits([], [], [item('n1', payload({}))], W).expenses).toEqual([])
    expect(projectSplits([], [], [item('n2', payload({ type: 'transfer', category_id: null, destination_account_id: 'b', split: exact(['A', 1000]) }))], W).expenses).toEqual([])
  })
  it('BLOCKED and CONFLICT items never count', () => {
    for (const status of ['BLOCKED', 'CONFLICT'] as const) expect(projectSplits([], [], [item('n1', payload({ split: exact(['A', 1000]) }), { status })], W).expenses, status).toEqual([])
  })
  it('an edit that keeps the type and omits the split keeps the stored one; null removes it', () => {
    const stored = [split('t1', 'income', 'B', ['A', 600], ['B', 400])]
    const server = [row('t1', 'income', 'B')]
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({ amount_minor: 1000, note: 'x' }))], W).expenses).toMatchObject([{ id: 't1', type: 'income' }])
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({ split: null }))], W)).toMatchObject({ expenses: [], pending: true })
  })
  it('expense to income without a split removes the stored split; with one it carries the new split and the new type', () => {
    const stored = [split('t1', 'expense', 'B', ['A', 600], ['B', 400])]
    const server = [row('t1', 'expense', 'B')]
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({}))], W)).toMatchObject({ expenses: [], pending: true })
    const withSplit = projectSplits(stored, server, [edit('t1', server[0]!, payload({ split: exact(['A', 1000]) }))], W)
    expect(withSplit.expenses).toMatchObject([{ id: 't1', type: 'income' }])
    expect(withSplit.expenses[0]!.shares).toEqual([{ user_id: 'A', amount_minor: 1000 }])
  })
  it('income to expense likewise, and a change to a transfer removes it', () => {
    const stored = [split('t1', 'income', 'B', ['A', 600], ['B', 400])]
    const server = [row('t1', 'income', 'B')]
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({ type: 'expense' }))], W).expenses).toEqual([])
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({ type: 'transfer', category_id: null, destination_account_id: 'b' }))], W).expenses).toEqual([])
    expect(projectSplits(stored, server, [edit('t1', server[0]!, payload({ type: 'expense', split: exact(['A', 1000]) }))], W).expenses).toMatchObject([{ type: 'expense' }])
  })
  it('a pending delete removes the split of an income', () => {
    const stored = [split('t1', 'income', 'B', ['A', 600], ['B', 400])]
    const server = [row('t1', 'income', 'B')]
    expect(projectSplits(stored, server, [item('t1', payload({}), { op: 'DELETE', expected_version: 1, mutation_id: 'm2', base: server[0]! })], W).expenses).toEqual([])
  })
})

describe('the old snapshot rule: a saved split without a type predates split incomes', () => {
  const untyped: SplitBaseline = { expenses: [split('t1', undefined, 'B', ['A', 600], ['B', 400])], settlements: [] }
  const typed: SplitBaseline = { expenses: [split('t1', 'expense', 'B', ['A', 600], ['B', 400])], settlements: [] }
  it('is recognised; a snapshot with no splits at all is fine', () => {
    expect(splitsTyped(untyped.expenses)).toBe(false)
    expect(typedBaseline(untyped)).toBeUndefined()
    expect(typedBaseline(typed)).toBe(typed)
    expect(typedBaseline({ expenses: [], settlements: [] })).toEqual({ expenses: [], settlements: [] })
    expect(typedBaseline(undefined)).toBeUndefined()
  })
  it('the Balances card says "Balances need a connection", never a position, in a Split wallet or a Shared Log one', () => {
    expect(balancesCard('split', untyped, [], [], W, 'A')).toEqual({ kind: 'needs-connection' })
    expect(balancesCard('shared_log', untyped, [], [], W, 'A')).toEqual({ kind: 'needs-connection' })
    expect(balancesCard('split', typed, [], [], W, 'A')).toMatchObject({ kind: 'position', position: { state: 'owes', amount: 600 } })
    expect(balancesCard('split', { expenses: [], settlements: [] }, [], [], W, 'A')).toMatchObject({ kind: 'position', position: { state: 'settled' } })
  })
})

describe('the pair detail title', () => {
  it('note, else category, else "Split income" / "Split expense"', () => {
    const names = new Map([['c1', 'Rent']])
    expect(splitExpenseTitle({ note: ' ', category_id: null, type: 'income' }, names)).toBe('Split income')
    expect(splitExpenseTitle({ note: null, category_id: 'c1', type: 'income' }, names)).toBe('Rent')
    expect(splitExpenseTitle({ note: 'June', category_id: 'c1', type: 'income' }, names)).toBe('June')
    expect(splitExpenseTitle({ note: null, category_id: null, type: 'expense' }, names)).toBe('Split expense')
    expect(splitExpenseTitle({ note: null, category_id: null }, null)).toBe('Split expense')
  })
})
