// Forecast card in My share (spec 13.1 report 18): the user's own forecast, notes, the none message and CSV names. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { currentMonth, shiftMonth } from '../budgets/budget'
import { downloadCsv } from '../export/downloadCsv'
import type { FundsBaseline } from '../reserved/reserved'
import type { Wallet } from '../wallets/wallet'
import type { ReportInputs } from './report'
import { ReportsPage } from './ReportsPage'

const offline = { items: [] as unknown[], fundEntryItems: [] as unknown[], syncedTick: 0, cache: null, online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./ReportCharts', () => ({ default: () => null }))
vi.mock('../export/downloadCsv', () => ({ downloadCsv: vi.fn() }))
vi.mock('../offline/realtime/walletChanges', () => ({ subscribeWalletChanges: vi.fn(() => () => undefined) }))

const wallet = (id: string, name: string, mode: 'shared_log' | 'split') => ({ id, name, currency: 'PHP', mode, role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }) as Wallet
let wallets: Wallet[] = []
vi.mock('../wallets/walletService', () => ({ createWalletService: () => ({ list: async () => wallets }) }))
const load = vi.fn<(id: string) => Promise<ReportInputs>>()
vi.mock('./reportsService', () => ({ createReportsServiceFor: () => ({ load: (id: string) => load(id) }) }))
vi.mock('../recurring/recurringData', () => ({ loadRecurringData: async () => ({ data: { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }, stale: false }) }))
vi.mock('../incomePlans/incomePlansData', () => ({ loadIncomePlans: async () => ({ data: { plans: [], allocations: [] }, stale: false }) }))
vi.mock('../reserved/reservedData', () => ({ loadFundsBaseline: async () => ({ data: { funds: [], entries: [], linked: [], skips: [] } as unknown as FundsBaseline, stale: false }) }))

const THIS = currentMonth(new Date())
const PREV = shiftMonth(THIS, -1)
const at = (m: string, d: number) => `${m.slice(0, 7)}-${String(d).padStart(2, '0')}`
const row = (id: string, type: 'income' | 'expense', amount_minor: number, date: string, paid = 'me') => ({ id, type, amount_minor, category_id: type === 'expense' ? 'food' : null, date, account_id: 'cash', destination_account_id: null, paid_by_user_id: paid, note: null, recurring_rule_id: null, interest_for_transaction_id: null })
const two = [{ userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }, { userId: 'you', displayName: 'You', role: 'member', joinedAt: '2026-01-02T00:00:00Z' }]
const base = (): ReportInputs => ({
  transactions: [],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: THIS, amountMinor: 20000, rollover: false }],
  accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100001 }],
  members: two as ReportInputs['members'],
  splits: [],
  settlements: [],
  confirmed: [],
})
// Family (Shared Log, 2 members): last month income 300.00 and Food 90.00, this month Food 120.00 so far.
const family = (): ReportInputs => ({ ...base(), transactions: [row('t1', 'expense', 12000, at(THIS, 2)), row('t2', 'income', 30000, at(PREV, 3)), row('t3', 'expense', 9000, at(PREV, 4))] })
// Home (Split): last month Food 80.00 split me 30.00 / you 50.00 and income 100.00 I received; this month Food 60.00 paid by you, split me 20.00 / you 40.00.
const home = (): ReportInputs => ({
  ...base(),
  transactions: [row('h1', 'expense', 8000, at(PREV, 4)), row('h2', 'expense', 6000, at(THIS, 2), 'you'), row('h3', 'income', 10000, at(PREV, 3))],
  splits: [
    { id: 'h1', type: 'expense', method: 'exact', shares: [{ user_id: 'me', amount_minor: 3000 }, { user_id: 'you', amount_minor: 5000 }] },
    { id: 'h2', type: 'expense', method: 'exact', shares: [{ user_id: 'me', amount_minor: 2000 }, { user_id: 'you', amount_minor: 4000 }] },
  ],
})

beforeEach(() => {
  localStorage.clear()
  wallets = [wallet('w1', 'Family', 'shared_log'), wallet('w2', 'Home', 'split')]
  load.mockReset()
  load.mockImplementation(async (id) => (id === 'w2' ? home() : family()))
  vi.mocked(downloadCsv).mockClear()
})
afterEach(cleanup)

