// Forecast card (spec 13.1 report 18): length, Use my budgets, per-category table, reserved-funds lines and the CSV buttons. Made-up names and amounts only.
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

const wallet = (id: string, name: string) => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }) as Wallet
let wallets: Wallet[] = []
vi.mock('../wallets/walletService', () => ({ createWalletService: () => ({ list: async () => wallets }) }))
const load = vi.fn<(id: string) => Promise<ReportInputs>>()
vi.mock('./reportsService', () => ({ createReportsServiceFor: () => ({ load: (id: string) => load(id) }) }))
vi.mock('../recurring/recurringData', () => ({ loadRecurringData: async () => ({ data: { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }, stale: false }) }))
vi.mock('../incomePlans/incomePlansData', () => ({ loadIncomePlans: async () => ({ data: { plans: [], allocations: [] }, stale: false }) }))
const loadFunds = vi.fn<(walletId: string) => Promise<{ data: FundsBaseline; stale: boolean }>>()
vi.mock('../reserved/reservedData', () => ({ loadFundsBaseline: (_c: unknown, _s: unknown, _u: string, walletId: string) => loadFunds(walletId) }))

const THIS = currentMonth(new Date())
const PREV = shiftMonth(THIS, -1)
const at = (m: string, d: number) => `${m.slice(0, 7)}-${String(d).padStart(2, '0')}`
// Last month: income 300.00, Food 90.00. This month: Food 120.00 so far. Food has a 200.00 budget this month. Links on every row = scheduled mode.
const inputs = (): ReportInputs => ({
  transactions: [
    { id: 't1', type: 'expense', amount_minor: 12000, category_id: 'food', date: at(THIS, 2), account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null, recurring_rule_id: null, interest_for_transaction_id: null },
    { id: 't2', type: 'income', amount_minor: 30000, category_id: null, date: at(PREV, 3), account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null, recurring_rule_id: null, interest_for_transaction_id: null },
    { id: 't3', type: 'expense', amount_minor: 9000, category_id: 'food', date: at(PREV, 4), account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null, recurring_rule_id: null, interest_for_transaction_id: null },
  ],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: THIS, amountMinor: 20000, rollover: false }],
  accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100001 }],
  members: [{ userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }],
  splits: [],
  settlements: [],
  confirmed: [],
})
const baseline = (withFund: boolean): FundsBaseline => ({
  funds: withFund
    ? [{ id: 'f1', wallet_id: 'w1', account_id: 'cash', name: 'Trip', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: 'me', created_at: '2026-01-01T00:00:00Z', schedule_amount_minor: 5000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: at(THIS, 1), schedule_end_date: null }]
    : [],
  entries: [],
  linked: [],
  skips: [],
}) as unknown as FundsBaseline

beforeEach(() => {
  localStorage.clear()
  wallets = [wallet('w1', 'Personal')]
  load.mockReset()
  load.mockImplementation(async () => inputs())
  loadFunds.mockReset()
  loadFunds.mockImplementation(async () => ({ data: baseline(false), stale: false }))
  vi.mocked(downloadCsv).mockClear()
})
afterEach(cleanup)

const open = async () => {
  render(<ReportsPage userId="me" />)
  await screen.findByRole('heading', { name: 'Forecast' })
  await screen.findByRole('region', { name: 'Forecast by month' })
}
const region = (name: string) => within(screen.getByRole('region', { name }))
const group = (name: string) => within(screen.getByRole('group', { name }))
const monthRows = () => region('Forecast by month').getAllByRole('row')
const spendingOf = (row: HTMLElement) => within(row).getAllByRole('cell')[1]!.textContent
const stored = (): Record<string, unknown> => {
  const raw = localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}'
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {} // an all-default view is stored as the bare period
  }
}

describe('Forecast: length', () => {
  it('defaults to 3 months, switches to 6 and 12 month rows in every table and remembers the choice', async () => {
    await open()
    expect(group('Forecast length').getByRole('button', { name: '3 months' }).getAttribute('aria-pressed')).toBe('true')
    expect(monthRows()).toHaveLength(1 + 3)
    await userEvent.click(group('Forecast length').getByRole('button', { name: '6 months' }))
    expect(monthRows()).toHaveLength(1 + 6)
    expect(stored().forecastHorizon).toBe(6)
    await userEvent.click(group('Forecast length').getByRole('button', { name: '12 months' }))
    expect(monthRows()).toHaveLength(1 + 12)
    expect(stored().forecastHorizon).toBe(12)
    cleanup()
    await open()
    expect(group('Forecast length').getByRole('button', { name: '12 months' }).getAttribute('aria-pressed')).toBe('true')
    expect(monthRows()).toHaveLength(1 + 12)
    await userEvent.click(group('Forecast length').getByRole('button', { name: '3 months' }))
    expect(stored().forecastHorizon).toBeUndefined() // the default is not stored
  })
  it('the CSV file names follow the horizon', async () => {
    await open()
    await userEvent.click(group('Forecast length').getByRole('button', { name: '6 months' }))
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: forecast$/ }))
    expect(vi.mocked(downloadCsv).mock.calls[0]?.[0]).toBe(`moneywhere-forecast-${THIS.slice(0, 7)}-to-${shiftMonth(THIS, 5).slice(0, 7)}.csv`)
    expect(String(vi.mocked(downloadCsv).mock.calls[0]?.[1]).split('\r\n').filter(Boolean)).toHaveLength(1 + 6)
  })
})

