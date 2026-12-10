// Compare events and the form's Event choice, rendered (spec 12.2).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { Category } from '../categories/category'
import type { Wallet } from '../wallets/wallet'
import { CompareEventsPage, type CompareStart } from './CompareEventsPage'
import { EventChoiceField } from './EventChoiceField'
import type { EventChoice } from './eventChoice'
import { EventPage } from './EventPage'
import { EventsView } from './EventsView'
import type { EventSnapshot } from './eventSnapshot'
import type { WalletEvent } from './events'

const offline = { items: [] as unknown[], eventChoiceItems: [] as unknown[], online: true, syncedTick: 0, cache: null, discardItem: async () => {} }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../reserved/reservedData', () => ({ useFundsBaseline: () => ({ data: null }) }))
const hook: { data: EventSnapshot | null; stale: boolean; error: string | null } = { data: null, stale: false, error: null }
const reload = vi.fn().mockResolvedValue(undefined)
vi.mock('./eventData', async (orig) => ({ ...(await orig<typeof import('./eventData')>()), useEventData: () => ({ data: hook.data, stale: hook.stale, checking: false, error: hook.error, reload }) }))
vi.mock('./eventService', async (orig) => ({ ...(await orig<typeof import('./eventService')>()), createEventService: () => ({}) }))

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  offline.items = []
  offline.online = true
  hook.stale = false
  hook.error = null
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0))
})

const wallet: Wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null }
const cat = (id: string, name: string): Category => ({ id, walletId: 'w1', parentId: null, name, kind: 'expense', archivedAt: null }) as Category
const ev = (id: string, name: string, startDate: string, endDate: string, o: Partial<WalletEvent> = {}): WalletEvent => ({
  id, walletId: 'w1', name, startDate, endDate, limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null, ...o,
})
const row = (id: string, o: Partial<EventSnapshot['spend'][number]> = {}) => ({ id, type: 'expense' as const, amount_minor: 1000, category_id: 'food', date: '2026-12-02', paid_by_user_id: 'me', account_id: 'cash', ...o })
const snapshot = (o: Partial<EventSnapshot> = {}): EventSnapshot => ({
  events: [ev('a', 'Beach', '2025-12-01', '2025-12-05'), ev('b', 'Trip', '2026-12-01', '2026-12-10', { previousEventId: 'a', categoryLimits: [{ categoryId: 'food', limitMinor: 30000 }] }), ev('c', 'Solo', '2026-06-01', '2026-06-02')],
  categories: [cat('food', 'Food'), cat('fun', 'Fun')], accounts: [{ id: 'cash', name: 'Cash' }],
  spend: [row('t1', { amount_minor: 12345 }), row('t2', { category_id: 'fun', amount_minor: 500 }), row('t3', { category_id: null, amount_minor: 70, date: '2026-12-03' })],
  labels: null, adjustments: [], adjusters: [], comparable: true, ...o,
})

