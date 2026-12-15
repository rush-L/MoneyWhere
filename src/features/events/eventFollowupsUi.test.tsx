// Event follow-ups UI (spec 12.2): the event form's cover and repeat, Create next, the adjustment actions and the member switch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Category } from '../categories/category'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { AddExpenseDialog } from './AddExpenseDialog'
import { EventExpenses, SYNCING_NOTE } from './EventExpenses'
import { EventFormDialog } from './EventFormDialog'
import { EventPage } from './EventPage'
import { EventsView } from './EventsView'
import { normalizeEventSnapshot, type EventSnapshot } from './eventSnapshot'
import type { EventAdjustment, EventTx, WalletEvent } from './events'
import { MembersPanel } from '../wallets/MembersPanel'

const offline = { items: [] as unknown[], eventChoiceItems: [] as unknown[], online: true, syncedTick: 0, cache: null, discardItem: async () => {} }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../reserved/reservedData', () => ({ useFundsBaseline: () => ({ data: null }) }))
const hook: { data: EventSnapshot | null; stale: boolean } = { data: null, stale: false }
const reload = vi.fn().mockResolvedValue(undefined)
vi.mock('./eventData', async (orig) => ({ ...(await orig<typeof import('./eventData')>()), useEventData: () => ({ data: hook.data, stale: hook.stale, checking: false, error: null, reload }) }))
const svc = {
  create: vi.fn().mockResolvedValue('new'), update: vi.fn().mockResolvedValue(undefined), endNow: vi.fn(), remove: vi.fn(),
  addExpense: vi.fn().mockResolvedValue(undefined), excludeExpense: vi.fn().mockResolvedValue(undefined), removeAdjustment: vi.fn().mockResolvedValue(undefined),
  setAdjuster: vi.fn().mockResolvedValue(undefined), adjusters: vi.fn().mockResolvedValue([]), pickable: vi.fn().mockResolvedValue([]),
}
vi.mock('./eventService', async (orig) => ({ ...(await orig<typeof import('./eventService')>()), createEventService: () => svc }))
const members: Member[] = [
  { userId: 'me', role: 'owner', joinedAt: '2026-01-01', displayName: 'Alice', avatarUrl: null },
  { userId: 'bella', role: 'member', joinedAt: '2026-01-02', displayName: 'Bella', avatarUrl: null },
]
vi.mock('../wallets/membershipService', async (orig) => ({
  ...(await orig<typeof import('../wallets/membershipService')>()),
  createMembershipService: () => ({ listMembers: async () => members, listInvitations: async () => [] }),
}))
vi.mock('../wallets/ArchiveWalletSection', () => ({ ArchiveWalletSection: () => null }))
vi.mock('../wallets/WalletModeSection', () => ({ WalletModeSection: () => null }))
vi.mock('../wallets/DeleteWalletSection', () => ({ DeleteWalletSection: () => null }))
vi.mock('../split/splitService', () => ({ createSplitService: () => ({ baseline: async () => ({}) }) }))

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  offline.items = []
  offline.online = true
  hook.stale = false
  svc.adjusters.mockResolvedValue([])
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 6, 12, 0, 0)) // 6 Dec 2026, device local
})

