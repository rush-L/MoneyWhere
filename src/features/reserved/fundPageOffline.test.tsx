// Offline reserve and release on the fund page and the Reserved view (spec 14).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { FundEntryOutboxItem } from '../offline/outbox/fundEntryOutbox'
import type { Wallet } from '../wallets/wallet'
import type { ReservedSnapshot } from './reservedData'
import type { NewEntry, ReservedFund } from './reserved'
import { FUND_ENTRIES_PENDING } from './reserved'
import { todayLocal } from '../transactions/transaction'

const saveFundEntry = vi.fn()
const discardItem = vi.fn().mockResolvedValue(undefined)
const offline = { items: [] as unknown[], fundEntryItems: [] as FundEntryOutboxItem[], online: false, saveFundEntry, discardItem, syncedTick: 0, cache: null }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const service = { remove: vi.fn().mockResolvedValue(undefined), update: vi.fn(), create: vi.fn(), skip: vi.fn(), unskip: vi.fn() }
vi.mock('./reservedFundService', async (orig) => ({ ...(await orig<object>()), createReservedFundService: () => service }))
const reload = vi.fn()
let snapshot: ReservedSnapshot
vi.mock('./reservedData', () => ({ useReservedData: () => ({ data: snapshot, stale: !offline.online, checking: false, error: null, reload }) }))

const { FundPage } = await import('./FundPage')
const { ReservedView } = await import('./ReservedView')

const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as Wallet
const account: Account = { id: 'bpi', walletId: 'w1', name: 'BPI', type: 'bank', openingBalanceMinor: 1000000, holder: 'Me', currency: 'PHP', currentBalanceMinor: 1000000, hasTransactions: false }
const fund: ReservedFund = { id: 'f1', wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-11-01T00:00:00Z' }
const item = (id: string, status: FundEntryOutboxItem['status'], payload: Partial<NewEntry> = {}, last_error: string | null = null, fund_id = 'f1'): FundEntryOutboxItem => ({
  kind: 'fund_entry', seq: 1, id, op: 'CREATE', wallet_id: 'w1', user_id: 'me', fund_id, payload: { kind: 'reserve', amount_minor: 20000, entry_date: '2026-12-01', note: null, ...payload }, created_at: '2026-12-01T00:00:00Z', status, attempt_count: 0, last_error,
})

beforeEach(() => {
  offline.online = false
  offline.fundEntryItems = []
  saveFundEntry.mockReset()
  service.remove.mockClear()
  reload.mockClear()
  snapshot = { funds: [fund], entries: [{ id: 's1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 30000, entry_date: '2026-11-01', note: null, created_by: 'me', created_at: '2026-11-01T00:00:00Z' }], linked: [], skips: [], accounts: [account], confirmed: [], categories: [], wishlist: [], boughtItemIds: [], events: [], labels: null }
})
afterEach(cleanup)

const page = () => render(<FundPage wallet={wallet} userId="me" fundId="f1" onBack={() => {}} onSpend={() => {}} />)

describe('fund page offline', () => {
  it('Reserve and Release work offline from the saved fund; Edit is not offered', () => {
    page()
    expect((screen.getByRole('button', { name: 'Reserve' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Release' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.getByText(/Reserve and release work offline/)).toBeTruthy()
  })
  it('a queued reserve shows the saved-on-device note and no reload', async () => {
    saveFundEntry.mockImplementation(async (_w: string, fundId: string, e: NewEntry) => {
      offline.fundEntryItems = [item('q1', 'PENDING', e, null, fundId)]
      return 'queued'
    })
    const { rerender } = page()
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '200')
    await userEvent.click(screen.getAllByRole('button', { name: 'Reserve' }).at(-1)!)
    expect(saveFundEntry).toHaveBeenCalledWith('w1', 'f1', expect.objectContaining({ kind: 'reserve', amount_minor: 20000 }))
    expect(reload).not.toHaveBeenCalled()
    rerender(<FundPage wallet={wallet} userId="me" fundId="f1" onBack={() => {}} onSpend={() => {}} />)
    expect(screen.getByText("Saved on this device. It will sync when you're back online.")).toBeTruthy()
  })
  it('a waiting entry is listed with its status and counted; a blocked one is listed as an issue and not counted', async () => {
    offline.fundEntryItems = [item('q1', 'PENDING'), item('q2', 'BLOCKED', { amount_minor: 5000 }, 'Only members of this wallet can reserve or release money.')]
    page()
    expect(screen.getByText('↻ Saved on this device · waiting to sync')).toBeTruthy()
    expect(screen.getAllByText('₱500.00').length).toBeGreaterThan(0) // 300 + 200 reserved
    const issue = screen.getByTestId('entry-issue')
    expect(issue.textContent).toContain('Reserve ₱50.00 into Christmas')
    expect(issue.textContent).toContain('Only members of this wallet can reserve or release money.')
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(discardItem).toHaveBeenCalledWith('q2')
  })
  it('Release after a scheduled Reserve opens with today, not the occurrence date', async () => {
    snapshot.funds = [{ ...fund, schedule_amount_minor: 10000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-01-01', schedule_end_date: null }]
    page()
    await userEvent.click(screen.getAllByRole('button', { name: /^Reserve for / })[0]!)
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).not.toBe(todayLocal())
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await userEvent.click(screen.getByRole('button', { name: 'Release' }))
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(todayLocal())
  })
  it('deleting the fund is refused while this device has an entry for it, in any status', async () => {
    offline.online = true
    offline.fundEntryItems = [item('q2', 'CONFLICT')]
    page()
    await userEvent.click(screen.getByRole('button', { name: 'Delete fund' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect(screen.getByRole('alert').textContent).toBe(FUND_ENTRIES_PENDING)
    expect(service.remove).not.toHaveBeenCalled()
  })
})

describe('Reserved view', () => {
  it('lists an entry for a deleted fund as an issue and counts waiting entries', () => {
    offline.fundEntryItems = [item('q1', 'PENDING'), item('q3', 'CONFLICT', { kind: 'release' }, 'This fund was deleted, so the entry was not recorded.', 'gone')]
    render(<ReservedView wallet={wallet} userId="me" onOpen={() => {}} viewSwitch={null} />)
    expect(screen.getByText('Includes 1 reserve or release entry not yet saved to the server.')).toBeTruthy()
    expect(screen.getByTestId('entry-issue').textContent).toContain('Release ₱200.00 from a deleted fund')
  })
})
