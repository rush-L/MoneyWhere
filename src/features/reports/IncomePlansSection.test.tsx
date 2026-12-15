import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Allocation } from '../incomePlans/incomePlans'
import type { Wallet } from '../wallets/wallet'
import { downloadCsv } from '../export/downloadCsv'
import { IncomePlansReport, type IncomePlansReportProps } from './IncomePlansSection'
import type { ReportInputs } from './report'

const offline = { items: [] as unknown[], syncedTick: 0, cache: null, online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./ReportCharts', () => ({ default: () => null }))
vi.mock('../export/downloadCsv', () => ({ downloadCsv: vi.fn() }))

type Plans = { plans: unknown[]; allocations: Allocation[] }
const plansFor = vi.fn<(id: string) => Promise<Plans>>()
const fundsFor = vi.fn<(id: string) => Promise<{ funds: unknown[]; entries: unknown[]; linked: unknown[] }>>()
vi.mock('../incomePlans/incomePlansData', () => ({ loadIncomePlans: (_c: unknown, _s: unknown, _u: string, id: string) => plansFor(id).then((data) => ({ data, stale: false })) }))
vi.mock('../reserved/reservedData', () => ({ loadFundsBaseline: (_c: unknown, _s: unknown, _u: string, id: string) => fundsFor(id).then((data) => ({ data, stale: false })) }))

const wallet = (id: string, name: string) => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }) as Wallet
const MONTHS = ['2026-10-01', '2026-11-01']
const inputs = (): ReportInputs => ({
  transactions: [
    { id: 'i1', type: 'income', amount_minor: 100000, category_id: null, date: '2026-11-05' },
    { id: 'e1', type: 'expense', amount_minor: 30000, category_id: 'food', date: '2026-11-07' },
  ],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [],
  confirmed: [],
}) as unknown as ReportInputs
const allocation: Allocation = {
  id: 'a1', wallet_id: 'w1', transaction_id: 'i1', plan_id: null, plan_name: null, created_by: null, created_at: '',
  lines: [{ dest_kind: 'category', category_id: 'food', fund_id: null, other_label: null, pct_bp: 5000, fixed_minor: null }, { dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 2000, fixed_minor: null }],
  income: { id: 'i1', amount_minor: 100000, date: '2026-11-05', paid_by_user_id: null },
}

const props = (o: Partial<IncomePlansReportProps> = {}): IncomePlansReportProps => ({
  userId: 'me', wallets: [wallet('w1', 'Personal')], loaded: { w1: { data: inputs() } }, months: MONTHS, detail: MONTHS[1]!, detailIndex: 1, onDetail: vi.fn(), refreshTick: 0, ...o,
})

beforeEach(() => {
  offline.online = true
  offline.syncedTick = 0
  plansFor.mockReset()
  fundsFor.mockReset()
  plansFor.mockImplementation(async () => ({ plans: [], allocations: [allocation] }))
  fundsFor.mockImplementation(async () => ({ funds: [], entries: [], linked: [] }))
  vi.mocked(downloadCsv).mockClear()
})
afterEach(cleanup)

describe('IncomePlansReport', () => {
  it('renders the months and destinations tables', async () => {
    render(<IncomePlansReport {...props()} />)
    expect(screen.getByRole('heading', { name: 'Income plans' })).toBeTruthy()
    const months = await screen.findByRole('region', { name: 'Income plans by month' })
    expect(within(months).getAllByRole('row')).toHaveLength(1 + 2)
    const dest = screen.getByRole('region', { name: /Income plan destinations/ })
    const food = within(dest).getByRole('row', { name: /Food/ })
    expect(food.textContent).toContain('Left ₱200.00')
    expect(within(dest).getByRole('row', { name: /Savings/ }).textContent).toContain('No actual')
  })

  it('has two CSV buttons with different names that download the two files', async () => {
    render(<IncomePlansReport {...props()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Download CSV: income plans' }))
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV: income plan destinations' }))
    const names = vi.mocked(downloadCsv).mock.calls.map((c) => c[0])
    expect(names).toEqual(['moneywhere-income-plans-2026-10-to-2026-11.csv', 'moneywhere-income-plan-destinations-2026-10-to-2026-11.csv'])
  })

  it('shows the empty state when no allocation falls in the period', async () => {
    plansFor.mockImplementation(async () => ({ plans: [], allocations: [] }))
    render(<IncomePlansReport {...props()} />)
    expect(await screen.findByText('No income with a plan in this period.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Download/ })).toBeNull()
  })

  it('names a wallet whose plans are missing and leaves it out, offline', async () => {
    offline.online = false
    plansFor.mockImplementation(async (id) => {
      if (id === 'w2') throw new Error('offline')
      return { plans: [], allocations: [allocation] }
    })
    render(<IncomePlansReport {...props({ wallets: [wallet('w1', 'Personal'), wallet('w2', 'Family')], loaded: { w1: { data: inputs() }, w2: { data: inputs() } } })} />)
    const alert = await screen.findByText(/Income plans leave out/)
    expect(alert.textContent).toContain("Income plans leave out Family: its plans aren't saved on this device yet. Connect to the internet to load it.")
    expect(screen.queryByRole('button', { name: 'Retry income plans' })).toBeNull()
    expect(within(screen.getByRole('region', { name: /Income plan destinations/ })).queryByText(/Family/)).toBeNull()
  })

  it('online failure says it could not load and offers Retry', async () => {
    plansFor.mockRejectedValueOnce(new Error('boom'))
    render(<IncomePlansReport {...props()} />)
    expect((await screen.findByText(/Income plans leave out/)).textContent).toContain("Income plans leave out Personal: we couldn't load its plans.")
    await userEvent.click(screen.getByRole('button', { name: 'Retry income plans' }))
    expect(await screen.findByRole('region', { name: 'Income plans by month' })).toBeTruthy()
  })

  it('a new refreshTick reloads the plans', async () => {
    const { rerender } = render(<IncomePlansReport {...props()} />)
    await screen.findByRole('region', { name: 'Income plans by month' })
    expect(plansFor).toHaveBeenCalledTimes(1)
    rerender(<IncomePlansReport {...props({ refreshTick: 1 })} />)
    await waitFor(() => expect(plansFor).toHaveBeenCalledTimes(2))
    expect(fundsFor).toHaveBeenCalledTimes(2)
  })
})
