// Loan follow-ups UI (spec 9.5): interest method control, extra payment dialog, plan view window. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EXTRA_TOO_LARGE, loanSchedule } from '../../domain/finance'
import type { Account } from '../accounts/account'
import type { RecurringSnapshot } from '../recurring/recurring'
import { ExtraPaymentDialog } from './ExtraPaymentDialog'
import { InstallmentsSection } from './InstallmentsSection'
import { PlanView } from './PlanView'
import { InstallmentError } from './installmentService'
import type { InstallmentPlan, LoanExtraRow } from './installments'

vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const create = vi.fn<(plan: unknown) => Promise<object>>(async () => ({}))
const recordExtra = vi.fn<(call: Record<string, unknown>) => Promise<object>>(async () => ({}))
vi.mock('./installmentService', async (orig) => ({ ...(await orig<typeof import('./installmentService')>()), createInstallmentService: () => ({ create, recordExtra }) }))

const acc = (id: string, name: string, type: string) => ({ id, walletId: 'w1', name, type, openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: true, dueDay: null }) as unknown as Account
const accounts = [acc('car', 'Car loan', 'loan'), acc('cash', 'Cash', 'cash'), acc('bank', 'Bank', 'bank'), acc('visa', 'Visa', 'credit_card')]
const cats = [{ id: 'int', walletId: 'w1', parentId: null, name: 'Interest', kind: 'expense' }]
const loan = (o: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'p1', wallet_id: 'w1', account_id: 'car', pay_from_account_id: 'cash', principal_minor: 10_000_000, fee_minor: 0, payment_count: 12, first_payment_date: '2027-01-15', note: 'Car',
  purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: 'me', annual_rate_bp: 1200, interest_category_id: 'int', ...o,
})
const extraRow = (o: Partial<LoanExtraRow> = {}): LoanExtraRow => ({ id: 'x1', transaction_id: 'tx1', after_payment: 2, amount_minor: 500_000, created_at: '2027-03-20T08:00:00+00:00', created_by: 'me', ...o })
const snapshot = (plans: InstallmentPlan[], planLinks: { installment_plan_id: string; installment_number: number }[] = []) => ({ rules: [], skips: [], links: [], plans, planLinks, accounts, categories: cats }) as unknown as RecurringSnapshot & { accounts: Account[] }

