import { describe, expect, it } from 'vitest'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { DashboardInputs } from '../dashboard/dashboard'
import { buildExport, type ExportInput } from '../export/dataExport'
import type { BudgetOutboxItem } from '../offline/outbox/budgetOutbox'
import { projectDashboard } from '../offline/localFinance'
import { describeBudgetSync } from '../offline/syncLabels'
import { archiveBlockReason, ARCHIVE_PENDING_MESSAGE, hasPendingForWallet } from '../wallets/wallet'
import type { Budget } from './budget'
import { budgetItemUsesCategory, carryAvailable, projectBudgets } from './budgetProjection'

const M = '2026-10-01'
const bud = (id: string, categoryId: string, month = M, o: Partial<Budget> = {}): Budget => ({ id, walletId: 'w1', categoryId, month, amountMinor: 100, rollover: false, version: 1, ...o })
const item = (o: Partial<BudgetOutboxItem> & Pick<BudgetOutboxItem, 'id' | 'op'>): BudgetOutboxItem => ({
  kind: 'budget', seq: 1, wallet_id: 'w1', user_id: 'A', mutation_id: 'm', expected_version: null, base: null, payload: null, created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, ...o,
})
const create = (id: string, category_id: string, o: Partial<BudgetOutboxItem> = {}, month = M) => item({ id, op: 'CREATE', payload: { category_id, month, amount_minor: 500, rollover: false }, ...o })
const update = (id: string, amount_minor: number, o: Partial<BudgetOutboxItem> = {}) => item({ id, op: 'UPDATE', expected_version: 1, payload: { amount_minor, rollover: true }, ...o })
const remove = (id: string, o: Partial<BudgetOutboxItem> = {}) => item({ id, op: 'DELETE', expected_version: 1, ...o })

