// Settlement transfers in the transaction list (spec 9.6): labelled Settlement with who paid whom, no Edit or Delete, and an unknown link
// (old snapshot, failed load) behaves as before. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import type { Account } from '../accounts/account'
import type { Category } from '../categories/category'
import type { TransactionRow } from '../transactions/transaction'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { TransactionsPage } from '../transactions/TransactionsPage'

const offline = { items: [] as unknown[], online: true, syncedTick: 0, cache: null, saveTransaction: vi.fn(), editTransaction: vi.fn(), deleteTransaction: vi.fn(), discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../events/eventData', () => ({ useEventData: () => ({ data: null }) }))
vi.mock('../incomePlans/useTransactionPlans', () => ({ useTransactionPlans: () => ({ actions: () => null, badge: () => null, dialogs: null }) }))
vi.mock('../installments/InstallmentsSection', () => ({ InstallmentsSection: () => null }))
vi.mock('../transactions/useSpeech', () => ({ useSpeech: () => ({ supported: false, listening: false, error: null, start: vi.fn(), stop: vi.fn() }) }))

const wLabels: { current: Map<string, Map<string, string>> } = { current: new Map() }
const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
vi.mock('../wallets/memberLabelsOf', () => ({ useMemberLabelsOf: () => wLabels.current }))
vi.mock('../wallets/membershipService', () => ({ createMembershipService: () => ({ listMembers: async () => members.current ?? [] }) }))

const gcash: Account = { id: 'a1', walletId: 'w1', name: 'GCash', type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: true }
const bpi: Account = { ...gcash, id: 'a2', name: 'BPI', type: 'bank' }
const cats: Category[] = [{ id: 'c1', walletId: 'w1', parentId: null, name: 'Groceries', kind: 'expense' }]
const rows: { current: TransactionRow[] } = { current: [] }
const links: { current: { transfer_transaction_id: string; payer_user_id: string | null; receiver_user_id: string | null; other_wallet?: boolean; settlement_wallet_id?: string | null }[] | undefined } = { current: [] }
vi.mock('../transactions/transactionService', async (orig) => ({ ...(await orig<typeof import('../transactions/transactionService')>()), createTransactionService: () => ({ list: async () => rows.current, existingIds: async () => [] }) }))
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async () => [gcash, bpi] }) }))
vi.mock('../categories/categoryService', () => ({ createCategoryService: () => ({ list: async () => cats }) }))
vi.mock('../wishlist/wishlistService', () => ({ createWishlistService: () => ({ names: async () => ({}) }) }))
vi.mock('../installments/installmentService', async (orig) => ({ ...(await orig<typeof import('../installments/installmentService')>()), createInstallmentService: () => ({ list: async () => [], create: vi.fn() }) }))
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => ({ names: async () => ({}) }) }))
vi.mock('../split/splitService', async (orig) => ({
  ...(await orig<typeof import('../split/splitService')>()),
  createSplitService: () => ({ expenses: async () => [], transferLinks: async () => { if (!links.current) throw new Error('offline'); return links.current } }),
}))

const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
const transfer = (o: Partial<TransactionRow> = {}): TransactionRow => ({ id: 'tr1', account_id: 'a1', destination_account_id: 'a2', category_id: null, type: 'transfer', amount_minor: 50000, date: '2026-11-02', note: null, created_by: 'me', paid_by_user_id: null, version: 1, ...o }) as TransactionRow

beforeEach(() => {
  members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella')]
  rows.current = [transfer()]
  links.current = [{ transfer_transaction_id: 'tr1', payer_user_id: 'b', receiver_user_id: 'me' }]
  wLabels.current = new Map()
  vi.clearAllMocks()
})
afterEach(cleanup)

describe('a transfer that belongs to a settlement', () => {
  it('is labelled Settlement with its route and who paid whom', async () => {
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    expect(await screen.findByText('Settlement · GCash → BPI')).toBeTruthy()
    expect(screen.getByText('Settlement', { selector: 'span' })).toBeTruthy() // the badge
    expect(screen.getByText(/Bella paid you/)).toBeTruthy()
  })
  it('has no Edit or Delete and says where to delete it', async () => {
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    expect(await screen.findByText('Delete the settlement in Balances to remove this transfer.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })
  it('an ordinary transfer in the same list keeps its Edit and Delete and its Transfer label', async () => {
    rows.current = [transfer(), transfer({ id: 'tr2', amount_minor: 1000 })]
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    await screen.findByText('Delete the settlement in Balances to remove this transfer.')
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(1)
    expect(within(screen.getAllByRole('listitem').find((li) => li.textContent?.includes('₱10.00'))!).getByText('Transfer')).toBeTruthy()
  })
})

describe('a transfer that belongs to a settlement in another wallet', () => {
  it('reads from another wallet without names when the user is not a member there, locked with its own note', async () => {
    links.current = [{ transfer_transaction_id: 'tr1', payer_user_id: null, receiver_user_id: null, other_wallet: true }]
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    expect(await screen.findByText('This transfer belongs to a settlement in another wallet. It can only be removed by deleting that settlement.')).toBeTruthy()
    expect(screen.getByText(/from another wallet/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })
  it('shows who paid whom when the user is a member of both wallets', async () => {
    links.current = [{ transfer_transaction_id: 'tr1', payer_user_id: 'b', receiver_user_id: 'me', other_wallet: true }]
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    expect(await screen.findByText(/Bella paid you/)).toBeTruthy()
  })
})

describe('a settlement in a wallet the transfer wallet does not share all members with', () => {
  const other = { transfer_transaction_id: 'tr1', payer_user_id: 'o2', receiver_user_id: 'me', other_wallet: true, settlement_wallet_id: 'w9' }
  const smoke = wallet({ id: 'w9', name: 'Smoke split' })
  it('names the parties as in the settlement wallet, then its name', async () => {
    links.current = [other]
    wLabels.current = new Map([['w9', new Map([['me', 'You'], ['o2', 'Bella']])]])
    render(<TransactionsPage wallet={wallet()} userId="me" wallets={[wallet(), smoke]} />)
    expect(await screen.findByText(/Bella paid you · Smoke split/)).toBeTruthy()
    expect(screen.queryByText(/Former member/)).toBeNull()
  })
  it('says a member of that wallet, never Former member, while its members are not loaded', async () => {
    links.current = [other]
    render(<TransactionsPage wallet={wallet()} userId="me" wallets={[wallet(), smoke]} />)
    expect(await screen.findByText(/A member of Smoke split paid you · Smoke split/)).toBeTruthy()
    expect(screen.queryByText(/Former member/)).toBeNull()
  })
  it('says Another member and no wallet name when the wallet name is unknown', async () => {
    links.current = [other]
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    expect(await screen.findByText(/Another member paid you/)).toBeTruthy()
    expect(screen.queryByText(/·.*Smoke/)).toBeNull()
  })
})

describe('when the link is unknown', () => {
  it('behaves as today: a plain transfer with Edit and Delete (the server still refuses)', async () => {
    links.current = undefined
    render(<TransactionsPage wallet={wallet()} userId="me" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(screen.queryByText(/Settlement/)).toBeNull()
  })
})
