import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { DashboardInputs } from '../dashboard/dashboard'
import type { FundEntry, ReservedFund } from '../reserved/reserved'
import { addDays } from '../../domain/finance'
import { todayLocal } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { UpcomingDueCard } from './UpcomingDueCard'

const offline = { items: [] as unknown[], online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./useRecurringData', () => ({
  useRecurringData: () => ({ data: { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }, stale: false, checking: false, reload: vi.fn() }),
}))
const fundService = { addEntry: vi.fn().mockResolvedValue(undefined), skip: vi.fn().mockResolvedValue(undefined) }
vi.mock('../reserved/reservedFundService', () => ({ createReservedFundService: () => fundService }))

const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as Wallet
const today = todayLocal()
const account = (o: Partial<Account> = {}): Account => ({ id: 'bpi', walletId: 'w1', name: 'BPI', type: 'bank', openingBalanceMinor: 0, holder: 'Me', currency: 'PHP', currentBalanceMinor: 1000000, hasTransactions: true, ...o })
const fund = (o: Partial<ReservedFund> = {}): ReservedFund => ({
  id: 'f1', wallet_id: 'w1', account_id: 'bpi', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-11-01T00:00:00Z',
  schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: addDays(today, -3), schedule_end_date: addDays(today, -3), ...o,
})
const inputs = (funds: ReservedFund[], entries: FundEntry[] = [], skips: { fund_id: string; occurrence_date: string }[] | undefined = []): DashboardInputs => ({
  month: today.slice(0, 7) + '-01', accounts: [account()], budgets: [], spend: [], categories: [], confirmed: [], funds: { funds, entries, linked: [], ...(skips ? { skips } : {}) },
})
const renderCard = (d: DashboardInputs | null, onReload = vi.fn()) => render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={() => {}} dashboard={d} onReload={onReload} />)

beforeEach(() => {
  offline.online = true
  fundService.addEntry.mockClear()
  fundService.skip.mockClear()
})
afterEach(cleanup)

describe('Upcoming & due: scheduled reserves (spec 12.3)', () => {
  it('lists a due scheduled reserve as "Reserve for <fund>" with the account, the suggested amount and an Overdue marker', () => {
    renderCard(inputs([fund()]))
    const card = screen.getByTestId('upcoming-due')
    expect(within(card).getByText('Reserve for Christmas')).toBeTruthy()
    expect(within(card).getByText(/BPI/)).toBeTruthy()
    expect(within(card).getByText(/500\.00/)).toBeTruthy()
    expect(within(card).getByText('Overdue')).toBeTruthy()
    expect(within(card).getByRole('button', { name: /^Reserve for Christmas/ })).toBeTruthy()
    expect(within(card).getByRole('button', { name: /^Skip Reserve for Christmas/ })).toBeTruthy()
  })
  it('lists an upcoming one under the 7-day heading, without an Overdue marker', () => {
    renderCard(inputs([fund({ schedule_start_date: addDays(today, 5), schedule_end_date: null })]))
    expect(screen.getByText('Upcoming · next 7 days')).toBeTruthy()
    expect(screen.queryByText('Overdue')).toBeNull()
  })
  it('is hidden when nothing is due: a handled occurrence, a fully reserved fund, no funds, a snapshot without funds', () => {
    const handled = [{ fund_id: 'f1', occurrence_date: addDays(today, -3) }]
    expect(renderCard(inputs([fund()], [], handled)).container.firstChild).toBeNull() // skipped
    cleanup()
    const reserved: FundEntry = { id: 'e1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 50000, entry_date: today, note: null, created_by: 'me', created_at: today, occurrence_date: addDays(today, -3) }
    expect(renderCard(inputs([fund()], [reserved], [])).container.firstChild).toBeNull() // reserved
    cleanup()
    expect(renderCard(inputs([fund({ target_amount_minor: 50000 })], [{ ...reserved, occurrence_date: null }], [])).container.firstChild).toBeNull() // fully reserved: nothing due
    cleanup()
    expect(renderCard(inputs([])).container.firstChild).toBeNull()
    cleanup()
    expect(renderCard({ ...inputs([]), funds: undefined }).container.firstChild).toBeNull()
    cleanup()
    expect(renderCard(null).container.firstChild).toBeNull()
  })
  it('a snapshot saved before skips existed still lists the occurrence and never crashes', () => {
    renderCard(inputs([fund()], [], undefined))
    expect(screen.getByText('Reserve for Christmas')).toBeTruthy()
  })
  it('Reserve opens the form with the occurrence date and the suggested amount, and saves the occurrence date', async () => {
    const onReload = vi.fn()
    renderCard(inputs([fund({ target_amount_minor: 80000 })], [{ id: 'e0', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 60000, entry_date: today, note: null, created_by: 'me', created_at: today }]), onReload)
    await userEvent.click(screen.getByRole('button', { name: /^Reserve for Christmas/ }))
    const due = addDays(today, -3)
    expect((screen.getByLabelText('Amount (₱)') as HTMLInputElement).value).toBe('200.00') // min(500, Left to reserve 200)
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(due)
    await userEvent.click(screen.getByRole('button', { name: 'Reserve' }))
    expect(fundService.addEntry).toHaveBeenCalledWith('f1', expect.objectContaining({ kind: 'reserve', amount_minor: 20000, occurrence_date: due }))
    expect(onReload).toHaveBeenCalled()
  })
  it('Skip stores the skip and reloads', async () => {
    const onReload = vi.fn()
    renderCard(inputs([fund()]), onReload)
    await userEvent.click(screen.getByRole('button', { name: /^Skip Reserve for Christmas/ }))
    expect(fundService.skip).toHaveBeenCalledWith('f1', addDays(today, -3))
    expect(onReload).toHaveBeenCalled()
  })
  it('offline: Reserve and Skip are disabled and the connection note is shown', () => {
    offline.online = false
    renderCard(inputs([fund()]))
    expect((screen.getByRole('button', { name: /^Reserve for Christmas/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /^Skip Reserve for Christmas/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Changing reserved funds needs an internet connection.')).toBeTruthy()
  })
})
