// Split incomes in the transaction form (spec 9.6, 14): a new income starts Not split, a new expense Split equally, changing the type resets the split,
// an edit of an income keeps its split, and the details show the shares. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SplitData, SplitExpense } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { TransactionRow } from '../transactions/transaction'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { TransactionsPage } from '../transactions/TransactionsPage'

const saveTransaction = vi.fn(async () => 'sent')
const editTransaction = vi.fn(async () => 'sent')
const offline = { items: [] as unknown[], online: true, syncedTick: 0, cache: null, saveTransaction, editTransaction, deleteTransaction: vi.fn(), discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../events/eventData', () => ({ useEventData: () => ({ data: null }) }))
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null }) }))
vi.mock('../installments/InstallmentsSection', () => ({ InstallmentsSection: () => null }))
vi.mock('../transactions/useSpeech', () => ({ useSpeech: () => ({ supported: false, listening: false, error: null, start: vi.fn(), stop: vi.fn() }) }))

const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
vi.mock('../wallets/membershipService', () => ({ createMembershipService: () => ({ listMembers: async () => members.current ?? [] }) }))

const cash: Account = { id: 'a1', walletId: 'w1', name: 'Cash', type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false }
const cats: Category[] = [
  { id: 'c1', walletId: 'w1', parentId: null, name: 'Groceries', kind: 'expense' },
  { id: 'c3', walletId: 'w1', parentId: null, name: 'Salary', kind: 'income' },
]
const rows: { current: TransactionRow[] } = { current: [] }
const splits: { current: SplitExpense[] | undefined } = { current: [] }
vi.mock('../transactions/transactionService', async (orig) => ({ ...(await orig<typeof import('../transactions/transactionService')>()), createTransactionService: () => ({ list: async () => rows.current, existingIds: async () => [] }) }))
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async () => [cash] }) }))
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => cats }) }))
vi.mock('../wishlist/wishlistService', () => ({ createWishlistService: () => ({ names: async () => ({}) }) }))
vi.mock('../installments/installmentService', async (orig) => ({ ...(await orig<typeof import('../installments/installmentService')>()), createInstallmentService: () => ({ list: async () => [], create: vi.fn() }) }))
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => ({ names: async () => ({}) }) }))
vi.mock('../split/splitService', async (orig) => ({ ...(await orig<typeof import('../split/splitService')>()), createSplitService: () => ({ expenses: async () => { if (!splits.current) throw new Error('offline'); return splits.current } }) }))

const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement
const row = (o: Partial<TransactionRow>): TransactionRow => ({ id: 't1', account_id: 'a1', destination_account_id: null, category_id: 'c3', type: 'income', amount_minor: 10000, date: '2026-11-02', note: 'Rent', created_by: 'me', paid_by_user_id: 'me', version: 1, ...o }) as TransactionRow
const half: SplitData = { method: 'equal', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'b', amount_minor: 5000 }] }
type Sent = { type: string; split?: SplitData | null; paid_by_user_id?: string | null }
const sentCreate = () => (saveTransaction.mock.calls[0] as unknown as [string, Sent])[1]
const sentEdit = () => (editTransaction.mock.calls[0] as unknown as [string, TransactionRow, Sent])[2]

beforeEach(() => {
  members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
  rows.current = []
  splits.current = []
  vi.clearAllMocks()
})
// Under full-suite CPU load the default 1000 ms async-util timeout and 5 s test timeout are too tight for these long flows.
configure({ asyncUtilTimeout: 4000 })
vi.setConfig({ testTimeout: 15_000 })
afterEach(cleanup)

