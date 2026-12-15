// Settle up with a transfer (spec 9.6): the dialog's toggle and account pickers, the settlement history with its accounts, and the delete
// confirmation. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { BalancesView } from './BalancesView'
import { SettleDialog, type SettleValues } from './SettleDialog'
import type { SplitBaseline } from './split'

const offline = { items: [] as unknown[], online: true, syncedTick: 0 }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../transactions/transactionService', () => ({ createTransactionService: () => ({ existingIds: async () => [] }) }))
const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
const service = { baseline: vi.fn(), record: vi.fn(), recordWithTransfer: vi.fn(), remove: vi.fn(), transferRoutes: vi.fn() }
vi.mock('./useCategoryNames', () => ({ useCategoryNames: () => null }))
vi.mock('./splitService', async (orig) => ({ ...(await orig<typeof import('./splitService')>()), createSplitService: () => service }))
const acct = (id: string, name: string): Account => ({ id, walletId: 'w1', name, type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false })
const walletAccounts = [acct('g', 'GCash'), acct('p', 'BPI'), acct('c', 'Cash')]
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async () => walletAccounts }) }))

afterEach(cleanup)

const parties = [{ id: 'me', label: 'You' }, { id: 'b', label: 'Bella' }]
const accounts = [{ id: 'g', label: 'GCash' }, { id: 'p', label: 'BPI' }]
const toggle = () => screen.queryByRole('checkbox', { name: 'Also move money between accounts' }) as HTMLInputElement | null

