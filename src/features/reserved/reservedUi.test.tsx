import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EntryDialog } from './EntryDialog'
import { FundFormDialog } from './FundFormDialog'
import { ReservedOverview } from './ReservedOverview'
import { buildFunds, capMessage, type FundEntry, type ReservedFund } from './reserved'

afterEach(cleanup)

const fund = (o: Partial<ReservedFund> & { id: string }): ReservedFund => ({
  wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: 200000, target_date: '2026-12-20', wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-11-01T00:00:00Z', ...o,
})
const entry = (o: Partial<FundEntry> & { id: string; fund_id: string }): FundEntry => ({
  wallet_id: 'w1', kind: 'reserve', amount_minor: 100000, entry_date: '2026-11-02', note: null, created_by: 'me', created_at: '2026-11-02T00:00:00Z', ...o,
})

describe('EntryDialog caps', () => {
  const setup = (kind: 'reserve' | 'release', cap: number) => {
    const save = vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<EntryDialog open onClose={onClose} kind={kind} fundName="Christmas" cap={cap} save={save} />)
    return { save, onClose }
  }
  it('refuses a reserve above the free money of the account, and saves nothing', async () => {
    const { save } = setup('reserve', 50000)
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '500.01')
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    expect(screen.getByRole('alert').textContent).toBe(capMessage('reserve', 50000))
    expect(save).not.toHaveBeenCalled()
  })
  it('saves a reserve up to the free money', async () => {
    const { save, onClose } = setup('reserve', 50000)
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '500')
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reserve', amount_minor: 50000, note: null }))
    expect(onClose).toHaveBeenCalled()
  })
  it('refuses a release above what the fund holds', async () => {
    const { save } = setup('release', 10000)
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '100.01')
    await userEvent.click(screen.getByRole('button', { name: 'Release' }))
    expect(screen.getByRole('alert').textContent).toBe(capMessage('release', 10000))
    expect(save).not.toHaveBeenCalled()
  })
  it('says there is nothing to reserve when no money is free', async () => {
    setup('reserve', -2500)
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '1')
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    expect(screen.getByRole('alert').textContent).toBe('This account has no free money to reserve.')
  })
  it('shows a refusal from the server in the dialog and keeps it open', async () => {
    const save = vi.fn().mockRejectedValue(new Error('Could not reserve the money. Please try again.'))
    const onClose = vi.fn()
    render(<EntryDialog open onClose={onClose} kind="reserve" fundName="Christmas" cap={50000} save={save} />)
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '10')
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reserve the money. Please try again.')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('FundFormDialog', () => {
  const accounts = [{ id: 'bpi', name: 'BPI', type: 'bank' as const }, { id: 'cash', name: 'Cash', type: 'cash' as const }]
  const items = [{ id: 'i1', name: 'Laptop', target_minor: 5000000 }]
  const events = [{ id: 'e1', name: 'Trip', limitMinor: 300000 }]

  it('creates a fund with a trimmed name and the typed target', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    render(<FundFormDialog open onClose={() => {}} editing={null} accounts={accounts} items={items} events={events} accountLocked={false} save={save} />)
    await userEvent.type(screen.getByLabelText('Name'), '  Christmas ')
    await userEvent.type(screen.getByLabelText('Target amount (₱, optional)'), '2000')
    await userEvent.click(screen.getByRole('button', { name: 'Create fund' }))
    expect(save).toHaveBeenCalledWith({ account_id: 'bpi', name: 'Christmas', target_amount_minor: 200000, target_date: null, note: null, wishlist_item_id: null, event_id: null })
  })
  it('linking a wishlist item prefills the name and target, and both stay editable', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    render(<FundFormDialog open onClose={() => {}} editing={null} accounts={accounts} items={items} events={events} accountLocked={false} save={save} />)
    await userEvent.selectOptions(screen.getByLabelText('Linked to (optional)'), 'wishlist')
    await userEvent.selectOptions(screen.getByLabelText('Wishlist item'), 'i1')
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Laptop')
    expect((screen.getByLabelText('Target amount (₱, optional)') as HTMLInputElement).value).toBe('50000.00')
    await userEvent.clear(screen.getByLabelText('Name'))
    await userEvent.type(screen.getByLabelText('Name'), 'Laptop fund')
    await userEvent.click(screen.getByRole('button', { name: 'Create fund' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Laptop fund', target_amount_minor: 5000000, wishlist_item_id: 'i1', event_id: null }))
  })
  it('an event link takes the budget as the target', async () => {
    render(<FundFormDialog open onClose={() => {}} editing={null} accounts={accounts} items={items} events={events} accountLocked={false} save={vi.fn()} />)
    await userEvent.selectOptions(screen.getByLabelText('Linked to (optional)'), 'event')
    await userEvent.selectOptions(screen.getByLabelText('Event'), 'e1')
    expect((screen.getByLabelText('Target amount (₱, optional)') as HTMLInputElement).value).toBe('3000.00')
  })
  it('locks the account while the fund has linked expenses', () => {
    render(<FundFormDialog open onClose={() => {}} editing={fund({ id: 'f1' })} accounts={accounts} items={items} events={events} accountLocked save={vi.fn()} />)
    expect((screen.getByLabelText(/Held on account/) as HTMLSelectElement).disabled).toBe(true)
    expect(screen.getByText(/cannot change while expenses/)).toBeTruthy()
  })
  it('shows a validation error without calling the server', async () => {
    const save = vi.fn()
    render(<FundFormDialog open onClose={() => {}} editing={null} accounts={accounts} items={items} events={events} accountLocked={false} save={save} />)
    await userEvent.click(screen.getByRole('button', { name: 'Create fund' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter a name for the fund.')
    expect(save).not.toHaveBeenCalled()
  })
})

describe('ReservedOverview', () => {
  const funds = [fund({ id: 'f1' }), fund({ id: 'f2', name: 'Laptop', account_id: 'cash', target_amount_minor: null, target_date: null, created_by: null })]
  const entries = [entry({ id: 'e1', fund_id: 'f1', amount_minor: 100000 }), entry({ id: 'e2', fund_id: 'f2', amount_minor: 20000 })]
  const render1 = (onOpen = vi.fn(), balances: Record<string, number> = { bpi: 150000, cash: 10000 }) => {
    const figures = buildFunds({ funds, entries, linked: [] }, [], 'w1')
    const accountRows = Object.entries(balances).map(([id, balance]) => ({ id, name: id === 'bpi' ? 'BPI' : 'Cash', balance, reserved: figures.byAccount.get(id) ?? 0, free: balance - (figures.byAccount.get(id) ?? 0) }))
    render(
      <ReservedOverview
        totalBalance={160000}
        reserved={figures.reserved}
        available={160000 - figures.reserved}
        accounts={accountRows}
        funds={figures.funds}
        accountName={(id) => (id === 'bpi' ? 'BPI' : 'Cash')}
        creator={(v) => (v.fund.created_by === null ? 'Former member' : 'You')}
        link={() => null}
        onOpen={onOpen}
      />,
    )
    return onOpen
  }
  it('shows Reserved and Available to spend, per account Balance, Reserved and Free, and each fund', () => {
    render1()
    expect(screen.getByText('Available to spend')).toBeTruthy()
    const accounts = screen.getByRole('region', { name: 'Accounts' })
    expect(within(accounts).getAllByText('Free')).toHaveLength(2)
    expect(within(accounts).getByText((_, el) => !!el?.classList.contains('badge') && el.textContent === 'Over-reserved by ₱100.00')).toBeTruthy() // Cash: balance 100.00, reserved 200.00
    const list = screen.getByRole('region', { name: 'Funds' })
    expect(within(list).getByText('Christmas')).toBeTruthy()
    expect(within(list).getByText(/Left to reserve/)).toBeTruthy() // Christmas has a target
    expect(within(list).getByText('Added by Former member')).toBeTruthy()
  })
  it('opens a fund', async () => {
    const onOpen = render1()
    await userEvent.click(screen.getByRole('button', { name: 'Open Laptop' }))
    expect(onOpen).toHaveBeenCalledWith('f2')
  })
})
