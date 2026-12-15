import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { currentMonth, shiftMonth } from '../budgets/budget'
import type { Wallet } from '../wallets/wallet'
import { downloadCsv } from '../export/downloadCsv'
import { subscribeWalletChanges } from '../offline/realtime/walletChanges'
import type { ReportInputs } from './report'
import { ReportsPage } from './ReportsPage'

const offline = { items: [] as unknown[], syncedTick: 0, cache: null, online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('./ReportCharts', () => ({ default: () => null }))
vi.mock('../export/downloadCsv', () => ({ downloadCsv: vi.fn() }))
vi.mock('../offline/realtime/walletChanges', () => ({ subscribeWalletChanges: vi.fn() }))

const wallet = (id: string, name: string, archivedAt: string | null = null) => ({ id, name, currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt }) as Wallet
let wallets: Wallet[] = []
vi.mock('../wallets/walletService', () => ({ createWalletService: () => ({ list: async () => wallets }) }))
const load = vi.fn<(id: string) => Promise<ReportInputs>>()
vi.mock('./reportsService', () => ({ createReportsServiceFor: () => ({ load: (id: string) => load(id) }) }))

const recurringLoad = vi.fn<(id: string) => Promise<unknown>>()
vi.mock('../recurring/recurringData', () => ({ loadRecurringData: (_c: unknown, _s: unknown, _u: string, id: string) => recurringLoad(id).then((data) => ({ data, stale: false })) }))
const plansLoad = vi.fn<(id: string) => Promise<unknown>>()
vi.mock('../incomePlans/incomePlansData', () => ({ loadIncomePlans: (_c: unknown, _s: unknown, _u: string, id: string) => plansLoad(id).then((data) => ({ data, stale: false })) }))

const NOW = new Date()
const THIS = currentMonth(NOW)
const inputs = (withNotes = true): ReportInputs => ({
  transactions: [
    { id: 't1', type: 'expense', amount_minor: 12345, category_id: 'food', date: `${THIS.slice(0, 7)}-01`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', ...(withNotes ? { note: 'lunch, "big"' } : {}) },
  ],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [],
  accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100001 }],
  members: [
    { userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' },
    { userId: 'ben', displayName: 'Ben', role: 'member', joinedAt: '2026-01-02T00:00:00Z' },
    { userId: 'cy', displayName: 'Cy', role: 'member', joinedAt: '2026-01-03T00:00:00Z' },
  ],
  splits: [], // the server has no splits and no settlements: saved data from after split shares in reports
  settlements: [],
  confirmed: [],
})
// the one Whole wallets / My share toggle is on five reports; these pick one of them
const toggleOf = (name: string) => () => within(screen.getByRole('group', { name }))
const nwToggle = toggleOf('Net Worth view')

// every active subscription: wallet id -> its change callback; unsub removes it
const live = new Map<string, () => void>()
const unsubscribed: string[] = []

beforeEach(() => {
  localStorage.clear()
  offline.online = true
  offline.syncedTick = 0
  wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family'), wallet('w3', 'Old', '2026-02-01T00:00:00Z')]
  load.mockReset()
  load.mockImplementation(async () => inputs())
  recurringLoad.mockReset()
  recurringLoad.mockImplementation(async () => ({ rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }))
  plansLoad.mockReset()
  plansLoad.mockImplementation(async () => ({ plans: [], allocations: [] }))
  live.clear()
  unsubscribed.length = 0
  vi.mocked(downloadCsv).mockClear()
  vi.mocked(subscribeWalletChanges).mockReset()
  vi.mocked(subscribeWalletChanges).mockImplementation((_c, walletId, onChange) => {
    live.set(walletId, onChange)
    return () => {
      live.delete(walletId)
      unsubscribed.push(walletId)
    }
  })
})
afterEach(cleanup)

const open = async () => {
  render(<ReportsPage userId="me" />)
  await screen.findByRole('heading', { name: 'Net Worth' })
}

describe('Reports: Custom period', () => {
  it('Custom shows From and To, applies a valid range and remembers it for this user', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Custom' }))
    const from = screen.getByLabelText('From') as HTMLSelectElement
    expect(from.value).toBe(shiftMonth(THIS, -5)) // starts as the window that was on screen
    expect((screen.getByLabelText('To') as HTMLSelectElement).value).toBe(THIS)
    const start = shiftMonth(THIS, -3)
    await userEvent.selectOptions(from, start)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('4 months')).toBeTruthy()
    const saved = JSON.parse(localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}')
    expect(saved).toMatchObject({ period: 'custom', from: start, to: THIS })
    const table = screen.getByRole('region', { name: 'Income vs spending by month' })
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 4) // header + one row per month
  })
  it('refuses more than 24 months with the message and leaves the report unchanged', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Custom' }))
    await userEvent.selectOptions(screen.getByLabelText('From'), shiftMonth(THIS, -24)) // 25 months
    expect(screen.getByRole('alert').textContent).toBe('Choose 24 months or fewer.')
    expect((screen.getByLabelText('From') as HTMLSelectElement).value).toBe(shiftMonth(THIS, -24)) // the refused choice stays visible
    const table = screen.getByRole('region', { name: 'Income vs spending by month' })
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 6) // still the 6 months
    expect(JSON.parse(localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}').from).toBe(shiftMonth(THIS, -5))
    await userEvent.selectOptions(screen.getByLabelText('From'), shiftMonth(THIS, -23)) // exactly 24
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Income vs spending by month' })).getAllByRole('row')).toHaveLength(1 + 24)
  })
  it('To before From is refused', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Custom' }))
    await userEvent.selectOptions(screen.getByLabelText('To'), shiftMonth(THIS, -8))
    expect(screen.getByRole('alert').textContent).toMatch(/on or after/)
  })
  it('a remembered custom range is restored, and an invalid one falls back to 6 months', async () => {
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: 'custom', from: shiftMonth(THIS, -2), to: THIS, share: false }))
    await open()
    expect(screen.getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByRole('region', { name: 'Income vs spending by month' })).getAllByRole('row')).toHaveLength(1 + 3)
    cleanup()
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: 'custom', from: shiftMonth(THIS, -40), to: THIS, share: false }))
    await open()
    expect(screen.getByRole('button', { name: '6 months' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('‹ moves a custom range by its own length', async () => {
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: 'custom', from: shiftMonth(THIS, -2), to: THIS, share: false }))
    await open()
    expect(screen.getByRole('button', { name: /^Later/ }).hasAttribute('disabled')).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /^Earlier/ }))
    expect((screen.getByLabelText('To') as HTMLSelectElement).value).toBe(shiftMonth(THIS, -3))
    expect((screen.getByLabelText('From') as HTMLSelectElement).value).toBe(shiftMonth(THIS, -5))
    expect(screen.getByRole('button', { name: /^Later/ }).hasAttribute('disabled')).toBe(false)
  })
})

