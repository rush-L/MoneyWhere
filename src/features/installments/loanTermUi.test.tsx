// Loan safety and shortening the term (spec 9.5): the extra-payment choice and the plan view. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loanSchedule } from '../../domain/finance'
import { ExtraPaymentDialog } from './ExtraPaymentDialog'
import { PlanView } from './PlanView'
import type { InstallmentPlan, LoanExtraRow } from './installments'

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const recordExtra = vi.fn<(call: Record<string, unknown>) => Promise<object>>(async () => ({}))

const accounts = [{ id: 'car', name: 'Car loan', type: 'loan' }, { id: 'cash', name: 'Cash', type: 'cash' }]
const loan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'p1', wallet_id: 'w1', account_id: 'car', pay_from_account_id: 'cash', principal_minor: 10_000_000, fee_minor: 0, payment_count: 12, first_payment_date: '2027-01-15', note: 'Car',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', annual_rate_bp: 1200, interest_category_id: 'int', ...o,
})
const extraRow = (o: Partial<LoanExtraRow> = {}): LoanExtraRow => ({ id: 'x1', transaction_id: 'tx1', after_payment: 2, amount_minor: 3_000_000, created_at: '2027-03-20T08:00:00+00:00', created_by: 'me', ...o })
const owed = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[0]!.balance

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(cleanup)

describe('ExtraPaymentDialog: After this payment', () => {
  const dialog = (onDone: (n: string) => void = () => {}) =>
    render(<ExtraPaymentDialog plan={loan()} planLinks={[{ installment_plan_id: 'p1', installment_number: 1 }]} accounts={accounts} today="2027-01-10" online canEditNow service={{ recordExtra } as never} onClose={() => {}} onDone={onDone} />)
  const group = () => screen.getByRole('group', { name: 'After this payment' })

  it('offers Lower the payment (default) and Shorten the term', () => {
    dialog()
    const lower = within(group()).getByRole('radio', { name: 'Lower the payment' }) as HTMLInputElement
    const shorten = within(group()).getByRole('radio', { name: 'Shorten the term' }) as HTMLInputElement
    expect(lower.checked).toBe(true)
    expect(shorten.checked).toBe(false)
  })
  it('the preview follows the choice', async () => {
    dialog()
    await userEvent.type(screen.getByLabelText(/^Amount/), '30000')
    expect(screen.getByTestId('extra-preview').textContent).toMatch(/^Then 10 payments of/)
    await userEvent.click(screen.getByRole('radio', { name: 'Shorten the term' }))
    expect(screen.getByTestId('extra-preview').textContent).toMatch(/fewer payments: the loan ends with payment \d+/)
  })
  it('sends the chosen mode and says the term was shortened', async () => {
    const onDone = vi.fn()
    dialog(onDone)
    await userEvent.type(screen.getByLabelText(/^Amount/), '30000')
    await userEvent.click(screen.getByRole('radio', { name: 'Shorten the term' }))
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Extra payment recorded. The term was shortened.'))
    expect(recordExtra.mock.calls[0]![0]).toMatchObject({ amount: 3_000_000, termMode: 'shorten' })
  })
  it('sends lower by default', async () => {
    const onDone = vi.fn()
    dialog(onDone)
    await userEvent.type(screen.getByLabelText(/^Amount/), '1000')
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Extra payment recorded. The schedule was recalculated.'))
    expect(recordExtra.mock.calls[0]![0]).toMatchObject({ termMode: 'lower' })
  })
  it('a payoff hides the choice and always sends lower, even after Shorten was picked', async () => {
    dialog()
    await userEvent.type(screen.getByLabelText(/^Amount/), '30000')
    await userEvent.click(screen.getByRole('radio', { name: 'Shorten the term' }))
    await userEvent.click(screen.getByRole('button', { name: 'Pay off' }))
    expect(screen.queryByRole('group', { name: 'After this payment' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(recordExtra).toHaveBeenCalled())
    expect(recordExtra.mock.calls[0]![0]).toMatchObject({ amount: owed, termMode: 'lower' })
  })
})

describe('plan view of a shortened term', () => {
  const view = (p: InstallmentPlan, handled = new Set<string>()) => render(<PlanView plan={p} isCard={false} accountName={() => 'Car loan'} categoryName={() => 'Interest'} handled={handled} today="2027-01-10" />)
  it('says where the term ends, labels the extra and marks the rest Not needed (no interest lines)', () => {
    const p = loan({ extras: [extraRow({ term_mode: 'shorten' })] })
    const last = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 2, amount: 3_000_000, mode: 'shorten' }] }).lastPayment
    view(p, new Set(['p1|1', 'p1|2']))
    expect(screen.getByTestId('term-shortened').textContent).toMatch(new RegExp(`^Term shortened: the last payment is payment ${last} on `))
    expect(within(screen.getByTestId('extra-row')).getByText('Shortens the term')).toBeTruthy()
    expect(screen.getAllByText('Not needed')).toHaveLength(12 - last)
    expect(screen.queryByText('Paid off')).toBeNull()
    expect(screen.getByText(/Car loan · /, { selector: 'p' }).textContent).toContain(`2 of ${last} payments`)
    const item = screen.getByText(`Payment ${last + 1} of 12`).closest('li')!
    expect(within(item).queryByText('Interest')).toBeNull()
  })
  it('a lowering extra says so and a paid-off loan says Paid off, never Not needed', () => {
    view(loan({ extras: [extraRow()] }))
    expect(within(screen.getByTestId('extra-row')).getByText('Lowers the payment')).toBeTruthy()
    expect(screen.queryByTestId('term-shortened')).toBeNull()
    cleanup()
    view(loan({ extras: [extraRow({ amount_minor: loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[1]!.balance })] }), new Set(['p1|1', 'p1|2']))
    expect(screen.getAllByText('Paid off')).toHaveLength(10)
    expect(screen.queryByText('Not needed')).toBeNull()
  })
  it('the payoff says Pays off the loan; an earlier extra of the same paid-off plan keeps its own label', () => {
    const first = extraRow({ id: 'x1', after_payment: 2, amount_minor: 3_000_000, term_mode: 'lower' })
    const balance = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12, extras: [{ after: 2, amount: 3_000_000, mode: 'lower' }] }).rows[2]!.balance
    const payoff = extraRow({ id: 'x2', transaction_id: 'tx2', after_payment: 3, amount_minor: balance, created_at: '2027-04-20T08:00:00+00:00', term_mode: 'lower' })
    view(loan({ extras: [first, payoff] }), new Set(['p1|1', 'p1|2', 'p1|3']))
    const labels = screen.getAllByTestId('extra-row').map((row) => within(row).getByText(/Lowers the payment|Shortens the term|Pays off the loan/).textContent)
    expect(labels).toEqual(['Lowers the payment', 'Pays off the loan'])
    cleanup()
    view(loan({ extras: [first] }), new Set(['p1|1', 'p1|2'])) // not paid off: the last extra keeps its label
    expect(within(screen.getByTestId('extra-row')).getByText('Lowers the payment')).toBeTruthy()
  })
})