describe('projectBudgets', () => {
  const server = [bud('b1', 'food'), bud('b2', 'rent')]
  it('CREATE adds, UPDATE sets amount and rollover, DELETE removes, and the changed ones are flagged', () => {
    const p = projectBudgets(server, [create('n', 'gas'), update('b1', 777), remove('b2')], 'w1')
    expect(p.budgets.map((b) => [b.id, b.amountMinor])).toEqual([['b1', 777], ['n', 500]])
    expect(p.budgets[0]).toMatchObject({ rollover: true })
    expect([...p.pending.keys()].sort()).toEqual(['b1', 'n'])
  })
  it('PENDING, SYNCING and FAILED count; BLOCKED and CONFLICT never do', () => {
    for (const status of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(projectBudgets(server, [update('b1', 9, { status })], 'w1').budgets[0]!.amountMinor).toBe(9)
    for (const status of ['BLOCKED', 'CONFLICT'] as const) {
      const p = projectBudgets(server, [update('b1', 9, { status }), create('n', 'gas', { status }), remove('b2', { status })], 'w1')
      expect(p.budgets).toEqual(server)
      expect(p.pending.size).toBe(0)
    }
  })
  it('a CREATE the server already has (same id) or a duplicate category and month is not added', () => {
    expect(projectBudgets(server, [create('b1', 'food')], 'w1').budgets).toEqual(server)
    expect(projectBudgets(server, [create('n', 'food')], 'w1').budgets).toEqual(server)
  })
  it('an UPDATE or DELETE of a changed or missing budget changes nothing (it can only conflict)', () => {
    expect(projectBudgets(server, [update('b1', 9, { expected_version: 0 }), remove('zzz')], 'w1').budgets).toEqual(server)
    expect(projectBudgets([bud('b1', 'food', M, { version: 3 })], [remove('b1')], 'w1').budgets).toHaveLength(1)
  })
  it('an old server budget without a version still takes the change', () => {
    expect(projectBudgets([bud('b1', 'food', M, { version: undefined })], [update('b1', 9)], 'w1').budgets[0]!.amountMinor).toBe(9)
  })
  it("other wallets' items are ignored; a month list takes only that month's CREATEs", () => {
    expect(projectBudgets(server, [update('b1', 9, { wallet_id: 'w2' })], 'w1').budgets).toEqual(server)
    expect(projectBudgets(server, [create('n', 'gas', {}, '2026-11-01')], 'w1', M).budgets).toEqual(server)
    expect(projectBudgets(server, [create('n', 'gas', {}, '2026-11-01')], 'w1').budgets).toHaveLength(3)
  })
})

describe('carry guard', () => {
  const chain = [bud('a', 'food', '2026-08-01', { rollover: true }), bud('b', 'food', '2026-09-01', { rollover: true }), bud('c', 'food', M)]
  it('is fine when nothing starts a longer chain', () => {
    expect(carryAvailable(chain, chain, M)).toBe(true)
    expect(carryAvailable(chain, projectBudgets(chain, [update('c', 1)], 'w1').budgets, M)).toBe(true)
  })
  it('a change that shortens the chain keeps the carry', () => {
    expect(carryAvailable(chain, projectBudgets(chain, [update('a', 1, { payload: { amount_minor: 1, rollover: false } })], 'w1').budgets, M)).toBe(true)
  })
  it('a queued budget that reaches an earlier month than the saved rows makes the carry unavailable', () => {
    const extra = projectBudgets(chain, [create('x', 'food', {}, '2026-07-01')], 'w1').budgets.map((b) => (b.id === 'x' ? { ...b, rollover: true } : b))
    expect(carryAvailable(chain, extra, M)).toBe(false)
  })
  it('a chain where the server has none is unavailable, never zero', () => {
    const server = [bud('c', 'food', M)]
    const projected = [...server, bud('p', 'food', '2026-09-01', { rollover: true })]
    expect(carryAvailable(server, projected, M)).toBe(false)
    expect(carryAvailable(server, server, M)).toBe(true)
  })
})

describe('projectDashboard with budget items', () => {
  const cat = (id: string, parentId: string | null = null) => ({ id, walletId: 'w1', parentId, name: id }) as Category
  const snap = (over: Partial<DashboardInputs> = {}): DashboardInputs => ({
    month: M, accounts: [{ id: 'cash', currentBalanceMinor: 1 } as Account], budgets: [bud('b1', 'food', M, { amountMinor: 800000 })], categories: [cat('food')], spend: [], confirmed: [], ...over,
  })
  it('no budget items: identical to before', () => {
    expect(projectDashboard(snap(), [], 'w1', undefined, [])).toEqual(projectDashboard(snap(), [], 'w1'))
  })
  it('a queued edit and a queued budget move the figures; a BLOCKED one does not', () => {
    const base = projectDashboard(snap(), [], 'w1')
    expect(base.totalBudgeted).toBe(800000)
    const edited = projectDashboard(snap(), [], 'w1', undefined, [update('b1', 900000), create('n', 'rent')])
    expect(edited.totalBudgeted).toBe(900000 + 500)
    expect(projectDashboard(snap(), [], 'w1', undefined, [update('b1', 900000, { status: 'BLOCKED' })]).totalBudgeted).toBe(800000)
  })
  it('applies the items to the carry budgets too, and drops an unsupported carry (never zero)', () => {
    const carry = { budgets: [bud('a', 'food', '2026-09-01', { rollover: true }), bud('b1', 'food', M)], spend: [] }
    const ok = projectDashboard(snap({ carry, budgets: [carry.budgets[1]!] }), [], 'w1', undefined, [update('b1', 1)])
    expect(ok.carryAvailable).toBe(true)
    const longer = projectDashboard(snap({ carry, budgets: [carry.budgets[1]!] }), [], 'w1', undefined, [create('x', 'food', {}, '2026-08-01')].map((i) => ({ ...i, payload: { ...i.payload!, rollover: true } })))
    expect(longer.carryAvailable).toBe(false)
  })
})

describe('describeBudgetSync', () => {
  it('untouched pending is editable; an attempted one is not', () => {
    expect(describeBudgetSync('PENDING', false)).toMatchObject({ text: '↻ Saved on this device · waiting to sync', editable: true })
    expect(describeBudgetSync('PENDING', true).editable).toBe(false)
    expect(describeBudgetSync('SYNCING', true).text).toBe('↻ Syncing…')
    expect(describeBudgetSync('FAILED', true).tone).toBe('warn')
  })
  it('blocked and conflict say why in plain words', () => {
    expect(describeBudgetSync('BLOCKED', true, 'Only the wallet owner can change budgets.').text).toMatch(/Only the wallet owner/)
    expect(describeBudgetSync('BLOCKED', true, 'This category no longer exists.').text).toMatch(/no longer exists/)
    expect(describeBudgetSync('BLOCKED', true, '23514: check').text).toMatch(/server rejected this budget change/)
    expect(describeBudgetSync('CONFLICT', true, "A budget for this category and month was set elsewhere first. The server's budget was kept.").text).toMatch(/set elsewhere first/)
    expect(describeBudgetSync('CONFLICT', true, 'x').text).toBe("⚠ Your offline budget change wasn't applied: someone changed this budget first. The server version is shown.")
    expect(describeBudgetSync('BLOCKED', true, '23514: check').text).not.toMatch(/23514/)
  })
})

describe('guards that see budget items', () => {
  it('a wallet with only a budget item counts as pending for archive and delete (any status)', () => {
    for (const status of ['PENDING', 'BLOCKED', 'CONFLICT'] as const) {
      expect(hasPendingForWallet([update('b1', 1, { status })], 'w1')).toBe(true)
      expect(archiveBlockReason(true, [update('b1', 1, { status })], 'w1')).toBe(ARCHIVE_PENDING_MESSAGE)
    }
    expect(hasPendingForWallet([update('b1', 1)], 'w2')).toBe(false)
  })
  it('a category used by a budget item of the wallet, in any status, blocks its delete', () => {
    for (const status of ['PENDING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) expect(budgetItemUsesCategory([create('n', 'food', { status })], 'w1', ['food'])).toBe(true)
    expect(budgetItemUsesCategory([update('b1', 1, { base: bud('b1', 'food') })], 'w1', ['x', 'food'])).toBe(true) // UPDATE: by the saved budget
    expect(budgetItemUsesCategory([create('n', 'food')], 'w1', ['rent'])).toBe(false)
    expect(budgetItemUsesCategory([create('n', 'food')], 'w2', ['food'])).toBe(false)
  })
})

describe('export is unchanged by the version', () => {
  it('a budget with a version exports the same fields as before', () => {
    const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }
    const w = { wallet, members: [], accounts: [], categories: [], budgets: [bud('b1', 'c1', M, { amountMinor: 50000, rollover: true, version: 7 })], transactions: [], recurringRules: [], recurringSkips: [], wishlistItems: [], installmentPlans: [], events: [], reservedFunds: [], reservedFundEntries: [], reservedFundSkips: [] }
    const input = { userId: 'me', exportedAt: new Date('2026-12-01T00:00:00Z'), profile: { displayName: 'Me', avatarUrl: null }, wallets: [w], privateWishlistItems: [], incomeDeclaration: { netMonthlyIncomeMinor: null, workHoursPerWeek: null } } as unknown as ExportInput
    const doc = buildExport(input) as unknown as { wallets: { budgets: unknown[] }[] }
    expect(doc.wallets[0]!.budgets).toEqual([{ id: 'b1', category_id: 'c1', month: M, amount_minor: 50000, rollover: true, currency: 'PHP' }])
  })
})
