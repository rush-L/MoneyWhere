import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { currentMonth, monthLabel } from '../budgets/budget'
import { downloadCsv } from '../export/downloadCsv'
import type { FundsBaseline } from '../reserved/reserved'
import type { Wallet } from '../wallets/wallet'
import type { ReportInputs } from './report'
import { ReportsPage } from './ReportsPage'

const offline = { items: [] as unknown[], syncedTick: 0, cache: null, online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./ReportCharts', () => ({ default: () => null }))
vi.mock('../export/downloadCsv', () => ({ downloadCsv: vi.fn() }))
vi.mock('../offline/realtime/walletChanges', () => ({ subscribeWalletChanges: vi.fn(() => () => undefined) }))

const wallet = (id: string, name: string) => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }) as Wallet
let wallets: Wallet[] = []
vi.mock('../wallets/walletService', () => ({ createWalletService: () => ({ list: async () => wallets }) }))
vi.mock('./reportsService', () => ({ createReportsServiceFor: () => ({ load: async () => inputs() }) }))
const loadFunds = vi.fn<(walletId: string) => Promise<{ data: FundsBaseline; stale: boolean }>>()
vi.mock('../reserved/reservedData', () => ({
  loadFundsBaseline: (_cache: unknown, _client: unknown, _userId: string, walletId: string) => loadFunds(walletId),
}))

const THIS = currentMonth(new Date())
const day = `${THIS.slice(0, 7)}-01`
const inputs = (): ReportInputs => ({
  transactions: [{ id: 't1', type: 'expense', amount_minor: 12345, category_id: 'food', date: day, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null }],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [],
  accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100001 }],
  members: [{ userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }],
  splits: [],
  settlements: [],
  confirmed: [],
})
const baseline = (funds: boolean): FundsBaseline => ({
  funds: funds ? [{ id: 'f1', wallet_id: 'w1', account_id: 'cash', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-01-01T00:00:00Z' }] : [],
  entries: funds ? [{ id: 'e1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 20000, entry_date: day, note: null, created_by: 'me', created_at: `${day}T00:00:00Z` }] : [],
  linked: [],
})

beforeEach(() => {
  localStorage.clear()
  wallets = [wallet('w1', 'Personal')]
  loadFunds.mockReset()
  loadFunds.mockImplementation(async () => ({ data: baseline(true), stale: false }))
  vi.mocked(downloadCsv).mockClear()
})
afterEach(cleanup)

const open = async () => {
  render(<ReportsPage userId="me" />)
  return screen.findByRole('heading', { name: 'Reserved funds' })
}

describe('Reports: Reserved funds', () => {
  it('shows the monthly table and the detail month funds from made-up figures', async () => {
    await open()
    const table = await screen.findByRole('region', { name: 'Reserved funds by month' })
    const row = within(table).getByRole('row', { name: new RegExp(monthLabel(THIS)) })
    expect(row.textContent).toContain('₱200.00') // reserved and reserved at month end
    expect(row.textContent).toContain('₱676.56') // Total Balance 876.56 - 200.00
    const list = screen.getByRole('region', { name: `Funds in ${monthLabel(THIS)}` })
    expect(list.textContent).toContain('Christmas')
    expect(list.textContent).toContain('Cash')
    expect(screen.getByText(/Deleted funds are not shown/)).toBeTruthy()
    expect(screen.getByText(/Whole wallets only: My share doesn.t apply/)).toBeTruthy()
  })

  it('says so when the selected wallets have no funds, without a table or CSV button', async () => {
    loadFunds.mockImplementation(async () => ({ data: baseline(false), stale: false }))
    await open()
    expect(await screen.findByText('No reserved funds in the selected wallets.')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Reserved funds by month' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Download CSV: reserved funds' })).toBeNull()
  })

  it('names a wallet whose funds could not be loaded and leaves it out, labelling funds with their wallet', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    loadFunds.mockImplementation(async (id) => {
      if (id === 'w2') throw new Error('offline')
      return { data: baseline(true), stale: false }
    })
    await open()
    expect((await screen.findByText(/Reserved funds leaves out Family/)).textContent).toMatch(/aren't counted as zero/)
    expect((await screen.findByRole('region', { name: `Funds in ${monthLabel(THIS)}` })).textContent).toContain('Christmas · Personal')
  })

  it('Download CSV saves the monthly table as moneywhere-reserved-funds-<from>-to-<to>.csv', async () => {
    await open()
    await userEvent.click(await screen.findByRole('button', { name: 'Download CSV: reserved funds' }))
    expect(downloadCsv).toHaveBeenCalledTimes(1)
    const [name, text] = vi.mocked(downloadCsv).mock.calls[0] as [string, string]
    expect(name).toMatch(/^moneywhere-reserved-funds-.+-to-.+\.csv$/)
    expect(text).toContain('Month,Reserved,Released,Spent from funds,Reserved at month end,Available to spend')
    expect(text).toContain('200.00')
    expect(text).not.toContain('Christmas')
  })
})
