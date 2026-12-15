// Can I afford this? card (spec 13.1 report 20) inside Reports. Made-up names and amounts only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { currentMonth, monthLabel, shiftMonth } from '../budgets/budget'
import type { FundsBaseline } from '../reserved/reserved'
import type { Wallet } from '../wallets/wallet'
import { AMOUNT_INVALID, AMOUNT_ZERO } from './affordability'
import type { ReportInputs } from './report'
import { ReportsPage, type AffordTarget } from './ReportsPage'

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
let recurringData: Record<string, unknown> = { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }
vi.mock('../recurring/recurringData', () => ({ loadRecurringData: async () => ({ data: recurringData, stale: false }) }))
vi.mock('../incomePlans/incomePlansData', () => ({ loadIncomePlans: async () => ({ data: { plans: [], allocations: [] }, stale: false }) }))
vi.mock('../reserved/reservedData', () => ({ loadFundsBaseline: async () => ({ data: { funds: [], entries: [], linked: [], skips: [] } as unknown as FundsBaseline, stale: false }) }))

const THIS = currentMonth(new Date())
const PREV = shiftMonth(THIS, -1)
const NEXT = shiftMonth(THIS, 1)
const at = (m: string, d: number) => `${m.slice(0, 7)}-${String(d).padStart(2, '0')}`
const tx = (id: string, type: 'income' | 'expense', amount_minor: number, date: string) => ({ id, type, amount_minor, category_id: type === 'expense' ? 'food' : null, date, account_id: 'cash', destination_account_id: null, paid_by_user_id: 'me', note: null, recurring_rule_id: null, interest_for_transaction_id: null })
// Cash 1,090.01 today (opening 1,000.01 + income 300.00 - 120.00 - 90.00). Usual: income 300.00 and spending 90.00 a month, 120.00 already spent this month.
// Free money: this month 1,390.01 (300.00 still expected, nothing more to spend), then +210.00 a month. One month of spending = 90.00.
const inputs = (opening = 100001): ReportInputs => ({
  transactions: [tx('t1', 'expense', 12000, at(THIS, 2)), tx('t2', 'income', 30000, at(PREV, 3)), tx('t3', 'expense', 9000, at(PREV, 4))],
  categories: [{ id: 'food', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' }],
  budgets: [],
  accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: opening }],
  members: [{ userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }],
  splits: [],
  settlements: [],
  confirmed: [],
})

beforeEach(() => {
  localStorage.clear()
  wallets = [wallet('w1', 'Personal')]
  recurringData = { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [], categories: [] }
  load.mockReset()
  load.mockImplementation(async (id) => inputs(id === 'w2' ? 105001 : 100001)) // Trip has 50.00 more
})
afterEach(cleanup)

const open = async (afford?: AffordTarget) => {
  render(<ReportsPage userId="me" afford={afford} />)
  await screen.findByRole('heading', { name: 'Can I afford this?' })
}
const amount = () => screen.getByLabelText(/Amount/) as HTMLInputElement
const answer = () => within(screen.getByRole('status', { name: 'Affordability answer' }))
const type = async (text: string) => {
  await userEvent.clear(amount())
  if (text) await userEvent.type(amount(), text)
}
const stored = (): Record<string, unknown> => {
  const raw = localStorage.getItem('moneywhere.reportPeriod:me') ?? '{}'
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return { period: raw }
  }
}

