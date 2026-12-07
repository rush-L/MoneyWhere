// Split mode UI (spec 9.6): the expense form's Split section, Settle up, and the Balances view in each state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { Participant, SplitData } from '../../domain/finance'
import type { Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'
import { BalancesCard } from './BalancesCard'
import { BalancesView } from './BalancesView'
import { SettleDialog } from './SettleDialog'
import { SplitSection } from './SplitSection'
import type { SplitBaseline } from './split'
import { initialSplitState, parseMinorStrict, type SplitFormState } from './splitForm'

const offline = { items: [] as unknown[], online: true, syncedTick: 0 }
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => offline, useWatchWallet: () => {} }))
vi.mock('../../lib/supabase', () => ({ supabase: {} }))
vi.mock('../offline/localFinance', () => ({ pendingIds: () => [] }))
vi.mock('../transactions/transactionService', () => ({ createTransactionService: () => ({ existingIds: async () => [] }) }))
const members: { current: Member[] | null } = { current: null }
vi.mock('../wallets/membersSnapshot', () => ({
  useWalletMembers: () => ({ members: members.current, labels: members.current ? new Map(members.current.map((m) => [m.userId, m.userId === 'me' ? 'You' : (m.displayName ?? 'Member')])) : null, fromSnapshot: false, loaded: true }),
}))
const service = { baseline: vi.fn(), record: vi.fn(), remove: vi.fn() }
const catNames: { current: Map<string, string> | null } = { current: null }
vi.mock('./useCategoryNames', () => ({ useCategoryNames: () => catNames.current }))
vi.mock('./splitService', async (orig) => ({ ...(await orig<typeof import('./splitService')>()), createSplitService: () => service }))

afterEach(cleanup)

const A: Participant = { id: 'me', name: 'Alice' }
const B: Participant = { id: 'b', name: 'Bella' }
const C: Participant = { id: 'c', name: 'Charlie' }
const labels = new Map([['me', 'You'], ['b', 'Bella'], ['c', 'Charlie']])
const member = (userId: string, displayName: string, role: Member['role'] = 'member'): Member => ({ userId, role, joinedAt: '2026-01-01', displayName, avatarUrl: null })
const wallet = (o: Partial<Wallet> = {}): Wallet => ({ id: 'w1', name: 'Home', currency: 'PHP', mode: 'split', role: 'owner', createdAt: 'x', archivedAt: null, ...o })

/** The section with its own state, as TransactionsPage owns it. */
function Harness({ amount = '100.00', payer = 'me', people = [A, B, C] as Participant[] | null, existing = null as SplitData | null, start }: { amount?: string; payer?: string | null; people?: Participant[] | null; existing?: SplitData | null; start?: SplitFormState }) {
  const [s, setS] = useState<SplitFormState>(start ?? initialSplitState({ defaultEqual: true, existing, people }))
  return <SplitSection state={s} onChange={setS} amount={parseMinorStrict(amount)} payerId={payer} people={people} labels={labels} existing={existing} />
}

