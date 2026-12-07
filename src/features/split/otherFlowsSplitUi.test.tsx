// Split default for the other flows (spec 9.4, 9.5, 9.6, 12.3): Mark bought, Spend from fund, voice add and Pay in installments show the
// Split section in a Split wallet, starting as Split equally, and save the split with their link.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SplitData } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { TransactionsPage } from '../transactions/TransactionsPage'

const saveTransaction = vi.fn(async () => 'sent')
const offline = { items: [] as unknown[], online: true, syncedTick: 0, cache: null, saveTransaction, editTransaction: vi.fn(), deleteTransaction: vi.fn(), discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../events/eventData', () => ({ useEventData: () => ({ data: null }) }))
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null }) }))
vi.mock('../installments/InstallmentsSection', () => ({ InstallmentsSection: () => null }))

const heard: { cb: ((t: string) => void) | null } = { cb: null }
vi.mock('../transactions/useSpeech', () => ({ useSpeech: (cb: (t: string) => void) => { heard.cb = cb; return { supported: true, listening: false, error: null, start: vi.fn(), stop: vi.fn() } } }))

const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
vi.mock('../wallets/membershipService', () => ({ createMembershipService: () => ({ listMembers: async () => members.current ?? [] }) }))

const cash: Account = { id: 'a1', walletId: 'w1', name: 'Cash', type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false }
const visa: Account = { ...cash, id: 'a2', name: 'Visa', type: 'credit_card' }
const accounts: { current: Account[] } = { current: [cash, visa] }
const cats: Category[] = [{ id: 'c1', walletId: 'w1', parentId: null, name: 'Groceries', kind: 'expense' }, { id: 'c2', walletId: 'w1', parentId: null, name: 'Fees', kind: 'expense' }]
vi.mock('../transactions/transactionService', async (orig) => ({ ...(await orig<typeof import('../transactions/transactionService')>()), createTransactionService: () => ({ list: async () => [], existingIds: async () => [] }) }))
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async () => accounts.current }) }))
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => cats }) }))
vi.mock('../wishlist/wishlistService', () => ({ createWishlistService: () => ({ names: async () => ({}) }) }))
const createPlan = vi.fn(async (plan: unknown) => ({ plan }))
vi.mock('../installments/installmentService', async (orig) => ({ ...(await orig<typeof import('../installments/installmentService')>()), createInstallmentService: () => ({ list: async () => [], create: createPlan }) }))
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => ({ names: async () => ({}) }) }))
vi.mock('../split/splitService', async (orig) => ({ ...(await orig<typeof import('../split/splitService')>()), createSplitService: () => ({ expenses: async () => [] }) }))

const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })

const buy = (o: object = {}) => ({ wishlistItemId: 'i1', itemName: 'Laptop', mode: 'buy', fundingAccountId: '', date: '2026-11-01', type: 'expense', accountId: 'a1', destinationAccountId: '', categoryId: 'c1', amount: '100.00', note: 'Laptop', ...o }) as never
const spend = (o: object = {}) => ({ reservedFundId: 'f1', fundName: 'Christmas', capMinor: 10000, type: 'expense', accountId: 'a1', destinationAccountId: '', categoryId: 'c1', amount: '100.00', date: '2026-11-01', note: 'Christmas', ...o }) as never
type Sent = { split?: SplitData; wishlist_item_id?: string; reserved_fund_id?: string }
const sent = () => (saveTransaction.mock.calls[0] as unknown as [string, Sent])[1]
const page = (confirm?: unknown, w = wallet()) => render(<TransactionsPage wallet={w} userId="me" quickAdd confirm={confirm as never} />)
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement
const addButton = () => screen.getByRole('button', { name: 'Add Transaction' })

beforeEach(() => {
  members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
  accounts.current = [cash, visa]
  heard.cb = null
  vi.clearAllMocks()
})
afterEach(cleanup)