const open = async () => {
  render(<ReportsPage userId="me" />)
  await screen.findByRole('region', { name: 'Forecast by month' })
}
const region = (name: string) => within(screen.getByRole('region', { name }))
const group = (name: string) => within(screen.getByRole('group', { name }))
const cells = (r: HTMLElement) => within(r).getAllByRole('cell').map((c) => c.textContent)
const monthRows = () => region('Forecast by month').getAllByRole('row').slice(1).map(cells)
const toMine = async () => {
  await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'My share' }))
}

describe('Forecast: My share', () => {
  it('Whole wallets is unchanged and My share shows the user\'s own income and spending', async () => {
    await open()
    // Whole: income 300 + 100, spending 120 (so far) + 80, then 90 + 80.
    expect(monthRows().map((c) => [c[0], c[1]])).toEqual([['₱400.00', '₱200.00'], ['₱400.00', '₱170.00'], ['₱400.00', '₱170.00']])
    expect(screen.getByRole('group', { name: 'Spending from' })).toBeTruthy()
    await toMine()
    // Mine: Family equal share 150.00 and 60.00 so far (usual 45.00); Home: income 100.00 I received, spending 30.00 a month (so far 20.00).
    expect(monthRows().map((c) => [c[0], c[1]])).toEqual([['₱250.00', '₱90.00'], ['₱250.00', '₱75.00'], ['₱250.00', '₱75.00']])
    expect(screen.getByText('Projected Net Worth = your share of Net Worth today', { exact: false })).toBeTruthy()
    expect(screen.getByText(/as in My share of Net Worth\) \+ what is still expected/)).toBeTruthy()
  })
  it('hides Spending from, shows the budgets note and never the budgets note of Use my budgets', async () => {
    await open()
    await userEvent.click(group('Spending from').getByRole('button', { name: 'Use my budgets' }))
    expect(screen.getByText(/Categories with a budget are forecast from the budget/)).toBeTruthy()
    await toMine()
    expect(screen.queryByRole('group', { name: 'Spending from' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Forecast length' })).toBeTruthy()
    expect(screen.getByText("Budgets are the whole wallet's limits, so My share uses your usual spending.")).toBeTruthy()
    expect(screen.queryByText(/Categories with a budget are forecast from the budget/)).toBeNull()
    expect(monthRows()[1]![1]).toBe('₱75.00') // usual spending, not the 200.00 budget
    await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'Whole wallets' }))
    expect(screen.getByRole('group', { name: 'Spending from' }).querySelector('[aria-pressed="true"]')?.textContent).toBe('Use my budgets') // the choice was remembered
  })
  it('names the wallet shared equally, keeps Planned and the sources note, and says Planned is of the whole wallets', async () => {
    await open()
    await toMine()
    expect(screen.getByText('Shared equally: Family (2 members). Equal shares are rounded toward zero to the centavo.')).toBeTruthy()
    expect(screen.getByText(/My share: in Split wallets your stored split shares and recurring split templates count/)).toBeTruthy()
    expect(screen.queryByText(/Shared wallets count in full/)).toBeNull()
  })
  it('a wallet without a member list is named and left out, never counted in full', async () => {
    load.mockImplementation(async (id) => (id === 'w2' ? { ...home(), members: undefined } : family()))
    await open()
    await toMine()
    expect(screen.getByText("My share of the forecast leaves out Home: its saved data has no member list, payers or split balances. Connect to the internet to refresh it. Whole wallets isn't affected.")).toBeTruthy()
    expect(monthRows()[0]![0]).toBe('₱150.00') // Family only
  })
  it('none left shows only the message, not the tables', async () => {
    load.mockImplementation(async (id) => ({ ...(id === 'w2' ? home() : family()), members: undefined }))
    await open()
    await toMine()
    expect(screen.getByText("My share of the forecast can't be worked out on this device yet. Connect to the internet to refresh it, or switch to Whole wallets.")).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Forecast by month' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Forecast length' })).toBeNull()
    await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'Whole wallets' }))
    expect(screen.getByRole('region', { name: 'Forecast by month' })).toBeTruthy()
  })
  it('the CSVs are forecast-my-share and forecast-by-category-my-share', async () => {
    await open()
    await toMine()
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV: forecast my share' }))
    expect(vi.mocked(downloadCsv).mock.calls[0]?.[0]).toBe(`moneywhere-forecast-my-share-${THIS.slice(0, 7)}-to-${shiftMonth(THIS, 2).slice(0, 7)}.csv`)
    await userEvent.click(screen.getByRole('button', { name: 'Download category CSV: forecast by category my share' }))
    expect(String(vi.mocked(downloadCsv).mock.calls[1]?.[0])).toContain('forecast-by-category-my-share')
  })
})
