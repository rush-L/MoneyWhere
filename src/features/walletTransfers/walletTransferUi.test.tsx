// Transfer to another wallet (spec 10.1), UI: the To wallet choice in the transfer form, the labels of each side in the list for a member of both
// wallets, of one wallet and after the other wallet was deleted, and the recorder's Edit / Delete (online only).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { TransactionRow } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { TransactionsPage } from '../transactions/TransactionsPage'
import type { WalletTransferInfo } from './walletTransfer'

const offline = { items: [] as unknown[], online: true, syncedTick: 0, cache: null, saveTransaction: vi.fn(async () => 'sent'), editTransaction: vi.fn(), deleteTransaction: vi.fn(), discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../events/eventData', () => ({ useEventData: () => ({ data: null }) }))
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null, planName: () => null }) }))
vi.mock('../wallets/membersSnapshot', () => ({ useWalletMembers: () => ({ members: null, labels: new Map([['me', 'You'], ['alice', 'Alice']]), fromSnapshot: false, loaded: true }) }))
vi.mock('../wallets/memberLabelsOf', () => ({ useMemberLabelsOf: () => new Map() }))

const acc = (id: string, walletId: string, name: string, type: Account['type'] = 'cash'): Account => ({ id, walletId, name, type, openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 100000, hasTransactions: false })
const here = [acc('a1', 'w1', 'GCash'), acc('a2', 'w1', 'Visa', 'credit_card')]
const trip = [acc('t1', 'w2', 'BPI')]
const cat: Category = { id: 'c1', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }
const rows: { current: TransactionRow[]; info: WalletTransferInfo[] } = { current: [], info: [] }
vi.mock('../transactions/transactionService', async (orig) => ({ ...(await orig<typeof import('../transactions/transactionService')>()), createTransactionService: () => ({ list: async () => rows.current, existingIds: async () => [] }) }))
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async (w: string) => (w === 'w2' ? trip : here) }) }))
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => [cat] }) }))
vi.mock('../wishlist/wishlistService', () => ({ createWishlistService: () => ({ names: async () => ({}) }) }))
vi.mock('../installments/installmentService', () => ({ createInstallmentService: () => ({ list: async () => [] }) }))
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => ({ names: async () => ({}) }) }))
vi.mock('../split/splitService', async (orig) => ({ ...(await orig<typeof import('../split/splitService')>()), createSplitService: () => ({ expenses: async () => [], transferLinks: async () => [] }) }))
const svc = { record: vi.fn(async (v: { id: string }) => v.id), update: vi.fn(async () => {}), remove: vi.fn(async () => {}), info: vi.fn(async () => rows.info) }
vi.mock('./walletTransferService', async (orig) => ({ ...(await orig<typeof import('./walletTransferService')>()), createWalletTransferService: () => svc }))

const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Household', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const trips = wallet({ id: 'w2', name: 'Trip' })
const leg = (o: Partial<TransactionRow> = {}): TransactionRow => ({
  id: 'x1', type: 'transfer', account_id: 'a1', destination_account_id: null, category_id: null, amount_minor: 5000, date: '2026-12-01', note: null, created_by: 'me', paid_by_user_id: null, version: 3,
  wallet_transfer_id: 'L1', wallet_transfer_leg: 'out', ...o,
})
const both = (o: Partial<WalletTransferInfo> = {}): WalletTransferInfo => ({
  transaction_id: 'x1', link_id: 'L1', leg: 'out', state: 'both', other_wallet_id: 'w2', other_wallet_name: 'Trip', other_account_id: 't1', other_account_name: 'BPI', other_account_type: 'cash', can_manage: true, ...o,
})
const page = (wallets: Wallet[] = [wallet(), trips]) => render(<TransactionsPage wallet={wallets[0]!} userId="me" wallets={wallets} />)
const openForm = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Add transaction' }))
  await userEvent.click(screen.getByRole('radio', { name: 'Transfer' }))
}

beforeEach(() => {
  rows.current = []
  rows.info = []
  offline.online = true
  vi.clearAllMocks()
})
afterEach(cleanup)

