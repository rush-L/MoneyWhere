// Income plan on recurring income rules (spec 9.3): the rule form's Income plan field, the list marker and the confirm hint.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { TransactionsPage } from '../transactions/TransactionsPage'
import { confirmPrefill, type RecurringRule } from './recurring'
import { RecurringPage } from './RecurringPage'

const saveTransaction = vi.fn(async () => 'sent')
const offline = { items: [] as unknown[], online: true, syncedTick: 0, cache: null, saveTransaction, editTransaction: vi.fn(), deleteTransaction: vi.fn(), discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../events/eventData', () => ({ useEventData: () => ({ data: null }) }))
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null, planName: (id: string) => (id === 'p1' ? 'Salary plan' : null) }) }))
const plansState: { data: { plans: { id: string; name: string }[]; allocations: [] } | null; stale: boolean } = { data: null, stale: false }
vi.mock('../incomePlans/incomePlansData', () => ({ useIncomePlans: () => ({ ...plansState, checking: false, error: null, reload: async () => {} }) }))
vi.mock('../installments/InstallmentsSection', () => ({ InstallmentsSection: () => null }))

const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
vi.mock('../wallets/membershipService', () => ({ createMembershipService: () => ({ listMembers: async () => members.current ?? [] }) }))

const acc: Account = { id: 'a1', walletId: 'w1', name: 'Cash', type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false }
const cat: Category = { id: 'c1', walletId: 'w1', parentId: null, name: 'Rent', kind: 'expense' }
const incCat: Category = { id: 'c2', walletId: 'w1', parentId: null, name: 'Salary', kind: 'income' }
vi.mock('../transactions/transactionService', async (orig) => ({ ...(await orig<typeof import('../transactions/transactionService')>()), createTransactionService: () => ({ list: async () => [], existingIds: async () => [] }) }))
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async () => [acc] }) }))
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => [cat, incCat] }) }))
vi.mock('../wishlist/wishlistService', () => ({ createWishlistService: () => ({ names: async () => ({}) }) }))
vi.mock('../installments/installmentService', () => ({ createInstallmentService: () => ({ list: async () => [] }) }))
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => ({ names: async () => ({}) }) }))
vi.mock('../split/splitService', async (orig) => ({ ...(await orig<typeof import('../split/splitService')>()), createSplitService: () => ({ expenses: async () => [] }) }))

const recurringService = { create: vi.fn(async () => {}), update: vi.fn(async () => {}), setPaused: vi.fn(), remove: vi.fn(), skip: vi.fn(), unskip: vi.fn() }
vi.mock('./recurringService', async (orig) => ({ ...(await orig<typeof import('./recurringService')>()), createRecurringService: () => recurringService }))
const recurringData: { rules: RecurringRule[] } = { rules: [] }
vi.mock('./useRecurringData', () => ({
  useRecurringData: () => ({ data: { rules: recurringData.rules, skips: [], links: [], accounts: [acc], categories: [cat, incCat] }, stale: false, checking: false, error: null, reload: async () => {} }),
}))

const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const rule = (o: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 'r1', wallet_id: 'w1', type: 'expense', amount_minor: 10000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: null, note: 'Rent',
  frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null, paused_at: null, created_by: 'me', ...o,
})

beforeEach(() => {
  members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
  recurringData.rules = []
  plansState.data = { plans: [{ id: 'p1', name: 'Salary plan' }, { id: 'p2', name: 'Bonus' }], allocations: [] }
  plansState.stale = false
  vi.clearAllMocks()
})
afterEach(cleanup)

const sent = (fn: typeof recurringService.create | typeof recurringService.update) => (fn.mock.calls[0] as unknown as unknown[]).at(-1) as { type: string; income_plan_id?: string | null }
const newRule = async () => userEvent.click(screen.getAllByRole('button', { name: /new (recurring )?rule/i })[0]!)

describe('rule form: Income plan', () => {
  it('only an income rule shows the field; choosing a plan sends it', async () => {
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await newRule()
    expect(screen.queryByLabelText(/^Income plan/)).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: 'Income' }))
    const select = screen.getByLabelText(/^Income plan/) as HTMLSelectElement
    expect([...select.options].map((o) => o.text)).toEqual(['None', 'Salary plan', 'Bonus'])
    expect(select.value).toBe('')
    expect(screen.getByText(/never reserves or moves money/)).toBeTruthy()
    await userEvent.selectOptions(select, 'p1')
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.click(screen.getByRole('button', { name: 'Add Rule' }))
    await waitFor(() => expect(recurringService.create).toHaveBeenCalled())
    expect(sent(recurringService.create)).toMatchObject({ type: 'income', income_plan_id: 'p1' })
  })
  it('an expense rule sends none; an income rule left at None sends null', async () => {
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    await newRule()
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(screen.getByRole('button', { name: 'Add Rule' }))
    await waitFor(() => expect(recurringService.create).toHaveBeenCalled())
    expect(sent(recurringService.create)).toMatchObject({ type: 'expense', income_plan_id: null })
  })
  it('editing starts from the rule\'s plan; changing the type to expense clears it', async () => {
    recurringData.rules = [rule({ type: 'income', category_id: 'c2', income_plan_id: 'p2', split_template: null })]
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    expect(screen.getByText('Plan · Bonus')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /^Edit/ }))
    expect((screen.getByLabelText(/^Income plan/) as HTMLSelectElement).value).toBe('p2')
    await userEvent.click(screen.getByRole('radio', { name: 'Expense' }))
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalled())
    expect(sent(recurringService.update)).toMatchObject({ type: 'expense', income_plan_id: null })
  })
  it('while the plans are not loaded (or only from an old snapshot) the field is disabled and the plan is left as it is', async () => {
    plansState.stale = true
    recurringData.rules = [rule({ type: 'income', category_id: 'c2', income_plan_id: 'p1', split_template: null })]
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    await userEvent.click(screen.getByRole('button', { name: /^Edit/ }))
    expect((screen.getByLabelText(/^Income plan/) as HTMLSelectElement).disabled).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalled())
    expect(sent(recurringService.update)).not.toHaveProperty('income_plan_id')
  })
})

describe('confirming an income rule with a plan', () => {
  it('says the plan will be applied when the income is saved; nothing extra is sent with the transaction', async () => {
    render(<TransactionsPage wallet={wallet({ mode: 'shared_log' })} userId="me" quickAdd confirm={confirmPrefill(rule({ type: 'income', category_id: 'c2', income_plan_id: 'p1', split_template: null }), '2026-11-01')} />)
    await waitFor(() => expect(screen.getByText('Plan "Salary plan" will be applied to this income when it is saved, if it fits the amount.')).toBeTruthy())
    await userEvent.click(screen.getByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    const tx = (saveTransaction.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]
    expect(tx).toMatchObject({ type: 'income', recurring_rule_id: 'r1' })
    expect(JSON.stringify(tx)).not.toContain('p1')
  })
  it('no hint for a rule without a plan', async () => {
    render(<TransactionsPage wallet={wallet({ mode: 'shared_log' })} userId="me" quickAdd confirm={confirmPrefill(rule({ type: 'income', category_id: 'c2', income_plan_id: null, split_template: null }), '2026-11-01')} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add Transaction' })).toBeTruthy())
    expect(screen.queryByText(/will be applied to this income/)).toBeNull()
  })
})