describe('Forecast: Spending by category and Use my budgets', () => {
  it('lists the categories and a Total row equal to Expected spending', async () => {
    await open()
    const rows = region('Forecast spending by category').getAllByRole('row')
    expect(rows).toHaveLength(1 + 1 + 1) // header, Food, Total
    const food = within(rows[1]!)
    expect(food.getByText('Food')).toBeTruthy()
    expect(food.queryByText('Budget')).toBeNull()
    expect(food.getAllByRole('cell').map((c) => c.textContent)).toEqual(['₱120.00', '₱180.00', '₱300.00']) // this month 120.00, then 90.00 twice
    const total = within(rows[2]!)
    expect(total.getAllByRole('cell').map((c) => c.textContent)).toEqual(['₱120.00', '₱180.00', '₱300.00'])
    const month = monthRows()
    expect([1, 2, 3].map((i) => spendingOf(month[i]!))).toEqual(['₱120.00', '₱90.00', '₱90.00'])
    expect(screen.queryByText(/Categories with a budget are forecast from the budget/)).toBeNull()
  })
  it('Use my budgets forecasts a budgeted category from its budget, tags it Budget, shows the note and remembers the choice', async () => {
    await open()
    expect(group('Spending from').getByRole('button', { name: 'Usual spending' }).getAttribute('aria-pressed')).toBe('true')
    await userEvent.click(group('Spending from').getByRole('button', { name: 'Use my budgets' }))
    const month = monthRows()
    expect([1, 2, 3].map((i) => spendingOf(month[i]!))).toEqual(['₱200.00', '₱200.00', '₱200.00']) // the budget this month, then its latest earlier budget
    const rows = region('Forecast spending by category').getAllByRole('row')
    expect(within(rows[1]!).getByText('Budget')).toBeTruthy()
    expect(within(rows[1]!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['₱200.00', '₱400.00', '₱600.00'])
    expect(within(rows[2]!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['₱200.00', '₱400.00', '₱600.00'])
    expect(screen.getByText('Categories with a budget are forecast from the budget (incl. carry-over), which also covers their recurring items and loan interest. A forecast is an estimate, not a limit.')).toBeTruthy()
    expect(stored().forecastBudgets).toBe(true)
    cleanup()
    await open()
    expect(group('Spending from').getByRole('button', { name: 'Use my budgets' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('the two CSV buttons use the forecast and forecast-by-category slugs, with -budgets when Use my budgets is on', async () => {
    await open()
    const saved = (n: number) => vi.mocked(downloadCsv).mock.calls[n] ?? []
    const range = `${THIS.slice(0, 7)}-to-${shiftMonth(THIS, 2).slice(0, 7)}`
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: forecast$/ }))
    await userEvent.click(screen.getByRole('button', { name: /^Download category CSV: forecast by category$/ }))
    expect(saved(0)[0]).toBe(`moneywhere-forecast-${range}.csv`)
    expect(saved(1)[0]).toBe(`moneywhere-forecast-by-category-${range}.csv`)
    expect(String(saved(1)[1]).split('\r\n')[0]).toContain('Category,')
    expect(String(saved(1)[1]).split('\r\n').filter(Boolean).at(-1)).toContain('Total,')
    await userEvent.click(group('Spending from').getByRole('button', { name: 'Use my budgets' }))
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: forecast budgets$/ }))
    await userEvent.click(screen.getByRole('button', { name: /^Download category CSV: forecast by category budgets$/ }))
    expect(saved(2)[0]).toBe(`moneywhere-forecast-budgets-${range}.csv`)
    expect(saved(3)[0]).toBe(`moneywhere-forecast-by-category-budgets-${range}.csv`)
  })
  it('the controls are hidden in the empty state (no full month of history)', async () => {
    load.mockImplementation(async () => ({ ...inputs(), transactions: inputs().transactions.filter((t) => t.id === 't1') }))
    render(<ReportsPage userId="me" />)
    expect(await screen.findByText(/Not enough history to forecast yet/)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Forecast length' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Spending from' })).toBeNull()
  })
})

describe('Forecast: Reserved funds', () => {
  it('shows the scheduled reserving per month and never changes the forecast figures', async () => {
    await open()
    expect(screen.queryByRole('region', { name: 'Forecast reserved funds by month' })).toBeNull() // no fund: no table
    const without = region('Forecast by month').getAllByRole('row').map((r) => r.textContent)
    cleanup()
    loadFunds.mockImplementation(async () => ({ data: baseline(true), stale: false }))
    await open()
    const table = await screen.findByRole('region', { name: 'Forecast reserved funds by month' })
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(1 + 3)
    for (const i of [1, 2, 3]) expect(within(rows[i]!).getAllByRole('cell').map((c) => c.textContent)).toEqual(['₱50.00', '₱0.00'])
    expect(screen.getByText("Reserving keeps money in its account and spending from a fund is recorded as an expense when it happens, so neither changes the forecast's figures.")).toBeTruthy()
    expect(region('Forecast by month').getAllByRole('row').map((r) => r.textContent)).toEqual(without) // income, spending, net and Projected Net Worth unchanged
  })
  it('names a wallet whose funds could not be loaded and leaves the rest of the forecast alone', async () => {
    loadFunds.mockImplementation(async () => { throw new Error('offline') })
    await open()
    expect(await screen.findByText("Reserved funds leaves out Personal: its funds aren't saved on this device yet.")).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Forecast reserved funds by month' })).toBeNull()
    expect(monthRows()).toHaveLength(1 + 3)
  })
})
