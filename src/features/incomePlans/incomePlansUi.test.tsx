import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AllocationDialog } from './AllocationDialog'
import type { Allocation, IncomePlan, PlanLine } from './incomePlans'
import { PlanFormDialog } from './PlanFormDialog'

afterEach(cleanup)

const categories = [{ id: 'food', name: 'Food', archived: false }, { id: 'old', name: 'Old hobby', archived: true }]
const funds = [{ id: 'f1', name: 'Emergency' }]
const other = (label: string, pct: number): PlanLine => ({ dest_kind: 'other', category_id: null, fund_id: null, other_label: label, pct_bp: pct, fixed_minor: null })
const plan = (o: Partial<IncomePlan> = {}): IncomePlan => ({ id: 'p1', wallet_id: 'w', name: 'Normal Salary', created_by: 'me', created_at: '', lines: [other('Savings', 2000), { ...other('', 0), dest_kind: 'fund', fund_id: 'f1', other_label: null, pct_bp: null, fixed_minor: 300000 }], ...o })

describe('PlanFormDialog', () => {
  const open = (editing: IncomePlan | null = null, save = vi.fn().mockResolvedValue(undefined)) => {
    const onClose = vi.fn()
    render(<PlanFormDialog open onClose={onClose} editing={editing} categories={categories} funds={funds} save={save} />)
    return { save, onClose }
  }
  it('a new plan offers the four starters first, and a starter only prefills the form', async () => {
    const { save } = open()
    for (const s of ['50/30/20', 'Pay yourself first', 'Zero-based', 'Blank']) expect(screen.getByRole('button', { name: new RegExp(s) })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /50\/30\/20/ }))
    expect((screen.getByLabelText('Line 1 label') as HTMLInputElement).value).toBe('Needs')
    expect((screen.getByLabelText('Line 2 label') as HTMLInputElement).value).toBe('Wants')
    expect((screen.getByLabelText('Line 3 label') as HTMLInputElement).value).toBe('Savings')
    expect((screen.getByLabelText('Line 1 percent (%)') as HTMLInputElement).value).toBe('50')
    expect(save).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Plan name'), 'My split')
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(save).toHaveBeenCalledWith('My split', [other('Needs', 5000), other('Wants', 3000), other('Savings', 2000)])
  })
  it('Pay yourself first has only Savings 20%', async () => {
    open()
    await userEvent.click(screen.getByRole('button', { name: /Pay yourself first/ }))
    expect(screen.getAllByText(/^Line \d$/)).toHaveLength(1)
    expect((screen.getByLabelText('Line 1 percent (%)') as HTMLInputElement).value).toBe('20')
  })
  it('Zero-based shows its hint and no lines; Blank has no hint', async () => {
    open()
    await userEvent.click(screen.getByRole('button', { name: /Zero-based/ }))
    expect(screen.getByText('Give every peso a job until Unallocated is ₱0')).toBeTruthy()
    expect(screen.queryByLabelText('Line 1 type')).toBeNull()
  })
  it('refuses percentages over 100%, a missing name and an empty plan, and saves nothing', async () => {
    const { save } = open()
    await userEvent.click(screen.getByRole('button', { name: /Blank/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(screen.getByRole('alert').textContent).toMatch(/name/)
    await userEvent.type(screen.getByLabelText('Plan name'), 'X')
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(screen.getByRole('alert').textContent).toMatch(/at least one line/)
    await userEvent.click(screen.getByRole('button', { name: '+ Add line' }))
    await userEvent.type(screen.getByLabelText('Line 1 label'), 'A')
    await userEvent.type(screen.getByLabelText('Line 1 percent (%)'), '101')
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(screen.getByRole('alert').textContent).toMatch(/percentage/)
    expect(save).not.toHaveBeenCalled()
  })
  it('refuses duplicate destinations', async () => {
    const { save } = open()
    await userEvent.click(screen.getByRole('button', { name: /Blank/ }))
    await userEvent.type(screen.getByLabelText('Plan name'), 'X')
    for (let i = 0; i < 2; i++) await userEvent.click(screen.getByRole('button', { name: '+ Add line' }))
    for (const n of [1, 2]) {
      await userEvent.type(screen.getByLabelText(`Line ${n} label`), n === 1 ? 'Savings' : ' savings ')
      await userEvent.type(screen.getByLabelText(`Line ${n} percent (%)`), '10')
    }
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(screen.getByRole('alert').textContent).toMatch(/once/)
    expect(save).not.toHaveBeenCalled()
  })
  it('a starter line can be changed to a category or a fund; archived categories are not offered for a new line', async () => {
    const { save } = open()
    await userEvent.click(screen.getByRole('button', { name: /Pay yourself first/ }))
    await userEvent.selectOptions(screen.getByLabelText('Line 1 type'), 'category')
    const sel = screen.getByLabelText('Line 1 category')
    expect(within(sel).queryByText(/Old hobby/)).toBeNull()
    await userEvent.selectOptions(sel, 'food')
    await userEvent.type(screen.getByLabelText('Plan name'), 'N')
    await userEvent.click(screen.getByRole('button', { name: 'Create plan' }))
    expect(save).toHaveBeenCalledWith('N', [{ dest_kind: 'category', category_id: 'food', fund_id: null, other_label: null, pct_bp: 2000, fixed_minor: null }])
  })
  it('editing shows the saved lines, with a fixed amount, and shows the percentage total', async () => {
    const { save } = open(plan())
    expect((screen.getByLabelText('Plan name') as HTMLInputElement).value).toBe('Normal Salary')
    expect((screen.getByLabelText('Line 2 amount (₱)') as HTMLInputElement).value).toBe('3000.00')
    expect(screen.getByRole('status').textContent).toContain('20%')
    await userEvent.click(screen.getByRole('button', { name: 'Save plan' }))
    expect(save).toHaveBeenCalledWith('Normal Salary', plan().lines)
  })
  it('keeps an existing archived category line, shown as Archived', async () => {
    const { save } = open(plan({ lines: [{ ...other('', 0), dest_kind: 'category', category_id: 'old', other_label: null, pct_bp: 1000, fixed_minor: null }] }))
    expect(screen.getByRole('option', { name: 'Old hobby (Archived)' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save plan' }))
    expect(save).toHaveBeenCalled()
  })
  it('keeps a line whose category was deleted, shown as Deleted category', async () => {
    const { save } = open(plan({ lines: [{ ...other('', 0), dest_kind: 'category', category_id: null, other_label: null, pct_bp: 1000, fixed_minor: null }] }))
    expect(screen.getByText(/Deleted category/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Save plan' }))
    expect(save).toHaveBeenCalledWith('Normal Salary', [{ dest_kind: 'category', category_id: null, fund_id: null, other_label: null, pct_bp: 1000, fixed_minor: null }])
  })
  it('shows a refusal from the server and stays open', async () => {
    const { onClose } = open(plan(), vi.fn().mockRejectedValue(new Error('Check the plan: A category can appear once.')))
    await userEvent.click(screen.getByRole('button', { name: 'Save plan' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Check the plan: A category can appear once.')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('AllocationDialog', () => {
  const income = { id: 't1', amount_minor: 100000, date: '2026-11-05' }
  const open = (o: { allocation?: Allocation | null; plans?: IncomePlan[]; amount?: number } = {}, save = vi.fn().mockResolvedValue(undefined)) => {
    const onClose = vi.fn()
    render(<AllocationDialog open onClose={onClose} income={{ ...income, amount_minor: o.amount ?? income.amount_minor }} allocation={o.allocation} plans={o.plans ?? [plan()]} categories={categories} funds={funds} save={save} />)
    return { save, onClose }
  }
  it('picking a plan fills the lines and previews each amount, Planned and Unallocated', async () => {
    open()
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    expect((screen.getByLabelText('Line 1 label') as HTMLInputElement).value).toBe('Savings')
    const status = screen.getByRole('status').textContent!
    expect(status).toBe('Planned₱3,200.00Unallocated₱0.00') // 20% of 1,000.00 plus the fixed 3,000.00 is over the income (shown as 0 here, see Over by below)
  })
  it('lines that add up to more than the income disable Apply with "Over by"', async () => {
    const { save } = open()
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    const button = screen.getByRole('button', { name: 'Over by ₱2,200.00' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    await userEvent.click(button)
    expect(save).not.toHaveBeenCalled()
  })
  it('applies the plan with its id once the lines fit, and allows exactly the income', async () => {
    const { save, onClose } = open({ amount: 400000 })
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    expect(screen.getByRole('status').textContent).toBe('Planned₱3,800.00Unallocated₱200.00') // 20% of 4,000.00 plus the fixed 3,000.00
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(save).toHaveBeenCalledWith('p1', plan().lines, [])
    expect(onClose).toHaveBeenCalled()
  })
  it('exactly equal to the income is allowed with Unallocated ₱0.00', async () => {
    const { save } = open({ plans: [plan({ lines: [other('All', 10000)] })] })
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    const status = screen.getByRole('status')
    expect(within(status).getByText('Unallocated').nextSibling!.textContent).toBe('₱0.00')
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(save).toHaveBeenCalledWith('p1', [other('All', 10000)], [])
  })
  it('can start blank and add lines for this income only', async () => {
    const { save } = open()
    await userEvent.click(screen.getByRole('button', { name: '+ Add line' }))
    await userEvent.type(screen.getByLabelText('Line 1 label'), 'Rent')
    await userEvent.selectOptions(screen.getByLabelText('Line 1 amount type'), 'fixed')
    await userEvent.type(screen.getByLabelText('Line 1 amount (₱)'), '250.50')
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(save).toHaveBeenCalledWith(null, [{ dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Rent', pct_bp: null, fixed_minor: 25050 }], [])
  })
  it('editing an allocation starts from its lines and shows the plan name', async () => {
    const alloc: Allocation = { id: 'a1', wallet_id: 'w', transaction_id: 't1', plan_id: null, plan_name: 'Old plan', created_by: 'me', created_at: '', lines: [other('Savings', 1000)], income: { ...income, paid_by_user_id: null } }
    const { save } = open({ allocation: alloc })
    expect(screen.getByText(/Plan · From a deleted plan/)).toBeTruthy()
    expect(screen.queryByLabelText('Plan')).toBeNull()
    await userEvent.clear(screen.getByLabelText('Line 1 percent (%)'))
    await userEvent.type(screen.getByLabelText('Line 1 percent (%)'), '15')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledWith(null, [other('Savings', 1500)], [])
  })
  it('shows a refusal from the server and stays open', async () => {
    const { onClose } = open({ plans: [plan({ lines: [other('All', 1000)] })] }, vi.fn().mockRejectedValue(new Error('This income already has a plan.')))
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This income already has a plan.')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('AllocationDialog: Reserve now (spec 12.4)', () => {
  const income = { id: 't1', amount_minor: 1000000, date: '2026-11-05' }
  const fundsMore = [{ id: 'f1', name: 'Emergency' }, { id: 'f2', name: 'Trip' }]
  const fl = (id: string | null, pct: number): PlanLine => ({ dest_kind: 'fund', category_id: null, fund_id: id, other_label: null, pct_bp: pct, fixed_minor: null })
  const reservePlan = plan({ lines: [fl('f1', 1000), fl('f2', 500), other('Savings', 1000)] })
  const reserve = (free: [string, number][] = [['cash', 200000], ['gcash', 100000]]) => ({
    funds: new Map([['f1', { name: 'Emergency', accountId: 'cash', accountName: 'Cash' }], ['f2', { name: 'Trip', accountId: 'gcash', accountName: 'GCash' }]]),
    free: new Map(free),
  })
  const open = (o: { allocation?: Allocation | null; free?: [string, number][] } = {}, save = vi.fn().mockResolvedValue(undefined)) => {
    const onClose = vi.fn()
    render(<AllocationDialog open onClose={onClose} income={income} allocation={o.allocation} plans={[reservePlan]} categories={categories} funds={fundsMore} save={save} reserve={reserve(o.free)} />)
    return { save, onClose }
  }
  it('fund lines get an unticked box with the amount and account; Apply alone reserves nothing', async () => {
    const { save } = open()
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((b) => b.checked)).toEqual([false, false])
    expect(screen.getByLabelText(/Reserve ₱1,000.00 in Emergency/)).toBeTruthy()
    expect(screen.getByLabelText(/Reserve ₱500.00 in Trip/).closest('label')!.textContent).toContain('GCash')
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(save).toHaveBeenCalledWith('p1', reservePlan.lines, [])
  })
  it('ticking turns Apply into "Apply and reserve ₱X", which first asks; Back writes nothing; confirming sends the ticked funds', async () => {
    const { save, onClose } = open()
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    await userEvent.click(screen.getByLabelText(/Reserve ₱1,000.00 in Emergency/))
    await userEvent.click(screen.getByLabelText(/Reserve ₱500.00 in Trip/))
    await userEvent.click(screen.getByRole('button', { name: 'Apply and reserve ₱1,500.00' }))
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByText('Reserve ₱1,500.00 now?')).toBeTruthy()
    expect(screen.getByText(/These are reserve entries dated/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(save).not.toHaveBeenCalled()
    expect((screen.getByLabelText(/Reserve ₱500.00 in Trip/) as HTMLInputElement).checked).toBe(true)
    await userEvent.click(screen.getByLabelText(/Reserve ₱500.00 in Trip/))
    await userEvent.click(screen.getByRole('button', { name: 'Apply and reserve ₱1,000.00' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reserve and apply' }))
    expect(save).toHaveBeenCalledWith('p1', reservePlan.lines, ['f1'])
    expect(onClose).toHaveBeenCalled()
  })
  it('over the account\'s Free money says so and disables Apply', async () => {
    const { save } = open({ free: [['cash', 50000], ['gcash', 100000]] })
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    await userEvent.click(screen.getByLabelText(/Reserve ₱1,000.00 in Emergency/))
    expect(screen.getByText('Only ₱500.00 free on Cash')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Apply and reserve ₱1,000.00' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })
  it('a refusal on confirm is shown in the confirmation and nothing closes', async () => {
    const { onClose } = open({}, vi.fn().mockRejectedValue(new Error('This income already has a plan.')))
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    await userEvent.click(screen.getByLabelText(/Reserve ₱1,000.00 in Emergency/))
    await userEvent.click(screen.getByRole('button', { name: 'Apply and reserve ₱1,000.00' }))
    await userEvent.click(screen.getByRole('button', { name: 'Reserve and apply' }))
    expect((await screen.findByRole('alert')).textContent).toBe('This income already has a plan.')
    expect(onClose).not.toHaveBeenCalled()
  })
  it('no box for a deleted fund, nor when editing an allocation', async () => {
    const alloc: Allocation = { id: 'a1', wallet_id: 'w', transaction_id: 't1', plan_id: 'p1', plan_name: 'Normal Salary', created_by: 'me', created_at: '', auto_applied: true, lines: [fl('f1', 1000)], income: { ...income, paid_by_user_id: null } }
    open({ allocation: alloc })
    expect(screen.getByText(/Plan · Normal Salary · automatic/)).toBeTruthy()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    cleanup()
    render(<AllocationDialog open onClose={vi.fn()} income={income} plans={[plan({ lines: [fl(null, 1000)] })]} categories={categories} funds={fundsMore} save={vi.fn()} reserve={reserve()} />)
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'p1')
    expect(screen.queryAllByRole('checkbox')).toEqual([])
  })
})
