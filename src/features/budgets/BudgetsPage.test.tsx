import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Wallet } from '../wallets/wallet'
import type { BudgetOutboxItem } from '../offline/outbox/budgetOutbox'
import { currentMonth, type Budget } from './budget'
import { BudgetsPage } from './BudgetsPage'

const MONTH = currentMonth()
const food = { id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense', archivedAt: null, color: null }
const b1: Budget = { id: 'b1', walletId: 'w1', categoryId: 'food', month: MONTH, amountMinor: 800000, rollover: false, version: 1 }

const offline = {
  items: [] as unknown[],
  budgetItems: [] as BudgetOutboxItem[],
  syncedTick: 0,
  online: true,
  cache: null as unknown,
  saveBudget: vi.fn(),
  editBudget: vi.fn(),
  deleteBudget: vi.fn(),
  discardItem: vi.fn(),
  setWatchedWallet: vi.fn(),
}
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
// offline, a real fetch fails: the mock does too, so readThrough has only the snapshot (or nothing)
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => { if (!navigator.onLine) throw new Error('Failed to fetch'); return [food] } }) }))
vi.mock('./budgetService', async (orig) => ({
  ...(await orig<typeof import('./budgetService')>()),
  createBudgetService: () => ({ listAll: async () => [b1], spendingRange: async () => [], spending: async () => [] }),
}))

const wallet = (role: 'owner' | 'member'): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role, createdAt: '2026-01-01T00:00:00Z', archivedAt: null }) as Wallet
const item = (o: Partial<BudgetOutboxItem>): BudgetOutboxItem => ({
  kind: 'budget', seq: 1, id: 'b1', op: 'UPDATE', wallet_id: 'w1', user_id: 'me', mutation_id: 'm', expected_version: 1, base: b1,
  payload: { amount_minor: 900000, rollover: false }, created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, ...o,
})
/** A queued answer, as the provider gives it: the item is now in the outbox. */
const queuedWith = (i: BudgetOutboxItem) => async () => {
  offline.budgetItems = [i]
  return 'queued'
}
const open = async (role: 'owner' | 'member' = 'owner') => {
  render(<BudgetsPage wallet={wallet(role)} userId="me" />)
  await screen.findByRole('listitem')
}
const setOffline = () => {
  offline.online = false
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }) // readThrough reads the browser flag
}
const snapshot = { cats: [food], budgets: [b1], spend: [], carry: { budgets: [b1], spend: [] } }

beforeEach(() => {
  Object.assign(offline, { items: [], budgetItems: [], online: true, syncedTick: 0, cache: null })
  for (const f of [offline.saveBudget, offline.editBudget, offline.deleteBudget, offline.discardItem]) f.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
})