describe('Reports: My share', () => {
  it('toggles between Whole wallets and My share, divides by the current members and remembers the choice', async () => {
    wallets = [wallet('w1', 'Personal')]
    await open()
    expect(nwToggle().getByRole('button', { name: 'Whole wallets' }).getAttribute('aria-pressed')).toBe('true')
    const whole = screen.getByRole('region', { name: 'Net Worth by month-end' })
    expect(within(whole).getAllByText(/₱1,000\.01/).length).toBeGreaterThan(0)
    await userEvent.click(nwToggle().getByRole('button', { name: 'My share' }))
    const shared = screen.getByRole('region', { name: 'Net Worth by month-end' })
    // 100001 - 12345 = 87656 whole; 3 members -> 29218 (rem 2)
    expect(within(shared).getAllByText(/₱292\.18/).length).toBeGreaterThan(0)
    const list = screen.getByRole('region', { name: /^My share by wallet/ })
    expect(within(list).getByText('3')).toBeTruthy()
    expect(within(list).getByText('₱876.56')).toBeTruthy()
    expect(screen.getByText("Shares use today's members for every month.")).toBeTruthy()
    expect(screen.getByText(/₱0\.02 of Personal could not be split evenly \(Net Worth/)).toBeTruthy()
    expect(JSON.parse(localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}').share).toBe(true)
    await userEvent.click(nwToggle().getByRole('button', { name: 'Whole wallets' }))
    expect(screen.queryByRole('region', { name: /^My share by wallet/ })).toBeNull()
    expect(nwToggle().getByRole('button', { name: 'Whole wallets' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('a wallet saved without members is named and left out of My share', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    load.mockImplementation(async (id) => (id === 'w2' ? { ...inputs(), members: undefined } : inputs()))
    await open()
    await userEvent.click(nwToggle().getByRole('button', { name: 'My share' }))
    expect(screen.getByText(/My share leaves out Family/)).toBeTruthy()
    const list = screen.getByRole('region', { name: /^My share by wallet/ })
    expect(within(list).queryByText('Family')).toBeNull()
  })
  it('the remembered toggle is restored on the next visit', async () => {
    wallets = [wallet('w1', 'Personal')]
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: '12m', share: true }))
    await open()
    expect(nwToggle().getByRole('button', { name: 'My share' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '12 months' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Reports: live updates', () => {
  it('subscribes once per selected wallet (archived wallets are not selected) and unsubscribes on unmount', async () => {
    await open()
    expect([...live.keys()].sort()).toEqual(['w1', 'w2'])
    expect(vi.mocked(subscribeWalletChanges)).toHaveBeenCalledTimes(2)
    cleanup()
    expect(live.size).toBe(0)
    expect(unsubscribed.sort()).toEqual(['w1', 'w2'])
  })
  it('changing the selection ends the subscription of an unselected wallet and adds a newly selected one', async () => {
    await open()
    await userEvent.click(screen.getByLabelText('Family'))
    await waitFor(() => expect([...live.keys()]).toEqual(['w1']))
    await userEvent.click(screen.getByLabelText(/Old/))
    await waitFor(() => expect([...live.keys()].sort()).toEqual(['w1', 'w3']))
  })
  it('does not subscribe while offline', async () => {
    offline.online = false
    await open()
    expect(live.size).toBe(0)
    expect(vi.mocked(subscribeWalletChanges)).not.toHaveBeenCalled()
  })
  it('a wallet change only shows the banner: nothing reloads and the figures stay; Refresh reloads and keeps period, detail month and toggle', async () => {
    wallets = [wallet('w1', 'Personal')]
    await open()
    await userEvent.click(screen.getByRole('button', { name: '12 months' }))
    await userEvent.click(nwToggle().getByRole('button', { name: 'My share' }))
    const detail = screen.getByLabelText('Detail month') as HTMLSelectElement
    await userEvent.selectOptions(detail, shiftMonth(THIS, -3))
    const before = screen.getByRole('region', { name: 'Net Worth by month-end' }).textContent
    expect(screen.queryByText('New changes from your wallets — Refresh')).toBeNull()
    const loads = load.mock.calls.length

    load.mockImplementation(async () => ({ ...inputs(), transactions: [...inputs().transactions, { id: 't2', type: 'income', amount_minor: 500000, category_id: null, date: `${THIS.slice(0, 7)}-02`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null }] }))
    act(() => live.get('w1')?.())
    expect(screen.getByText('New changes from your wallets — Refresh')).toBeTruthy()
    expect(load.mock.calls.length).toBe(loads) // the event itself reloads nothing
    expect(screen.getByRole('region', { name: 'Net Worth by month-end' }).textContent).toBe(before) // and no figure moved

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(load.mock.calls.length).toBe(loads + 1))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Net Worth by month-end' }).textContent).not.toBe(before))
    expect(screen.queryByText('New changes from your wallets — Refresh')).toBeNull()
    expect(screen.getByRole('button', { name: '12 months' }).getAttribute('aria-pressed')).toBe('true')
    expect(nwToggle().getByRole('button', { name: 'My share' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('Detail month') as HTMLSelectElement).value).toBe(shiftMonth(THIS, -3))
  })
  it('the user\'s own synced changes still reload on their own, without the banner', async () => {
    wallets = [wallet('w1', 'Personal')]
    const { rerender } = render(<ReportsPage userId="me" />)
    await screen.findByRole('heading', { name: 'Net Worth' })
    const loads = load.mock.calls.length
    offline.syncedTick = 1
    rerender(<ReportsPage userId="me" />)
    await waitFor(() => expect(load.mock.calls.length).toBe(loads + 1))
    expect(screen.queryByText('New changes from your wallets — Refresh')).toBeNull()
  })
})

describe('Reports: CSV downloads', () => {
  it('Download CSV saves the report with its file name and a byte-order mark; nothing else is sent', async () => {
    wallets = [wallet('w1', 'Personal')]
    await open()
    await userEvent.click(screen.getByRole('button', { name: /Download CSV: income vs spending/ }))
    const [name, text] = vi.mocked(downloadCsv).mock.calls[0] ?? []
    expect(name).toBe(`moneywhere-income-vs-spending-${shiftMonth(THIS, -5).slice(0, 7)}-to-${THIS.slice(0, 7)}.csv`)
    expect(String(text).startsWith('﻿Month,Income,Spent,Net\r\n')).toBe(true)
    await userEvent.click(nwToggle().getByRole('button', { name: 'My share' }))
    await userEvent.click(screen.getByRole('button', { name: /Download CSV: net worth my share/ }))
    expect(String(vi.mocked(downloadCsv).mock.calls[1]?.[0])).toMatch(/^moneywhere-net-worth-my-share-/)
  })
  it('Download transactions lists the period\'s rows with notes; a wallet saved before notes is named and left out', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    load.mockImplementation(async (id) => (id === 'w2' ? inputs(false) : inputs()))
    await open()
    expect(screen.getByText(/Download transactions leaves out Family/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Download transactions' }))
    const [name, text] = vi.mocked(downloadCsv).mock.calls[0] ?? []
    expect(name).toMatch(/^moneywhere-transactions-\d{4}-\d{2}-to-\d{4}-\d{2}\.csv$/)
    const lines = String(text).slice(1).split('\r\n').filter(Boolean)
    expect(lines[0]).toBe('date,wallet,account,destination_account,type,category,amount,currency,paid_or_received_by,note,status')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toBe(`${THIS.slice(0, 7)}-01,Personal,Cash,,expense,Food,123.45,PHP,You,"lunch, ""big""",synced`)
  })
})

describe('Reports: Whose share', () => {
  const withSplit = (): ReportInputs => {
    const base = inputs()
    return {
      ...base,
      transactions: [...base.transactions, { id: 't2', type: 'income', amount_minor: 20000, category_id: 'pay', date: `${THIS.slice(0, 7)}-01`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: 'rent' }],
      categories: [...base.categories, { id: 'pay', walletId: 'w1', parentId: null, name: 'Rent', kind: 'income' }],
      splits: [
        { id: 't1', type: 'expense', method: 'exact', shares: [{ user_id: 'ben', amount_minor: 10000 }, { user_id: 'cy', amount_minor: 2345 }] },
        { id: 't2', type: 'income', method: 'exact', shares: [{ user_id: 'ben', amount_minor: 15000 }, { user_id: 'cy', amount_minor: 5000 }] },
      ],
    }
  }
  const memberTable = () => screen.getByRole('region', { name: new RegExp('^Spending by member, ') })
  const incomeTable = () => screen.getByRole('region', { name: new RegExp('^Income by member, ') })
  const spendingToggle = () => within(screen.getByRole('group', { name: 'Spending by member view' }))
  const incomeToggle = () => within(screen.getByRole('group', { name: 'Income by member view' }))
  it('switches Spending by member between Who paid and Whose share, follows it in the CSV and remembers it', async () => {
    wallets = [wallet('w1', 'Personal')]
    load.mockImplementation(async () => withSplit())
    await open()
    expect(spendingToggle().getByRole('button', { name: 'Who paid' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(memberTable()).getByText('You')).toBeTruthy()
    await userEvent.click(spendingToggle().getByRole('button', { name: 'Whose share' }))
    expect(spendingToggle().getByRole('button', { name: 'Whose share' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(memberTable()).getByText('Ben')).toBeTruthy()
    expect(within(memberTable()).getByText('Cy')).toBeTruthy()
    expect(within(memberTable()).queryByText('You')).toBeNull()
    expect(JSON.parse(localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}').whoseShare).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: spending by member/ }))
    expect(vi.mocked(downloadCsv).mock.calls.at(-1)?.[0]).toMatch(/spending-by-member-whose-share/)
    await userEvent.click(spendingToggle().getByRole('button', { name: 'Who paid' }))
    expect(within(memberTable()).getByText('You')).toBeTruthy()
  })
  it('Income by member has the same toggle: one setting for both reports, and its CSV follows it', async () => {
    wallets = [wallet('w1', 'Personal')]
    load.mockImplementation(async () => withSplit())
    await open()
    expect(incomeToggle().getByRole('button', { name: 'Who received' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(incomeTable()).getByText('You')).toBeTruthy()
    await userEvent.click(incomeToggle().getByRole('button', { name: 'Whose share' }))
    expect(incomeToggle().getByRole('button', { name: 'Whose share' }).getAttribute('aria-pressed')).toBe('true')
    expect(spendingToggle().getByRole('button', { name: 'Whose share' }).getAttribute('aria-pressed')).toBe('true') // shared
    expect(within(incomeTable()).getByText('Ben')).toBeTruthy()
    expect(within(incomeTable()).getByText('Cy')).toBeTruthy()
    expect(within(incomeTable()).queryByText('You')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: income by member/ }))
    expect(vi.mocked(downloadCsv).mock.calls.at(-1)?.[0]).toMatch(/income-by-member-whose-share/)
    await userEvent.click(spendingToggle().getByRole('button', { name: 'Who paid' })) // changing either changes both
    expect(incomeToggle().getByRole('button', { name: 'Who received' }).getAttribute('aria-pressed')).toBe('true')
  })
  it('a wallet saved without splits is named and left out of Whose share only', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    load.mockImplementation(async (id) => (id === 'w2' ? { ...inputs(), splits: undefined } : withSplit()))
    await open()
    expect(screen.queryByText(/Whose share leaves out/)).toBeNull()
    await userEvent.click(spendingToggle().getByRole('button', { name: 'Whose share' }))
    expect(screen.getByText(/Whose share leaves out Family/)).toBeTruthy()
  })
  it('the remembered toggle is restored, and a stored view without it reads Who paid', async () => {
    wallets = [wallet('w1', 'Personal')]
    load.mockImplementation(async () => withSplit())
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: '6m', share: false, whoseShare: true }))
    await open()
    expect(spendingToggle().getByRole('button', { name: 'Whose share' }).getAttribute('aria-pressed')).toBe('true')
    expect(incomeToggle().getByRole('button', { name: 'Whose share' }).getAttribute('aria-pressed')).toBe('true')
    cleanup()
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: '6m', share: false }))
    await open()
    expect(spendingToggle().getByRole('button', { name: 'Who paid' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('Reports: My share in the other reports and split balances', () => {
  const day = `${THIS.slice(0, 7)}-01`
  // me owes: a 120.00 expense that ben paid with my share 40.00, and a 200.00 income I received split 100.00 / 100.00 with ben
  const mineData = (): ReportInputs => {
    const base = inputs()
    return {
      ...base,
      transactions: [
        { id: 't1', type: 'expense', amount_minor: 12000, category_id: 'food', date: day, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'ben', note: null },
        { id: 't2', type: 'income', amount_minor: 20000, category_id: 'pay', date: day, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null },
        { id: 't3', type: 'expense', amount_minor: 6000, category_id: 'food', date: `${shiftMonth(THIS, -12).slice(0, 7)}-05`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null }, // a year earlier, unsplit
      ],
      categories: [...base.categories, { id: 'pay', walletId: 'w1', parentId: null, name: 'Rent', kind: 'income' }],
      splits: [
        { id: 't1', type: 'expense', method: 'exact', shares: [{ user_id: 'me', amount_minor: 4000 }, { user_id: 'ben', amount_minor: 8000 }] },
        { id: 't2', type: 'income', method: 'exact', shares: [{ user_id: 'me', amount_minor: 10000 }, { user_id: 'ben', amount_minor: 10000 }] },
      ],
      settlements: [],
    }
  }
  const groups = ['Income vs spending view', 'Spending by category view', 'Income by category view', 'Net Worth view']
  const region = (name: RegExp) => within(screen.getByRole('region', { name }))
  const pressed = (group: string, label: string) => toggleOf(group)().getByRole('button', { name: label }).getAttribute('aria-pressed')
  beforeEach(() => {
    wallets = [wallet('w1', 'Personal')]
    load.mockImplementation(async () => mineData())
  })

  it('one Whole wallets / My share toggle drives all four reports and is remembered', async () => {
    await open()
    for (const g of groups) expect(pressed(g, 'Whole wallets'), g).toBe('true')
    await userEvent.click(toggleOf('Spending by category view')().getByRole('button', { name: 'My share' }))
    for (const g of groups) expect(pressed(g, 'My share'), g).toBe('true')
    expect(JSON.parse(localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}').share).toBe(true)
    await userEvent.click(toggleOf('Net Worth view')().getByRole('button', { name: 'Whole wallets' }))
    for (const g of groups) expect(pressed(g, 'Whole wallets'), g).toBe('true')
    cleanup()
    localStorage.setItem('moneywhere.reportPeriod:me', JSON.stringify({ period: '6m', share: true }))
    await open()
    for (const g of groups) expect(pressed(g, 'My share'), g).toBe('true')
  })
  it('the labels and figures switch to My income, My spending and Net, and the category lists to the user\'s shares', async () => {
    await open()
    const table = () => region(/^Income vs spending by month$/)
    expect(table().getByRole('columnheader', { name: 'Spent' })).toBeTruthy()
    expect(table().getAllByText('₱120.00').length).toBeGreaterThan(0)
    expect(region(/^Spending by category, /).getAllByText('₱120.00').length).toBeGreaterThan(0)
    await userEvent.click(toggleOf('Income vs spending view')().getByRole('button', { name: 'My share' }))
    for (const h of ['My income', 'My spending', 'Net']) expect(table().getByRole('columnheader', { name: h })).toBeTruthy()
    expect(table().queryByRole('columnheader', { name: 'Spent' })).toBeNull()
    const last = within(table().getAllByRole('row').at(-1)!)
    expect(last.getByText('₱100.00')).toBeTruthy() // My income
    expect(last.getByText('₱40.00')).toBeTruthy() // My spending
    expect(last.getByText('₱60.00')).toBeTruthy() // Net
    expect(region(/^Spending by category, /).getAllByText('₱40.00').length).toBeGreaterThan(0)
    expect(region(/^Spending by category, /).queryByText('₱120.00')).toBeNull()
    expect(region(/^Income by category, /).getAllByText('₱100.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Settlements are not included/).length).toBeGreaterThan(0)
    expect(region(/ compared with /).getByText('My income')).toBeTruthy()
    expect(region(/ compared with /).getAllByText('₱60.00').length).toBeGreaterThan(0) // last year: the unsplit 60.00 I paid
    expect(region(/ compared with /).getByText('My spending')).toBeTruthy()
  })
  it('My share of Net Worth shows the Split balance column and the note', async () => {
    await open()
    expect(screen.queryByText(/adds what you are owed/)).toBeNull()
    await userEvent.click(toggleOf('Net Worth view')().getByRole('button', { name: 'My share' }))
    const list = region(/^My share by wallet/)
    expect(list.getByRole('columnheader', { name: 'Split balance' })).toBeTruthy()
    expect(list.getAllByText(/140.00/).length).toBeGreaterThan(0) // the user owes 40.00 + 100.00
    expect(screen.getByText('My share of Net Worth adds what you are owed and subtracts what you owe in split wallets.')).toBeTruthy()
  })
  it('a wallet without settlements is named and left out of My share of Net Worth only', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    load.mockImplementation(async (id) => (id === 'w2' ? { ...mineData(), settlements: undefined } : mineData()))
    await open()
    expect(screen.queryByText(/My share of Net Worth leaves out/)).toBeNull() // Whole wallets: nothing is left out
    await userEvent.click(toggleOf('Net Worth view')().getByRole('button', { name: 'My share' }))
    expect(screen.getByText(/My share of Net Worth leaves out Family: its saved data has no split balances/)).toBeTruthy()
    expect(screen.queryByText(/My share in Income vs spending and the category reports leaves out/)).toBeNull()
    expect(within(region(/^My share by wallet/).getByRole('table')).queryByText('Family')).toBeNull()
  })
  it('a wallet without payers or splits is named and left out of My share in the three reports', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Family')]
    load.mockImplementation(async (id) => (id === 'w2' ? { ...mineData(), splits: undefined } : mineData()))
    await open()
    expect(screen.queryByText(/leaves out Family/)).toBeNull()
    await userEvent.click(toggleOf('Income vs spending view')().getByRole('button', { name: 'My share' }))
    expect(screen.getByText(/My share in Income vs spending and the category reports leaves out Family/)).toBeTruthy()
    expect(screen.getByText(/My share of Net Worth leaves out Family/)).toBeTruthy() // no usable splits: no balance either
    const last = within(region(/^Income vs spending by month$/).getAllByRole('row').at(-1)!)
    expect(last.getByText('₱100.00')).toBeTruthy() // only Personal's share
    await userEvent.click(toggleOf('Income vs spending view')().getByRole('button', { name: 'Whole wallets' }))
    expect(screen.queryByText(/leaves out Family/)).toBeNull()
  })
  it('the CSV files of the three reports and of Net Worth follow the toggle', async () => {
    await open()
    await userEvent.click(toggleOf('Income vs spending view')().getByRole('button', { name: 'My share' }))
    const saved = (n: number) => vi.mocked(downloadCsv).mock.calls[n] ?? []
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: income vs spending my share/ }))
    expect(saved(0)[0]).toMatch(/^moneywhere-income-vs-spending-my-share-/)
    expect(String(saved(0)[1]).startsWith('﻿Month,My income,My spending,Net\r\n')).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: spending by category my share/ }))
    expect(saved(1)[0]).toMatch(/^moneywhere-spending-by-category-my-share-/)
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: income by category my share/ }))
    expect(saved(2)[0]).toMatch(/^moneywhere-income-by-category-my-share-/)
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: net worth my share/ }))
    expect(String(saved(3)[1])).toContain('Month end,Total Balance,Net Worth,Split balance')
    await userEvent.click(toggleOf('Net Worth view')().getByRole('button', { name: 'Whole wallets' }))
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: income vs spending$/ }))
    expect(saved(4)[0]).toMatch(/^moneywhere-income-vs-spending-\d{4}/)
  })
})