const section = (plans: InstallmentPlan[], o: { links?: { installment_plan_id: string; installment_number: number }[]; online?: boolean; canEditNow?: boolean } = {}) =>
  render(<InstallmentsSection wallet={{ id: 'w1' }} userId="me" data={snapshot(plans, o.links) as never} items={[]} online={o.online ?? true} canEditNow={o.canEditNow ?? true} archived={false} isOwner labels={null} reload={async () => {}} />)

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2027, 0, 10))
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('new loan schedule: interest method', () => {
  async function openForm() {
    const user = userEvent.setup({ advanceTimers: () => {} })
    section([])
    await user.click(screen.getByRole('button', { name: 'New loan schedule' }))
    await user.selectOptions(screen.getByLabelText('Loan account'), 'car')
    await user.type(screen.getByLabelText(/^Amount to repay/), '100000')
    return user
  }
  it('shows the count range and hides the method until a rate is entered', async () => {
    await openForm()
    expect(screen.getByLabelText('Number of payments (2 to 360)')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Interest method' })).toBeNull()
  })
  it('with a rate: Declining balance is the default; Add-on changes the preview and what is sent', async () => {
    const user = await openForm()
    await user.type(screen.getByLabelText(/^Interest rate/), '12')
    const group = screen.getByRole('group', { name: 'Interest method' })
    const declining = within(group).getByRole('button', { name: 'Declining balance' })
    const addOn = within(group).getByRole('button', { name: 'Add-on (flat)' })
    expect(declining.getAttribute('aria-pressed')).toBe('true')
    expect(addOn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText(/on what you still owe/)).toBeTruthy()
    expect(screen.getByText(/^11 payments of ₱8,884\.88/).textContent).not.toMatch(/add-on/)
    await user.click(addOn)
    expect(addOn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText(/full amount for the whole term/)).toBeTruthy()
    expect(screen.getByText('11 payments of ₱9,333.33, then ₱9,333.37 (total ₱112,000.00, interest ₱12,000.00, add-on)')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Create schedule' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0]![0]).toMatchObject({ rateBp: 1200, interestMethod: 'add_on', count: 12 })
  })
  it('accepts 360 payments and refuses 361', async () => {
    const user = await openForm()
    const count = screen.getByLabelText('Number of payments (2 to 360)')
    await user.clear(count)
    await user.type(count, '361')
    await user.click(screen.getByRole('button', { name: 'Create schedule' }))
    expect(screen.getByRole('alert').textContent).toBe('Number of payments must be 2 to 360.')
    expect(create).not.toHaveBeenCalled()
    await user.clear(count)
    await user.type(count, '360')
    await user.click(screen.getByRole('button', { name: 'Create schedule' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0]![0]).toMatchObject({ count: 360, interestMethod: 'annuity' })
  })
})

describe('plan cards', () => {
  it('say add-on in the meta, and Paid off instead of Completed for a paid-off plan', () => {
    const owed = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[1]!.balance
    section(
      [loan({ id: 'a', interest_method: 'add_on' }), loan({ id: 'b', note: 'Old', extras: [extraRow({ id: 'x', after_payment: 2, amount_minor: owed })] })],
      { links: [{ installment_plan_id: 'b', installment_number: 1 }, { installment_plan_id: 'b', installment_number: 2 }] },
    )
    expect(screen.getByText(/12% a year · add-on/)).toBeTruthy()
    expect(screen.getByText('Paid off')).toBeTruthy()
    expect(screen.queryByText('Completed')).toBeNull()
    expect(screen.getByText(/Paid off early · 2 of 12 payments/)).toBeTruthy()
  })
})

describe('plan view: long plans', () => {
  const handled = (n: number) => new Set(Array.from({ length: n }, (_, i) => `p1|${i + 1}`))
  const view = (p: InstallmentPlan, h: Set<string>) => render(<PlanView plan={p} isCard={false} accountName={() => 'Car loan'} categoryName={() => 'Interest'} handled={h} today="2027-01-10" />)
  const titles = () => screen.getAllByText(/^Payment \d+ of /).map((e) => e.textContent)
  it('a plan of 24 or fewer lists every payment and has no toggle', () => {
    view(loan({ payment_count: 24 }), new Set())
    expect(titles()).toHaveLength(24)
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull()
  })
  it('more than 24: 12 payments from the next unhandled one, then Show all N and Show fewer', async () => {
    view(loan({ payment_count: 120 }), handled(30))
    expect(titles()[0]).toBe('Payment 31 of 120')
    expect(titles()).toHaveLength(12)
    expect(screen.getByText('Showing payments 31 to 42 of 120')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Show all 120 payments' }))
    expect(titles()).toHaveLength(120)
    await userEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(titles()).toHaveLength(12)
  })
  it('all handled: the last 12', () => {
    view(loan({ payment_count: 60 }), handled(60))
    expect(titles()[0]).toBe('Payment 49 of 60')
    expect(titles()).toHaveLength(12)
  })
  it('extra payments are their own rows after the payment they follow; paid-off rows say Paid off', () => {
    const owed = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[1]!.balance
    view(loan({ extras: [extraRow({ after_payment: 2, amount_minor: owed })] }), handled(2))
    const items = screen.getAllByRole('listitem')
    const labels = items.map((i) => i.textContent ?? '')
    const at = labels.findIndex((t) => t.startsWith('Extra payment'))
    expect(labels[at - 1]).toMatch(/^Payment 2 of 12/)
    expect(labels[at + 1]).toMatch(/^Payment 3 of 12.*Paid off/)
    expect(screen.getAllByText('Paid off')).toHaveLength(10)
    expect(within(screen.getByTestId('extra-row')).getByText(/2027/)).toBeTruthy()
  })
  it('the Extra payment button is disabled with the reason', () => {
    render(<PlanView plan={loan()} isCard={false} accountName={() => 'Car loan'} categoryName={() => 'Interest'} handled={new Set()} today="2027-01-10" extra={{ onOpen: () => {}, enabled: true, reason: 'Record payment 2 first.' }} />)
    expect((screen.getByRole('button', { name: 'Extra payment' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Record payment 2 first.')).toBeTruthy()
  })
})

describe('Extra payment from the plan view', () => {
  it('any member sees the button; it is disabled while a confirmation is queued on this device and says why', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    const { rerender } = section([loan({ created_by: 'someone-else' })])
    await user.click(screen.getByRole('button', { name: /^View/ }))
    const btn = screen.getByRole('button', { name: 'Extra payment' }) as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    rerender(<InstallmentsSection wallet={{ id: 'w1' }} userId="me" data={snapshot([loan({ created_by: 'someone-else' })]) as never} items={[{ wallet_id: 'w1', op: 'CREATE', status: 'FAILED', payload: { installment_plan_id: 'p1', installment_number: 1 } } as never]} online canEditNow archived={false} isOwner={false} labels={null} reload={async () => {}} />)
    expect((screen.getByRole('button', { name: 'Extra payment' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Sync the queued payments of this plan first.')).toBeTruthy()
  })
})

describe('ExtraPaymentDialog', () => {
  const dialog = (o: { plan?: InstallmentPlan; online?: boolean; links?: { installment_plan_id: string; installment_number: number }[]; onDone?: () => void; onClose?: () => void } = {}) =>
    render(<ExtraPaymentDialog plan={o.plan ?? loan()} planLinks={o.links ?? [{ installment_plan_id: 'p1', installment_number: 1 }]} accounts={accounts} today="2027-01-10" online={o.online ?? true} canEditNow service={{ recordExtra } as never} onClose={o.onClose ?? (() => {})} onDone={o.onDone ?? (() => {})} />)
  const owed = loanSchedule({ principal: 10_000_000, rateBp: 1200, count: 12 }).rows[0]!.balance
  const peso = (m: number) => `₱${(m / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  it('shows what is still owed and defaults Pay from to the plan\'s, date to today', () => {
    dialog()
    expect(screen.getByText(/Still owed on the schedule/).textContent).toContain(peso(owed))
    expect((screen.getByLabelText('Pay from') as HTMLSelectElement).value).toBe('cash')
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2027-01-10')
    expect(within(screen.getByLabelText('Pay from')).queryByText('Visa')).toBeNull() // asset accounts only
    expect((screen.getByLabelText(/^Note/) as HTMLInputElement).maxLength).toBe(200)
  })
  it('Pay off fills the owed amount and the preview says the loan is paid off', async () => {
    dialog()
    await userEvent.click(screen.getByRole('button', { name: 'Pay off' }))
    expect((screen.getByLabelText(/^Amount/) as HTMLInputElement).value).toBe((owed / 100).toFixed(2))
    expect(screen.getByTestId('extra-preview').textContent).toBe('This pays off the loan. The 11 remaining payments are no longer due.')
  })
  it('previews the recalculated payments for a smaller amount, and warns above what is owed', async () => {
    dialog()
    await userEvent.type(screen.getByLabelText(/^Amount/), '20000')
    expect(screen.getByTestId('extra-preview').textContent).toMatch(/^Then 10 payments of ₱[\d,.]+, then ₱[\d,.]+ \(interest ₱[\d,.]+ less than before\)\.$/)
    await userEvent.clear(screen.getByLabelText(/^Amount/))
    await userEvent.type(screen.getByLabelText(/^Amount/), '999999')
    expect(screen.queryByTestId('extra-preview')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(EXTRA_TOO_LARGE)
  })
  it('submits once with ids made at opening; a retry after a failure sends the same ids', async () => {
    recordExtra.mockRejectedValueOnce(new InstallmentError('Could not reach the server.'))
    const onDone = vi.fn()
    const onClose = vi.fn()
    dialog({ onDone, onClose })
    await userEvent.type(screen.getByLabelText(/^Amount/), '1000')
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not reach the server.'))
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Extra payment recorded. The schedule was recalculated.'))
    expect(recordExtra).toHaveBeenCalledTimes(2)
    const [a, b] = recordExtra.mock.calls.map((c) => c[0]!)
    expect(a).toEqual(b)
    expect(a).toMatchObject({ planId: 'p1', fromAccountId: 'cash', amount: 100_000, date: '2027-01-10', note: null })
    expect(typeof a!.extraId).toBe('string')
    expect(a!.extraId).not.toBe(a!.transactionId)
    expect(onClose).toHaveBeenCalled()
  })
  it('a payoff says so in the notice', async () => {
    const onDone = vi.fn()
    dialog({ onDone })
    await userEvent.click(screen.getByRole('button', { name: 'Pay off' }))
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Loan paid off. The remaining payments are no longer due.'))
  })
  it('needs Pay from and a connection', async () => {
    dialog({ plan: loan({ pay_from_account_id: null }) })
    await userEvent.type(screen.getByLabelText(/^Amount/), '10')
    await userEvent.click(screen.getByRole('button', { name: 'Record extra payment' }))
    expect(screen.getByRole('alert').textContent).toMatch(/Choose a cash, e-wallet or bank account/)
    expect(recordExtra).not.toHaveBeenCalled()
    cleanup()
    dialog({ online: false })
    expect((screen.getByRole('button', { name: 'Record extra payment' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/needs an internet connection/)).toBeTruthy()
  })
})
