// Settlement transfers in another wallet and linking a transfer already recorded (spec 9.6): pure helpers, the service, the dialog, the
// Balances history and delete note, and the transaction list's lock note. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { BalancesView } from './BalancesView'
import { SettleDialog, type SettleLoaders, type SettleValues } from './SettleDialog'
import type { SplitBaseline } from './split'
import { deletesTransfer, KEPT_TRANSFER_NOTE, LINK_NONE_NOTE, linkCandidates, lockedNote, OTHER_WALLET_LOCKED_NOTE, OTHER_WALLET_ROUTE, SETTLEMENT_LOCKED_NOTE, settlementPaidText, settlementRouteText, type LinkableTransfer } from './settlementTransfer'

const offline = { items: [] as { id: string; wallet_id: string; status: string }[], online: true, syncedTick: 0 }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../transactions/transactionService', () => ({ createTransactionService: () => ({ existingIds: async () => [] }) }))
const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
const service = { baseline: vi.fn(), record: vi.fn(), recordWithTransfer: vi.fn(), link: vi.fn(), linkable: vi.fn(), remove: vi.fn(), transferRoutes: vi.fn() }
vi.mock('./useCategoryNames', () => ({ useCategoryNames: () => null }))
vi.mock('./splitService', async (orig) => ({ ...(await orig<typeof import('./splitService')>()), createSplitService: () => service }))
const acct = (id: string, walletId: string, name: string): Account => ({ id, walletId, name, type: 'cash', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: 0, hasTransactions: false })
const byWallet: Record<string, Account[]> = { w1: [acct('g', 'w1', 'GCash'), acct('p', 'w1', 'BPI')], w2: [acct('h1', 'w2', 'Joint'), acct('h2', 'w2', 'Savings')] }
vi.mock('../accounts/accountService', () => ({ createAccountService: () => ({ list: async (w: string) => byWallet[w] ?? [] }) }))

afterEach(cleanup)

const tx = (o: Partial<LinkableTransfer> = {}): LinkableTransfer => ({ id: 't1', account_id: 'g', destination_account_id: 'p', amount_minor: 5000, date: '2026-11-01', note: null, created_by: 'me', ...o })

describe('helpers', () => {
  it('route text: this wallet, another wallet by name, a wallet the user cannot see, unknown', () => {
    const names = (id: string) => (id === 'w2' ? 'Household' : undefined)
    expect(settlementRouteText({ transfer_transaction_id: null }, 'w1', 'A → B', names)).toBeNull()
    expect(settlementRouteText({ transfer_transaction_id: 't' }, 'w1', 'A → B', names)).toBe('A → B') // old snapshot without the wallet
    expect(settlementRouteText({ transfer_transaction_id: 't', transfer_wallet_id: 'w2' }, 'w1', 'A → B', names)).toBe('A → B · Household')
    expect(settlementRouteText({ transfer_transaction_id: 't', transfer_wallet_id: 'w9' }, 'w1', 'A → B', names)).toBe(OTHER_WALLET_ROUTE)
    expect(settlementRouteText({ transfer_transaction_id: 't', transfer_wallet_id: 'w2' }, 'w1', null, names)).toBeNull()
  })
  it('deletesTransfer follows the server: member and recorder, or owner; not a member keeps it; unknown creator undecided', () => {
    expect(deletesTransfer(undefined, 'me', 'me')).toBe(false)
    expect(deletesTransfer('owner', 'x', 'me')).toBe(true)
    expect(deletesTransfer('member', 'me', 'me')).toBe(true)
    expect(deletesTransfer('member', 'x', 'me')).toBe(false)
    expect(deletesTransfer('member', null, 'me')).toBe(false)
    expect(deletesTransfer('member', undefined, 'me')).toBeUndefined()
  })
  it('linkCandidates: exact amount, not linked, no pending item, no other link, own unless owner, newest first, at most 50', () => {
    const rows = [
      tx({ id: 'ok', date: '2026-11-01' }), tx({ id: 'newer', date: '2026-11-05' }), tx({ id: 'amount', amount_minor: 4999 }), tx({ id: 'linked' }), tx({ id: 'pending' }),
      tx({ id: 'plan', installment_plan_id: 'p' }), tx({ id: 'wish', wishlist_item_id: 'w' }), tx({ id: 'rule', recurring_rule_id: 'r' }), tx({ id: 'fund', reserved_fund_id: 'f' }), tx({ id: 'other', created_by: 'b' }),
    ]
    const o = { amount: 5000, userId: 'me', isOwner: false, linked: new Set(['linked']), pending: new Set(['pending']) }
    expect(linkCandidates(rows, o).map((t) => t.id)).toEqual(['newer', 'ok'])
    expect(linkCandidates(rows, { ...o, isOwner: true }).map((t) => t.id).sort()).toEqual(['newer', 'ok', 'other'])
    expect(linkCandidates(Array.from({ length: 60 }, (_, i) => tx({ id: `t${i}` })), o)).toHaveLength(50)
  })
  it('the list text and lock note for a settlement in another wallet', () => {
    const who = (id: string | null) => (id === 'me' ? 'You' : id === 'b' ? 'Bella' : 'Former member')
    expect(settlementPaidText({ transfer_transaction_id: 't', payer_user_id: null, receiver_user_id: null, other_wallet: true }, who)).toBe('from another wallet')
    expect(settlementPaidText({ transfer_transaction_id: 't', payer_user_id: 'b', receiver_user_id: 'me', other_wallet: true }, who)).toBe('Bella paid you')
    expect(lockedNote({ transfer_transaction_id: 't', payer_user_id: null, receiver_user_id: null, other_wallet: true })).toBe(OTHER_WALLET_LOCKED_NOTE)
    expect(lockedNote({ transfer_transaction_id: 't', payer_user_id: 'b', receiver_user_id: 'me' })).toBe(SETTLEMENT_LOCKED_NOTE)
  })
})