const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null, ...o })
const cat = (id: string, name: string, archivedAt: string | null = null, parentId: string | null = null): Category => ({ id, walletId: 'w1', parentId, name, kind: 'expense', archivedAt }) as Category
const categories = [cat('food', 'Food'), cat('fun', 'Fun'), cat('old', 'Old hobby', '2026-01-01'), cat('groc', 'Groceries', null, 'food')]
const accounts = [{ id: 'cash', name: 'Cash' }, { id: 'bank', name: 'Bank' }]
const ev = (o: Partial<WalletEvent> = {}): WalletEvent => ({
  id: 'e1', walletId: 'w1', name: 'Trip', startDate: '2026-12-01', endDate: '2026-12-20', limitMinor: 100000, categoryLimits: [],
  coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
const row = (id: string, o: Partial<EventSnapshot['spend'][number]> = {}) => ({ id, type: 'expense' as const, amount_minor: 1000, category_id: 'food', date: '2026-12-02', paid_by_user_id: 'me', account_id: 'cash', ...o })
const snapshot = (o: Partial<EventSnapshot> = {}): EventSnapshot => ({ events: [ev()], categories, accounts, spend: [], labels: [['me', 'You']], adjustments: [], adjusters: [], comparable: true, ...o })

describe('event form: cover and repeat', () => {
  const open = (o: { editing?: WalletEvent | null; save?: (v: never) => Promise<void> } = {}) => {
    const save = o.save ?? vi.fn().mockResolvedValue(undefined)
    render(<EventFormDialog open onClose={vi.fn()} editing={o.editing ?? null} events={[]} categories={categories} accounts={accounts} save={save as never} />)
    return save as ReturnType<typeof vi.fn>
  }
  const fill = async () => {
    await userEvent.type(screen.getByLabelText('Name'), 'Trip')
    await userEvent.type(screen.getByLabelText('Start date'), '2027-01-10')
    await userEvent.type(screen.getByLabelText('End date (included)'), '2027-01-12')
    await userEvent.type(screen.getByLabelText(/^Event budget/), '5000')
  }
  it('offers every account and every non-archived top-level expense category; none ticked means the whole wallet', async () => {
    const save = open()
    const accountsGroup = screen.getByRole('group', { name: 'Accounts' })
    expect(within(accountsGroup).getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([false, false])
    const catGroup = screen.getByRole('group', { name: 'Categories' })
    expect(within(catGroup).getAllByRole('checkbox')).toHaveLength(2) // Food, Fun: not the archived one, not the subcategory
    expect(within(catGroup).queryByText('Old hobby')).toBeNull()
    expect(within(catGroup).queryByText('Groceries')).toBeNull()
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ cover_accounts: [], cover_categories: [], repeat: null }))
  })
  it('saves the chosen accounts, categories and a yearly repeat', async () => {
    const save = open()
    await fill()
    await userEvent.click(within(screen.getByRole('group', { name: 'Accounts' })).getByRole('checkbox', { name: 'Bank' }))
    await userEvent.click(within(screen.getByRole('group', { name: 'Categories' })).getByRole('checkbox', { name: 'Food' }))
    await userEvent.selectOptions(screen.getByLabelText('Repeat'), 'yearly')
    expect(screen.getByText(/Nothing is created automatically/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ cover_accounts: ['bank'], cover_categories: ['food'], repeat: { kind: 'yearly' } }))
  })
  it('every N months asks for N from 1 to 12', async () => {
    const save = open()
    await fill()
    await userEvent.selectOptions(screen.getByLabelText('Repeat'), 'months')
    const n = screen.getByLabelText('Every how many months') as HTMLSelectElement
    expect([...n.options].map((o) => o.value)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)))
    await userEvent.selectOptions(n, '5')
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ repeat: { kind: 'months', months: 5 } }))
  })
  it('with chosen categories a category limit can only be on one of them', async () => {
    open()
    await userEvent.click(within(screen.getByRole('group', { name: 'Categories' })).getByRole('checkbox', { name: 'Food' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add category limit' }))
    const select = screen.getByLabelText('Category') as HTMLSelectElement
    expect([...select.options].map((o) => o.text)).toEqual(['Choose a category', 'Food'])
  })
  it('editing keeps an archived category already in the cover (checked) and shows the saved repeat', async () => {
    const save = open({ editing: ev({ coverCategoryIds: ['old'], repeat: { kind: 'months', months: 3 } }) })
    const catGroup = screen.getByRole('group', { name: 'Categories' })
    expect((within(catGroup).getByRole('checkbox', { name: 'Old hobby' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Repeat') as HTMLSelectElement).value).toBe('months')
    expect((screen.getByLabelText('Every how many months') as HTMLSelectElement).value).toBe('3')
    await userEvent.click(screen.getByRole('button', { name: 'Save event' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ cover_categories: ['old'], repeat: { kind: 'months', months: 3 } }))
  })
})

describe('Create next: the Events view', () => {
  const renderView = (w: Wallet = wallet()) => render(<EventsView wallet={w} userId="me" onOpen={vi.fn()} viewSwitch={null} />)
  const ended = ev({ id: 'a', name: 'Beach', startDate: '2026-10-01', endDate: '2026-10-05', repeat: { kind: 'yearly' }, coverCategoryIds: ['food'] })

  it('is offered to the owner for an Ended event with a repeat and no next event, with the cover and repeat shown', () => {
    hook.data = snapshot({ events: [ended] })
    renderView()
    expect(screen.getByRole('button', { name: 'Create next Beach' })).toBeTruthy()
    expect(screen.getByText('Repeats every year')).toBeTruthy()
    expect(screen.getByText('All accounts · Categories: Food')).toBeTruthy()
  })
  it('opens the form prefilled, with the dates moved a year and the same length', async () => {
    hook.data = snapshot({ events: [ended] })
    renderView()
    vi.useRealTimers() // the dialog opens on real timers
    await userEvent.click(screen.getByRole('button', { name: 'Create next Beach' }))
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Beach')
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2027-10-01')
    expect((screen.getByLabelText('End date (included)') as HTMLInputElement).value).toBe('2027-10-05')
    expect((screen.getByLabelText(/^Event budget/) as HTMLInputElement).value).toBe('1000.00')
    expect((screen.getByLabelText('Repeat') as HTMLSelectElement).value).toBe('yearly')
    expect((within(screen.getByRole('group', { name: 'Categories' })).getByRole('checkbox', { name: 'Food' }) as HTMLInputElement).checked).toBe(true)
  })
  it('saves with the previous event and the device date', async () => {
    hook.data = snapshot({ events: [ended] })
    renderView()
    vi.useRealTimers()
    await userEvent.click(screen.getByRole('button', { name: 'Create next Beach' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create event' }))
    await waitFor(() => expect(svc.create).toHaveBeenCalled())
    expect(svc.create).toHaveBeenCalledWith('w1', expect.objectContaining({ name: 'Beach', start_date: '2027-10-01' }), { eventId: 'a', today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
  })
  it('is not offered once a next event exists, without a repeat, while Active, to a member, offline, or from a stale snapshot', () => {
    const next = ev({ id: 'b', name: 'Beach 2027', previousEventId: 'a', startDate: '2027-10-01', endDate: '2027-10-05' })
    const cases: [string, EventSnapshot, Wallet, boolean, boolean][] = [
      ['next exists', snapshot({ events: [ended, next] }), wallet(), true, false],
      ['no repeat', snapshot({ events: [{ ...ended, repeat: null }] }), wallet(), true, false],
      ['active', snapshot({ events: [{ ...ended, startDate: '2026-12-01', endDate: '2026-12-20' }] }), wallet(), true, false],
      ['member', snapshot({ events: [ended] }), wallet({ role: 'member' }), true, false],
      ['offline', snapshot({ events: [ended] }), wallet(), false, false],
      ['stale', snapshot({ events: [ended] }), wallet(), true, true],
    ]
    for (const [, data, w, online, stale] of cases) {
      cleanup()
      hook.data = data
      hook.stale = stale
      offline.online = online
      renderView(w)
      expect(screen.queryByRole('button', { name: /Create next/ })).toBeNull()
    }
  })
  it('a legacy snapshot reads as all accounts and categories, no repeat, no Create next', () => {
    hook.data = normalizeEventSnapshot({ events: [{ id: 'a', walletId: 'w1', name: 'Beach', startDate: '2026-10-01', endDate: '2026-10-05', limitMinor: 1, categoryLimits: [] }], categories, spend: [] } as never)
    renderView()
    expect(screen.getByText('All accounts and categories')).toBeTruthy()
    expect(screen.queryByText(/Repeats every/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Create next/ })).toBeNull()
  })
})

describe('adjustment actions on the event page', () => {
  const inside = row('t1', { date: '2026-12-02', amount_minor: 1500 })
  const flight = row('t2', { date: '2026-10-01', amount_minor: 90000, category_id: 'fun' })
  const skipped = row('t3', { date: '2026-12-03', amount_minor: 700 })
  const data = (o: Partial<EventSnapshot> = {}) => snapshot({
    spend: [inside, flight, skipped], adjustments: [{ eventId: 'e1', transactionId: 't2', kind: 'added' }, { eventId: 'e1', transactionId: 't3', kind: 'excluded' }], ...o,
  })
  const page = (w: Wallet = wallet(), userId = 'me') => render(<EventPage wallet={w} userId={userId} eventId="e1" onBack={vi.fn()} />)

  it('the owner sees Exclude on a counted expense, Remove on an added one, Include again on an excluded one, and Add expense', () => {
    hook.data = data()
    page()
    const lists = screen.getAllByRole('list').filter((l) => l.className === 'ev-exp-list')
    expect(lists).toHaveLength(2)
    expect(within(lists[0]!).getByText('Added')).toBeTruthy()
    expect(within(lists[0]!).getAllByRole('button').map((b) => b.textContent).sort()).toEqual(['Exclude', 'Remove'])
    expect(within(lists[1]!).getAllByRole('button').map((b) => b.textContent)).toEqual(['Include again'])
    expect(screen.getByRole('button', { name: 'Add expense' })).toBeTruthy()
  })
  it('Exclude, Remove and Include again call the adjustment functions and reload', async () => {
    hook.data = data()
    page()
    vi.useRealTimers()
    await userEvent.click(screen.getByRole('button', { name: /^Exclude/ }))
    await waitFor(() => expect(svc.excludeExpense).toHaveBeenCalledWith('e1', 't1'))
    await userEvent.click(screen.getByRole('button', { name: /^Remove/ }))
    await waitFor(() => expect(svc.removeAdjustment).toHaveBeenCalledWith('e1', 't2'))
    await userEvent.click(screen.getByRole('button', { name: /^Include again/ }))
    await waitFor(() => expect(svc.removeAdjustment).toHaveBeenCalledWith('e1', 't3'))
    expect(reload).toHaveBeenCalledTimes(3)
  })
  it('a member the owner allowed sees them too; one not allowed sees the lists and no action', () => {
    hook.data = data({ adjusters: ['bella'] })
    page(wallet({ role: 'member' }), 'bella')
    expect(screen.getByRole('button', { name: 'Add expense' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^(Exclude|Remove|Include again)/ })).toHaveLength(3)
    cleanup()
    hook.data = data({ adjusters: ['bella'] })
    page(wallet({ role: 'member' }), 'charlie')
    expect(screen.queryByRole('button', { name: 'Add expense' })).toBeNull()
    expect(screen.queryAllByRole('button', { name: /^(Exclude|Remove|Include again)/ })).toHaveLength(0)
    expect(screen.getByText('Added')).toBeTruthy() // still readable
    expect(screen.getByText(/Only the wallet owner, or a member the owner allowed, can add or exclude/)).toBeTruthy()
  })
  it('a member allowed to adjust still cannot edit, end or delete the event', () => {
    hook.data = data({ adjusters: ['bella'] })
    page(wallet({ role: 'member' }), 'bella')
    for (const name of ['Edit', 'End now', 'Delete', 'Create next']) expect(screen.queryByRole('button', { name })).toBeNull()
  })
  it('an expense with a pending outbox item says Syncing and offers no action', () => {
    hook.data = data()
    offline.items = [{ seq: 1, id: 't1', user_id: 'me', wallet_id: 'w1', created_at: '', status: 'PENDING', attempt_count: 0, last_error: null, payload: null, op: 'UPDATE', expected_version: 1, mutation_id: null, base: null }]
    page()
    expect(screen.getByText(SYNCING_NOTE)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^(Exclude|Remove|Include again)/ })).toHaveLength(2) // the other two keep theirs
  })
  it('offline or showing a saved snapshot: no adjustment action, the lists are still readable', () => {
    for (const [online, stale] of [[false, false], [true, true]] as const) {
      cleanup()
      hook.data = data()
      hook.stale = stale
      offline.online = online
      page()
      expect(screen.queryAllByRole('button', { name: /^(Exclude|Remove|Include again|Add expense)/ })).toHaveLength(0)
      expect(screen.getByText('Added')).toBeTruthy()
    }
  })
  it('Create next sits on the page of an Ended repeating event, for the owner only', () => {
    const ended = ev({ startDate: '2026-10-01', endDate: '2026-10-05', repeat: { kind: 'yearly' } })
    hook.data = snapshot({ events: [ended] })
    page()
    expect(screen.getByRole('button', { name: 'Create next' })).toBeTruthy()
    cleanup()
    hook.data = snapshot({ events: [ended] })
    page(wallet({ role: 'member' }), 'bella')
    expect(screen.queryByRole('button', { name: 'Create next' })).toBeNull()
  })
  it('an old snapshot shows Comparison needs a connection; a new one with no history says not enough history', () => {
    hook.data = data({ comparable: false })
    page()
    expect(screen.getByText('Comparison needs a connection')).toBeTruthy()
    cleanup()
    hook.data = data()
    page(wallet({ createdAt: '2026-12-04T00:00:00Z' }))
    expect(screen.getByText('Not enough history to compare')).toBeTruthy()
  })
  it('shows the usual spending and the difference when there is history', () => {
    hook.data = data({ spend: [inside, flight, skipped, row('old1', { date: '2026-11-10', amount_minor: 9000 })] })
    page(wallet({ createdAt: '2026-01-01T00:00:00Z' }))
    expect(screen.getByText(/Usual for 6 days/)).toBeTruthy() // 1..6 Dec shown (6 Dec is today)
    expect(screen.getAllByText(/more than usual/).length).toBeGreaterThan(0)
  })
})

describe('EventExpenses on its own', () => {
  const t = (id: string, date: string): EventTx => ({ id, type: 'expense', amount_minor: 500, category_id: 'food', date, account_id: 'cash' })
  const base = { event: { id: 'e1' }, excluded: [] as EventTx[], adjustments: [] as EventAdjustment[], categories, pending: new Set<string>(), busy: false, onExclude: vi.fn(), onRemove: vi.fn(), onInclude: vi.fn(), onAdd: vi.fn() }
  it('lists the newest first', () => {
    render(<EventExpenses {...base} counted={[t('a', '2026-12-01'), t('b', '2026-12-09'), t('c', '2026-12-05')]} canAdjust />)
    const dates = within(screen.getAllByRole('list')[0]!).getAllByText(/^\d+ Dec 2026$/).map((x) => x.textContent)
    expect(dates).toEqual(['9 Dec 2026', '5 Dec 2026', '1 Dec 2026'])
  })
  it('says so when nothing counts yet, and hides Excluded when empty', () => {
    render(<EventExpenses {...base} counted={[]} canAdjust={false} />)
    expect(screen.getByText('No expenses count toward this event yet.')).toBeTruthy()
    expect(screen.queryByText('Excluded')).toBeNull()
  })
})

describe('the member switch: Can adjust event expenses', () => {
  const panel = (w: Wallet = wallet(), userId = 'me') => render(<MembersPanel wallet={w} userId={userId} onLeft={vi.fn()} onTransferred={vi.fn()} onDeleted={vi.fn()} onArchiveChanged={vi.fn()} />)
  beforeEach(() => vi.useRealTimers())

  it('the owner sees a switch for each member (off by default), not for themselves', async () => {
    panel()
    const sw = await screen.findByRole('switch', { name: /Bella/ })
    expect((sw as HTMLInputElement).checked).toBe(false)
    expect(screen.getAllByRole('switch')).toHaveLength(1)
  })
  it('switching it on calls the owner RPC and shows the saved state', async () => {
    panel()
    const sw = await screen.findByRole('switch', { name: /Bella/ })
    svc.adjusters.mockResolvedValue(['bella'])
    await userEvent.click(sw)
    await waitFor(() => expect(svc.setAdjuster).toHaveBeenCalledWith('w1', 'bella', true))
    await waitFor(() => expect((screen.getByRole('switch', { name: /Bella/ }) as HTMLInputElement).checked).toBe(true))
    svc.adjusters.mockResolvedValue([])
    await userEvent.click(screen.getByRole('switch', { name: /Bella/ }))
    await waitFor(() => expect(svc.setAdjuster).toHaveBeenLastCalledWith('w1', 'bella', false))
  })
  it('a member sees who is allowed but gets no switch', async () => {
    svc.adjusters.mockResolvedValue(['bella'])
    panel(wallet({ role: 'member' }), 'bella')
    expect(await screen.findByText('Can adjust event expenses')).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })
  it('the switch is disabled while offline', async () => {
    offline.online = false
    panel()
    // the panel itself says members are not available offline; no switch is offered at all
    expect(await screen.findByText(/aren't available offline/)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
  })
})

describe('Add expense picker', () => {
  const trip = ev({ id: 'trip', name: 'Trip', startDate: '2026-12-10', endDate: '2026-12-14' })
  const xmas = ev({ id: 'xmas', name: 'Christmas', startDate: '2026-11-20', endDate: '2026-11-30' })
  const pick = (id: string, date: string, o: Partial<{ note: string | null; category_id: string | null; amount_minor: number }> = {}) => ({ id, amount_minor: 2500, category_id: 'food', date, note: null, account_id: 'cash', ...o })
  const open = (pending = new Set<string>()) => {
    const onClose = vi.fn()
    const onAdded = vi.fn().mockResolvedValue(undefined)
    render(<AddExpenseDialog open onClose={onClose} event={trip} events={[trip, xmas]} adjustments={[]} categories={categories} service={svc as never} walletId="w1" pending={pending} onAdded={onAdded} />)
    return { onClose, onAdded }
  }
  beforeEach(() => vi.useRealTimers())

  it('opens on the month before the start, with month buttons', async () => {
    svc.pickable.mockResolvedValue([])
    open()
    expect(screen.getByText('November 2026')).toBeTruthy()
    await waitFor(() => expect(svc.pickable).toHaveBeenCalledWith('w1', '2026-11-01', '2026-11-30'))
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }))
    await waitFor(() => expect(svc.pickable).toHaveBeenLastCalledWith('w1', '2026-12-01', '2026-12-31'))
    expect(screen.getByText('December 2026')).toBeTruthy()
  })
  it('searches the note and the category', async () => {
    svc.pickable.mockResolvedValue([pick('a', '2026-11-03', { note: 'Plane ticket', category_id: 'fun' }), pick('b', '2026-11-04', { note: 'Rice' })])
    open()
    await screen.findByText(/Plane ticket/)
    await userEvent.type(screen.getByLabelText('Search note or category'), 'plane')
    expect(screen.queryByText(/Rice/)).toBeNull()
    await userEvent.clear(screen.getByLabelText('Search note or category'))
    await userEvent.type(screen.getByLabelText('Search note or category'), 'food')
    expect(screen.queryByText(/Plane ticket/)).toBeNull()
    expect(screen.getByText(/Rice/)).toBeTruthy()
  })
  it('an expense that counts toward nothing is added at once', async () => {
    svc.pickable.mockResolvedValue([pick('a', '2026-11-03')])
    const { onClose, onAdded } = open()
    await userEvent.click(await screen.findByRole('button', { name: /Food/ }))
    await waitFor(() => expect(svc.addExpense).toHaveBeenCalledWith('trip', 'a'))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalled()
  })
  it('one that counts toward another event names it and asks first; Cancel changes nothing', async () => {
    svc.pickable.mockResolvedValue([pick('b', '2026-11-25')]) // inside Christmas
    open()
    expect(await screen.findByText('Counts toward Christmas')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: /Food/ }))
    expect(screen.getByText('This expense counts toward Christmas. Count it toward Trip instead?')).toBeTruthy()
    expect(svc.addExpense).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(svc.addExpense).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: /Food/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Count it toward Trip' }))
    await waitFor(() => expect(svc.addExpense).toHaveBeenCalledWith('trip', 'b'))
  })
  it('an expense with a pending item is not selectable', async () => {
    svc.pickable.mockResolvedValue([pick('c', '2026-11-03')])
    open(new Set(['c']))
    const b = await screen.findByRole('button', { name: /Food/ })
    expect((b as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Syncing… adjust it once it is saved')).toBeTruthy()
  })
  it('a refusal from the server is shown, nothing closes', async () => {
    svc.pickable.mockResolvedValue([pick('a', '2026-11-03')])
    svc.addExpense.mockRejectedValueOnce(new Error('This expense is already added to this event.'))
    const { onClose } = open()
    await userEvent.click(await screen.findByRole('button', { name: /Food/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/already added/)
    expect(onClose).not.toHaveBeenCalled()
  })
})
