// The fee of an existing expense converted to a plan can be split (spec 9.5 path 2, 9.6): it starts from the expense's split. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Participant, SplitData } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { TransactionRow } from '../transactions/transaction'
import { ConvertToPlanDialog, type ConvertSplitContext } from './ConvertToPlanDialog'

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const create = vi.fn<(plan: unknown) => Promise<object>>(async () => ({}))
vi.mock('./installmentService', async (orig) => ({ ...(await orig<typeof import('./installmentService')>()), createInstallmentService: () => ({ create }) }))

const card: Account = { id: 'card', walletId: 'w1', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: true } as Account
const cats: Category[] = [{ id: 'c1', walletId: 'w1', parentId: null, name: 'Groceries', kind: 'expense' }, { id: 'c2', walletId: 'w1', parentId: null, name: 'Fees', kind: 'expense' }]
const expense = { id: 'e1', account_id: 'card', destination_account_id: null, category_id: 'c1', type: 'expense', amount_minor: 100000, date: '2026-11-02', note: 'Laptop', created_by: 'me', paid_by_user_id: 'b', version: 1 } as TransactionRow
const people: Participant[] = [{ id: 'me', name: 'Alice' }, { id: 'b', name: 'Bella' }, { id: 'c', name: 'Charlie' }]
const labels = new Map([['me', 'You'], ['b', 'Bella'], ['c', 'Charlie']])
const data = (method: SplitData['method'], ...s: [string | null, number, number?][]): SplitData => ({ method, shares: s.map(([user_id, amount_minor, bp]) => ({ user_id, amount_minor, ...(bp !== undefined ? { percentage_bp: bp } : {}) })) })
const ctx = (o: Partial<ConvertSplitContext> = {}): ConvertSplitContext => ({ mode: 'split', existing: data('equal', ['me', 33334], ['b', 33333], ['c', 33333]), people, labels, userId: 'me', ...o })