describe('Budgets page: offline changes', () => {
  it('a pending change shows its sync line and counts in the note', async () => {
    offline.budgetItems = [item({})]
    await open()
    expect(screen.getByText('↻ Saved on this device · waiting to sync')).toBeTruthy()
    expect(screen.getByText('Includes 1 budget change not yet saved to the server.')).toBeTruthy()
    expect(screen.getAllByText(/9,000\.00/).length).toBeGreaterThan(0) // the projected amount, not the server's 8,000.00
  })
  it('add sends the parsed budget; a queued answer says it is saved on this device', async () => {
    offline.saveBudget.mockImplementation(queuedWith(item({ op: 'CREATE', id: 'new', base: null, payload: { category_id: 'food', month: MONTH, amount_minor: 150000, rollover: false } })))
    await open()
    await userEvent.click(screen.getByRole('button', { name: '+ Add budget' }))
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'food')
    await userEvent.type(screen.getAllByLabelText('Budget amount (₱)').at(-1)!, '1500')
    await userEvent.click(screen.getByRole('button', { name: 'Add Budget' }))
    await waitFor(() => expect(offline.saveBudget).toHaveBeenCalledWith('w1', { category_id: 'food', month: MONTH, amount_minor: 150000, rollover: false }))
    expect(await screen.findByText("Saved on this device. It will sync when you're back online.")).toBeTruthy()
  })
  it('the "saved on this device" note goes away once the change has synced', async () => {
    offline.saveBudget.mockImplementation(async () => {
      offline.budgetItems = [item({ op: 'CREATE', id: 'new', base: null, payload: { category_id: 'food', month: MONTH, amount_minor: 150000, rollover: false } })]
      return 'queued'
    })
    const r = render(<BudgetsPage wallet={wallet('owner')} userId="me" />)
    await screen.findByRole('listitem')
    await userEvent.click(screen.getByRole('button', { name: '+ Add budget' }))
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'food')
    await userEvent.type(screen.getAllByLabelText('Budget amount (₱)').at(-1)!, '1500')
    await userEvent.click(screen.getByRole('button', { name: 'Add Budget' }))
    expect(await screen.findByText("Saved on this device. It will sync when you're back online.")).toBeTruthy()
    offline.budgetItems = [] // synced: the item is gone from the outbox
    r.rerender(<BudgetsPage wallet={wallet('owner')} userId="me" />)
    await waitFor(() => expect(screen.queryByText("Saved on this device. It will sync when you're back online.")).toBeNull())
  })
  it('edit and delete go through the offline layer with the shown budget', async () => {
    offline.editBudget.mockResolvedValue('synced')
    offline.deleteBudget.mockResolvedValue('synced')
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const amount = screen.getAllByLabelText('Budget amount (₱)')[0]! // the card's edit field comes before the (closed) add dialog
    await userEvent.clear(amount)
    await userEvent.type(amount, '700')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(offline.editBudget).toHaveBeenCalledWith('w1', expect.objectContaining({ id: 'b1', version: 1 }), { amount_minor: 70000, rollover: false }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    await waitFor(() => expect(offline.deleteBudget).toHaveBeenCalledWith('w1', expect.objectContaining({ id: 'b1' })))
  })
  it('an online conflict shows its message', async () => {
    const { BudgetConflictError } = await import('./budgetService')
    offline.editBudget.mockRejectedValue(new BudgetConflictError('Someone changed this budget first. Your change was not saved; the latest version is shown.'))
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Someone changed this budget first/)
  })
  it('a blocked or conflicting change is listed with a Dismiss button', async () => {
    offline.budgetItems = [item({ status: 'BLOCKED', last_error: 'Only the wallet owner can change budgets.' }), item({ id: 'x', status: 'CONFLICT', op: 'CREATE', base: null, payload: { category_id: 'food', month: MONTH, amount_minor: 1, rollover: false } })]
    await open()
    expect(screen.getByText(/Not synced: Only the wallet owner can change budgets\./)).toBeTruthy()
    expect(screen.getByText(/wasn't applied: someone changed this budget first/)).toBeTruthy()
    const dismiss = screen.getAllByRole('button', { name: 'Dismiss' })
    expect(dismiss).toHaveLength(2)
    await userEvent.click(dismiss[0]!)
    expect(offline.discardItem).toHaveBeenCalledWith('b1')
    expect(screen.queryByText(/Includes \d budget change/)).toBeNull() // blocked ones do not move the figures
  })
  it('a member sees no buttons, only the owner note', async () => {
    await open('member')
    expect(screen.queryByRole('button', { name: /Add budget/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.getByText('Only the wallet owner can manage budgets.')).toBeTruthy()
  })
  it('a member sees the owner note on a saved snapshot too', async () => {
    setOffline()
    offline.cache = { get: async () => snapshot, put: async () => {} }
    await open('member')
    expect(screen.getByText('Only the wallet owner can manage budgets.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  })
  it('the owner can act on a saved (stale) snapshot', async () => {
    setOffline()
    offline.cache = { get: async () => snapshot, put: async () => {} }
    offline.editBudget.mockImplementation(queuedWith(item({})))
    await open()
    expect(screen.getByText(/Showing data saved on this device/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(offline.editBudget).toHaveBeenCalled())
    expect(await screen.findByText("Saved on this device. It will sync when you're back online.")).toBeTruthy()
  })
  it('offline with no saved month there is nothing to add to', async () => {
    setOffline()
    render(<BudgetsPage wallet={wallet('owner')} userId="me" />)
    expect(await screen.findByText(/isn't available offline yet/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Add budget/ })).toBeNull()
  })
})
