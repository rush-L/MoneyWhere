import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Account } from '../accounts/account'
import type { CardSnapshot } from '../cards/cards'
import { addDays } from '../../domain/finance'
import { todayLocal } from '../transactions/transaction'
import type { Wallet } from '../wallets/wallet'
import { UpcomingDueCard } from './UpcomingDueCard'

// Upcoming & due lists card interest charges (spec 7.2) with Confirm and Not charged.
const offline = { items: [] as unknown[], online: true }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
const today = todayLocal()
const twoMonthsAgo = `${addDays(`${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`, -1).slice(0, 7)}-01`
const visa: Account = { id: 'visa', walletId: 'w1', name: 'Visa', type: 'credit_card', openingBalanceMinor: 0, holder: null, currency: 'PHP', currentBalanceMinor: -1000000, hasTransactions: true, dueDay: 5 }
const cards: CardSnapshot = {
  terms: [{ account_id: 'visa', statement_day: 1, track_from: twoMonthsAgo, rate_bps: 300, min_pct_bps: null, min_amount_minor: null }],
  skips: [],
  txs: [{ id: 't', type: 'expense', amount_minor: 1000000, account_id: 'visa', destination_account_id: null, date: '2020-01-01', version: 1, interest_statement_date: null }],
}
const data = { current: { rules: [], skips: [], links: [], plans: [], planLinks: [], accounts: [visa], categories: [], cards } as Record<string, unknown> }
const reload = vi.fn()
vi.mock('./useRecurringData', () => ({ useRecurringData: () => ({ data: data.current, stale: false, checking: false, reload }) }))
const cardService = { skip: vi.fn().mockResolvedValue(undefined) }
vi.mock('../cards/cardService', () => ({ createCardService: () => cardService }))

const wallet = { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'member', createdAt: '2026-01-01T00:00:00Z', archivedAt: null } as Wallet

beforeEach(() => {
  offline.online = true
  offline.items = []
  data.current = { ...data.current, cards }
  cardService.skip.mockClear()
  reload.mockClear()
})
afterEach(cleanup)

describe('Upcoming & due: card interest (spec 7.2)', () => {
  it('lists the due charge; Confirm opens the add-expense form pre-filled on the card', async () => {
    const onConfirm = vi.fn()
    render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={onConfirm} />)
    const card = screen.getByTestId('upcoming-due')
    expect(within(card).getAllByText(/^Visa: interest · /)).toHaveLength(2) // the statements of the last two months, never paid
    expect(within(card).getAllByText(/300\.00/).length).toBeGreaterThan(0)
    await userEvent.click(within(card).getAllByRole('button', { name: /^Confirm Visa: interest/ })[0]!)
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ interestAccountId: 'visa', statementDate: twoMonthsAgo, type: 'expense', accountId: 'visa', amount: '300.00', categoryId: '' }))
  })
  it('Not charged marks it on the server and reloads; it needs a connection', async () => {
    render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={() => {}} />)
    await userEvent.click(screen.getAllByRole('button', { name: /^Not charged: Visa: interest/ })[0]!)
    expect(cardService.skip).toHaveBeenCalledWith('visa', twoMonthsAgo)
    expect(reload).toHaveBeenCalled()
    cleanup()
    offline.online = false
    render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={() => {}} />)
    expect((screen.getAllByRole('button', { name: /^Not charged: Visa: interest/ })[0] as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Confirming interest still works offline/)).toBeTruthy()
  })
  it('a queued confirmation hides the charge; a snapshot without card data shows none', () => {
    offline.items = [{ id: 'q', user_id: 'me', wallet_id: 'w1', op: 'CREATE', status: 'BLOCKED', payload: { type: 'expense', account_id: 'visa', interest_statement_date: twoMonthsAgo } }]
    render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={() => {}} />)
    expect(screen.getAllByRole('button', { name: /^Confirm Visa: interest/ })).toHaveLength(1) // a BLOCKED item still handles it until dismissed
    cleanup()
    offline.items = []
    data.current = { ...data.current, cards: undefined }
    const { container } = render(<UpcomingDueCard wallet={wallet} userId="me" onConfirm={() => {}} />)
    expect(container.firstChild).toBeNull()
  })
})