const open = (split: ConvertSplitContext | undefined, e: TransactionRow = expense) => render(<ConvertToPlanDialog expense={e} accounts={[card]} categories={cats} online split={split} onClose={() => {}} onDone={() => {}} />)
const fee = async (v = '300') => userEvent.type(screen.getByLabelText(/^Fee \(₱/), v)
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement
const group = () => screen.queryByRole('group', { name: 'Split' })
const planArg = () => create.mock.calls[0]![0] as { fee: number; feeSplit: SplitData | null; existingPurchaseId: string; purchaseSplit: unknown }
const save = () => userEvent.click(screen.getByRole('button', { name: 'Create plan' }))

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('Split section for the fee of a converted expense', () => {
  it('shows only in a Split wallet and only with a fee', async () => {
    open(ctx())
    expect(group()).toBeNull()
    await fee()
    expect(group()).toBeTruthy()
    cleanup()
    open(ctx({ mode: 'shared_log' }))
    await fee()
    expect(group()).toBeNull()
    cleanup()
    open(undefined)
    await fee()
    expect(group()).toBeNull()
  })
  it('an Equal expense gives an Equal fee among the same people; the preview names it; the call carries the fee split and no purchase split', async () => {
    open(ctx())
    await fee()
    expect(radio('Split equally').checked).toBe(true)
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: split equally among 3')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg()).toMatchObject({ fee: 30000, existingPurchaseId: 'e1', purchaseSplit: null })
    expect(planArg().feeSplit?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['me', 10000], ['b', 10000], ['c', 10000]])
  })
  it('the leftover centavo goes to the expense payer while still a member (Bella here)', async () => {
    open(ctx())
    await fee('100.01')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['me', 3333], ['b', 3335], ['c', 3333]])
  })
  it('when the expense payer is no longer a member the leftover goes to the person converting', async () => {
    open(ctx({ people: people.filter((p) => p.id !== 'b'), existing: data('equal', ['me', 50000], ['c', 50000]) }))
    await fee('100.01')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['me', 5001], ['c', 5000]])
  })
  it('Exact amounts become Equal among the same people', async () => {
    open(ctx({ existing: data('exact', ['me', 70000], ['b', 30000]) }))
    await fee()
    expect(radio('Split equally').checked).toBe(true)
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: split equally among 2')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit).toMatchObject({ method: 'equal' })
    expect(planArg().feeSplit?.shares.map((s) => s.amount_minor)).toEqual([15000, 15000])
  })
  it('Percentages carry over with the same percentages', async () => {
    open(ctx({ existing: data('percentage', ['me', 60000, 6000], ['b', 40000, 4000]) }))
    await fee()
    expect(radio('Percentages').checked).toBe(true)
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: split by percentage among 2')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.shares).toEqual([{ user_id: 'me', amount_minor: 18000, percentage_bp: 6000 }, { user_id: 'b', amount_minor: 12000, percentage_bp: 4000 }])
  })
  it('an unsplit expense gives a Not split fee that sends no fee split', async () => {
    open(ctx({ existing: null }))
    await fee()
    expect(radio('Not split').checked).toBe(true)
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: not split')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit).toBeNull()
  })
  it('a former participant is dropped with the note and Equal is recomputed among the rest', async () => {
    open(ctx({ existing: data('equal', ['me', 33334], ['gone', 33333], ['c', 33333]) }))
    await fee()
    expect(screen.getByText("Former member is no longer a member and was left out of the fee's split.")).toBeTruthy()
    expect(screen.getByTestId('inst-fee-split').textContent).toBe('Fee ₱300.00: split equally among 2')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.shares.map((s) => [s.user_id, s.amount_minor])).toEqual([['me', 15000], ['c', 15000]])
  })
  it('a deleted account is named as such', async () => {
    open(ctx({ existing: data('equal', ['me', 50000], [null, 50000]) }))
    await fee()
    expect(screen.getByText("A deleted account is no longer a member and was left out of the fee's split.")).toBeTruthy()
  })
  it('Percentage shows what is still to assign and blocks Save until it is fixed or the method is changed', async () => {
    open(ctx({ existing: data('percentage', ['me', 60000, 6000], ['gone', 40000, 4000]) }))
    await fee()
    expect(screen.getByText('40% still to assign')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Create plan' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await save()
    expect(create).not.toHaveBeenCalled()
    await userEvent.click(radio('Split equally')) // another method fixes it
    expect(button.disabled).toBe(false)
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.method).toBe('equal')
  })
  it('Percentage fixed by typing the missing percentage saves', async () => {
    open(ctx({ existing: data('percentage', ['me', 60000, 6000], ['gone', 40000, 4000]) }))
    await fee()
    const input = screen.getByLabelText('Percentage for You') as HTMLInputElement
    await userEvent.clear(input)
    await userEvent.type(input, '100')
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit?.shares).toEqual([{ user_id: 'me', amount_minor: 30000, percentage_bp: 10000 }])
  })
  it('nobody left starts Not split with the notes, and saves with no fee split', async () => {
    open(ctx({ existing: data('equal', ['gone', 50000], [null, 50000]) }))
    await fee()
    expect(radio('Not split').checked).toBe(true)
    expect(screen.getAllByText(/was left out of the fee's split/)).toHaveLength(2)
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit).toBeNull()
  })
  it('a split that is not saved on this device starts Not split with a note instead of guessing', async () => {
    open(ctx({ existing: undefined }))
    await fee()
    expect(radio('Not split').checked).toBe(true)
    expect(screen.getByText("This expense's split isn't saved on this device yet, so its fee starts as Not split.")).toBeTruthy()
  })
  it('the method can be changed before saving', async () => {
    open(ctx())
    await fee()
    await userEvent.click(radio('Not split'))
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg().feeSplit).toBeNull()
  })
  it('a plan without a fee records nothing about a split', async () => {
    open(ctx())
    await save()
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(planArg()).toMatchObject({ fee: 0, feeSplit: null })
  })
})