describe('the service link call', () => {
  const svc = async (error: { code: string; message: string } | null) => {
    const { createSplitService } = await vi.importActual<typeof import('./splitService')>('./splitService')
    const rpc = vi.fn().mockResolvedValue({ error })
    return { rpc, s: createSplitService({ rpc } as never) }
  }
  it('sends one call with the client id and the transfer', async () => {
    const { rpc, s } = await svc(null)
    await s.link('w1', { id: 'id1', payer: 'me', receiver: 'b', amount_minor: 5000, note: null, transfer_id: 't1' })
    expect(rpc).toHaveBeenCalledWith('link_settlement_transfer', { p_settlement_id: 'id1', p_wallet_id: 'w1', p_payer: 'me', p_receiver: 'b', p_amount_minor: 5000, p_note: null, p_transfer_id: 't1' })
  })
  it.each([
    [{ code: 'MW002', message: 'archived' }, /archived/],
    [{ code: '42501', message: 'you can only link a transfer you recorded' }, /link a transfer you recorded/],
    [{ code: '22023', message: 'this transfer already belongs to a settlement' }, /already belongs/],
    [{ code: '22023', message: 'choose a transfer of a wallet you belong to' }, /cannot be linked/],
    [{ code: '42501', message: 'you can only record a settlement you pay or receive' }, /pay or receive/],
  ])('maps %o to a safe message', async (error, msg) => {
    const { s } = await svc(error)
    await expect(s.link('w1', { id: 'i', payer: 'me', receiver: 'b', amount_minor: 1, note: null, transfer_id: 't' })).rejects.toThrow(msg)
  })
})

describe('Settle up dialog: wallet and already recorded', () => {
  const parties = [{ id: 'me', label: 'You' }, { id: 'b', label: 'Bella' }]
  const setup = (load: SettleLoaders) => {
    const save = vi.fn<(v: SettleValues) => Promise<void>>().mockResolvedValue(undefined)
    render(<SettleDialog open onClose={() => {}} prefill={{ payer: 'me', receiver: 'b', amount: 5000 }} parties={parties} userId="me" isOwner={false} save={save} accounts={[{ id: 'g', label: 'GCash' }, { id: 'p', label: 'BPI' }]} wallets={[{ id: 'w2', label: 'Household' }]} load={load} />)
    return save
  }
  const toggle = () => userEvent.click(screen.getByRole('checkbox', { name: 'Also move money between accounts' }))
  const record = () => userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))

  it('another wallet: its accounts replace this wallet\'s and the new transfer is sent with them', async () => {
    const load = { accounts: vi.fn().mockResolvedValue([{ id: 'h1', label: 'Joint' }, { id: 'h2', label: 'Savings' }]), linkable: vi.fn() }
    const save = setup(load)
    await toggle()
    expect(Array.from((screen.getByLabelText('Wallet') as HTMLSelectElement).options).map((o) => o.text)).toEqual(['This wallet', 'Household'])
    await userEvent.selectOptions(screen.getByLabelText('Wallet'), 'w2')
    expect(load.accounts).toHaveBeenCalledWith('w2')
    expect(Array.from(((await screen.findByLabelText('From account')) as HTMLSelectElement).options).map((o) => o.text)).toEqual(['Choose…', 'Joint', 'Savings'])
    await userEvent.selectOptions(screen.getByLabelText('From account'), 'h1')
    await userEvent.selectOptions(screen.getByLabelText('To account'), 'h2')
    await record()
    expect(save.mock.calls[0]![0].transfer).toEqual({ id: expect.any(String), from_account_id: 'h1', to_account_id: 'h2' })
  })
  it('already recorded: lists the matching transfers for the amount, hides the date, and sends the link', async () => {
    const load = { accounts: vi.fn(), linkable: vi.fn().mockResolvedValue([{ id: 't9', label: 'Nov 1 · GCash → BPI' }]) }
    const save = setup(load)
    await toggle()
    await userEvent.selectOptions(screen.getByLabelText('Transfer'), 'link')
    expect(screen.queryByLabelText('Date')).toBeNull()
    expect(screen.getByText(/takes the linked transfer's date/)).toBeTruthy()
    expect(load.linkable).toHaveBeenCalledWith('', 5000)
    await record()
    expect(screen.getByRole('alert').textContent).toBe('Choose the transfer to link.')
    await userEvent.selectOptions(await screen.findByLabelText('Transfer to link'), 't9')
    await record()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]![0]).toMatchObject({ payer: 'me', receiver: 'b', amount_minor: 5000, link: { id: expect.any(String), transfer_id: 't9' } })
    expect(save.mock.calls[0]![0]).not.toHaveProperty('transfer')
  })
  it('already recorded with none matching says so', async () => {
    setup({ accounts: vi.fn(), linkable: vi.fn().mockResolvedValue([]) })
    await toggle()
    await userEvent.selectOptions(screen.getByLabelText('Transfer'), 'link')
    expect(await screen.findByText(LINK_NONE_NOTE)).toBeTruthy()
  })
})

