// Split template on recurring rules (spec 9.3, 9.6): the rule form's Split section and the Split section when confirming an occurrence.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SplitData } from '../../domain/finance'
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
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null }) }))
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
const equal3: SplitData = { method: 'equal', shares: [{ user_id: 'me', amount_minor: 3334 }, { user_id: 'b', amount_minor: 3333 }, { user_id: 'c', amount_minor: 3333 }] }

beforeEach(() => {
  members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
  recurringData.rules = []
  vi.clearAllMocks()
})
// Under full-suite CPU load the default 1000 ms async-util timeout and 5 s test timeout are too tight for these long flows.
configure({ asyncUtilTimeout: 4000 })
vi.setConfig({ testTimeout: 15_000 })
afterEach(cleanup)

const confirmPage = (r: RecurringRule, w = wallet()) => render(<TransactionsPage wallet={w} userId="me" quickAdd confirm={confirmPrefill(r, '2026-11-01')} />)

describe('rule form', () => {
  it('a new expense rule in a Split wallet starts as Split equally among everyone and sends the template', async () => {
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await userEvent.click(screen.getAllByRole('button', { name: /new (recurring )?rule/i })[0]!)
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Rule' }))
    await waitFor(() => expect(recurringService.create).toHaveBeenCalled())
    const sent = (recurringService.create.mock.calls[0] as unknown as [{ split_template: SplitData }])[0]
    expect(sent.split_template).toEqual({ method: 'equal', shares: [{ user_id: 'me', amount_minor: 3334 }, { user_id: 'b', amount_minor: 3333 }, { user_id: 'c', amount_minor: 3333 }] })
  })
  it('a Shared Log wallet has no Split section for a new rule', async () => {
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    await userEvent.click(screen.getAllByRole('button', { name: /new (recurring )?rule/i })[0]!)
    expect(screen.queryByRole('radio', { name: 'Split equally' })).toBeNull()
  })
  it('editing a rule with a template shows it, even in a Shared Log wallet, where Not split removes it', async () => {
    recurringData.rules = [rule({ split_template: equal3 })]
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    await userEvent.click(await screen.findByRole('button', { name: /^Edit/ }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true))
    await userEvent.click(await screen.findByRole('radio', { name: 'Not split' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalled())
    expect((recurringService.update.mock.calls[0] as unknown as [string, { split_template: unknown }])[1].split_template).toBeNull()
  })
  it('editing a rule without a template in a Split wallet starts as Not split (nothing is added to old rules)', async () => {
    recurringData.rules = [rule({ split_template: null })]
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await userEvent.click(await screen.findByRole('button', { name: /^Edit/ }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true))
  })
  it('the list marks a template with its people, and "Split needs updating" when someone is not a current member', async () => {
    recurringData.rules = [
      rule({ id: 'r1', note: 'Rent', split_template: equal3 }),
      rule({ id: 'r2', note: 'Power', split_template: { method: 'equal', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'gone', amount_minor: 5000 }] } }),
      rule({ id: 'r3', note: 'Water', split_template: null }),
    ]
    render(<RecurringPage wallet={wallet()} userId="me" />)
    expect(screen.getAllByText('Split · 3 people')).toHaveLength(1)
    expect(screen.getAllByText('Split · 2 people')).toHaveLength(1)
    await waitFor(() => expect(screen.getAllByText('Split needs updating')).toHaveLength(1))
  })
})