describe('Can I afford this? card', () => {
  it('sits directly above the Forecast and starts empty, with the buffer on One month of spending', async () => {
    await open()
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings.indexOf('Can I afford this?')).toBe(headings.indexOf('Forecast') - 1)
    expect(amount().value).toBe('')
    expect(within(screen.getByRole('group', { name: 'Safety buffer' })).getByRole('button', { name: 'One month of spending' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(screen.getByLabelText('Check against')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Personal', 'Cash']) // one wallet: no "All selected wallets", but its account is offered
    expect(answer().queryByText('Fits')).toBeNull()
    expect(within(screen.getByLabelText(/When/)).getAllByRole('option')[0]!.textContent).toBe(`This month (${monthLabel(THIS)})`)
  })
  it('answers Fits with the working out, then Tight, then Doesn\'t fit yet with when it would fit and guidance', async () => {
    await open()
    await type('1000')
    expect(answer().getByText('Fits')).toBeTruthy()
    expect(answer().getByText('Fits: about ₱390.01 left after upcoming commitments.')).toBeTruthy()
    const dl = screen.getByLabelText('How this is worked out')
    expect(within(dl).getByText(`Free money by the end of ${monthLabel(THIS)}`)).toBeTruthy()
    expect(within(dl).getByText('₱1,390.01')).toBeTruthy()
    expect(within(dl).getByText('Spendable now')).toBeTruthy()
    expect(within(dl).queryByText('Loan payments')).toBeNull() // lines that never apply are left out
    expect(within(dl).queryByText('Card balances to pay')).toBeNull()
    expect(within(dl).getByText('Left')).toBeTruthy()
    await type('1350')
    expect(answer().getByText('Tight')).toBeTruthy()
    expect(answer().getByText('It fits, but leaves about ₱40.01, less than one month of spending (₱90.00).')).toBeTruthy()
    expect(answer().getByText(`It would fit in ${monthLabel(NEXT)}.`)).toBeTruthy()
    await type('1400')
    expect(answer().getByText("Doesn't fit yet")).toBeTruthy()
    expect(answer().getByText("Doesn't fit yet: about ₱9.99 short.")).toBeTruthy()
    expect(answer().getByText(/Paying by card doesn't change this/)).toBeTruthy()
    expect(screen.getByText('An estimate from your balances and the Forecast below; nothing is recorded.')).toBeTruthy()
  })
  it('an empty, invalid or zero amount shows a field message and no answer', async () => {
    await open()
    await type('1000')
    expect(answer().getByText('Fits')).toBeTruthy()
    await type('abc')
    expect(screen.getByText(AMOUNT_INVALID)).toBeTruthy()
    expect(answer().queryByText('Fits')).toBeNull()
    await type('0')
    expect(screen.getByText(AMOUNT_ZERO)).toBeTruthy()
    expect(answer().queryByText(/left after|short|leaves/)).toBeNull()
    await type('')
    expect(screen.queryByText(AMOUNT_INVALID)).toBeNull()
    expect(screen.queryByText(AMOUNT_ZERO)).toBeNull()
  })
  it('the buffer choice changes the answer and is remembered (and the default is not stored)', async () => {
    await open()
    await type('1350')
    expect(answer().getByText('Tight')).toBeTruthy()
    await userEvent.click(within(screen.getByRole('group', { name: 'Safety buffer' })).getByRole('button', { name: 'None' }))
    expect(answer().getByText('Fits')).toBeTruthy()
    expect(stored().affordBuffer).toBe('none')
    await userEvent.click(within(screen.getByRole('group', { name: 'Safety buffer' })).getByRole('button', { name: 'One month of spending' }))
    expect(answer().getByText('Tight')).toBeTruthy()
    expect(stored().affordBuffer).toBeUndefined()
  })
  it('When moves the purchase to a later month, and later months are listed up to the forecast length', async () => {
    await open()
    expect(within(screen.getByLabelText(/When/)).getAllByRole('option')).toHaveLength(3)
    await type('1500')
    expect(answer().getByText("Doesn't fit yet")).toBeTruthy()
    await userEvent.selectOptions(screen.getByLabelText(/When/), '1')
    expect(answer().getByText('Fits')).toBeTruthy() // free money by next month is 1,600.01
    expect(screen.getByText(`Free money by the end of ${monthLabel(NEXT)}`)).toBeTruthy()
  })
  it('Check against appears with several wallets and checks one wallet or all of them', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    await open()
    const scope = screen.getByLabelText('Check against')
    expect(within(scope).getAllByRole('option').map((o) => o.textContent)).toEqual(['All selected wallets', 'Personal', 'Trip', 'Cash', 'Cash']) // then each wallet's asset accounts, grouped under it
    await type('1400')
    expect(answer().getByText('Fits')).toBeTruthy() // 1,390.01 + 1,440.01 together
    await userEvent.selectOptions(scope, 'w1')
    expect(answer().getByText("Doesn't fit yet: about ₱9.99 short.")).toBeTruthy()
    await userEvent.selectOptions(scope, 'w2')
    expect(answer().getByText('Tight')).toBeTruthy() // 1,440.01 - 1,400.00 leaves 40.01, under its own month of spending (90.00)
    await userEvent.selectOptions(scope, 'all')
    expect(answer().getByText('Fits')).toBeTruthy()
  })
})

describe('Can I afford this? from the Wishlist', () => {
  const target = (o: Partial<AffordTarget> = {}): AffordTarget => ({ source: 'wishlist', amountMinor: 100000, walletId: 'w1', name: 'Laptop', reservedMinor: 0, n: 1, ...o })
  it('starts with the item\'s amount, names it and says reserved money isn\'t counted again', async () => {
    await open(target({ reservedMinor: 30000, amountMinor: 70000 }))
    expect(amount().value).toBe('700.00')
    expect(screen.getByText(/Checking:/).parentElement?.textContent).toBe('Checking: Laptop')
    expect(screen.getByText("₱300.00 already reserved in its fund isn't counted again.")).toBeTruthy()
    expect(answer().getByText('Fits')).toBeTruthy()
    expect(screen.queryByText(/so all the selected wallets are checked/)).toBeNull()
  })
  it('checks the item\'s wallet when it is selected, and all selected wallets with a note otherwise', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    await open(target({ walletId: 'w2', amountMinor: 140000 }))
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('w2')
    cleanup()
    await open(target({ walletId: null, n: 2 }))
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('all')
    expect(screen.getByText('This item is private, so all the selected wallets are checked.')).toBeTruthy()
    cleanup()
    await open(target({ walletId: 'w9', n: 3 }))
    expect(screen.getByText("This item's wallet isn't selected in Reports, so all the selected wallets are checked.")).toBeTruthy()
  })
  it('no reserved note when nothing is reserved', async () => {
    await open(target())
    expect(screen.queryByText(/already reserved/)).toBeNull()
  })
})

describe('Can I afford this? follow-ups', () => {
  const twoMembers = [{ userId: 'me', displayName: 'Me', role: 'owner', joinedAt: '2026-01-01T00:00:00Z' }, { userId: 'you', displayName: 'You', role: 'member', joinedAt: '2026-01-02T00:00:00Z' }]
  const scope = () => screen.getByLabelText('Check against') as HTMLSelectElement
  const dl = () => within(screen.getByLabelText('How this is worked out'))

  it('lists each asset account under its wallet and checks the account\'s own money', async () => {
    await open()
    expect(within(scope()).getByRole('group', { name: 'Personal accounts' }).textContent).toBe('Cash')
    await type('1000')
    expect(answer().getByText('Fits: about ₱390.01 left after upcoming commitments.')).toBeTruthy() // the whole wallet, with its usual income
    await userEvent.selectOptions(scope(), 'account:cash')
    expect(answer().getByText('Fits: about ₱90.01 left after upcoming commitments.')).toBeTruthy() // the balance only: nothing is scheduled to or from it
    expect(dl().getByText('Account balance')).toBeTruthy()
    expect(dl().getByText('Cash')).toBeTruthy()
    expect(dl().queryByText('Spendable now')).toBeNull()
    expect(screen.getByText(/For one account only what is scheduled to or from it counts/)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull()
    await type('1100')
    expect(answer().getByText("Doesn't fit yet: about ₱9.99 short.")).toBeTruthy()
  })
  it('with My share on, an account is checked in full and the card says so', async () => {
    load.mockImplementation(async () => ({ ...inputs(), members: twoMembers }) as ReportInputs)
    await open()
    await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'My share' }))
    await userEvent.selectOptions(scope(), 'account:cash')
    await type('1000')
    expect(screen.getByText("My share doesn't apply to one account: it is checked in full.")).toBeTruthy()
    expect(answer().getByText('Fits: about ₱90.01 left after upcoming commitments.')).toBeTruthy()
  })
  it('My share is the answer over my own forecast: my share of the money, then the split balance', async () => {
    load.mockImplementation(async () => ({ ...inputs(), members: twoMembers }) as ReportInputs)
    await open()
    await type('600')
    expect(answer().getByText('Fits: about ₱790.01 left after upcoming commitments.')).toBeTruthy()
    await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'My share' }))
    // Shared Log, 2 members: Total Balance 1,090.01 / 2 = 545.00 (toward zero), income still expected 300.00 / 2 = 150.00, nothing more to spend this month
    // (usual spending 90.00 / 2 = 45.00 is below the 60.00 of my share already spent), split balance 0: free 695.00, minus 600.00 = 95.00. Buffer = 45.00.
    expect(answer().getByText('Fits: about ₱95.00 left after upcoming commitments.')).toBeTruthy()
    expect(dl().getByText('Split balance')).toBeTruthy()
    expect(dl().getByText(`Your free money by the end of ${monthLabel(THIS)}`)).toBeTruthy()
    expect(dl().queryByText(/Your equal share|whole wallets/)).toBeNull()
    expect(screen.getByText("My share: your share of each wallet's money and of its Forecast, plus what you're owed and minus what you owe in split wallets, as in My share of Net Worth and the Forecast.")).toBeTruthy()
    expect(screen.queryByText(/couldn't be split evenly/)).toBeNull()
  })
  it('My share without a saved member list says so instead of counting the wallet in full', async () => {
    load.mockImplementation(async () => ({ ...inputs(), members: [] }) as ReportInputs)
    await open()
    await userEvent.click(within(screen.getByRole('group', { name: 'Income vs spending view' })).getByRole('button', { name: 'My share' }))
    await type('600')
    expect(screen.getByText("My share can't be worked out: Personal has no member list or split balances saved on this device. Connect to the internet to refresh it, or switch to Whole wallets.")).toBeTruthy()
    expect(answer().queryByText('Fits')).toBeNull()
  })
  it('Cards appears when a card is owed and switches the working out to the minimum payments', async () => {
    load.mockImplementation(async () => ({
      ...inputs(),
      accounts: [{ id: 'cash', name: 'Cash', type: 'cash', openingBalanceMinor: 100001 }, { id: 'card', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0 }],
      transactions: [...inputs().transactions, { ...tx('t4', 'expense', 30000, at(THIS, 2)), account_id: 'card' }],
    }) as ReportInputs)
    await open()
    expect(screen.queryByRole('group', { name: 'Cards' })).not.toBeNull()
    await type('500')
    expect(dl().getByText('Card balances to pay')).toBeTruthy()
    await userEvent.click(within(screen.getByRole('group', { name: 'Cards' })).getByRole('button', { name: 'Minimum payment' }))
    expect(dl().getByText('Card minimum payments')).toBeTruthy()
    expect(dl().queryByText('Card balances to pay')).toBeNull()
    expect(screen.getByText(/Paying only the minimum leaves the rest of the card balance owed/)).toBeTruthy()
    expect(screen.getByText('Counted in full (no minimum payment known): Visa.')).toBeTruthy() // no card data on this device
    await userEvent.click(within(screen.getByRole('group', { name: 'Cards' })).getByRole('button', { name: 'Pay in full' }))
    expect(dl().getByText('Card balances to pay')).toBeTruthy()
  })
  it('no Cards choice when nothing is owed', async () => {
    await open()
    expect(screen.queryByRole('group', { name: 'Cards' })).toBeNull()
  })
})

