import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addDays } from '../../domain/finance'
import { todayLocal } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import type { WishlistItem, WishlistSnapshot } from './wishlist'
import { WishlistCard } from './WishlistCard'
import { WishlistPage } from './WishlistPage'

const offline = { items: [] as unknown[], online: true, discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const hook = { data: null as WishlistSnapshot | null, stale: false, checking: false, error: null as string | null, reload: vi.fn().mockResolvedValue(undefined) }
vi.mock('./useWishlistData', () => ({ useWishlistData: () => hook }))
const service = { askLater: vi.fn().mockResolvedValue(undefined), setDecision: vi.fn().mockResolvedValue(undefined) }
vi.mock('./wishlistService', async (orig) => ({ ...(await orig<typeof import('./wishlistService')>()), createWishlistService: () => service }))

const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as Wallet
const today = todayLocal()
const item = (o: Partial<WishlistItem> = {}): WishlistItem => ({
  id: 'i1', wallet_id: 'w1', created_by: 'me', name: 'Laptop', target_minor: 100000, funding_account_id: null, category_id: null, target_date: null, wait_until: null, note: null, decision: 'planned', created_at: 'x', ...o,
})
const snap = (items: WishlistItem[]): WishlistSnapshot => ({ items, linked: [], wallets: [{ wallet, accounts: [], categories: [], confirmed: [], labels: null }], declaration: null })

beforeEach(() => {
  offline.online = true
  hook.data = null
  hook.error = null
  service.askLater.mockClear()
})
afterEach(cleanup)

describe('Dashboard Wishlist card', () => {
  const renderCard = (onOpen = vi.fn()) => (render(<WishlistCard wallet={wallet} userId="me" onOpen={onOpen} />), onOpen)
  it('lists open items with progress, a target date and the summary, and View wishlist opens the tab', async () => {
    hook.data = snap([item({ target_date: '2027-03-05' }), item({ id: 'i2', name: 'Phone', target_minor: 50000 })])
    const onOpen = renderCard()
    const card = screen.getByTestId('wishlist-card')
    expect(within(card).getByText(/2 open items/)).toBeTruthy()
    expect(within(card).getByText(/1,500.00/)).toBeTruthy()
    expect(within(card).getByText('Laptop')).toBeTruthy()
    expect(within(card).getByText('Phone')).toBeTruthy()
    expect(within(card).getByText(/Target/)).toBeTruthy()
    expect(within(card).getAllByRole('meter')).toHaveLength(2)
    expect(within(card).queryByText(/more on your wishlist/)).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: 'View wishlist' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
  it('shows three items and "+N more on your wishlist"', () => {
    hook.data = snap(['a', 'b', 'c', 'd', 'e'].map((id) => item({ id, name: 'Item ' + id })))
    renderCard()
    expect(within(screen.getByTestId('wishlist-card')).getAllByRole('meter')).toHaveLength(3)
    expect(screen.getByText('+2 more on your wishlist')).toBeTruthy()
  })
  it('is hidden with no open items, while loading, and on an error without data', () => {
    hook.data = snap([item({ decision: 'cancelled' })])
    expect(renderCard().mock.calls.length).toBe(0)
    expect(screen.queryByTestId('wishlist-card')).toBeNull()
    cleanup()
    hook.data = null
    render(<WishlistCard wallet={wallet} userId="me" onOpen={() => {}} />)
    expect(screen.queryByTestId('wishlist-card')).toBeNull()
    cleanup()
    hook.error = 'Could not load your wishlist.'
    const { container } = render(<WishlistCard wallet={wallet} userId="me" onOpen={() => {}} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('Wishlist page: Ask me later', () => {
  const stillWant = () => item({ decision: 'waiting', wait_until: addDays(today, -1) })
  const renderPage = () => render(<WishlistPage userId="me" onPrefill={() => {}} onOpenProfile={() => {}} />)
  it('is offered only on Still want it? items', () => {
    hook.data = snap([item({ id: 'p', name: 'Planned one' }), item({ id: 'w', name: 'Waiting one', decision: 'waiting', wait_until: addDays(today, 5) })])
    renderPage()
    expect(screen.queryByRole('button', { name: 'Ask me later' })).toBeNull()
    cleanup()
    hook.data = snap([stillWant()])
    renderPage()
    expect(screen.getByRole('button', { name: 'Ask me later' })).toBeTruthy()
  })
  it('is disabled offline', () => {
    offline.online = false
    hook.data = snap([stillWant()])
    renderPage()
    expect((screen.getByRole('button', { name: 'Ask me later' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('choosing In 7 days waits until today + 7 and says when it will ask again', async () => {
    hook.data = snap([stillWant()])
    renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Ask me later' }))
    expect(screen.getByText('Tomorrow')).toBeTruthy()
    expect(screen.getByText('In 30 days')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'In 7 days' }))
    expect(service.askLater).toHaveBeenCalledWith('i1', addDays(today, 7))
    expect(await screen.findByText(/We'll ask again on/)).toBeTruthy()
  })
})