describe('confirming an occurrence', () => {
  it('pre-fills the Split section from the template for the form amount', async () => {
    confirmPage(rule({ split_template: equal3 }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true))
    expect(screen.getByLabelText('You share').textContent).toBe('₱33.34')
    expect(screen.queryByText(/left out of this split/)).toBeNull()
  })
  it('drops a participant who left with a note, recomputes Equal, and saves the split with the transaction', async () => {
    confirmPage(rule({ split_template: { method: 'equal', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'gone', amount_minor: 5000 }] } }))
    await waitFor(() => expect(screen.getByText('Former member is no longer a member and was left out of this split.')).toBeTruthy())
    expect(screen.getByLabelText('You share').textContent).toBe('₱100.00')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    const sent = (saveTransaction.mock.calls[0] as unknown as [string, { split: SplitData; recurring_rule_id: string }])[1]
    expect(sent.recurring_rule_id).toBe('r1')
    expect(sent.split).toEqual({ method: 'equal', shares: [{ user_id: 'me', amount_minor: 10000 }] })
  })
  it('Exact keeps the remaining amounts, shows what is still to assign and blocks Save', async () => {
    confirmPage(rule({ split_template: { method: 'exact', shares: [{ user_id: 'me', amount_minor: 6000 }, { user_id: 'gone', amount_minor: 4000 }] } }))
    await waitFor(() => expect(screen.getByText('₱40.00 still to assign')).toBeTruthy())
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    expect(saveTransaction).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/add up to ₱60\.00, but the amount is ₱100\.00/)
    await userEvent.click(await screen.findByRole('radio', { name: 'Not split' })) // the way out: Not split saves
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
  })
  it('a Deleted account participant is dropped by that name; Percentage shows the percent still to assign', async () => {
    confirmPage(rule({ split_template: { method: 'percentage', shares: [{ user_id: 'me', amount_minor: 7000, percentage_bp: 7000 }, { user_id: null, amount_minor: 3000, percentage_bp: 3000 }] } }))
    await waitFor(() => expect(screen.getByText('Deleted account is no longer a member and was left out of this split.')).toBeTruthy())
    expect(screen.getByText('30% still to assign')).toBeTruthy()
  })
  it('a rule without a template starts as Not split; a snapshot from before templates says so', async () => {
    const { unmount } = confirmPage(rule({ split_template: null }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true))
    expect(screen.queryByText(/isn't saved on this device/)).toBeNull()
    unmount()
    const old = rule()
    delete old.split_template
    confirmPage(old)
    await waitFor(() => expect(screen.getByText("This rule's split isn't saved on this device yet.")).toBeTruthy())
    expect((await screen.findByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true)
  })
  it('without a saved member list the split starts as Not split', async () => {
    members.current = null
    confirmPage(rule({ split_template: equal3 }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Not split' })).toBeTruthy())
    expect((await screen.findByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true)
  })
  it('a Shared Log wallet has no Split section and the template is ignored', async () => {
    confirmPage(rule({ split_template: equal3 }), wallet({ mode: 'shared_log' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add Transaction' })).toBeTruthy())
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    expect((saveTransaction.mock.calls[0] as unknown as [string, { split?: unknown }])[1].split).toBeUndefined()
  })
  it('an installment payment (a transfer) is still never split', async () => {
    render(<TransactionsPage wallet={wallet()} userId="me" quickAdd confirm={{ planId: 'p1', number: 1, count: 3, planName: 'Visa: Laptop', date: '2026-11-01', type: 'transfer', accountId: 'a1', destinationAccountId: 'a1', categoryId: '', amount: '100.00', note: '' } as never} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add Transfer' })).toBeTruthy())
    expect(within(document.body).queryByRole('group', { name: 'Split' })).toBeNull()
  })
})

describe('income rules (spec 9.3, 9.6)', () => {
  const sentRule = (fn: typeof recurringService.create | typeof recurringService.update, at = 0) => (fn.mock.calls[at] as unknown as [...unknown[], { type: string; split_template?: SplitData | null }]).at(-1) as { type: string; split_template?: SplitData | null }
  it('a new income rule starts as Not split (a new expense rule starts equal) and sends no template', async () => {
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await userEvent.click(screen.getAllByRole('button', { name: /new (recurring )?rule/i })[0]!)
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true))
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect((await screen.findByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('The person who received this owes the others their shares.')).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Rule' }))
    await waitFor(() => expect(recurringService.create).toHaveBeenCalled())
    expect(sentRule(recurringService.create)).toMatchObject({ type: 'income', split_template: null })
  })
  it('an income rule can be split: the template is sent with the income type', async () => {
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await userEvent.click(screen.getAllByRole('button', { name: /new (recurring )?rule/i })[0]!)
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100')
    await userEvent.selectOptions(screen.getByLabelText('Account'), 'a1')
    await userEvent.click(await screen.findByRole('radio', { name: 'Split equally' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add Rule' }))
    await waitFor(() => expect(recurringService.create).toHaveBeenCalled())
    expect(sentRule(recurringService.create)).toMatchObject({ type: 'income', split_template: equal3 })
  })
  it('editing an income rule keeps its template; changing the type to expense clears it (a new one can be set in the same edit)', async () => {
    recurringData.rules = [rule({ type: 'income', category_id: 'c2', split_template: equal3 })]
    render(<RecurringPage wallet={wallet()} userId="me" />)
    await userEvent.click(await screen.findByRole('button', { name: /^Edit/ }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true))
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalledTimes(1))
    expect(sentRule(recurringService.update)).toMatchObject({ type: 'income', split_template: equal3 })
    await userEvent.click(await screen.findByRole('button', { name: /^Edit/ }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Expense' }))
    expect((await screen.findByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true) // never the new-rule default for an edit
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'c1')
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalledTimes(2))
    expect(sentRule(recurringService.update, 1)).toMatchObject({ type: 'expense', split_template: null })
  })
  it('a type change in a Shared Log wallet clears the kept template too (the server would otherwise need current members)', async () => {
    recurringData.rules = [rule({ split_template: equal3 })]
    render(<RecurringPage wallet={wallet({ mode: 'shared_log' })} userId="me" />)
    await userEvent.click(await screen.findByRole('button', { name: /^Edit/ }))
    await userEvent.click(await screen.findByRole('radio', { name: 'Income' }))
    expect(screen.queryByRole('group', { name: 'Split' })).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(recurringService.update).toHaveBeenCalled())
    expect(sentRule(recurringService.update)).toMatchObject({ type: 'income', split_template: null })
  })
  it('confirming an income rule pre-fills the split from its template and saves it with the income', async () => {
    confirmPage(rule({ type: 'income', category_id: 'c2', split_template: { method: 'equal', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'gone', amount_minor: 5000 }] } }))
    await waitFor(() => expect(screen.getByText('Former member is no longer a member and was left out of this split.')).toBeTruthy())
    expect((await screen.findByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('The person who received this owes the others their shares.')).toBeTruthy()
    await userEvent.click(await screen.findByRole('button', { name: 'Add Transaction' }))
    await waitFor(() => expect(saveTransaction).toHaveBeenCalled())
    const sent = (saveTransaction.mock.calls[0] as unknown as [string, { type: string; split: SplitData; recurring_rule_id: string }])[1]
    expect(sent).toMatchObject({ type: 'income', recurring_rule_id: 'r1' })
    expect(sent.split).toEqual({ method: 'equal', shares: [{ user_id: 'me', amount_minor: 10000 }] })
  })
  it('an income rule without a template starts as Not split on confirm', async () => {
    confirmPage(rule({ type: 'income', category_id: 'c2', split_template: null }))
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true))
  })
})