describe('CompareEventsPage', () => {
  const page = (start: CompareStart = { kind: 'default' }, onBack = vi.fn()) => render(<CompareEventsPage wallet={wallet} userId="me" start={start} onBack={onBack} />)

  it('from Compare events: ticks the Active or Ended events, one totals card each, newest first, and a by-category table', () => {
    hook.data = snapshot()
    page()
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((b) => b.checked)).toEqual([true, true, true])
    const cards = screen.getAllByRole('listitem', { name: /totals$/ })
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Trip totals', 'Solo totals', 'Beach totals'])
    const trip = within(cards[0]!)
    expect(trip.getByText('Budget').nextSibling?.textContent).toBe('₱1,000.00')
    expect(trip.getByText('Spent').nextSibling?.textContent).toBe('₱129.15')
    expect(trip.getByText('Left').nextSibling?.textContent).toBe('₱870.85')
    expect(trip.getByText(/10 days/)).toBeTruthy()
    const table = screen.getByRole('table')
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['Category', 'Trip', 'Solo', 'Beach'])
    const food = within(table).getByRole('row', { name: /Food/ })
    expect(food.textContent).toContain('₱123.45')
    expect(food.textContent).toContain('of ₱300.00')
    expect(within(table).getByRole('row', { name: /Uncategorized/ }).textContent).toContain('₱0.70')
    expect(screen.getByRole("region", { name: "Spending by category for each event" }).className).toContain('table-wrap')
  })
  it('from Compare the series: only the events of that series are ticked, and Upcoming can be ticked by hand', async () => {
    hook.data = snapshot({ events: [...snapshot().events, ev('u', 'Later', '2027-01-01', '2027-01-03')] })
    page({ kind: 'series', eventId: 'a' })
    const checked = (screen.getAllByRole('checkbox') as HTMLInputElement[]).map((b) => [b.closest('label')!.textContent, b.checked])
    expect(checked.filter(([, c]) => c).map(([n]) => String(n).slice(0, 4))).toEqual(['Trip', 'Beac'])
    await userEvent.click(screen.getByRole('checkbox', { name: /Later/ }))
    expect(screen.getAllByRole('listitem', { name: /totals$/ })).toHaveLength(3)
  })
  it('with nothing selected it asks to choose an event', async () => {
    hook.data = snapshot({ events: [ev('u', 'Later', '2027-01-01', '2027-01-03')] })
    page()
    expect(screen.getByText('Choose an event to compare.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    await userEvent.click(screen.getByRole('checkbox', { name: /Later/ }))
    expect(screen.queryByText('Choose an event to compare.')).toBeNull()
  })
  it('works from a saved snapshot, with the stale note, and offers no write', () => {
    offline.online = false
    hook.stale = true
    hook.data = snapshot()
    page()
    expect(screen.getByRole('status').textContent).toMatch(/saved|device|offline|connection/i)
    expect(screen.getAllByRole('listitem', { name: /totals$/ })).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /add|exclude|create|edit/i })).toBeNull()
  })
  it('shows loading, error with Retry, and offline without data', async () => {
    hook.data = null
    const { unmount } = page()
    expect(screen.getByText('Loading events…')).toBeTruthy()
    unmount()
    hook.error = 'Boom'
    page()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(reload).toHaveBeenCalled()
  })
  it('Back calls onBack', async () => {
    hook.data = snapshot()
    const onBack = vi.fn()
    page({ kind: 'default' }, onBack)
    await userEvent.click(screen.getByRole('button', { name: /Events/ }))
    expect(onBack).toHaveBeenCalled()
  })
})

describe('entry points', () => {
  it('the Events view offers Compare events only with at least two events', async () => {
    const onCompare = vi.fn()
    hook.data = snapshot({ events: [ev('a', 'Beach', '2025-12-01', '2025-12-05')] })
    const { unmount } = render(<EventsView wallet={wallet} userId="me" onOpen={vi.fn()} viewSwitch={null} onCompare={onCompare} />)
    expect(screen.queryByRole('button', { name: 'Compare events' })).toBeNull()
    unmount()
    hook.data = snapshot()
    render(<EventsView wallet={wallet} userId="me" onOpen={vi.fn()} viewSwitch={null} onCompare={onCompare} />)
    await userEvent.click(screen.getByRole('button', { name: 'Compare events' }))
    expect(onCompare).toHaveBeenCalledTimes(1)
  })
  it('an event page offers Compare the series with a previous or a next event, not without', async () => {
    const onCompareSeries = vi.fn()
    hook.data = snapshot()
    const view = (id: string) => render(<EventPage wallet={wallet} userId="me" eventId={id} onBack={vi.fn()} onCompareSeries={onCompareSeries} />)
    let r = view('b') // has a previous event
    await userEvent.click(screen.getByRole('button', { name: 'Compare the series' }))
    expect(onCompareSeries).toHaveBeenCalledWith('b')
    r.unmount()
    r = view('a') // has a next event
    expect(screen.getByRole('button', { name: 'Compare the series' })).toBeTruthy()
    r.unmount()
    view('c') // no links
    expect(screen.queryByRole('button', { name: 'Compare the series' })).toBeNull()
  })
})

describe('EventChoiceField', () => {
  const events = [ev('trip', 'Trip', '2026-12-01', '2026-12-10'), ev('xmas', 'Christmas', '2026-12-20', '2026-12-31')]
  function Harness({ dateEvent }: { dateEvent: WalletEvent | null }) {
    const [v, setV] = useState<EventChoice>({ kind: 'date' })
    return <EventChoiceField events={events} dateEvent={dateEvent} value={v} hint="a hint" onChange={setV} />
  }
  it('lists By date, each event newest first with its dates, and No event only when the date gives an event', async () => {
    const { unmount } = render(<Harness dateEvent={events[0]!} />)
    const select = screen.getByRole('combobox') as HTMLSelectElement
    expect([...select.options].map((o) => o.text)).toEqual(['By date', 'Add to Christmas (20 Dec 2026 to 31 Dec 2026)', 'Add to Trip (1 Dec 2026 to 10 Dec 2026)', 'No event'])
    await userEvent.selectOptions(select, 'none')
    expect(select.value).toBe('none')
    expect(screen.getByText('a hint')).toBeTruthy()
    unmount()
    render(<Harness dateEvent={null} />)
    expect([...(screen.getByRole('combobox') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['date', 'add:xmas', 'add:trip'])
  })
})