describe('Settle up dialog with a transfer', () => {
  const setup = (o: { accounts?: typeof accounts; archived?: boolean } = {}) => {
    const save = vi.fn<(v: SettleValues) => Promise<void>>().mockResolvedValue(undefined)
    render(<SettleDialog open onClose={() => {}} prefill={{ payer: 'b', receiver: 'me', amount: 30000 }} parties={parties} userId="me" isOwner={false} save={save} accounts={'accounts' in o ? o.accounts : accounts} archived={o.archived} />)
    return save
  }
  const record = () => userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))

  it('the toggle is off by default and no account pickers show; saving sends no transfer', async () => {
    const save = setup()
    expect(toggle()!.checked).toBe(false)
    expect(screen.queryByLabelText('From account')).toBeNull()
    await record()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]![0]).not.toHaveProperty('transfer')
  })
  it('turning it on offers only this wallet\'s accounts in both pickers, starting at Choose…, and updates the note', async () => {
    setup()
    expect(screen.getByText(/It changes only the two people's balances/)).toBeTruthy()
    await userEvent.click(toggle()!)
    for (const label of ['From account', 'To account']) {
      const select = screen.getByLabelText(label) as HTMLSelectElement
      expect(select.value).toBe('')
      expect(Array.from(select.options).map((o) => o.text)).toEqual(['Choose…', 'GCash', 'BPI'])
    }
    expect(screen.getByText(/Net Worth does not change/)).toBeTruthy()
    expect(screen.queryByText(/It changes only the two people's balances/)).toBeNull()
  })
  it('blocks a missing account and the same account twice, saving nothing', async () => {
    const save = setup()
    await userEvent.click(toggle()!)
    await record()
    expect(screen.getByRole('alert').textContent).toBe('Choose the account the money leaves and the account it goes to.')
    await userEvent.selectOptions(screen.getByLabelText('From account'), 'g')
    await record()
    expect(screen.getByRole('alert').textContent).toBe('Choose the account the money leaves and the account it goes to.')
    await userEvent.selectOptions(screen.getByLabelText('To account'), 'g')
    await record()
    expect(screen.getByRole('alert').textContent).toBe('Choose two different accounts.')
    expect(save).not.toHaveBeenCalled()
  })
  it('saves the transfer with a client id that stays the same across a retry of the same form', async () => {
    const save = setup()
    save.mockRejectedValueOnce(new Error('Could not record the settlement. Please try again.'))
    await userEvent.click(toggle()!)
    await userEvent.selectOptions(screen.getByLabelText('From account'), 'g')
    await userEvent.selectOptions(screen.getByLabelText('To account'), 'p')
    await record()
    expect((await screen.findByRole('alert')).textContent).toBe('Could not record the settlement. Please try again.')
    await record()
    expect(save).toHaveBeenCalledTimes(2)
    const [first, second] = save.mock.calls.map((c) => c[0].transfer)
    expect(first).toEqual({ id: expect.any(String), from_account_id: 'g', to_account_id: 'p' })
    expect(second).toEqual(first)
    expect(save.mock.calls[1]![0]).toMatchObject({ payer: 'b', receiver: 'me', amount_minor: 30000 })
  })
  it('is not offered while the wallet is archived, with a short note', () => {
    setup({ archived: true })
    expect(toggle()).toBeNull()
    expect(screen.getByText('Moving money between accounts is not available while this wallet is archived.')).toBeTruthy()
  })
  it('without accounts the dialog is the plain one', () => {
    setup({ accounts: undefined })
    expect(toggle()).toBeNull()
  })
})

describe('Balances view with a settlement that has a transfer', () => {
  const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
  const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
  const baseline: SplitBaseline = {
    expenses: [{ id: 't1', type: 'expense', method: 'equal', payer: 'b', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'b', amount_minor: 5000 }] }],
    settlements: [
      { id: 's1', payer_user_id: 'me', receiver_user_id: 'b', amount_minor: 50000, date: '2026-11-03', note: null, created_by: 'me', created_at: 'x', transfer_transaction_id: 'tr1' },
      { id: 's2', payer_user_id: 'me', receiver_user_id: 'b', amount_minor: 100, date: '2026-11-02', note: null, created_by: 'me', created_at: 'x', transfer_transaction_id: null },
    ],
  }
  beforeEach(() => {
    offline.online = true
    members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella')]
    service.baseline.mockReset().mockResolvedValue(baseline)
    service.record.mockReset().mockResolvedValue(undefined)
    service.recordWithTransfer.mockReset().mockResolvedValue(undefined)
    service.remove.mockReset().mockResolvedValue(undefined)
    service.transferRoutes.mockReset().mockResolvedValue({ tr1: { from: 'g', to: 'p' } })
  })
  const open = (w = wallet()) => render(<BalancesView wallet={w} userId="me" confirmed={[]} onBack={() => {}} />)

  it('shows the accounts on a linked settlement and none on a plain one', async () => {
    open()
    expect(await screen.findByText('GCash → BPI')).toBeTruthy()
    expect(screen.getAllByText(/GCash → BPI/)).toHaveLength(1)
    expect(service.transferRoutes).toHaveBeenCalledWith(['tr1'])
  })
  it('the delete confirmation names the transfer; a plain settlement has no such line', async () => {
    open()
    await screen.findByText('GCash → BPI')
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱500\.00/ }))
    expect(screen.getByText(/This also deletes the transfer GCash → BPI/).textContent).toContain('₱500.00')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱1\.00/ }))
    expect(screen.queryByText(/This also deletes the transfer/)).toBeNull()
  })
  it('records through recordWithTransfer when the toggle is on, with both accounts', async () => {
    open()
    await screen.findByText('GCash → BPI')
    await userEvent.click(screen.getByRole('button', { name: 'Record a payment' }))
    await userEvent.selectOptions(screen.getByLabelText('Who receives'), 'b')
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '75')
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Also move money between accounts' }))
    await userEvent.selectOptions(screen.getByLabelText('From account'), 'g')
    await userEvent.selectOptions(screen.getByLabelText('To account'), 'c')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(service.recordWithTransfer).toHaveBeenCalledWith('w1', expect.objectContaining({ payer: 'me', receiver: 'b', amount_minor: 7500, from_account_id: 'g', to_account_id: 'c', id: expect.any(String) }))
    expect(service.record).not.toHaveBeenCalled()
  })
  it('an archived wallet does not offer the toggle', async () => {
    open(wallet({ archivedAt: '2026-11-01T00:00:00Z' }))
    await screen.findByText('GCash → BPI')
    await userEvent.click(screen.getByRole('button', { name: 'Record a payment' }))
    expect(screen.queryByRole('checkbox', { name: 'Also move money between accounts' })).toBeNull()
    expect(screen.getByText(/not available while this wallet is archived/)).toBeTruthy()
  })
})