describe('the To wallet choice', () => {
  it('is hidden when the user has no other active wallet (an archived one is not offered)', async () => {
    page([wallet(), wallet({ id: 'w3', name: 'Old', archivedAt: '2026-01-01' })])
    await openForm()
    expect(screen.queryByLabelText('To wallet')).toBeNull()
    expect(screen.getByLabelText('To Account')).toBeTruthy()
  })

  it('sits between From and To account, starts at This wallet and lists the other active wallets by name', async () => {
    page()
    await openForm()
    const select = screen.getByLabelText('To wallet') as HTMLSelectElement
    expect([...select.options].map((o) => o.text)).toEqual(['This wallet', 'Trip'])
    expect(select.value).toBe('')
    const labels = screen.getAllByText(/^(From Account|To wallet|To Account)/).map((l) => /^(From Account|To wallet|To Account)/.exec(l.textContent ?? '')![1])
    expect(labels).toEqual(['From Account', 'To wallet', 'To Account'])
    expect(screen.queryByText(/visible to members of both wallets/)).toBeNull()
  })

  it('picking another wallet reloads To Account with that wallet only, keeps From this wallet, and says it needs a connection', async () => {
    page()
    await openForm()
    await userEvent.selectOptions(screen.getByLabelText('To wallet'), 'w2')
    await waitFor(() => expect([...(screen.getByLabelText('To Account') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['Choose…', 'BPI']))
    expect([...(screen.getByLabelText('From Account') as HTMLSelectElement).options].map((o) => o.text.replace(/ \(.*/, ''))).toEqual(['Choose…', 'GCash', 'Visa'])
    expect(screen.getByText('Needs a connection. The amount, date and note are visible to members of both wallets.')).toBeTruthy()
    // Receipts are not available on a transfer to another wallet (spec 10.1).
    expect(screen.queryByRole('button', { name: 'Add receipt' })).toBeNull()
  })

  it('saves with one server call: the device-generated link id, the two accounts, amount, date and note; no outbox item', async () => {
    page()
    await openForm()
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '50.25')
    await userEvent.selectOptions(screen.getByLabelText('From Account'), 'a1')
    await userEvent.selectOptions(screen.getByLabelText('To wallet'), 'w2')
    await waitFor(() => expect((screen.getByLabelText('To Account') as HTMLSelectElement).options.length).toBe(2))
    await userEvent.selectOptions(screen.getByLabelText('To Account'), 't1')
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'Share')
    await userEvent.click(screen.getByRole('button', { name: 'Add Transfer' }))
    await waitFor(() => expect(svc.record).toHaveBeenCalledTimes(1))
    expect(svc.record.mock.calls[0]![0]).toMatchObject({ from_account_id: 'a1', to_account_id: 't1', amount_minor: 5025, note: 'Share' })
    expect((svc.record.mock.calls[0]![0] as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/)
    expect(offline.saveTransaction).not.toHaveBeenCalled()
    expect(await screen.findByText('Transfer recorded in this wallet and Trip.')).toBeTruthy()
  })

  it('offline: Save is disabled and says why; nothing is queued', async () => {
    offline.online = false
    page()
    await openForm()
    await userEvent.selectOptions(screen.getByLabelText('To wallet'), 'w2')
    expect(screen.getByText('Connect to move money to another wallet.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add Transfer' }) as HTMLButtonElement).disabled).toBe(true)
    expect(svc.record).not.toHaveBeenCalled()
    expect(offline.saveTransaction).not.toHaveBeenCalled()
  })

  it('a refusal from the server is shown as its message', async () => {
    svc.record.mockRejectedValueOnce(new Error('Choose one account of this wallet and one account of another wallet you belong to.'))
    page()
    await openForm()
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '10')
    await userEvent.selectOptions(screen.getByLabelText('From Account'), 'a1')
    await userEvent.selectOptions(screen.getByLabelText('To wallet'), 'w2')
    await waitFor(() => expect((screen.getByLabelText('To Account') as HTMLSelectElement).options.length).toBe(2))
    await userEvent.selectOptions(screen.getByLabelText('To Account'), 't1')
    await userEvent.click(screen.getByRole('button', { name: 'Add Transfer' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Choose one account of this wallet')
  })
})

describe('how each side reads in the list', () => {
  it('a member of both wallets sees the accounts and the other wallet, with a Payment label into a card', async () => {
    rows.current = [leg(), leg({ id: 'x2', wallet_transfer_id: 'L2', wallet_transfer_leg: 'in', account_id: 'a2', date: '2026-12-02' })]
    rows.info = [both(), both({ transaction_id: 'x2', link_id: 'L2', leg: 'in', other_account_name: 'GCash', other_wallet_name: 'Trip' })]
    page()
    expect(await screen.findByText('Transfer out · GCash → BPI · Trip')).toBeTruthy()
    expect(screen.getByText('Payment · GCash → Visa · Trip')).toBeTruthy()
  })

  it('a member of only this wallet sees the recorder and nothing about the other wallet; no Edit or Delete', async () => {
    rows.current = [leg({ id: 'x2', wallet_transfer_leg: 'in', created_by: 'alice' }), leg({ id: 'x3', wallet_transfer_leg: 'out', created_by: 'alice', date: '2026-12-03' })]
    rows.info = [
      { ...both(), transaction_id: 'x2', leg: 'in', state: 'one', other_wallet_id: null, other_wallet_name: null, other_account_id: null, other_account_name: null, other_account_type: null, can_manage: false },
      { ...both(), transaction_id: 'x3', leg: 'out', state: 'one', other_wallet_id: null, other_wallet_name: null, other_account_id: null, other_account_name: null, other_account_type: null, can_manage: false },
    ]
    page()
    expect(await screen.findByText('Transfer in · from Alice (another wallet)')).toBeTruthy()
    expect(screen.getByText('Transfer out · to another wallet · Alice')).toBeTruthy()
    expect(screen.queryByText(/Trip|BPI/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(screen.getAllByText('Only the person who recorded this transfer can edit or delete it.').length).toBe(2)
  })

  it('after the other wallet was deleted: the label says so; the recorder can delete but not edit', async () => {
    rows.current = [leg({ wallet_transfer_leg: 'in' })]
    rows.info = [both({ leg: 'in', state: 'deleted', other_wallet_id: null, other_wallet_name: null, other_account_id: null, other_account_name: null, other_account_type: null })]
    page()
    expect(await screen.findByText('Transfer in · from a deleted wallet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
  })

  it('a snapshot without the link details reads generically and offers nothing', async () => {
    rows.current = [leg({ wallet_transfer_leg: 'in' })]
    svc.info.mockRejectedValueOnce(new Error('x'))
    page()
    expect(await screen.findByText('Transfer in · from another wallet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByText('This transfer moves money between two wallets. Edit or delete it from its details, online.')).toBeTruthy()
  })

  it('the plain Edit / Delete of the transaction list are never offered for a side (not even to the owner)', async () => {
    rows.current = [leg({ created_by: 'alice' })]
    rows.info = [both({ can_manage: false })]
    page()
    await screen.findByText('Transfer out · GCash → BPI · Trip')
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe('the recorder edits and deletes', () => {
  it('Edit changes amount, date and note through one call on the version the editor saw, and names both accounts', async () => {
    rows.current = [leg()]
    rows.info = [both()]
    page()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit transfer between wallets' })
    expect(within(dialog).getByText(/GCash → BPI \(Trip\)/)).toBeTruthy()
    expect(within(dialog).getByText(/delete this transfer and record it again/)).toBeTruthy()
    const amount = within(dialog).getByLabelText('Amount (₱)')
    await userEvent.clear(amount)
    await userEvent.type(amount, '70')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(svc.update).toHaveBeenCalledWith('L1', 3, { amount_minor: 7000, date: '2026-12-01', note: null }))
  })

  it('Delete asks first, names the other wallet, then removes both sides on the saved version', async () => {
    rows.current = [leg()]
    rows.info = [both()]
    page()
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete transfer between wallets?' })
    expect(within(dialog).getByText('This also removes the matching entry in Trip.')).toBeTruthy()
    expect(svc.remove).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete transfer' }))
    await waitFor(() => expect(svc.remove).toHaveBeenCalledWith('L1', 3))
  })

  it('offline: Edit and Delete are disabled with the spec wording', async () => {
    offline.online = false
    rows.current = [leg()]
    rows.info = [both()]
    page()
    const edit = (await screen.findByRole('button', { name: 'Edit' })) as HTMLButtonElement
    expect(edit.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Connect to change a transfer between wallets.')).toBeTruthy()
  })
})
