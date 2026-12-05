import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { InstallmentFields } from './InstallmentFields'
import { MAX_PAYMENTS, MIN_PAYMENTS, previewText, type PlanFormInput } from './installments'
import { formatPeso } from '../../domain/finance'
import type { Account } from '../accounts/account'

afterEach(cleanup)

const acct = (id: string, name: string, type: Account['type']): Account => ({ id, walletId: 'w1', name, type, openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false })
const accounts = [acct('a1', 'Wallet Cash', 'cash'), acct('a2', 'Test Card', 'credit_card')]
const base: PlanFormInput = { fee: '', feeCategoryId: '', count: '3', firstDate: '2027-01-15', payFromId: '', note: '' }

const setup = (value: Partial<PlanFormInput> = {}, extra: { preview?: string | null; firstDateValid?: string | null; disabled?: boolean } = {}) => {
  const onChange = vi.fn()
  render(<InstallmentFields value={{ ...base, ...value }} onChange={onChange} accounts={accounts} categories={[]} preview={extra.preview ?? null} firstDateValid={extra.firstDateValid ?? null} disabled={extra.disabled ?? false} />)
  return onChange
}

describe('InstallmentFields', () => {
  it('renders the plan fields', () => {
    setup()
    expect(screen.getByLabelText(/Fee \(₱, optional\)/)).toBeTruthy()
    expect(screen.getByLabelText(`Number of payments (${MIN_PAYMENTS} to ${MAX_PAYMENTS})`)).toBeTruthy()
    expect(screen.getByLabelText('First payment date')).toBeTruthy()
    expect(screen.getByLabelText(/Pay from/)).toBeTruthy()
    expect(screen.getByLabelText('Plan note (optional)')).toBeTruthy()
  })

  it('offers only non-credit accounts as pay-from sources', () => {
    setup()
    expect(screen.getByRole('option', { name: 'Wallet Cash' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Test Card' })).toBeNull()
  })

  it('reports field changes as patches', () => {
    const onChange = setup()
    fireEvent.change(screen.getByLabelText(/Fee \(₱/), { target: { value: '250' } })
    expect(onChange).toHaveBeenLastCalledWith({ fee: '250' })
    fireEvent.change(screen.getByLabelText(/Number of payments/), { target: { value: '6' } })
    expect(onChange).toHaveBeenLastCalledWith({ count: '6' })
    fireEvent.change(screen.getByLabelText('First payment date'), { target: { value: '2027-02-01' } })
    expect(onChange).toHaveBeenLastCalledWith({ firstDate: '2027-02-01' })
    fireEvent.change(screen.getByLabelText(/Pay from/), { target: { value: 'a1' } })
    expect(onChange).toHaveBeenLastCalledWith({ payFromId: 'a1' })
    fireEvent.change(screen.getByLabelText('Plan note (optional)'), { target: { value: 'Phone' } })
    expect(onChange).toHaveBeenLastCalledWith({ note: 'Phone' })
  })

  it('shows the fee category only once a fee is entered', () => {
    const { unmount } = render(<InstallmentFields value={base} onChange={() => {}} accounts={accounts} categories={[]} preview={null} firstDateValid={null} disabled={false} />)
    expect(screen.queryByLabelText('Fee category')).toBeNull()
    unmount()
    render(<InstallmentFields value={{ ...base, fee: '100' }} onChange={() => {}} accounts={accounts} categories={[]} preview={null} firstDateValid={null} disabled={false} />)
    expect(screen.getByLabelText('Fee category')).toBeTruthy()
  })

  it('disables the controls when disabled', () => {
    setup({}, { disabled: true })
    expect((screen.getByLabelText(/Fee \(₱/) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText(/Pay from/) as HTMLSelectElement).disabled).toBe(true)
  })

  it('shows the uneven-split preview with the payment date range', () => {
    // 1,000.00 over 3 payments: 2 of 333.33, then 333.34
    const text = previewText(100000, 0, 3, formatPeso)
    expect(text).toBe('2 payments of ₱333.33, then ₱333.34 (total ₱1,000.00)')
    setup({}, { preview: text, firstDateValid: '2027-01-15' })
    const el = screen.getByTestId('inst-preview')
    expect(el.textContent).toContain('2 payments of ₱333.33, then ₱333.34')
    expect(el.querySelectorAll('time')).toHaveLength(2)
  })

  it('shows no preview while the inputs are not valid', () => {
    setup()
    expect(screen.queryByTestId('inst-preview')).toBeNull()
  })
})
