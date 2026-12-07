import { describe, expect, it } from 'vitest'
import { formatPeso, suggestPayments, type SplitExpense } from '../../domain/finance'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'
import type { Member } from '../wallets/membership'
import { pairBalances } from '../../domain/finance'
import { asDebt, balanceRows, balancesCard, canDeleteSettlement, canSettlePair, openPairs, pairText, splitExpenseTitle, openBalanceNote, parseSettlement, partyLabeler, paymentText, positionText, projectBalances, projectSplits, type Settlement, type SplitBaseline } from './split'

const W = 'w1'
const exp = (id: string, payer: string | null, ...s: [string | null, number][]): SplitExpense => ({ id, type: 'expense', method: 'exact', payer, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const settlement = (o: Partial<Settlement> & { id: string }): Settlement => ({ payer_user_id: 'b', receiver_user_id: 'a', amount_minor: 1000, date: '2026-11-01', note: null, created_by: 'b', created_at: 'x', ...o })
const payload = (o: Partial<NewTransaction> = {}): NewTransaction => ({ type: 'expense', account_id: 'acc', destination_account_id: null, category_id: 'c', amount_minor: 3000, date: '2026-11-01', note: null, ...o })
const base = (id: string, o: Partial<TransactionRow> = {}): TransactionRow => ({ id, type: 'expense', account_id: 'acc', destination_account_id: null, category_id: 'c', amount_minor: 3000, date: '2026-11-01', note: null, created_by: 'a', paid_by_user_id: 'a', version: 2, ...o })
let seq = 0
const item = (id: string, op: OutboxItem['op'], p: NewTransaction | null, o: Partial<OutboxItem> = {}): OutboxItem => ({
  seq: ++seq, id, op, expected_version: op === 'CREATE' ? null : 2, mutation_id: op === 'CREATE' ? null : `m-${id}`, base: op === 'CREATE' ? null : base(id), user_id: 'a', wallet_id: W, created_at: 'x', status: 'PENDING' as OutboxStatus, attempt_count: 0, last_error: null, payload: p, ...o,
})
const split = (...s: [string, number][]) => ({ method: 'exact' as const, shares: s.map(([user_id, amount_minor]) => ({ user_id, amount_minor })) })
const member = (userId: string, displayName: string | null, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const net = (r: { nets: Map<string | null, number> }, id: string | null) => r.nets.get(id) ?? 0

describe('projectSplits / projectBalances: pending outbox items', () => {
  const server: SplitBaseline = { expenses: [exp('t1', 'a', ['a', 1000], ['b', 2000])], settlements: [] }
  it('the server baseline alone', () => {
    const r = projectBalances(server, [], [], W)
    expect([net(r, 'a'), net(r, 'b'), r.pending]).toEqual([2000, -2000, false])
  })
  it('a pending create with a split counts, with the note', () => {
    const r = projectBalances(server, [], [item('n1', 'CREATE', payload({ amount_minor: 600, paid_by_user_id: 'b', split: split(['a', 400], ['b', 200]) }))], W)
    expect([net(r, 'a'), net(r, 'b'), r.pending]).toEqual([2000 - 400, -2000 + 400, true])
  })
  it('a pending create without a payer is paid by the item owner', () => {
    const r = projectBalances({ expenses: [], settlements: [] }, [], [item('n1', 'CREATE', payload({ amount_minor: 600, split: split(['b', 600]) }))], W)
    expect([net(r, 'a'), net(r, 'b')]).toEqual([600, -600])
  })
  it('an unsplit pending create changes nothing and is not "pending"', () => {
    const r = projectBalances(server, [], [item('n1', 'CREATE', payload())], W)
    expect([net(r, 'a'), r.pending]).toEqual([2000, false])
  })
  it('BLOCKED and CONFLICT items do not count; FAILED and SYNCING do', () => {
    const mk = (status: OutboxStatus) => projectBalances({ expenses: [], settlements: [] }, [], [item(`n-${status}`, 'CREATE', payload({ split: split(['b', 3000]) }), { status })], W)
    expect(mk('BLOCKED').nets.size).toBe(0)
    expect(mk('BLOCKED').pending).toBe(false)
    expect(mk('CONFLICT').nets.size).toBe(0)
    expect(net(mk('FAILED'), 'a')).toBe(3000)
    expect(net(mk('SYNCING'), 'a')).toBe(3000)
    expect(net(mk('PENDING'), 'a')).toBe(3000)
  })
  it('a pending create the server already has is counted once (by the server)', () => {
    const r = projectBalances(server, [{ id: 't1' }], [item('t1', 'CREATE', payload({ amount_minor: 3000, split: split(['a', 1000], ['b', 2000]) }))], W)
    expect([net(r, 'a'), net(r, 'b')]).toEqual([2000, -2000])
  })
  it('an update with a new split replaces the server split', () => {
    const r = projectBalances(server, [], [item('t1', 'UPDATE', payload({ split: split(['a', 0], ['b', 3000]) }))], W)
    expect([net(r, 'a'), net(r, 'b'), r.pending]).toEqual([3000, -3000, true])
  })
  it('an update with split null removes it; an update that says nothing keeps it (with the new payer)', () => {
    expect(projectBalances(server, [], [item('t1', 'UPDATE', payload({ split: null }))], W).nets.size).toBe(0)
    const kept = projectBalances(server, [], [item('t1', 'UPDATE', payload({ paid_by_user_id: 'b' }))], W)
    expect([net(kept, 'a'), net(kept, 'b')]).toEqual([-1000, 1000]) // b paid now: a owes its 1000 share, b's own 2000 share moves nothing
  })
  it('an update away from expense removes the split; a delete removes it with the expense', () => {
    expect(projectBalances(server, [], [item('t1', 'UPDATE', payload({ type: 'income' }))], W).nets.size).toBe(0)
    const d = projectBalances(server, [], [item('t1', 'DELETE', null)], W)
    expect([d.nets.size, d.pending]).toEqual([0, true])
  })
  it('a blocked or conflicted edit leaves the server split standing', () => {
    for (const status of ['BLOCKED', 'CONFLICT'] as const) {
      const r = projectBalances(server, [], [item('t1', 'UPDATE', payload({ split: null }), { status })], W)
      expect([net(r, 'a'), r.pending]).toEqual([2000, false])
    }
  })
  it('an edit that went stale (the server moved on) does not count', () => {
    const r = projectSplits(server.expenses, [{ ...base('t1'), version: 5 }], [item('t1', 'UPDATE', payload({ split: null }))], W)
    expect(r.expenses).toHaveLength(1)
  })
  it('only this wallet\'s items count', () => {
    const r = projectBalances({ expenses: [], settlements: [] }, [], [item('n1', 'CREATE', payload({ split: split(['b', 3000]) }), { wallet_id: 'other' })], W)
    expect(r.nets.size).toBe(0)
  })
  it('settlements count in the nets, and a settlement turns the balance around', () => {
    const r = projectBalances({ ...server, settlements: [settlement({ id: 's1', payer_user_id: 'b', receiver_user_id: 'a', amount_minor: 3000 })] }, [], [], W)
    expect([net(r, 'a'), net(r, 'b')]).toEqual([-1000, 1000])
  })
})

describe('balancesCard', () => {
  it('a baseline saved before Split mode never reads as settled: Balances need a connection', () => {
    expect(balancesCard('split', undefined, [], [], W, 'a')).toEqual({ kind: 'needs-connection' })
    expect(balancesCard('shared_log', undefined, [], [], W, 'a')).toEqual({ kind: 'needs-connection' })
  })
  it('is hidden in a Shared Log wallet with nothing to balance, shown in a Split wallet', () => {
    expect(balancesCard('shared_log', { expenses: [], settlements: [] }, [], [], W, 'a')).toEqual({ kind: 'hidden' })
    expect(balancesCard('split', { expenses: [], settlements: [] }, [], [], W, 'a')).toEqual({ kind: 'position', position: { state: 'settled' }, pending: false })
  })
  it('is shown in a Shared Log wallet that has a split, a settlement or a live pending split', () => {
    expect(balancesCard('shared_log', { expenses: [exp('t1', 'a', ['b', 500])], settlements: [] }, [], [], W, 'a')).toMatchObject({ kind: 'position', position: { state: 'owed', amount: 500 } })
    expect(balancesCard('shared_log', { expenses: [], settlements: [settlement({ id: 's1' })] }, [], [], W, 'a').kind).toBe('position')
    expect(balancesCard('shared_log', { expenses: [], settlements: [] }, [], [item('n', 'CREATE', payload({ split: split(['b', 3000]) }))], W, 'a')).toMatchObject({ kind: 'position', pending: true })
    expect(balancesCard('shared_log', { expenses: [], settlements: [] }, [], [item('n', 'CREATE', payload({ split: split(['b', 3000]) }), { status: 'BLOCKED' })], W, 'a')).toEqual({ kind: 'hidden' })
  })
  it('says what the user owes or is owed, from their own position', () => {
    const b: SplitBaseline = { expenses: [exp('t1', 'a', ['b', 500])], settlements: [] }
    expect(balancesCard('split', b, [], [], W, 'b')).toMatchObject({ position: { state: 'owes', amount: 500 } })
    expect(positionText({ state: 'owes', amount: 500 }, formatPeso)).toBe('You owe ₱5.00')
    expect(positionText({ state: 'owed', amount: 123456 }, formatPeso)).toBe('You are owed ₱1,234.56')
    expect(positionText({ state: 'settled' }, formatPeso)).toBe('All settled up')
  })
})

describe('names', () => {
  it('numbers former members "Former member 1, 2…" by id; one is just "Former member"; null is "Deleted account"', () => {
    const current = new Map([['a', 'You'], ['b', 'Bella']])
    const two = partyLabeler(['a', 'z2', 'z1', null], current)
    expect([two('a'), two('b'), two('z1'), two('z2'), two(null)]).toEqual(['You', 'Bella', 'Former member 1', 'Former member 2', 'Deleted account'])
    expect(partyLabeler(['z1'], current)('z1')).toBe('Former member')
  })
  it('without a member list nobody is told from a former member', () => {
    expect(partyLabeler(['a', 'b'], null)('b')).toBe('Another member')
    expect(partyLabeler([null], null)(null)).toBe('Deleted account')
  })
  const members = [member('a', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
  const current = new Map([['a', 'You'], ['b', 'Bella'], ['c', 'Charlie']])
  it('lists every current member (even at zero), then former members and the deleted accounts with a balance', () => {
    const nets = new Map<string | null, number>([['a', 500], ['b', -300], ['gone', -400], ['gone2', 0], [null, 200]])
    const rows = balanceRows(nets, members, current, 'a')
    expect(rows.map((r) => [r.label, r.net, r.kind])).toEqual([['You', 500, 'member'], ['Bella', -300, 'member'], ['Charlie', 0, 'member'], ['Former member', -400, 'former'], ['Deleted account', 200, 'deleted']])
  })
  it('numbers several former members and omits a zero deleted account', () => {
    const rows = balanceRows(new Map([['z2', 100], ['z1', -100], [null, 0]]), members, current, 'a')
    expect(rows.slice(3).map((r) => r.label)).toEqual(['Former member 1', 'Former member 2'])
  })
  it('suggested payments read "Bella pays Alice ₱X" and never name a deleted account', () => {
    const nets = new Map<string | null, number>([['a', 500], ['b', -300], [null, -200]])
    const label = partyLabeler([...nets.keys()], current)
    const pays = suggestPayments(nets, (id) => label(id))
    expect(pays).toEqual([{ from: 'b', to: 'a', amount: 300 }])
    expect(paymentText(pays[0]!, (id) => ({ a: 'Alice', b: 'Bella' })[id]!, 'c', formatPeso)).toBe('Bella pays Alice ₱3.00')
    expect(paymentText(pays[0]!, (id) => ({ a: 'Alice', b: 'Bella' })[id]!, 'b', formatPeso)).toBe('You pay Alice ₱3.00')
    expect(paymentText(pays[0]!, (id) => ({ a: 'Alice', b: 'Bella' })[id]!, 'a', formatPeso)).toBe('Bella pays you ₱3.00')
  })
})

describe('open balance note for leave and remove', () => {
  it('shows what the member owes or is owed, and says it is not settled automatically', () => {
    expect(openBalanceNote(-2500, 'Bella', false, formatPeso)).toMatch(/^Bella owes ₱25\.00 .*does not settle it/)
    expect(openBalanceNote(2500, 'Bella', false, formatPeso)).toMatch(/^Bella is owed ₱25\.00/)
    expect(openBalanceNote(-2500, 'You', true, formatPeso)).toMatch(/^You owe ₱25\.00/)
    expect(openBalanceNote(2500, 'You', true, formatPeso)).toMatch(/^You are owed ₱25\.00/)
  })
  it('says nothing for a zero or unknown balance', () => {
    expect(openBalanceNote(0, 'Bella', false, formatPeso)).toBeNull()
    expect(openBalanceNote(undefined, 'Bella', false, formatPeso)).toBeNull()
  })
})

describe('parseSettlement', () => {
  const ok = { payer: 'b', receiver: 'a', amount: '50.5', date: '2026-11-02', note: ' lunch ' }
  it('accepts a valid settlement and trims the note', () => {
    expect(parseSettlement(ok)).toEqual({ ok: true, value: { payer: 'b', receiver: 'a', amount_minor: 5050, date: '2026-11-02', note: 'lunch' } })
    expect(parseSettlement({ ...ok, note: '  ' })).toMatchObject({ ok: true, value: { note: null } })
  })
  it('refuses the same person twice, a missing side, a bad or zero amount, a bad date and a long note', () => {
    for (const bad of [{ receiver: 'b' }, { payer: '' }, { receiver: '' }, { amount: '0' }, { amount: '-5' }, { amount: 'abc' }, { amount: '1.234' }, { date: '2026-02-30' }, { date: '' }, { note: 'x'.repeat(201) }]) {
      expect(parseSettlement({ ...ok, ...bad }).ok).toBe(false)
    }
    expect(parseSettlement({ ...ok, note: 'x'.repeat(200) }).ok).toBe(true)
  })
  it('only the recorder or the owner may delete; an anonymized settlement is the owner\'s alone', () => {
    expect(canDeleteSettlement({ created_by: 'b' }, false, 'b')).toBe(true)
    expect(canDeleteSettlement({ created_by: 'b' }, false, 'c')).toBe(false)
    expect(canDeleteSettlement({ created_by: 'b' }, true, 'a')).toBe(true)
    expect(canDeleteSettlement({ created_by: null }, false, 'b')).toBe(false)
    expect(canDeleteSettlement({ created_by: null }, true, 'a')).toBe(true)
  })
})
describe('pairwise debts on the projected splits (spec 9.6)', () => {
  const server: SplitBaseline = { expenses: [exp('t1', 'a', ['a', 1000], ['b', 2000])], settlements: [settlement({ id: 's1', payer_user_id: 'b', receiver_user_id: 'a', amount_minor: 500 })] }
  const pairsOf = (items: OutboxItem[], b = server) => {
    const r = projectBalances(b, [], items, W)
    return pairBalances(r.expenses, b.settlements)
  }
  it('uses the same projected expenses as the nets: server split minus the settlement', () => {
    expect(pairsOf([])).toEqual([{ a: 'a', b: 'b', amount: 1500 }])
  })
  it('a pending create with a split counts', () => {
    expect(pairsOf([item('n1', 'CREATE', payload({ paid_by_user_id: 'b', split: split(['a', 400], ['b', 200]) }))])).toEqual([{ a: 'a', b: 'b', amount: 1100 }])
  })
  it('BLOCKED and CONFLICT items do not count; FAILED and SYNCING do', () => {
    for (const status of ['BLOCKED', 'CONFLICT'] as OutboxStatus[]) expect(pairsOf([item('n1', 'CREATE', payload({ split: split(['b', 3000]) }), { status })])).toEqual([{ a: 'a', b: 'b', amount: 1500 }])
    for (const status of ['FAILED', 'SYNCING'] as OutboxStatus[]) expect(pairsOf([item('n1', 'CREATE', payload({ split: split(['b', 3000]) }), { status })])).toEqual([{ a: 'a', b: 'b', amount: 4500 }])
  })
  it('a pending create carries its note and category to the detail; an update keeps the stored split with the new note', () => {
    const r = projectSplits([], [], [item('n1', 'CREATE', payload({ note: 'Taxi', category_id: 'cat9', split: split(['b', 300]) }))], W)
    expect(r.expenses[0]).toMatchObject({ id: 'n1', note: 'Taxi', category_id: 'cat9' })
    const u = projectSplits(server.expenses, [], [item('t1', 'UPDATE', payload({ note: 'Dinner', category_id: 'cat1' }))], W)
    expect(u.expenses[0]).toMatchObject({ id: 't1', note: 'Dinner', category_id: 'cat1' })
  })
  const label = (id: string | null) => ({ a: 'Alice', b: 'Bella', c: 'Carl', d: 'Dana' }[id ?? ''] ?? 'Deleted account')
  it('your pairs come first, largest first, ties by name; the rest are others', () => {
    const expenses: SplitExpense[] = [
      { id: '1', type: 'expense', method: 'exact', payer: 'a', shares: [{ user_id: 'b', amount_minor: 500 }, { user_id: 'c', amount_minor: 500 }, { user_id: 'd', amount_minor: 900 }] },
      { id: '2', type: 'expense', method: 'exact', payer: 'c', shares: [{ user_id: 'b', amount_minor: 700 }, { user_id: 'd', amount_minor: 700 }] },
      { id: '3', type: 'expense', method: 'exact', payer: 'b', shares: [{ user_id: 'd', amount_minor: 10 }] },
    ]
    const pairs = pairBalances(expenses, [])
    const { mine, others } = openPairs(pairs, 'a', label)
    expect(mine.map((p) => pairText(p, label, 'a', formatPeso))).toEqual(['Dana owes you ₱9.00', 'Bella owes you ₱5.00', 'Carl owes you ₱5.00'])
    expect(others.map((p) => pairText(p, label, 'a', formatPeso))).toEqual(['Bella owes Carl ₱7.00', 'Dana owes Carl ₱7.00', 'Dana owes Bella ₱0.10'])
    expect(pairText({ debtor: 'a', creditor: 'b', amount: 250 }, label, 'a', formatPeso)).toBe('You owe Bella ₱2.50')
    expect(asDebt({ a: 'a', b: 'b', amount: -5 })).toEqual({ debtor: 'a', creditor: 'b', amount: 5 })
  })
  it('Settle up: payer, receiver or owner, never with a deleted account', () => {
    const p = { debtor: 'b', creditor: 'c', amount: 100 }
    expect([canSettlePair(p, 'b', false), canSettlePair(p, 'c', false), canSettlePair(p, 'a', false), canSettlePair(p, 'a', true)]).toEqual([true, true, false, true])
    expect(canSettlePair({ debtor: null, creditor: 'c', amount: 1 }, 'c', true)).toBe(false)
    expect(canSettlePair({ debtor: 'b', creditor: null, amount: 1 }, 'b', false)).toBe(false)
  })
  it('the detail title is the note, else the category name, else Split expense', () => {
    const names = new Map([['cat1', 'Food']])
    expect(splitExpenseTitle({ note: 'Dinner', category_id: 'cat1' }, names)).toBe('Dinner')
    expect(splitExpenseTitle({ note: ' ', category_id: 'cat1' }, names)).toBe('Food')
    expect(splitExpenseTitle({ note: null, category_id: 'zzz' }, names)).toBe('Split expense')
    expect(splitExpenseTitle({ note: null, category_id: 'cat1' }, null)).toBe('Split expense')
    expect(splitExpenseTitle({ note: null, category_id: null }, names)).toBe('Split expense')
  })
})