describe('Balances view: transfer in another wallet', () => {
  const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
  const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Trip', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })
  const s = (id: string, amount: number, tw: string, tr: string) => ({ id, payer_user_id: 'me', receiver_user_id: 'b', amount_minor: amount, date: '2026-11-03', note: null, created_by: 'me', created_at: 'x', transfer_transaction_id: tr, transfer_wallet_id: tw })
  const baseline: SplitBaseline = { expenses: [], settlements: [s('s1', 50000, 'w2', 'tr1'), s('s2', 20000, 'w9', 'tr2'), s('s3', 30000, 'w2', 'tr3')] }
  beforeEach(() => {
    offline.items = []
    members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella')]
    service.baseline.mockReset().mockResolvedValue(baseline)
    service.transferRoutes.mockReset().mockResolvedValue({ tr1: { from: 'h1', to: 'h2', wallet_id: 'w2', created_by: 'me' }, tr3: { from: 'h2', to: 'h1', wallet_id: 'w2', created_by: 'b' } })
    service.link.mockReset().mockResolvedValue(undefined)
    service.linkable.mockReset().mockResolvedValue({ rows: [{ id: 'tx1', account_id: 'h1', destination_account_id: 'h2', amount_minor: 5000, date: '2026-11-01', note: 'Rent', created_by: 'me' }, { id: 'tx2', account_id: 'h1', destination_account_id: 'h2', amount_minor: 5000, date: '2026-11-02', note: null, created_by: 'me' }], linked: new Set() })
  })
  const others: Wallet[] = [wallet({ id: 'w2', name: 'Household', role: 'member' }), wallet({ id: 'w3', name: 'Old', archivedAt: '2026-10-01' })]
  const open = () => render(<BalancesView wallet={wallet()} userId="me" confirmed={[]} onBack={() => {}} wallets={[wallet(), ...others]} />)

  it('names the accounts and wallet when the user is a member there, else says another wallet', async () => {
    open()
    expect(await screen.findByText('Joint → Savings · Household')).toBeTruthy()
    expect(screen.getByText(OTHER_WALLET_ROUTE)).toBeTruthy()
  })
  it('the delete note: deleted when the user recorded it there, kept when they cannot delete it, kept when not a member', async () => {
    open()
    await screen.findByText('Joint → Savings · Household')
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱500\.00/ }))
    expect(screen.getByText(/This also deletes the transfer Joint → Savings · Household/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱300\.00/ }))
    expect(screen.getByText(KEPT_TRANSFER_NOTE)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱200\.00/ }))
    expect(screen.getByText(KEPT_TRANSFER_NOTE)).toBeTruthy()
  })
  it('offers only active other wallets and links a transfer without a pending outbox item', async () => {
    offline.items = [{ id: 'tx2', wallet_id: 'w2', status: 'BLOCKED' }]
    open()
    await screen.findByText('Joint → Savings · Household')
    await userEvent.click(screen.getByRole('button', { name: 'Record a payment' }))
    await userEvent.selectOptions(screen.getByLabelText('Who receives'), 'b')
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '50')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Also move money between accounts' }))
    expect(Array.from((screen.getByLabelText('Wallet') as HTMLSelectElement).options).map((o) => o.text)).toEqual(['This wallet', 'Household'])
    await userEvent.selectOptions(screen.getByLabelText('Wallet'), 'w2')
    await userEvent.selectOptions(screen.getByLabelText('Transfer'), 'link')
    const pick = (await screen.findByLabelText('Transfer to link')) as HTMLSelectElement
    expect(service.linkable).toHaveBeenCalledWith('w2', 5000)
    expect(Array.from(pick.options).map((o) => o.value)).toEqual(['', 'tx1'])
    expect(pick.options[1]!.text).toContain('Joint → Savings · Rent')
    await userEvent.selectOptions(pick, 'tx1')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(service.link).toHaveBeenCalledWith('w1', expect.objectContaining({ payer: 'me', receiver: 'b', amount_minor: 5000, transfer_id: 'tx1', id: expect.any(String) }))
  })
})