describe('Mark bought', () => {
  it('starts as Split equally and saves the split with the wishlist link', async () => {
    page(buy())
    await waitFor(() => expect(radio('Split equally').checked).toBe(true))
    expect(screen.getByLabelText('You share').textContent).toBe('₱33.34')
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().wishlist_item_id).toBe('i1')
    expect(sent().split).toEqual({ method: 'equal', shares: [{ user_id: 'me', amount_minor: 3334 }, { user_id: 'b', amount_minor: 3333 }, { user_id: 'c', amount_minor: 3333 }] })
  })
  it('Not split saves no split but keeps the link', async () => {
    page(buy())
    await waitFor(() => expect(radio('Not split')).toBeTruthy())
    await userEvent.click(radio('Not split'))
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().split).toBeUndefined()
    expect(sent().wishlist_item_id).toBe('i1')
  })
  it('a Shared Log wallet shows no section and sends no split', async () => {
    page(buy(), wallet({ mode: 'shared_log' }))
    await waitFor(() => expect(addButton()).toBeTruthy())
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().split).toBeUndefined()
  })
  it('funding and withdrawing (transfers) show no section', async () => {
    page(buy({ mode: 'fund', type: 'transfer', destinationAccountId: 'a2', fundingAccountId: 'a2' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add Transfer' })).toBeTruthy())
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
  })
})

describe('Spend from fund', () => {
  it('starts as Split equally and saves the split with the fund link', async () => {
    page(spend())
    await waitFor(() => expect(radio('Split equally').checked).toBe(true))
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().reserved_fund_id).toBe('f1')
    expect(sent().split?.shares.reduce((t, s) => t + s.amount_minor, 0)).toBe(10000)
  })
  it('the cap still applies', async () => {
    page(spend({ amount: '150.00' }))
    await waitFor(() => expect(radio('Split equally')).toBeTruthy())
    await userEvent.click(addButton())
    expect(saveTransaction).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/Christmas|Reserved|100\.00/)
  })
  it('a Shared Log wallet shows no section', async () => {
    page(spend(), wallet({ mode: 'shared_log' }))
    await waitFor(() => expect(addButton()).toBeTruthy())
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
  })
  it('a wishlist purchase from a fund carries the split, the wishlist link and the fund link', async () => {
    page(buy({ reservedFundId: 'f1', fundAccountId: 'a1', fundName: 'Christmas', capMinor: 10000 }))
    await waitFor(() => expect(radio('Split equally').checked).toBe(true))
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect([sent().wishlist_item_id, sent().reserved_fund_id]).toEqual(['i1', 'f1'])
    expect(sent().split?.method).toBe('equal')
  })
  it('the wishlist cap on a purchase from a fund still applies', async () => {
    page(buy({ reservedFundId: 'f1', fundAccountId: 'a1', fundName: 'Christmas', capMinor: 5000 }))
    await waitFor(() => expect(radio('Split equally')).toBeTruthy())
    await userEvent.click(addButton())
    expect(saveTransaction).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})

describe('voice add', () => {
  it('what was heard fills the amount, the section starts Split equally and the shares follow the amount', async () => {
    page()
    await waitFor(() => expect(screen.getByRole('button', { name: /Speak/ })).toBeTruthy())
    act(() => heard.cb?.('groceries 100 cash'))
    await waitFor(() => expect((screen.getByLabelText('Amount (₱)') as HTMLInputElement).value).toBe('100'))
    expect(radio('Split equally').checked).toBe(true)
    expect(screen.getByLabelText('You share').textContent).toBe('₱33.34')
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().split?.shares.map((s) => s.amount_minor)).toEqual([3334, 3333, 3333])
  })
  it('Not split after voice saves no split', async () => {
    page()
    await waitFor(() => expect(screen.getByRole('button', { name: /Speak/ })).toBeTruthy())
    act(() => heard.cb?.('groceries 100 cash'))
    await waitFor(() => expect(radio('Not split')).toBeTruthy())
    await userEvent.click(radio('Not split'))
    await userEvent.click(addButton())
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect(sent().split).toBeUndefined()
  })
})

describe('Pay in installments', () => {
  const open = async (w = wallet()) => {
    page(undefined, w)
    await waitFor(() => expect(screen.getByLabelText('Account')).toBeTruthy())
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a2')
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '1000')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Pay in installments' }))
  }
  const planArg = () => createPlan.mock.calls[0]![0] as { purchaseSplit: SplitData | null; feeSplit: SplitData | null; fee: number }

  it('shows the section starting Split equally and passes the purchase split and the fee split', async () => {
    await open()
    expect(radio('Split equally').checked).toBe(true)
    await userEvent.type(screen.getByLabelText(/Fee \(₱/), '1')
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱1.00: split equally among 3')
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(createPlan).toHaveBeenCalled())
    expect(planArg().purchaseSplit?.shares.map((s) => s.amount_minor)).toEqual([33334, 33333, 33333])
    expect(planArg().feeSplit?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['me', 34], ['b', 33], ['c', 33]])
  })
  it('an Exact purchase gives an Equal fee among the same people', async () => {
    await open()
    await userEvent.click(radio('Exact amounts'))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Charlie' })) // Charlie out
    const you = screen.getByLabelText('Share for You (₱)') as HTMLInputElement
    const bella = screen.getByLabelText('Share for Bella (₱)') as HTMLInputElement
    await userEvent.clear(you)
    await userEvent.type(you, '700')
    await userEvent.clear(bella)
    await userEvent.type(bella, '300')
    await userEvent.type(screen.getByLabelText(/Fee \(₱/), '300.01')
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.01: split equally among 2')
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(createPlan).toHaveBeenCalled())
    expect(planArg().purchaseSplit?.method).toBe('exact')
    expect(planArg().feeSplit?.method).toBe('equal')
    expect(planArg().feeSplit?.shares.map((s) => s.amount_minor)).toEqual([15001, 15000])
  })
  it('Not split passes null for both and says the fee is not split', async () => {
    await open()
    await userEvent.click(radio('Not split'))
    await userEvent.type(screen.getByLabelText(/Fee \(₱/), '300')
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: not split')
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(createPlan).toHaveBeenCalled())
    expect([planArg().purchaseSplit, planArg().feeSplit]).toEqual([null, null])
  })
  it('without a fee there is no fee line and no fee split', async () => {
    await open()
    expect(screen.queryByTestId('inst-fee-split')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(createPlan).toHaveBeenCalled())
    expect(planArg().feeSplit).toBeNull()
    expect(planArg().purchaseSplit).not.toBeNull()
  })
  it('a split that does not add up is refused before any call', async () => {
    await open()
    await userEvent.click(radio('Exact amounts'))
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    expect(createPlan).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeTruthy()
  })
  it('a Shared Log wallet shows no section and passes no splits', async () => {
    await open(wallet({ mode: 'shared_log' }))
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(createPlan).toHaveBeenCalled())
    expect([planArg().purchaseSplit, planArg().feeSplit]).toEqual([null, null])
  })
  it('a refusal from the server is shown to the person', async () => {
    createPlan.mockRejectedValueOnce(new Error('The split includes someone who is no longer a member. Nothing was saved. Change the split and try again.'))
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Add and create plan' }))
    await waitFor(() => expect(within(screen.getByRole('alert')).getByText(/no longer a member/)).toBeTruthy())
  })
})