describe('Reports: My part in Budget performance and the Forecast (spec 13.1 reports 17 and 18)', () => {
  const day = `${THIS.slice(0, 7)}-02`
  const prev = shiftMonth(THIS, -1)
  // ben paid a 120.00 Food expense split 40.00 me / 80.00 ben; Food has a 200.00 budget this month
  const data = (): ReportInputs => ({
    ...inputs(),
    transactions: [
      { id: 't1', type: 'expense', amount_minor: 12000, category_id: 'food', date: day, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'ben', note: null },
      { id: 't2', type: 'income', amount_minor: 30000, category_id: null, date: `${prev.slice(0, 7)}-03`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null },
      { id: 't3', type: 'expense', amount_minor: 9000, category_id: 'food', date: `${prev.slice(0, 7)}-04`, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null },
    ],
    budgets: [{ id: 'b1', walletId: 'w1', categoryId: 'food', month: THIS, amountMinor: 20000, rollover: false }],
    splits: [{ id: 't1', type: 'expense', method: 'exact', shares: [{ user_id: 'me', amount_minor: 4000 }, { user_id: 'ben', amount_minor: 8000 }] }],
  })
  const region = (name: RegExp) => within(screen.getByRole('region', { name }))
  beforeEach(() => {
    wallets = [wallet('w1', 'Personal')]
    load.mockImplementation(async () => data())
  })

  it('Budget performance carries the one toggle; My share adds a My part column and line, the whole figures stay', async () => {
    await open()
    const table = () => region(/^Budget performance by month$/)
    expect(table().queryByRole('columnheader', { name: 'My part' })).toBeNull()
    await userEvent.click(toggleOf('Budget performance view')().getByRole('button', { name: 'My share' }))
    expect(toggleOf('Net Worth view')().getByRole('button', { name: 'My share' }).getAttribute('aria-pressed')).toBe('true') // one setting
    expect(table().getByRole('columnheader', { name: 'My part' })).toBeTruthy()
    const last = within(table().getAllByRole('row').at(-1)!)
    expect(last.getByText('₱200.00')).toBeTruthy() // Budgeted (whole)
    expect(last.getByText('₱120.00')).toBeTruthy() // Budgeted spent (whole)
    expect(last.getByText('₱40.00')).toBeTruthy() // My part
    expect(last.getByText('₱80.00')).toBeTruthy() // Remaining (whole)
    expect(screen.getByText(/^My part/, { selector: '.bp-remaining' }).textContent).toBe('My part ₱40.00')
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: budget performance my share/ }))
    expect(String(vi.mocked(downloadCsv).mock.calls[0]?.[1])).toContain('Month,Budgeted,Budgeted spent,My part,Remaining,Exceeded')
  })
  it('a wallet without splits shows My part as a dash and is named', async () => {
    load.mockImplementation(async () => ({ ...data(), splits: undefined }))
    await open()
    await userEvent.click(toggleOf('Budget performance view')().getByRole('button', { name: 'My share' }))
    expect(screen.getByText(/^My part/, { selector: '.bp-remaining' }).textContent).toBe('My part —')
    expect(screen.getByText(/My part leaves out Personal/)).toBeTruthy()
  })
  it('the Forecast shows this month and the next two from last month\'s history, and its CSV', async () => {
    await open()
    const table = region(/^Forecast by month$/)
    const rows = table.getAllByRole('row')
    expect(rows).toHaveLength(1 + 3)
    expect(within(rows[1]!).getByText('₱300.00')).toBeTruthy() // expected income: the one full month
    expect(within(rows[1]!).getByText('₱120.00')).toBeTruthy() // expected spending: this month's So far (120.00) + Still expected (nothing: the usual 90.00 is already exceeded)
    const soFar = region(/ so far and still expected$/)
    expect(within(soFar.getByRole('row', { name: /Spending/ })).getAllByText('₱120.00')).toHaveLength(2) // so far, and Expected = So far + Still expected
    expect(within(soFar.getByRole('row', { name: /Spending/ })).getByText('₱0.00')).toBeTruthy() // never below zero
    expect(screen.getByText(/come from their schedules/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /^Download CSV: forecast$/ }))
    expect(vi.mocked(downloadCsv).mock.calls[0]?.[0]).toBe(`moneywhere-forecast-${THIS.slice(0, 7)}-to-${shiftMonth(THIS, 2).slice(0, 7)}.csv`)
  })
  describe('with schedules', () => {
    const day = (m: string, d: number) => `${m.slice(0, 7)}-${String(d).padStart(2, '0')}`
    // links on every row = a snapshot that can tell scheduled transactions apart
    const linked = (): ReportInputs => ({ ...data(), transactions: data().transactions.map((t) => ({ ...t, recurring_rule_id: null, interest_for_transaction_id: null })) })
    const rule = (id: string, o: Record<string, unknown>) => ({ id, wallet_id: 'w1', type: 'expense', amount_minor: 5000, account_id: 'cash', destination_account_id: null, category_id: 'food', paid_by_user_id: null, note: null, frequency: 'monthly', interval_count: 1, start_date: day(prev, 10), end_date: null, paused_at: null, created_by: 'me', income_plan_id: null, ...o })
    const snapshot = (rules: unknown[]) => ({ rules, skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] })
    const plan = { id: 'pl1', wallet_id: 'w1', name: 'Pay', created_by: 'me', created_at: '', lines: [{ dest_kind: 'category', category_id: 'food', fund_id: null, other_label: null, pct_bp: 5000, fixed_minor: null }] }
    beforeEach(() => {
      load.mockImplementation(async () => linked())
      recurringLoad.mockImplementation(async () => snapshot([rule('r1', {}), rule('r2', { type: 'income', amount_minor: 20000, category_id: null, income_plan_id: 'pl1' })]))
      plansLoad.mockImplementation(async () => ({ plans: [plan], allocations: [] }))
    })

    it('shows the Scheduled table, adds the scheduled items to the forecast and keeps the CSV equal to the tables', async () => {
      await open()
      const scheduled = await screen.findByRole('region', { name: 'Scheduled by month' })
      const rows = within(scheduled).getAllByRole('row')
      expect(rows).toHaveLength(1 + 3)
      expect(within(rows[1]!).getByText('₱200.00')).toBeTruthy() // recurring income
      expect(within(rows[1]!).getByText('₱50.00')).toBeTruthy() // recurring spending
      expect(within(rows[1]!).getAllByText('₱0.00')).toHaveLength(2) // no loan interest, no payments
      expect(screen.getByText("Installment and loan payments are transfers: they don't change Net Worth. Loan interest counts as spending.")).toBeTruthy()
      const f = region(/^Forecast by month$/).getAllByRole('row')
      // next month: usual spending 90.00 (the history) + 50.00 scheduled; usual income 300.00 + 200.00 scheduled
      expect(within(f[2]!).getByText('₱500.00')).toBeTruthy()
      expect(within(f[2]!).getByText('₱140.00')).toBeTruthy()
      expect(screen.queryByText(/uses history only/)).toBeNull()
      await userEvent.click(screen.getByRole('button', { name: /^Download CSV: forecast$/ }))
      const text = String(vi.mocked(downloadCsv).mock.calls[0]?.[1])
      expect(text).toContain('Month,Expected income,Expected spending,Expected net,Projected Net Worth,Recurring income,Recurring spending,Loan interest,Installment and loan payments')
      expect(text).toContain(',200.00,50.00,0.00,0.00')
    })
    it('lists the planned destinations of scheduled income with Not planned last', async () => {
      await open()
      const list = (await screen.findByRole('heading', { name: 'Planned from scheduled income' })).nextElementSibling as HTMLElement
      expect(Array.from(list.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Food: ₱300.00', 'Not planned: ₱300.00'])
    })
    it('names a wallet whose income plans could not be loaded under Planned from scheduled income, leaving the figures alone', async () => {
      plansLoad.mockImplementation(async () => { throw new Error('offline') })
      await open()
      expect(await screen.findByText(/Planned from scheduled income leaves out Personal/)).toBeTruthy()
      expect(screen.queryByText('Food: ₱300.00')).toBeNull()
      expect(within(screen.getByRole('region', { name: 'Scheduled by month' }).querySelectorAll('tr')[1] as HTMLElement).getByText('₱200.00')).toBeTruthy()
    })
    it('a wallet whose recurring rules are not saved is forecast from history only and named; no Scheduled table', async () => {
      recurringLoad.mockImplementation(async () => { throw new Error('offline') })
      await open()
      expect(await screen.findByText("The forecast uses history only for Personal: its recurring rules and payment schedules aren't saved on this device yet.")).toBeTruthy()
      expect(screen.queryByRole('region', { name: 'Scheduled by month' })).toBeNull()
    })
    it('rows saved without the schedule links are forecast from history only and named', async () => {
      load.mockImplementation(async () => data())
      await open()
      expect(await screen.findByText(/uses history only for Personal/)).toBeTruthy()
      expect(screen.queryByRole('region', { name: 'Scheduled by month' })).toBeNull()
    })
  })
  it('without a full month of history the Forecast shows its empty state', async () => {
    load.mockImplementation(async () => inputs())
    await open()
    expect(screen.getByText('Not enough history to forecast yet: a forecast needs at least one full month of transactions.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Download CSV: forecast$/ })).toBeNull()
  })
})
