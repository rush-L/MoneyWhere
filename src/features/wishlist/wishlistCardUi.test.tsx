import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addDays } from '../../domain/finance'
import { todayLocal } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import type { PriceCheck, WishlistItem, WishlistPrefill, WishlistSnapshot } from './wishlist'
import { WishlistCard } from './WishlistCard'
import { WishlistPage } from './WishlistPage'

const offline = { items: [] as unknown[], online: true, discardItem: vi.fn() }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const hook = { data: null as WishlistSnapshot | null, stale: false, checking: false, error: null as string | null, reload: vi.fn().mockResolvedValue(undefined) }
vi.mock('./useWishlistData', () => ({ useWishlistData: () => hook }))
const service = { askLater: vi.fn().mockResolvedValue(undefined), setDecision: vi.fn().mockResolvedValue(undefined), logPrice: vi.fn().mockResolvedValue(undefined), removePrice: vi.fn().mockResolvedValue(undefined) }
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
  service.setDecision.mockClear()
  service.logPrice.mockClear()
  service.removePrice.mockClear()
  hook.reload.mockClear()
})
afterEach(cleanup)

describe('Dashboard Wishlist card', () => {
  const renderCard = (onOpen = vi.fn()) => (render(<WishlistCard wallet={wallet} userId="me" onOpen={onOpen} onPrefill={() => {}} />), onOpen)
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
    render(<WishlistCard wallet={wallet} userId="me" onOpen={() => {}} onPrefill={() => {}} />)
    expect(screen.queryByTestId('wishlist-card')).toBeNull()
    cleanup()
    hook.error = 'Could not load your wishlist.'
    const { container } = render(<WishlistCard wallet={wallet} userId="me" onOpen={() => {}} onPrefill={() => {}} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('Wishlist page: Ask me later', () => {
  const stillWant = () => item({ decision: 'waiting', wait_until: addDays(today, -1) })
  const renderPage = () => render(<WishlistPage userId="me" onPrefill={() => {}} onOpenProfile={() => {}} onAfford={() => {}} />)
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

describe('Dashboard Wishlist card: actions (spec 9.4)', () => {
  const stillWant = (o: Partial<WishlistItem> = {}) => item({ id: 's', name: 'Bike', decision: 'waiting', wait_until: addDays(today, -1), created_by: 'someone-else', ...o })
  const renderCard = (w: Wallet = wallet) => {
    const onPrefill = vi.fn()
    render(<WishlistCard wallet={w} userId="me" onOpen={() => {}} onPrefill={onPrefill} />)
    return { onPrefill, card: screen.getByTestId('wishlist-card') }
  }
  it('Keep and Drop on a Still want it? item (created by another member) save the decision and reload the card', async () => {
    hook.data = snap([stillWant()])
    const { card } = renderCard()
    expect(within(card).queryByRole('button', { name: 'Add funds' })).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: 'Keep' }))
    expect(service.setDecision).toHaveBeenCalledWith('s', 'planned')
    expect(await within(card).findByText('Kept as planned')).toBeTruthy()
    expect(hook.reload).toHaveBeenCalled()
    await userEvent.click(within(card).getByRole('button', { name: 'Drop' }))
    expect(service.setDecision).toHaveBeenLastCalledWith('s', 'cancelled')
  })
  it('Ask me later from the card waits until the chosen date', async () => {
    hook.data = snap([stillWant()])
    const { card } = renderCard()
    await userEvent.click(within(card).getByRole('button', { name: 'Ask me later' }))
    await userEvent.click(screen.getByRole('button', { name: 'In 30 days' }))
    expect(service.askLater).toHaveBeenCalledWith('s', addDays(today, 30))
    expect(await screen.findByText(/We'll ask again on/)).toBeTruthy()
  })
  it('decisions are disabled offline and say why; Add funds and Mark bought still work', async () => {
    offline.online = false
    hook.data = snap([stillWant(), item({ id: 'p', name: 'Desk', funding_account_id: 'acc1' })])
    const { card, onPrefill } = renderCard()
    for (const name of ['Keep', 'Drop', 'Ask me later']) expect((within(card).getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(card).getByText(/need an internet connection/)).toBeTruthy()
    await userEvent.click(within(card).getByRole('button', { name: 'Add funds' }))
    const fund = onPrefill.mock.calls[0]![0] as WishlistPrefill
    expect(fund).toMatchObject({ wishlistItemId: 'p', mode: 'fund', type: 'transfer', destinationAccountId: 'acc1', amount: '1000.00' })
    await userEvent.click(within(card).getByRole('button', { name: 'Mark bought' }))
    expect(onPrefill.mock.calls[1]![0]).toMatchObject({ wishlistItemId: 'p', mode: 'buy', type: 'expense', accountId: 'acc1', note: 'Desk' })
  })
  it('no Add funds without a funding account; no money actions in an archived wallet', () => {
    hook.data = snap([item({ id: 'p' })])
    let { card } = renderCard()
    expect(within(card).queryByRole('button', { name: 'Add funds' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Mark bought' })).toBeTruthy()
    cleanup()
    hook.data = snap([item({ id: 'p', funding_account_id: 'acc1' })])
    ;({ card } = renderCard({ ...wallet, archivedAt: '2026-12-01T00:00:00Z' } as Wallet))
    expect(within(card).queryByRole('button', { name: 'Add funds' })).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Mark bought' })).toBeNull()
  })
})

describe('Wishlist page: link and price history (spec 9.4)', () => {
  const renderPage = (onPrefill = vi.fn()) => (render(<WishlistPage userId="me" onPrefill={onPrefill} onOpenProfile={() => {}} onAfford={() => {}} />), onPrefill)
  const price = (o: Partial<PriceCheck> & { id: string }): PriceCheck => ({ item_id: 'i1', created_by: 'me', price_minor: 95000, seen_on: '2026-12-01', note: null, created_at: '2026-12-01T00:00:00Z', ...o })
  it('shows Open link by host name in a new tab without a referrer; an unsafe link is never rendered', () => {
    hook.data = snap([item({ link: 'https://shop.example.com/bike' }), item({ id: 'i2', name: 'Bad', link: 'javascript:alert(1)' })])
    renderPage()
    const a = screen.getByRole('link', { name: /Open link · shop.example.com/ }) as HTMLAnchorElement
    expect(a.getAttribute('href')).toBe('https://shop.example.com/bike')
    expect(a.target).toBe('_blank')
    expect(a.rel).toContain('noopener')
    expect(a.rel).toContain('noreferrer')
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })
  it('shows the latest and lowest price on the item', () => {
    hook.data = { ...snap([item()]), prices: [price({ id: 'a', price_minor: 90000, seen_on: '2026-11-01' }), price({ id: 'b', price_minor: 95000, seen_on: '2026-12-01' })] }
    renderPage()
    expect(screen.getByText(/Latest price/).textContent).toContain('950.00')
    expect(screen.getByText(/^Lowest/).textContent).toContain('900.00')
  })
  it('a snapshot without prices shows none', () => {
    hook.data = snap([item()])
    renderPage()
    expect(screen.queryByText(/Latest price/)).toBeNull()
  })
  it('logs a price from Details and validates it first', async () => {
    hook.data = snap([item()])
    renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    await userEvent.click(screen.getByRole('button', { name: 'Log price' }))
    expect(screen.getByRole('alert').textContent).toMatch(/valid price/)
    expect(service.logPrice).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Price seen (₱)'), '899.50')
    await userEvent.type(screen.getByLabelText(/Note/, { selector: '.wl-price-form input' }), 'Shop A')
    await userEvent.click(screen.getByRole('button', { name: 'Log price' }))
    expect(service.logPrice).toHaveBeenCalledWith({ item_id: 'i1', price_minor: 89950, seen_on: today, note: 'Shop A' })
  })
  it('delete is offered for own entries and to the item manager; Use as target opens Edit with that price', async () => {
    hook.data = { ...snap([item({ created_by: 'someone', wallet_id: 'w1' })]), prices: [price({ id: 'mine' }), price({ id: 'theirs', created_by: 'other', seen_on: '2026-11-01' })] }
    hook.data.wallets[0]!.wallet = { ...wallet, role: 'member' } as Wallet
    renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    const rows = screen.getByRole('region', { name: 'Price history' }).querySelectorAll('li')
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(within(rows[1] as HTMLElement).queryByRole('button', { name: 'Delete' })).toBeNull()
    await userEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'Delete' }))
    expect(service.removePrice).toHaveBeenCalledWith('mine')
    await userEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'Use as target' }))
    expect((screen.getByLabelText('Target amount (₱)') as HTMLInputElement).value).toBe('950.00')
  })
  it('logging is disabled offline', async () => {
    offline.online = false
    hook.data = snap([item()])
    renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect((screen.getByRole('button', { name: 'Log price' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('Wishlist page: Can I afford this? (spec 13.1 report 20)', () => {
  const renderPage = (onAfford = vi.fn()) => (render(<WishlistPage userId="me" onPrefill={() => {}} onOpenProfile={() => {}} onAfford={onAfford} />), onAfford)
  it('is offered on Still want it?, Waiting and Planned items and hands over the amount, wallet and name', async () => {
    hook.data = snap([
      item({ id: 'p', name: 'Planned one', target_minor: 120000 }),
      item({ id: 'w', name: 'Waiting one', decision: 'waiting', wait_until: addDays(today, 5) }),
      item({ id: 's', name: 'Still one', decision: 'waiting', wait_until: addDays(today, -1) }),
    ])
    const onAfford = renderPage()
    const buttons = screen.getAllByRole('button', { name: 'Can I afford this?' })
    expect(buttons).toHaveLength(3)
    const planned = screen.getByText('Planned one').closest('li') as HTMLElement
    await userEvent.click(within(planned).getByRole('button', { name: 'Can I afford this?' }))
    expect(onAfford).toHaveBeenCalledWith({ source: 'wishlist', amountMinor: 120000, walletId: 'w1', name: 'Planned one', reservedMinor: 0 })
  })
  it('a private item hands over no wallet; a dropped item has no button', async () => {
    hook.data = snap([item({ id: 'a', name: 'Mine', wallet_id: null }), item({ id: 'c', name: 'Dropped', decision: 'cancelled' })])
    const onAfford = renderPage()
    expect(screen.getAllByRole('button', { name: 'Can I afford this?' })).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Can I afford this?' }))
    expect(onAfford).toHaveBeenCalledWith({ source: 'wishlist', amountMinor: 100000, walletId: null, name: 'Mine', reservedMinor: 0 })
  })
})