describe('Can I afford this? from the Dashboard', () => {
  const target = (o: Partial<AffordTarget> = {}): AffordTarget => ({ source: 'dashboard', amountMinor: null, walletId: 'w1', name: null, reservedMinor: 0, n: 1, ...o })
  it('starts with an empty, focused Amount, names nothing and checks the Dashboard wallet', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    await open(target({ walletId: 'w2' }))
    expect(amount().value).toBe('')
    expect(document.activeElement).toBe(amount())
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('w2')
    expect(screen.queryByText(/Checking:/)).toBeNull()
    expect(screen.queryByText(/so all the selected wallets are checked/)).toBeNull()
    expect(answer().queryByText('Fits')).toBeNull()
  })
  it('says why all the selected wallets are checked when the wallet is not selected in Reports', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    await open(target({ walletId: 'w9' }))
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('all')
    expect(screen.getByText("This wallet isn't selected in Reports, so all the selected wallets are checked.")).toBeTruthy()
  })
  it('with no wallet selected in Reports, selects the Dashboard wallet and shows the card with Amount focused', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    localStorage.setItem('moneywhere.reportWallets:me', '[]')
    await open(target({ walletId: 'w2' }))
    expect(screen.queryByText('Choose at least one wallet above to see reports.')).toBeNull()
    expect((screen.getByRole('checkbox', { name: /Trip/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: /Personal/ }) as HTMLInputElement).checked).toBe(false)
    expect(JSON.parse(localStorage.getItem('moneywhere.reportWallets:me') ?? 'null')).toEqual(['w2']) // remembered like a tick
    expect(document.activeElement).toBe(amount())
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('w2')
    expect(screen.queryByText(/so all the selected wallets are checked/)).toBeNull()
  })
  it('never replaces a non-empty selection', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    localStorage.setItem('moneywhere.reportWallets:me', JSON.stringify(['w1']))
    await open(target({ walletId: 'w2' }))
    expect((screen.getByRole('checkbox', { name: /Trip/ }) as HTMLInputElement).checked).toBe(false)
    expect(JSON.parse(localStorage.getItem('moneywhere.reportWallets:me') ?? 'null')).toEqual(['w1'])
    expect(screen.getByText("This wallet isn't selected in Reports, so all the selected wallets are checked.")).toBeTruthy()
  })
  it('a Wishlist request with no wallet selected selects the item wallet and shows the card', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    localStorage.setItem('moneywhere.reportWallets:me', '[]')
    await open(target({ source: 'wishlist', walletId: 'w2', name: 'Bag', amountMinor: 1000 }))
    expect(screen.queryByText('Choose at least one wallet above to see reports.')).toBeNull()
    expect((screen.getByRole('checkbox', { name: /Trip/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: /Personal/ }) as HTMLInputElement).checked).toBe(false)
    expect(JSON.parse(localStorage.getItem('moneywhere.reportWallets:me') ?? 'null')).toEqual(['w2'])
    expect((screen.getByLabelText('Check against') as HTMLSelectElement).value).toBe('w2')
    expect(amount().value).toBe('10.00')
  })
  it('a Wishlist request never replaces a non-empty selection', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    localStorage.setItem('moneywhere.reportWallets:me', JSON.stringify(['w1']))
    await open(target({ source: 'wishlist', walletId: 'w2', name: 'Bag', amountMinor: 1000 }))
    expect((screen.getByRole('checkbox', { name: /Trip/ }) as HTMLInputElement).checked).toBe(false)
    expect(JSON.parse(localStorage.getItem('moneywhere.reportWallets:me') ?? 'null')).toEqual(['w1'])
    expect(screen.getByText("This item's wallet isn't selected in Reports, so all the selected wallets are checked.")).toBeTruthy()
  })
  it('a private Wishlist item with no wallet selected leaves the selection empty', async () => {
    wallets = [wallet('w1', 'Personal'), wallet('w2', 'Trip')]
    localStorage.setItem('moneywhere.reportWallets:me', '[]')
    render(<ReportsPage userId="me" afford={target({ source: 'wishlist', walletId: null, name: 'Bag', amountMinor: 1000 })} />)
    await screen.findByText('Choose at least one wallet above to see reports.')
    expect(JSON.parse(localStorage.getItem('moneywhere.reportWallets:me') ?? 'null')).toEqual([])
  })
})