describe('adding', () => {
  const open = async (w = wallet()) => {
    render(<TransactionsPage wallet={w} userId="me" quickAdd />)
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Expense' })).toBeTruthy())
  }
  it('a new expense starts as Split equally', async () => {
    await open()
    await waitFor(() => expect(radio('Split equally').checked).toBe(true))
    expect(screen.queryByText(/The person who received this owes the others/)).toBeNull()
  })
  it('a new income starts as Not split, with the income wording; the expense default comes back with the expense type', async () => {
    await open()
    await waitFor(() => expect(radio('Split equally').checked).toBe(true))
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect(radio('Not split').checked).toBe(true)
    expect(radio('Split equally').checked).toBe(false)
    expect(screen.getByText('The person who received this owes the others their shares.')).toBeTruthy()
    await userEvent.click(radio('Split equally')) // choosing a method on an income...
    expect(radio('Split equally').checked).toBe(true)
    await userEvent.click(await screen.findByRole('radio', { name: 'Expense' })) // ...is reset by a type change
    expect(radio('Split equally').checked).toBe(true) // a NEW expense: the default
    await userEvent.click(radio('Not split'))
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect(radio('Not split').checked).toBe(true)
  })
  it('a transfer shows no Split section', async () => {
    await open()
    await userEvent.click(await screen.findByRole('radio', { name: 'Transfer' }))
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
  })
  it('an income split saves with the income type, the shares and the leftover to who received it', async () => {
    await open()
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.click(radio('Split equally'))
    expect(screen.getByLabelText('You share').textContent).toBe('₱33.34')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sentCreate().type).toBe('income')
    expect(sentCreate().split?.shares.map((x) => [x.user_id, x.amount_minor])).toEqual([['me', 3334], ['b', 3333], ['c', 3333]])
  })
  it('an unsplit income sends no split', async () => {
    await open()
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sentCreate().split).toBeUndefined()
  })
  it('a Shared Log wallet has no section for an income either', async () => {
    await open(wallet({ mode: 'shared_log' }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
  })
})

describe('editing and the list', () => {
  const edit = async () => {
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Income' })).toBeTruthy())
  }
  beforeEach(() => {
    rows.current = [row({})]
    splits.current = [{ id: 't1', type: 'income', method: 'equal', payer: 'me', shares: half.shares }]
  })
  it('marks a split income in the list and lists each share', async () => {
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    const marker = await screen.findByText(/Split · 2 people/)
    await userEvent.click(marker)
    const list = within(marker.closest('details')!)
    expect(list.getAllByRole('listitem')).toHaveLength(2)
  })
  it('an edit keeps the income split: the section starts from the stored split, and the same split is sent', async () => {
    await edit()
    expect(radio('Split equally').checked).toBe(true)
    expect(screen.getByText('The person who received this owes the others their shares.')).toBeTruthy()
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(editTransaction).toHaveBeenCalled())
    expect(sentEdit().type).toBe('income')
    expect(sentEdit().split).toEqual(half)
  })
  it('changing the type to expense clears the split (an edit never gets the new-expense default); back to income restores the stored one', async () => {
    await edit()
    await userEvent.click(await screen.findByRole('radio', { name: 'Expense' }))
    expect(radio('Not split').checked).toBe(true)
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect(radio('Split equally').checked).toBe(true)
    await userEvent.click(await screen.findByRole('radio', { name: 'Expense' }))
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(editTransaction).toHaveBeenCalled())
    expect(sentEdit().type).toBe('expense')
    expect(sentEdit().split).toBeNull() // null removes it
  })
  it('a type change can carry a new split in the same edit', async () => {
    await edit()
    await userEvent.click(await screen.findByRole('radio', { name: 'Expense' }))
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(radio('Split equally'))
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(editTransaction).toHaveBeenCalled())
    expect(sentEdit().type).toBe('expense')
    expect(sentEdit().split?.method).toBe('equal')
    expect(sentEdit().split?.shares).toHaveLength(3)
  })
  it('without the split details on this device, the note says income and the amount cannot change', async () => {
    splits.current = undefined
    await edit()
    expect(screen.getByText(/this income's split is kept as it is/)).toBeTruthy()
    await userEvent.clear(screen.getByLabelText('Amount (₱)'))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '200')
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    expect(editTransaction).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/income's split details/)
  })
})
