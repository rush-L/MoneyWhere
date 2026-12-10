// Report 19 (spec 13.1): events of the selected wallets in the period, side by side. Made-up figures only.
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { compareEvents } from '../events/eventCompareMany'
import { eventLinks, eventRows, type EventSnapshot } from '../events/eventSnapshot'
import type { WalletEvent } from '../events/events'
import type { EventChoiceOutboxItem } from '../offline/outbox/eventChoiceOutbox'
import type { OutboxItem } from '../offline/outbox/outbox'
import { expense } from '../offline/testing'
import { EventsReportSection } from './EventsReportSection'
import { buildEventsReport, eventsReportFile } from './eventsReport'

const NOW = new Date(2026, 11, 20, 12, 0, 0)
const cats = [{ id: 'food', walletId: 'w1', name: 'Food', parentId: null, kind: 'expense' }] as unknown as EventSnapshot['categories']
const ev = (id: string, startDate: string, endDate: string, walletId = 'w1'): WalletEvent => ({ id, walletId, name: id.toUpperCase(), startDate, endDate, limitMinor: 100000, categoryLimits: [], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null }) as unknown as WalletEvent
const row = (id: string, date: string, amount_minor: number) => ({ id, type: 'expense' as const, amount_minor, category_id: 'food', date, paid_by_user_id: 'me', account_id: 'cash' })
const snap = (events: WalletEvent[], spend: ReturnType<typeof row>[], o: Partial<EventSnapshot> = {}): EventSnapshot => ({ events, categories: cats, accounts: [], spend, labels: null, adjustments: [], adjusters: [], comparable: true, ...o })

const w1 = snap([ev('oct', '2026-10-01', '2026-10-05'), ev('sep', '2026-08-28', '2026-09-03'), ev('jun', '2026-06-01', '2026-06-03'), ev('dec', '2026-12-18', '2026-12-25')], [row('a', '2026-10-02', 30000), row('b', '2026-09-01', 5000), row('c', '2026-12-19', 2000)])
const w2 = snap([ev('nov', '2026-11-10', '2026-11-12', 'w2')], [row('d', '2026-11-11', 7000)])
const base = { from: '2026-09-01', to: '2026-11-30', now: NOW, items: [] as OutboxItem[], choices: [] as EventChoiceOutboxItem[] }

