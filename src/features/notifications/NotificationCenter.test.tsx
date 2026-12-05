import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotificationCenter } from './NotificationCenter'
import { ACTIVITY_LIMIT } from './notificationService'
import { badgeText, bellLabel, OFFLINE_ACTIVITY_NOTE, type ActivityState, type Notice } from './notifications'
import { useNotifications } from './useNotifications'

vi.mock('./useNotifications', () => ({ useNotifications: vi.fn() }))

const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as const
const notice = (over: Partial<Notice>): Notice => ({ key: 'k1', group: 'bills', scope: 'w1', text: 'Rent is due', wallet, walletName: 'Home', urgent: false, overdue: false, date: '2026-12-10', target: 'dashboard', ...over })

const openCentre = vi.fn()
const close = vi.fn()
type State = ReturnType<typeof useNotifications>
const setState = (over: Partial<State>) => {
  const s: State = { open: false, openCentre, close, loading: false, notices: [], missing: [], unread: 0, isNew: () => false, activity: { kind: 'idle' } as ActivityState, ...over }
  vi.mocked(useNotifications).mockReturnValue(s)
}

beforeEach(() => {
  openCentre.mockReset()
  close.mockReset()
})
afterEach(cleanup)

describe('NotificationCenter', () => {
  it('labels the bell and shows the badge from unread', () => {
    setState({ unread: 3 })
    render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    const bell = screen.getByRole('button', { name: bellLabel(3) })
    expect(within(bell).getByText(badgeText(3)!)).toBeTruthy()
  })

  it('shows no badge when nothing is unread', () => {
    setState({ unread: 0 })
    const { container } = render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    expect(screen.getByRole('button', { name: bellLabel(0) })).toBeTruthy()
    expect(container.querySelector('.bell-badge')).toBeNull()
  })

  it('opens the centre when the bell is clicked', async () => {
    setState({})
    render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: bellLabel(0) }))
    expect(openCentre).toHaveBeenCalledTimes(1)
  })

  it('lists grouped notices with a New badge from isNew', () => {
    setState({
      open: true,
      notices: [notice({ key: 'a', text: 'Rent is due' }), notice({ key: 'b', group: 'budgets', text: 'Food is over budget', urgent: true })],
      isNew: (k) => k === 'a',
    })
    const { container } = render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    const panel = container.querySelector('dialog') as HTMLElement
    expect(within(panel).getByRole('region', { name: 'Bills & dues', hidden: true })).toBeTruthy()
    expect(within(panel).getByRole('region', { name: 'Budgets', hidden: true })).toBeTruthy()
    expect(within(panel).getAllByText('New')).toHaveLength(1)
    expect(within(panel).getByText('Rent is due').closest('button')?.textContent).toContain('New')
  })

  it('shows a "Reserved funds" group between Wishlist and Activity and hands the tapped notice to onNavigate', async () => {
    const full = notice({ key: 'w1:fund:f1:full', group: 'reserved', text: 'Christmas is fully reserved', target: 'reserved' })
    setState({ open: true, notices: [notice({ key: 'wl', group: 'wishlist', text: 'Still want the Bike?', target: 'wishlist' }), full], activity: { kind: 'ready', notices: [notice({ key: 'activity:x', group: 'activity', text: 'Bella added 2 transactions in Home', target: 'transactions' })], truncated: false } })
    const onNavigate = vi.fn()
    const { container } = render(<NotificationCenter userId="u1" onNavigate={onNavigate} />)
    const panel = container.querySelector('dialog') as HTMLElement
    expect(within(panel).getAllByRole('heading', { level: 3, hidden: true }).map((h) => h.textContent)).toEqual(['Wishlist', 'Reserved funds', 'Activity'])
    await userEvent.click(within(panel).getByText('Christmas is fully reserved'))
    expect(onNavigate).toHaveBeenCalledWith(full)
  })

  it('shows the empty state when there is nothing', () => {
    setState({ open: true, activity: { kind: 'ready', notices: [], truncated: false } })
    render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    expect(screen.getByText("You're all caught up", { exact: false })).toBeTruthy()
  })

  it('shows the offline activity note', () => {
    setState({ open: true, activity: { kind: 'offline' } })
    render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    expect(screen.getByText(OFFLINE_ACTIVITY_NOTE)).toBeTruthy()
  })

  it('shows the truncation note when the activity was capped', () => {
    setState({ open: true, activity: { kind: 'ready', notices: [notice({ key: 'act', group: 'activity', text: 'Ana added 2 transactions in Home' })], truncated: true } })
    render(<NotificationCenter userId="u1" onNavigate={() => {}} />)
    expect(screen.getByText(`Showing the latest ${ACTIVITY_LIMIT.toLocaleString('en-US')} new transactions. There may be more.`)).toBeTruthy()
  })

  it('closes and navigates when a notice is clicked', async () => {
    const n = notice({ key: 'a', text: 'Rent is due' })
    const onNavigate = vi.fn()
    setState({ open: true, notices: [n] })
    render(<NotificationCenter userId="u1" onNavigate={onNavigate} />)
    await userEvent.click(screen.getByText('Rent is due'))
    expect(close).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith(n)
  })
})