describe('Split section', () => {
  it('a new expense in a Split wallet starts as Split equally with everyone, showing each stored share and the leftover', () => {
    render(<Harness />)
    expect((screen.getByRole('radio', { name: 'Split equally' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByLabelText('You share').textContent).toBe('₱33.34') // the payer takes the leftover centavo
    expect(screen.getByLabelText('Bella share').textContent).toBe('₱33.33')
    expect(screen.getByLabelText('Charlie share').textContent).toBe('₱33.33')
    expect(screen.getByText(/₱0\.01 left over goes to You \(the payer\)/)).toBeTruthy()
    expect(screen.getByText(/Leftover centavos go to the payer when they take part/)).toBeTruthy()
  })
  it('the leftover goes to the first person by name when the payer is not in the split', async () => {
    render(<Harness payer="b" />)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Bella' })) // Bella paid but is left out
    expect(screen.getByLabelText('You share').textContent).toBe('₱50.00')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Charlie' }))
    expect(screen.getByLabelText('You share').textContent).toBe('₱100.00')
    expect(screen.queryByText(/left over/)).toBeNull()
  })
  it('people can be left out; Exact amounts shows an input per person and says when they do not add up', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('radio', { name: 'Exact amounts' }))
    const you = screen.getByRole('textbox', { name: 'Share for You (₱)' })
    await userEvent.type(you, '40')
    await userEvent.type(screen.getByRole('textbox', { name: 'Share for Bella (₱)' }), '30')
    await userEvent.type(screen.getByRole('textbox', { name: 'Share for Charlie (₱)' }), '20')
    expect(screen.getByText('The shares add up to ₱90.00, but the amount is ₱100.00.')).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox', { name: 'Share for Charlie (₱)' }), '{backspace}{backspace}30')
    expect(screen.queryByText(/add up to/)).toBeNull()
  })
  it('Percentages show each stored share and ask for 100%', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('radio', { name: 'Percentages' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Percentage for You' }), '33.33')
    await userEvent.type(screen.getByRole('textbox', { name: 'Percentage for Bella' }), '33.33')
    await userEvent.type(screen.getByRole('textbox', { name: 'Percentage for Charlie' }), '33.33')
    expect(screen.getByText('Percentages must add up to 100% (now 99.99%).')).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox', { name: 'Percentage for Charlie' }), '{backspace}4')
    expect(screen.getByLabelText('Charlie share').textContent).toBe('₱33.34 (33.34%)')
  })
  it('Not split hides the people', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('radio', { name: 'Not split' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
  it('Exact asks for new amounts when the expense amount changed', () => {
    const existing: SplitData = { method: 'exact', shares: [{ user_id: 'me', amount_minor: 2500 }, { user_id: 'b', amount_minor: 7500 }] }
    const { rerender } = render(<Harness existing={existing} amount="100.00" />)
    expect(screen.queryByText(/The amount changed/)).toBeNull()
    rerender(<Harness existing={existing} amount="120.00" />)
    expect(screen.getAllByText(/The amount changed/).length).toBeGreaterThan(0)
  })
  it('with no member list (offline, nothing saved) only Not split is available, and it says why', () => {
    render(<Harness people={null} />)
    expect((screen.getByRole('radio', { name: 'Not split' }) as HTMLInputElement).checked).toBe(true)
    for (const n of ['Split equally', 'Exact amounts', 'Percentages']) expect((screen.getByRole('radio', { name: n }) as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByText(/member list isn't saved on this device yet/)).toBeTruthy()
  })
  it('a split that names someone who left is kept as it is, listing each share as Former member', () => {
    const existing: SplitData = { method: 'equal', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'gone', amount_minor: 5000 }] }
    render(<Harness existing={existing} />)
    expect((screen.getByRole('radio', { name: 'Keep the current split' }) as HTMLInputElement).checked).toBe(true)
    const list = screen.getByRole('list', { name: 'Current split' })
    expect(within(list).getByText('Former member')).toBeTruthy()
    expect(within(list).getAllByText('₱50.00')).toHaveLength(2)
  })
})

type SaveFn = (v: { payer: string; receiver: string; amount_minor: number; date: string; note: string | null }) => Promise<void>
describe('Settle up', () => {
  const parties = [{ id: 'me', label: 'You' }, { id: 'b', label: 'Bella' }, { id: 'c', label: 'Charlie' }]
  const setup = (o: { isOwner?: boolean; save?: SaveFn } = {}) => {
    const save: SaveFn = o.save ?? vi.fn().mockResolvedValue(undefined)
    const onClose = vi.fn()
    render(<SettleDialog open onClose={onClose} prefill={{ payer: 'b', receiver: 'me', amount: 30000 }} parties={parties} userId="me" isOwner={o.isOwner ?? false} save={save} />)
    return { save, onClose }
  }
  it('is prefilled from the suggested payment; the amount, date and note can change', async () => {
    const { save, onClose } = setup()
    expect((screen.getByLabelText('Who pays') as HTMLSelectElement).value).toBe('b')
    expect((screen.getByLabelText('Who receives') as HTMLSelectElement).value).toBe('me')
    const amount = screen.getByLabelText('Amount (₱)') as HTMLInputElement
    expect(amount.value).toBe('300.00')
    await userEvent.clear(amount)
    await userEvent.type(amount, '350')
    await userEvent.type(screen.getByLabelText('Note (optional)'), 'cash')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(save).toHaveBeenCalledWith({ payer: 'b', receiver: 'me', amount_minor: 35000, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), note: 'cash' })
    expect(onClose).toHaveBeenCalled()
  })
  it('refuses a zero amount and the same person twice, and saves nothing', async () => {
    const { save } = setup()
    await userEvent.clear(screen.getByLabelText('Amount (₱)'))
    await userEvent.type(screen.getByLabelText('Amount (₱)'), '0')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(screen.getByRole('alert').textContent).toBe('Amount must be greater than zero.')
    await userEvent.selectOptions(screen.getByLabelText('Who receives'), 'b')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(screen.getByRole('alert').textContent).toBe('Choose two different people.')
    expect(save).not.toHaveBeenCalled()
  })
  it('a member who is neither side is told only the owner can do that', async () => {
    const { save } = setup()
    await userEvent.selectOptions(screen.getByLabelText('Who receives'), 'c')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(screen.getByRole('alert').textContent).toMatch(/only record a settlement you pay or receive/)
    expect(save).not.toHaveBeenCalled()
  })
  it('the owner may record one between two others', async () => {
    const { save } = setup({ isOwner: true })
    await userEvent.selectOptions(screen.getByLabelText('Who receives'), 'c')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ payer: 'b', receiver: 'c' }))
  })
  it('shows a refusal from the server and stays open', async () => {
    const { onClose } = setup({ save: vi.fn().mockRejectedValue(new Error('Could not record the settlement. Please try again.')) })
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not record the settlement. Please try again.')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('Balances view', () => {
  const baseline: SplitBaseline = {
    expenses: [{ id: 't1', type: 'expense', method: 'equal', payer: 'b', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'b', amount_minor: 5000 }] }, { id: 't2', type: 'expense', method: 'exact', payer: 'me', shares: [{ user_id: 'c', amount_minor: 2000 }] }],
    settlements: [{ id: 's1', payer_user_id: 'c', receiver_user_id: 'me', amount_minor: 500, date: '2026-11-03', note: 'lunch', created_by: 'c', created_at: 'x' }],
  }
  beforeEach(() => {
    offline.online = true
    offline.items = []
    members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
    catNames.current = null
    service.baseline.mockReset().mockResolvedValue(baseline)
    service.record.mockReset().mockResolvedValue(undefined)
    service.remove.mockReset().mockResolvedValue(undefined)
  })
  const open = (w = wallet(), initial?: SplitBaseline) => render(<BalancesView wallet={w} userId="me" initial={initial} confirmed={[]} onBack={() => {}} />)

  it('shows every member\'s net, the suggested payments with Settle up, and the settlements', async () => {
    open()
    expect(await screen.findByText('Bella')).toBeTruthy()
    const list = screen.getAllByRole('list')[0]!
    expect(within(list).getByText('You').parentElement!.textContent).toMatch(/owes\s*₱35\.00/) // Alice: owes 50 to Bella, is owed 20 by Charlie, minus the 5 Charlie paid back
    expect(screen.getByText('Charlie').parentElement!.textContent).toMatch(/owes\s*₱15\.00/)
    expect(screen.getByText('Bella').parentElement!.textContent).toMatch(/is owed\s*₱50\.00/)
    expect(screen.getAllByRole('button', { name: 'Settle up' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Charlie paid you/).length).toBeGreaterThan(0)
    expect(screen.getByText(/lunch/)).toBeTruthy()
  })
  it('Settle up opens the dialog prefilled and records through the service', async () => {
    open()
    await screen.findByText('Bella')
    await userEvent.click(screen.getAllByRole('button', { name: 'Settle up' })[0]!)
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(service.record).toHaveBeenCalledWith('w1', expect.objectContaining({ amount_minor: expect.any(Number) }))
  })
  it('deletes a settlement after a confirmation, only where allowed', async () => {
    open()
    await screen.findByText('Bella')
    await userEvent.click(screen.getByRole('button', { name: /Delete the settlement of ₱5\.00/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect(service.remove).toHaveBeenCalledWith('s1')
  })
  it('a member sees no delete on another member\'s settlement, and Settle up only on payments they are part of', async () => {
    open(wallet({ role: 'member' }))
    await screen.findByText('Bella')
    expect(screen.queryByRole('button', { name: /Delete the settlement/ })).toBeNull()
    for (const b of within(screen.getByRole('region', { name: 'Suggested payments' })).getAllByRole('button', { name: 'Settle up' })) expect(b.closest('li')!.textContent).toMatch(/You pay|pays you/)
  })
  it('says All settled up when every net is zero, and the pending note when outbox items count', async () => {
    service.baseline.mockResolvedValue({ expenses: [], settlements: [] })
    open()
    expect(await screen.findByText('All settled up')).toBeTruthy()
    cleanup()
    offline.items = [{ id: 'n1', op: 'CREATE', wallet_id: 'w1', user_id: 'me', status: 'PENDING', attempt_count: 0, last_error: null, expected_version: null, mutation_id: null, base: null, seq: 1, created_at: 'x', payload: { type: 'expense', account_id: 'a', destination_account_id: null, category_id: 'c', amount_minor: 1000, date: '2026-11-01', note: null, paid_by_user_id: 'me', split: { method: 'exact', shares: [{ user_id: 'b', amount_minor: 1000 }] } } }]
    open()
    expect(await screen.findByText('Includes changes not yet synced')).toBeTruthy()
  })
  it('offline it shows the saved balances read-only: settling and deleting are disabled and say why', async () => {
    offline.online = false
    open(wallet(), baseline)
    expect(await screen.findByText('Bella')).toBeTruthy()
    expect(screen.getByText('Recording or deleting a settlement needs an internet connection.')).toBeTruthy()
    for (const b of screen.getAllByRole('button', { name: 'Settle up' })) expect((b as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: /Delete the settlement/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(service.baseline).not.toHaveBeenCalled()
  })
  it('offline with nothing saved says Balances need a connection, never All settled up', async () => {
    offline.online = false
    open()
    expect(screen.getByText(/Balances need a connection/)).toBeTruthy()
    expect(screen.queryByText('All settled up')).toBeNull()
  })
  it('a former member is listed as Former member with their balance, a deleted account as Deleted account, and neither is suggested a payment from a deleted account', async () => {
    service.baseline.mockResolvedValue({
      expenses: [{ id: 't1', type: 'expense', method: 'exact', payer: 'me', shares: [{ user_id: 'gone', amount_minor: 4000 }, { user_id: null, amount_minor: 1000 }] }],
      settlements: [],
    })
    open()
    expect((await screen.findAllByText(/Former member/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Deleted account/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Former member')[0]!.closest('li')!.textContent).toMatch(/owes\s*₱40\.00/)
    expect(screen.getByText(/Former member pays you ₱40\.00/)).toBeTruthy()
    expect(screen.queryByText(/Deleted account pays/)).toBeNull()
  })
  it('shows the load error with Retry when the server cannot be read and nothing is saved', async () => {
    service.baseline.mockRejectedValue(new Error('Could not load balances. Please try again.'))
    open()
    expect(await screen.findByText('Could not load balances. Please try again.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })
})

describe('Balances view: pairwise debts', () => {
  const baseline: SplitBaseline = {
    expenses: [
      { id: 't1', type: 'expense', method: 'exact', payer: 'b', date: '2026-11-05', note: 'Groceries', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'b', amount_minor: 5000 }] },
      { id: 't2', type: 'expense', method: 'exact', payer: 'me', date: '2026-11-02', category_id: 'cat1', shares: [{ user_id: 'c', amount_minor: 2000 }] },
      { id: 't3', type: 'expense', method: 'exact', payer: 'me', date: '2026-11-01', shares: [{ user_id: 'b', amount_minor: 1000 }] },
      { id: 't4', type: 'expense', method: 'exact', payer: 'b', date: '2026-11-06', note: 'Taxi', shares: [{ user_id: 'c', amount_minor: 700 }] },
      { id: 't5', type: 'expense', method: 'exact', payer: 'c', date: '2026-11-07', note: 'Snacks', shares: [{ user_id: 'b', amount_minor: 300 }] },
    ],
    settlements: [{ id: 's1', payer_user_id: 'c', receiver_user_id: 'me', amount_minor: 500, date: '2026-11-03', note: null, created_by: 'c', created_at: 'x' }],
  }
  beforeEach(() => {
    offline.online = true
    offline.items = []
    members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
    catNames.current = new Map([['cat1', 'Food']])
    service.baseline.mockReset().mockResolvedValue(baseline)
    service.record.mockReset().mockResolvedValue(undefined)
  })
  const open = (w = wallet(), b: SplitBaseline = baseline) => {
    service.baseline.mockResolvedValue(b)
    return render(<BalancesView wallet={w} userId="me" confirmed={[]} onBack={() => {}} />)
  }
  const mineList = () => within(screen.getByRole('region', { name: 'Between you and…' }))
  const rowOf = (text: string) => screen.getByText(text).closest('li')!

  it('lists your own pairs first, largest first, and the others in a collapsed section', async () => {
    open()
    expect(await screen.findByText('You owe Bella ₱40.00')).toBeTruthy()
    expect(mineList().getAllByRole('listitem', { name: '' }).filter((li) => li.classList.contains('pair-row')).map((li) => li.querySelector('summary')!.textContent)).toEqual(['You owe Bella ₱40.00', 'Charlie owes you ₱15.00'])
    const others = screen.getByText('Between others').closest('details')!
    expect(others.open).toBe(false)
    expect(within(others).getByText('Charlie owes Bella ₱4.00')).toBeTruthy()
    expect(mineList().queryByText('Charlie owes Bella ₱4.00')).toBeNull()
  })
  it('says Nothing open when a section has no pairs', async () => {
    open(wallet(), { expenses: [], settlements: [] })
    expect(await screen.findByText('All settled up')).toBeTruthy()
    expect(screen.getAllByText('Nothing open')).toHaveLength(2)
  })
  it('Settle up shows to the owner on every pair, to a member only on their own, and never with a deleted account', async () => {
    const view = open()
    await screen.findByText('You owe Bella ₱40.00')
    for (const t of ['You owe Bella ₱40.00', 'Charlie owes you ₱15.00', 'Charlie owes Bella ₱4.00']) expect(within(rowOf(t)).getByRole('button', { name: 'Settle up' })).toBeTruthy()
    view.unmount()
    open(wallet({ role: 'member' }))
    await screen.findByText('You owe Bella ₱40.00')
    expect(within(rowOf('You owe Bella ₱40.00')).getByRole('button', { name: 'Settle up' })).toBeTruthy()
    expect(within(rowOf('Charlie owes you ₱15.00')).getByRole('button', { name: 'Settle up' })).toBeTruthy()
    expect(within(rowOf('Charlie owes Bella ₱4.00')).queryByRole('button', { name: 'Settle up' })).toBeNull()
    cleanup()
    open(wallet(), { expenses: [{ id: 'd1', type: 'expense', method: 'exact', payer: 'me', shares: [{ user_id: null, amount_minor: 1000 }] }], settlements: [] })
    expect(await screen.findByText('Deleted account owes you ₱10.00')).toBeTruthy()
    expect(within(rowOf('Deleted account owes you ₱10.00')).queryByRole('button', { name: 'Settle up' })).toBeNull()
  })
  it('labels a former member in a pair like the net list', async () => {
    open(wallet(), { expenses: [{ id: 'g1', type: 'expense', method: 'exact', payer: 'gone', shares: [{ user_id: 'me', amount_minor: 1200 }] }], settlements: [] })
    expect(await screen.findByText('You owe Former member ₱12.00')).toBeTruthy()
  })
  it('Settle up opens the dialog with the debtor paying the creditor the pair amount, and records it', async () => {
    open()
    await screen.findByText('Charlie owes you ₱15.00')
    await userEvent.click(within(rowOf('Charlie owes you ₱15.00')).getByRole('button', { name: 'Settle up' }))
    expect((screen.getByLabelText('Who pays') as HTMLSelectElement).value).toBe('c')
    expect((screen.getByLabelText('Who receives') as HTMLSelectElement).value).toBe('me')
    expect((screen.getByLabelText('Amount (₱)') as HTMLInputElement).value).toBe('15.00')
    await userEvent.click(screen.getByRole('button', { name: 'Record settlement' }))
    expect(service.record).toHaveBeenCalledWith('w1', expect.objectContaining({ payer: 'c', receiver: 'me', amount_minor: 1500 }))
  })
  it('Settle up is disabled offline, like the suggested payments', async () => {
    offline.online = false
    service.baseline.mockResolvedValue(baseline)
    render(<BalancesView wallet={wallet()} userId="me" initial={baseline} confirmed={[]} onBack={() => {}} />)
    await screen.findByText('You owe Bella ₱40.00')
    expect((within(rowOf('You owe Bella ₱40.00')).getByRole('button', { name: 'Settle up' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('the detail lists only that pair\'s expenses and settlements, newest first, with note, category or Split expense', async () => {
    open()
    await screen.findByText('Charlie owes you ₱15.00')
    const charlie = rowOf('Charlie owes you ₱15.00')
    const lines = within(charlie).getAllByRole('listitem').map((li) => li.textContent)
    expect(lines).toEqual(['Charlie paid you ₱5.003 Nov 2026', "2 Nov 2026 · FoodCharlie's share · Charlie owes you ₱20.00"])
    expect(within(charlie).queryByText(/Taxi|Snacks|Groceries/)).toBeNull()
    const bella = within(rowOf('You owe Bella ₱40.00')).getAllByRole('listitem').map((li) => li.textContent)
    expect(bella).toEqual(["5 Nov 2026 · GroceriesYour share · You owe Bella ₱50.00", "1 Nov 2026 · Split expenseBella's share · Bella owes you ₱10.00"])
  })
  it('without category names (or an old snapshot without notes) the detail says Split expense', async () => {
    catNames.current = null
    const old: SplitBaseline = { expenses: [{ id: 't2', type: 'expense', method: 'exact', payer: 'me', shares: [{ user_id: 'c', amount_minor: 2000 }] }], settlements: [] }
    open(wallet(), old)
    await screen.findByText('Charlie owes you ₱20.00')
    expect(within(rowOf('Charlie owes you ₱20.00')).getByText('Split expense')).toBeTruthy()
  })
})

describe('Balances card', () => {
  const show = (card: Parameters<typeof BalancesCard>[0]['card']) => {
    const onOpen = vi.fn()
    render(<BalancesCard card={card} onOpen={onOpen} />)
    return onOpen
  }
  it('says what the user owes, is owed, or that all is settled', () => {
    show({ kind: 'position', position: { state: 'owes', amount: 12345 }, pending: false })
    expect(screen.getByText('You owe ₱123.45')).toBeTruthy()
    cleanup()
    show({ kind: 'position', position: { state: 'owed', amount: 500 }, pending: false })
    expect(screen.getByText('You are owed ₱5.00')).toBeTruthy()
    cleanup()
    show({ kind: 'position', position: { state: 'settled' }, pending: false })
    expect(screen.getByText('All settled up')).toBeTruthy()
    expect(screen.queryByText('Includes changes not yet synced.')).toBeNull()
  })
  it('notes pending changes and opens the Balances view', async () => {
    const onOpen = show({ kind: 'position', position: { state: 'owed', amount: 500 }, pending: true })
    expect(screen.getByText(/Includes changes not yet synced/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'View balances' }))
    expect(onOpen).toHaveBeenCalled()
  })
  it('a snapshot without balances says Balances need a connection, never All settled up', () => {
    show({ kind: 'needs-connection' })
    expect(screen.getByText('Balances need a connection')).toBeTruthy()
    expect(screen.queryByText('All settled up')).toBeNull()
  })
  it('renders nothing when hidden', () => {
    const { container } = render(<BalancesCard card={{ kind: 'hidden' }} onOpen={() => {}} />)
    expect(container.textContent).toBe('')
  })
})

describe('Split income', () => {
  const incomeBaseline: SplitBaseline = {
    expenses: [
      { id: 'i1', type: 'income', method: 'exact', payer: 'b', date: '2026-11-05', shares: [{ user_id: 'me', amount_minor: 5000 }, { user_id: 'b', amount_minor: 5000 }] },
      { id: 'i2', type: 'income', method: 'exact', payer: 'me', date: '2026-11-03', note: 'Rent share', shares: [{ user_id: 'b', amount_minor: 1000 }] },
      { id: 'e1', type: 'expense', method: 'exact', payer: 'me', date: '2026-11-01', category_id: 'cat1', shares: [{ user_id: 'b', amount_minor: 300 }] },
    ],
    settlements: [],
  }
  const openView = (b: SplitBaseline) => {
    offline.online = true
    offline.items = []
    members.current = [member('me', 'Alice', 'owner'), member('b', 'Bella'), member('c', 'Charlie')]
    catNames.current = new Map([['cat1', 'Food']])
    service.baseline.mockReset().mockResolvedValue(b)
    return render(<BalancesView wallet={wallet()} userId="me" confirmed={[]} onBack={() => {}} />)
  }
  it('the pair detail marks an income and names it "Split income", with the income direction (the receiver owes)', async () => {
    openView(incomeBaseline)
    // Bella received 100 and Alice has 50 of it: Bella owes Alice 50. Alice received 100 with 10 for Bella: Alice owes Bella 10. Alice paid 3 for Bella: Bella owes Alice 3.
    const pair = await screen.findByText('Bella owes you ₱43.00')
    const lines = within(pair.closest('li')!).getAllByRole('listitem').map((li) => li.textContent)
    expect(lines).toEqual(["5 Nov 2026 · Split income IncomeYour share · Bella owes you ₱50.00", "3 Nov 2026 · Rent share IncomeBella's share · You owe Bella ₱10.00", "1 Nov 2026 · FoodBella's share · Bella owes you ₱3.00"])
    expect(within(pair.closest('li')!).getAllByText('Income')).toHaveLength(2)
  })
  it('the net list uses the opposite direction for an income: the receiver owes', async () => {
    openView({ expenses: [incomeBaseline.expenses[0]!], settlements: [] })
    expect(await screen.findByText('Bella owes you ₱50.00')).toBeTruthy()
  })
  it('a saved baseline without transaction types needs a connection offline, never a position', async () => {
    offline.online = false
    members.current = [member('me', 'Alice', 'owner')]
    render(<BalancesView wallet={wallet()} userId="me" initial={{ expenses: [{ id: 'x', method: 'exact', payer: 'b', shares: [{ user_id: 'me', amount_minor: 100 }] }], settlements: [] }} confirmed={[]} onBack={() => {}} />)
    expect(await screen.findByText(/Balances need a connection/)).toBeTruthy()
    expect(screen.queryByText(/All settled up/)).toBeNull()
  })
  it('the Split section says the receiver owes the others, and takes the leftover', () => {
    render(<Harness amount="100.01" payer="me" people={[A, B]} />)
    expect(screen.queryByText(/The person who received this owes the others/)).toBeNull()
    cleanup()
    const Income = () => {
      const [s, setS] = useState<SplitFormState>(initialSplitState({ defaultEqual: true, existing: null, people: [A, B] }))
      return <SplitSection state={s} onChange={setS} amount={parseMinorStrict('100.01')} payerId="me" people={[A, B]} labels={labels} existing={null} income />
    }
    render(<Income />)
    expect(screen.getByText('The person who received this owes the others their shares.')).toBeTruthy()
    expect(screen.getByText(/Leftover centavos go to the person who received it/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(/₱0\.01 left over goes to .+ \(who received it\)\./)
  })
})