describe('buildEventsReport', () => {
  it('lists events sharing a day with the period, newest start first across wallets; edges and figures equal Compare events', () => {
    const r = buildEventsReport({ ...base, wallets: [{ walletId: 'w1', walletName: 'Home', snapshot: w1, loading: false }, { walletId: 'w2', walletName: 'Trips', snapshot: w2, loading: false }] })
    expect(r.rows.map((x) => [x.totals.event.id, x.walletName, x.crossesEdge])).toEqual([['nov', 'Trips', false], ['oct', 'Home', false], ['sep', 'Home', true]])
    const txs = eventRows(w1, [], 'w1')
    const expected = compareEvents([w1.events[0]!, w1.events[1]!], txs, cats, eventLinks(w1, txs), NOW).totals
    expect(r.rows.slice(1).map((x) => x.totals)).toEqual(expected)
    expect(r.rows[2]!.totals.spent).toBe(5000) // the whole event, not only its days in the period
    expect(r.multiWallet).toBe(true)
  })
  it('an event ending the day before or starting the day after the period is left out', () => {
    const s = snap([ev('before', '2026-08-25', '2026-08-31'), ev('after', '2026-12-01', '2026-12-02'), ev('first', '2026-08-31', '2026-09-01'), ev('last', '2026-11-30', '2026-12-01')], [])
    expect(buildEventsReport({ ...base, wallets: [{ walletId: 'w1', walletName: 'H', snapshot: s, loading: false }] }).rows.map((x) => x.totals.event.id)).toEqual(['last', 'first'])
  })
  it('pending outbox expenses and waiting event choices count; blocked choices do not', () => {
    const items = [{ id: 'p1', user_id: 'A', wallet_id: 'w1', op: 'CREATE', status: 'PENDING', attempt_count: 0, payload: expense({ amount_minor: 1000, date: '2026-10-03', category_id: 'food', account_id: 'cash' }), seq: 1, created_at: '', last_error: null, expected_version: null, mutation_id: null, base: null }] as unknown as OutboxItem[]
    const choice = (status: EventChoiceOutboxItem['status']): EventChoiceOutboxItem => ({ kind: 'event_choice', seq: 2, id: 'c', transaction_id: 'c', wallet_id: 'w1', user_id: 'A', payload: { choice: 'add', event_id: 'oct', date_event_id: 'dec' }, base: { added_to: null, excluded_from: [] }, created_at: '', status, attempt_count: 0, last_error: null })
    const one = (choices: EventChoiceOutboxItem[]) => buildEventsReport({ ...base, items, choices, wallets: [{ walletId: 'w1', walletName: 'H', snapshot: w1, loading: false }] }).rows.find((x) => x.totals.event.id === 'oct')!.totals.spent
    expect(one([])).toBe(31000)
    expect(one([choice('PENDING')])).toBe(33000) // the December expense now counts toward October
    expect(one([choice('BLOCKED')])).toBe(31000)
  })
  it('a wallet without data, or with a snapshot from before adjustments, is named and left out; a loading one is not named yet', () => {
    const r = buildEventsReport({ ...base, wallets: [{ walletId: 'w1', walletName: 'Home', snapshot: { ...w1, comparable: false }, loading: false }, { walletId: 'w2', walletName: 'Trips', snapshot: null, loading: false }, { walletId: 'w3', walletName: 'New', snapshot: null, loading: true }] })
    expect(r.rows).toEqual([])
    expect(r.omitted).toEqual(['Home', 'Trips'])
  })
  it('the CSV file is the table with the wallet first', () => {
    const r = buildEventsReport({ ...base, wallets: [{ walletId: 'w2', walletName: 'Trips', snapshot: w2, loading: false }] })
    const f = eventsReportFile(r)
    expect(f.slug).toBe('events')
    expect(f.header[0]).toBe('wallet')
    expect(f.rows).toHaveLength(1)
    expect(f.rows[0]!.slice(0, 2)).toEqual(['Trips', 'NOV'])
  })
})

describe('EventsReportSection', () => {
  const Table = ({ label, head, children }: { label: string; head: string[]; children: ReactNode }) => (
    <table aria-label={label}><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table>
  )
  const CsvButton = ({ file }: { file: { slug: string } }) => <button type="button">Download CSV {file.slug}</button>
  const months = ['2026-09-01', '2026-10-01', '2026-11-01']
  it('shows each event with its wallet, the edge note and the CSV button', () => {
    render(<EventsReportSection wallets={[{ id: 'w1', name: 'Home' }, { id: 'w2', name: 'Trips' }]} months={months} events={{ snapshots: { w1, w2 }, failed: {} }} items={[]} choices={[]} now={NOW} ui={{ Table, CsvButton }} />)
    const table = screen.getByRole('table', { name: 'Events in this period' })
    expect(within(table).getAllByRole('rowheader').map((r) => r.textContent)).toEqual(['NOV · Trips', 'OCT · Home', 'SEP · Home'])
    expect(screen.getByText(/each row shows the whole event/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download CSV events' })).toBeTruthy()
  })
  it('empty, loading and left-out states', () => {
    const { rerender } = render(<EventsReportSection wallets={[{ id: 'w1', name: 'Home' }]} months={['2026-01-01']} events={{ snapshots: { w1 }, failed: {} }} items={[]} choices={[]} now={NOW} ui={{ Table, CsvButton }} />)
    expect(screen.getByText('No events in this period.')).toBeTruthy()
    rerender(<EventsReportSection wallets={[{ id: 'w1', name: 'Home' }]} months={months} events={{ snapshots: {}, failed: {} }} items={[]} choices={[]} now={NOW} ui={{ Table, CsvButton }} />)
    expect(screen.getByText('Loading events…')).toBeTruthy()
    rerender(<EventsReportSection wallets={[{ id: 'w1', name: 'Home' }]} months={months} events={{ snapshots: {}, failed: { w1: true } }} items={[]} choices={[]} now={NOW} ui={{ Table, CsvButton }} />)
    expect(screen.getByText(/Events leave out Home/)).toBeTruthy()
    expect(screen.getByText('No events in this period.')).toBeTruthy()
  })
})
