// Wishlist (spec 9.4): the pure rules. Status edges, Funded with pending items, work-time rounding, the hint, the form and the labels.
import { describe, expect, it } from 'vitest'
import type { Account } from '../accounts/account'
import type { OutboxItem, OutboxStatus } from '../offline/outbox/outbox'
import type { NewTransaction, TransactionRow } from '../transactions/transaction'
import {
  ASK_LATER_DAYS, askLaterDate, wishlistCard, blankItem, boughtIds, canManageItem, capabilities, coversLeft, FORMER_ITEM, fundingChoices, hasLinked, isWishlistPrefill, itemFigures, itemStatus, linkedTransferError, linkedView, parseItem,
  prefillNote, prefillTitle, sectionItems, wishlistKey, parseLink, linkTarget, parsePrice, blankPrice, priceSummary, canDeletePrice, priceAsTarget, cardActions, type PriceCheck, wishlistMarker, wishlistPrefill, withWishlistLink, workTime, workTimeText, type IncomeDeclaration, type ItemInput, type WishlistItem,
} from './wishlist'

const FUND = 'acc-fund' // the item's funding account
const SRC = 'acc-src'
const item = (o: Partial<WishlistItem> = {}): WishlistItem => ({
  id: 'i1', wallet_id: 'w1', created_by: 'u1', name: 'Laptop', target_minor: 100000, funding_account_id: FUND, category_id: 'cat1', target_date: null, wait_until: null, note: null, decision: 'planned', created_at: 'x', ...o,
})
const row = (o: Partial<TransactionRow> & { id: string }): TransactionRow => ({
  type: 'transfer', amount_minor: 10000, account_id: SRC, destination_account_id: FUND, category_id: null, date: '2026-11-01', note: null, created_by: 'u1', paid_by_user_id: null, version: 1, wishlist_item_id: 'i1', ...o,
})
const queued = (id: string, payload: Partial<NewTransaction>, status: OutboxStatus = 'PENDING'): OutboxItem => ({
  seq: 1, id, op: 'CREATE', expected_version: null, mutation_id: null, base: null, user_id: 'u1', wallet_id: 'w1', created_at: 'x', status, attempt_count: 0, last_error: null,
  payload: { type: 'transfer', account_id: SRC, destination_account_id: FUND, category_id: null, amount_minor: 10000, date: '2026-11-01', note: null, wishlist_item_id: 'i1', ...payload },
})

describe('status', () => {
  const waiting = (wait_until: string | null) => ({ decision: 'waiting' as const, wait_until })
  it('waiting until a later day is Waiting; the wait-until day itself and earlier ask again', () => {
    expect(itemStatus(waiting('2026-12-06'), false, '2026-12-05')).toBe('waiting') // tomorrow
    expect(itemStatus(waiting('2026-12-05'), false, '2026-12-05')).toBe('still_want') // today
    expect(itemStatus(waiting('2026-12-04'), false, '2026-12-05')).toBe('still_want') // yesterday
    expect(itemStatus(waiting(null), false, '2026-12-05')).toBe('still_want')
  })
  it('planned and cancelled follow the decision; a purchase wins over every decision', () => {
    expect(itemStatus({ decision: 'planned', wait_until: null }, false, '2026-12-05')).toBe('planned')
    expect(itemStatus({ decision: 'cancelled', wait_until: null }, false, '2026-12-05')).toBe('cancelled')
    for (const decision of ['waiting', 'planned', 'cancelled'] as const) expect(itemStatus({ decision, wait_until: '2027-01-01' }, true, '2026-12-05')).toBe('bought')
  })
  it('a planned item keeps its status whatever an old wait-until says', () => {
    expect(itemStatus({ decision: 'planned', wait_until: '2030-01-01' }, false, '2026-12-05')).toBe('planned')
  })
})

describe('Funded, Left and progress', () => {
  const figures = (rows: Partial<TransactionRow>[], target = 100000) =>
    itemFigures(item({ target_minor: target }), rows.map((r, i) => row({ id: `t${i}`, ...r })))
  it('0%: nothing linked', () => expect(figures([])).toEqual({ funded: 0, left: 100000, percent: 0, complete: false }))
  it('partial: transfers into the funding account add up, transfers out subtract', () => {
    expect(figures([{ amount_minor: 30000 }, { amount_minor: 20000 }, { amount_minor: 10000, account_id: FUND, destination_account_id: SRC }])).toEqual({ funded: 40000, left: 60000, percent: 40, complete: false })
  })
  it('exactly 100%: Left is zero and it counts as funded', () => expect(figures([{ amount_minor: 100000 }])).toEqual({ funded: 100000, left: 0, percent: 100, complete: true }))
  it('over 100%: Left stays zero, the percentage is not capped in the figures', () => expect(figures([{ amount_minor: 150000 }])).toEqual({ funded: 150000, left: 0, percent: 150, complete: true }))
  it('never below zero: withdrawing more than was added shows 0', () => {
    expect(figures([{ amount_minor: 50000, account_id: FUND, destination_account_id: SRC }])).toMatchObject({ funded: 0, left: 100000, percent: 0 })
  })
  it('only the item\'s own funding account counts: a transfer edited to other accounts, another item, or an expense does not', () => {
    expect(figures([{ destination_account_id: 'other' }, { wishlist_item_id: 'i2' }, { type: 'expense', account_id: FUND, destination_account_id: null }]).funded).toBe(0)
  })
  it('an item without a funding account has nothing funded', () => {
    expect(itemFigures(item({ funding_account_id: null }), [row({ id: 't' })]).funded).toBe(0)
  })
  it('percentage is integer-exact for large amounts', () => {
    const f = itemFigures(item({ target_minor: 9007199254740991 }), [row({ id: 't', amount_minor: 4503599627370495 })])
    expect(f.percent).toBe(49)
    expect(itemFigures(item({ target_minor: 3 }), [row({ id: 't', amount_minor: 1 })]).percent).toBe(33)
  })
})

describe('linked transactions: server rows plus the outbox', () => {
  it('a pending fund counts at once; a BLOCKED one never counts for Funded but stays listed', () => {
    const v = linkedView([row({ id: 's1', amount_minor: 20000 })], [queued('p1', { amount_minor: 10000 }), queued('p2', { amount_minor: 99999 }, 'BLOCKED')])
    expect(itemFigures(item(), v.counted).funded).toBe(30000)
    expect(v.listed.map((t) => t.id).sort()).toEqual(['p1', 'p2', 's1'])
  })
  it('PENDING, SYNCING, FAILED count; the same id already on the server is counted once', () => {
    for (const status of ['PENDING', 'SYNCING', 'FAILED'] as const) expect(itemFigures(item(), linkedView([], [queued('p', {}, status)]).counted).funded).toBe(10000)
    expect(itemFigures(item(), linkedView([row({ id: 'p' })], [queued('p', {})]).counted).funded).toBe(10000)
  })
  it('editing or deleting a linked transfer changes Funded (server rows overlaid by pending UPDATE / DELETE)', () => {
    const server = [row({ id: 's1', amount_minor: 20000, version: 3 })]
    const edit: OutboxItem = { ...queued('s1', { amount_minor: 5000 }), op: 'UPDATE', expected_version: 3, base: server[0]! }
    const del: OutboxItem = { ...queued('s1', {}), op: 'DELETE', expected_version: 3, base: server[0]!, payload: null }
    expect(itemFigures(item(), linkedView(server, [edit]).counted).funded).toBe(5000)
    expect(itemFigures(item(), linkedView(server, [del]).counted).funded).toBe(0)
  })
  it('rows without a link are ignored', () => {
    expect(linkedView([row({ id: 'x', wishlist_item_id: null })], []).listed).toEqual([])
  })
})

describe('bought: a server purchase or an outbox item in any status', () => {
  const purchase = (o: Partial<NewTransaction> = {}) => ({ type: 'expense' as const, account_id: FUND, destination_account_id: null, category_id: 'cat1', ...o })
  it('a server expense with the link is the purchase; a transfer is not', () => {
    expect(boughtIds(linkedView([row({ id: 's', type: 'expense', destination_account_id: null })], [])).has('i1')).toBe(true)
    expect(boughtIds(linkedView([row({ id: 's' })], [])).size).toBe(0)
  })
  it('every outbox status counts, BLOCKED and CONFLICT included, so it is not bought twice on this device', () => {
    for (const status of ['PENDING', 'SYNCING', 'FAILED', 'BLOCKED', 'CONFLICT'] as const) expect(boughtIds(linkedView([], [queued('p', purchase(), status)])).has('i1'), status).toBe(true)
  })
  it('dismissing a BLOCKED item restores the server state (not bought)', () => {
    expect(boughtIds(linkedView([], [queued('p', purchase(), 'BLOCKED')])).has('i1')).toBe(true)
    expect(boughtIds(linkedView([], [])).has('i1')).toBe(false)
  })
  it('a pending delete of the purchase makes the item open again', () => {
    const server = [row({ id: 's', type: 'expense', destination_account_id: null, version: 2 })]
    const del: OutboxItem = { ...queued('s', {}), op: 'DELETE', expected_version: 2, base: server[0]!, payload: null }
    expect(boughtIds(linkedView(server, [del])).has('i1')).toBe(false)
  })
})

describe('work time', () => {
  // income 20,800.00 a month and 40 h a week: 2,080,000 x 12 / 52 / 40 = 12,000 minor per hour, so the arithmetic is exact
  const d: IncomeDeclaration = { net_monthly_income_minor: 2080000, work_hours_per_week: 40 }
  const text = (amount: number, decl = d) => workTimeText(workTime(amount, decl))
  it('no declaration shows nothing', () => {
    expect(workTime(1000, null)).toEqual({ kind: 'none' })
    expect(workTime(1000, { net_monthly_income_minor: null, work_hours_per_week: 40 })).toEqual({ kind: 'none' })
    expect(text(1000, { net_monthly_income_minor: null, work_hours_per_week: null })).toBeNull()
  })
  it('below one hour is "less than 1 work hour"; exactly one hour is 1', () => {
    expect(text(11999)).toBe('less than 1 work hour')
    expect(text(1)).toBe('less than 1 work hour')
    expect(text(12000)).toBe('≈ 1 work hour')
  })
  it('whole hours round to the nearest, half up', () => {
    expect(text(17999)).toBe('≈ 1 work hour') // 1.49
    expect(text(18000)).toBe('≈ 2 work hours') // 1.5
    expect(text(168000)).toBe('≈ 14 work hours')
  })
  it('from one full work week it adds weeks to one decimal', () => {
    expect(text(12000 * 39)).toBe('≈ 39 work hours')
    expect(text(12000 * 40)).toBe('≈ 1.0 work weeks (40 h)')
    expect(text(12000 * 60)).toBe('≈ 1.5 work weeks (60 h)')
    expect(text(12000 * 40 * 12 + 1)).toBe('≈ 12.0 work weeks (480 h)')
  })
  it('hours default to 40 when not declared, and a 45 hour week changes the rate and the week', () => {
    expect(text(12000 * 60, { net_monthly_income_minor: 2080000, work_hours_per_week: null })).toBe('≈ 1.5 work weeks (60 h)')
    // 45 h/week: hourly = 2,080,000 x 12 / 52 / 45 = 10,666.67; 60 h of that is 640,000
    expect(text(640000, { net_monthly_income_minor: 2080000, work_hours_per_week: 45 })).toBe('≈ 1.3 work weeks (60 h)')
  })
  it('large figures stay exact and are grouped', () => {
    expect(text(9007199254740991, { net_monthly_income_minor: 1, work_hours_per_week: 80 })).toContain(',')
    expect(workTime(9007199254740991, { net_monthly_income_minor: 9007199254740991, work_hours_per_week: 1 })).toMatchObject({ kind: 'weeks', weeks: '4.3', hours: '4' })
  })
})

describe('Total Balance hint', () => {
  const it1 = { wallet_id: 'w1' }
  it('shows at and above the amount left, not below', () => {
    expect(coversLeft(it1, 50000, 50000)).toBe(true)
    expect(coversLeft(it1, 50000, 50001)).toBe(true)
    expect(coversLeft(it1, 50000, 49999)).toBe(false)
  })
  it('never for a private item, a funded item (nothing left) or an unknown balance', () => {
    expect(coversLeft({ wallet_id: null }, 50000, 99999999)).toBe(false)
    expect(coversLeft(it1, 0, 99999999)).toBe(false)
    expect(coversLeft(it1, 50000, null)).toBe(false)
  })
})

describe('add / edit form', () => {
  const ok = (o: Partial<ItemInput> = {}, today = '2026-12-05') => parseItem({ ...blankItem(), name: 'Laptop', target: '25000', ...o }, today)
  it('a private item with no wait is planned', () => {
    expect(ok()).toEqual({ ok: true, value: { wallet_id: null, name: 'Laptop', target_minor: 2500000, funding_account_id: null, category_id: null, target_date: null, note: null, link: null, decision: 'planned', wait_until: null } })
  })
  it('quick waits start waiting from the device date', () => {
    expect(ok({ wait: '1' })).toMatchObject({ value: { decision: 'waiting', wait_until: '2026-12-06' } })
    expect(ok({ wait: '7' })).toMatchObject({ value: { wait_until: '2026-12-12' } })
    expect(ok({ wait: '30' })).toMatchObject({ value: { wait_until: '2027-01-04' } })
    expect(ok({ wait: 'custom', waitDate: '2026-12-25' })).toMatchObject({ value: { decision: 'waiting', wait_until: '2026-12-25' } })
  })
  it('a custom wait needs a real date that is not in the past; keeping leaves the decision alone', () => {
    expect(ok({ wait: 'custom', waitDate: '' }).ok).toBe(false)
    expect(ok({ wait: 'custom', waitDate: '2026-12-04' }).ok).toBe(false)
    expect(ok({ wait: 'custom', waitDate: '2026-12-05' }).ok).toBe(true)
    const kept = ok({ wait: 'keep' })
    expect(kept.ok && 'decision' in kept.value).toBe(false)
  })
  it('validates name, amount, wallet rules, date and note', () => {
    expect(ok({ name: '  ' }).ok).toBe(false)
    expect(ok({ name: 'x'.repeat(81) }).ok).toBe(false)
    expect(ok({ name: 'x'.repeat(80) }).ok).toBe(true)
    for (const target of ['', '0', '-5', 'abc', '1.234', '90071992547409.92']) expect(ok({ target }).ok, target).toBe(false)
    expect(ok({ walletId: '', fundingAccountId: 'a1' }).ok).toBe(false)
    expect(ok({ walletId: '', categoryId: 'c1' }).ok).toBe(false)
    expect(ok({ walletId: 'w1', fundingAccountId: 'a1', categoryId: 'c1' })).toMatchObject({ value: { wallet_id: 'w1', funding_account_id: 'a1', category_id: 'c1' } })
    expect(ok({ targetDate: '2026-02-30' }).ok).toBe(false)
    expect(ok({ note: 'n'.repeat(501) }).ok).toBe(false)
  })
})

describe('Add funds, Withdraw and Mark bought', () => {
  const left = { funded: 40000, left: 60000, percent: 40, complete: false }
  it('Add funds: destination is the funding account and the amount suggestion is what is left', () => {
    expect(wishlistPrefill(item(), 'fund', left, '2026-12-05')).toMatchObject({ mode: 'fund', type: 'transfer', accountId: '', destinationAccountId: FUND, amount: '600.00', wishlistItemId: 'i1' })
  })
  it('Withdraw: source is the funding account', () => {
    expect(wishlistPrefill(item(), 'withdraw', left, '2026-12-05')).toMatchObject({ type: 'transfer', accountId: FUND, destinationAccountId: '' })
  })
  it('Mark bought: an expense with the target, category, funding account and the name as the note', () => {
    expect(wishlistPrefill(item({ name: 'Phone' }), 'buy', left, '2026-12-05')).toMatchObject({ type: 'expense', amount: '1000.00', categoryId: 'cat1', accountId: FUND, note: 'Phone' })
  })
  it('the link is added to the parsed transaction, and the title and note name the item', () => {
    const p = wishlistPrefill(item(), 'fund', left, '2026-12-05')
    expect(withWishlistLink({ type: 'transfer', account_id: SRC, destination_account_id: FUND, category_id: null, amount_minor: 1, date: '2026-12-05', note: null }, p).wishlist_item_id).toBe('i1')
    expect(prefillTitle(p)).toBe('Add funds')
    expect(prefillNote(p)).toContain('Laptop')
    expect(isWishlistPrefill(p)).toBe(true)
    expect(isWishlistPrefill(null)).toBe(false)
  })
  it('the form mirrors the server rule: fund into, withdraw out of the funding account; a purchase is an expense', () => {
    const t = (o: Partial<NewTransaction>) => ({ type: 'transfer' as const, account_id: SRC, destination_account_id: FUND, ...o })
    expect(linkedTransferError({ mode: 'fund', fundingAccountId: FUND }, t({}))).toBeNull()
    expect(linkedTransferError({ mode: 'fund', fundingAccountId: FUND }, t({ destination_account_id: 'x' }))).not.toBeNull()
    expect(linkedTransferError({ mode: 'withdraw', fundingAccountId: FUND }, t({ account_id: FUND, destination_account_id: SRC }))).toBeNull()
    expect(linkedTransferError({ mode: 'withdraw', fundingAccountId: FUND }, t({}))).not.toBeNull()
    expect(linkedTransferError({ mode: 'fund', fundingAccountId: FUND }, { type: 'expense', account_id: SRC, destination_account_id: null })).not.toBeNull()
    expect(linkedTransferError({ mode: 'buy', fundingAccountId: FUND }, { type: 'expense', account_id: SRC, destination_account_id: null })).toBeNull()
    expect(linkedTransferError({ mode: 'buy', fundingAccountId: FUND }, t({}))).not.toBeNull()
  })
})

describe('what an item allows', () => {
  it('fund and buy are hidden for cancelled and bought; withdraw stays', () => {
    expect(capabilities(item(), 'planned', false)).toEqual({ fund: true, withdraw: true, buy: true, needsWallet: false })
    expect(capabilities(item(), 'still_want', false)).toMatchObject({ fund: true, buy: true })
    expect(capabilities(item(), 'cancelled', false)).toEqual({ fund: false, withdraw: true, buy: false, needsWallet: false })
    expect(capabilities(item(), 'bought', false)).toEqual({ fund: false, withdraw: true, buy: false, needsWallet: false })
  })
  it('an archived wallet allows no fund, withdraw or buy', () => {
    expect(capabilities(item(), 'planned', true)).toEqual({ fund: false, withdraw: false, buy: false, needsWallet: false })
  })
  it('without a funding account there is nothing to fund; without a wallet the person assigns one first', () => {
    expect(capabilities(item({ funding_account_id: null }), 'planned', false)).toMatchObject({ fund: false, withdraw: false, buy: true })
    expect(capabilities(item({ wallet_id: null, funding_account_id: null }), 'planned', false)).toMatchObject({ fund: false, withdraw: false, needsWallet: true })
  })
  it('only the creator or the owner manage; a private item is its creator\'s alone; an anonymized item is the owner\'s', () => {
    expect(canManageItem(item(), 'u1', false)).toBe(true)
    expect(canManageItem(item(), 'u2', false)).toBe(false)
    expect(canManageItem(item(), 'u2', true)).toBe(true)
    expect(canManageItem(item({ created_by: null }), 'u2', false)).toBe(false)
    expect(canManageItem(item({ created_by: null }), 'u2', true)).toBe(true)
    expect(canManageItem(item({ wallet_id: null }), 'u1', true)).toBe(true)
    expect(canManageItem(item({ wallet_id: null }), 'u2', true)).toBe(false)
  })
  it('linked transactions (server or outbox) lock the wallet and funding account', () => {
    expect(hasLinked('i1', linkedView([], []))).toBe(false)
    expect(hasLinked('i1', linkedView([row({ id: 's' })], []))).toBe(true)
    expect(hasLinked('i1', linkedView([], [queued('p', {}, 'BLOCKED')]))).toBe(true)
  })
  it('funding accounts are asset accounts only', () => {
    const a = (id: string, type: Account['type']) => ({ id, type }) as Account
    expect(fundingChoices([a('1', 'cash'), a('2', 'credit_card'), a('3', 'bank'), a('4', 'loan'), a('5', 'e_wallet')]).map((x) => x.id)).toEqual(['1', '3', '5'])
  })
})

describe('transaction list labels', () => {
  const names = { i1: 'Laptop' }
  it('a linked transfer reads Wishlist · name, the purchase is marked with the name', () => {
    expect(wishlistMarker({ wishlist_item_id: 'i1', type: 'transfer' }, names)).toBe('Wishlist · Laptop')
    expect(wishlistMarker({ wishlist_item_id: 'i1', type: 'expense' }, names)).toBe('Wishlist purchase · Laptop')
  })
  it('a link to an item that no longer exists reads From a deleted wishlist item', () => {
    expect(wishlistMarker({ wishlist_item_id: 'gone', type: 'transfer' }, names)).toBe(FORMER_ITEM)
    expect(FORMER_ITEM).toBe('From a deleted wishlist item')
  })
  it('an unlinked row has no mark; a snapshot without names never claims an item was deleted', () => {
    expect(wishlistMarker({ wishlist_item_id: null, type: 'expense' }, names)).toBeNull()
    expect(wishlistMarker({ type: 'expense' }, names)).toBeNull()
    expect(wishlistMarker({ wishlist_item_id: 'i1', type: 'transfer' }, undefined)).toBe('Wishlist')
  })
})

describe('sections', () => {
  const r = (name: string, status: Parameters<typeof sectionItems>[0][number]['status'], target_date: string | null = null) => ({ item: { name, target_date }, status })
  it('splits by status and sorts by target date (none last), then name', () => {
    const s = sectionItems([r('B', 'planned', '2027-01-01'), r('A', 'planned', '2027-01-01'), r('Z', 'planned'), r('C', 'planned', '2026-12-01'), r('W', 'waiting'), r('S', 'still_want'), r('X', 'bought'), r('Y', 'cancelled')])
    expect(s.planned.map((x) => x.item.name)).toEqual(['C', 'A', 'B', 'Z'])
    expect(s.waiting.map((x) => x.item.name)).toEqual(['W'])
    expect(s.stillWant.map((x) => x.item.name)).toEqual(['S'])
    expect(s.closed.map((x) => x.item.name).sort()).toEqual(['X', 'Y'])
  })
})

describe('snapshot key', () => {
  it('is per user, so sign-out removes it with the other snapshots', () => expect(wishlistKey('u1')).toBe('u1:wishlist'))
})

describe('Ask me later dates', () => {
  it('offers Tomorrow, 7 and 30 days', () => expect([...ASK_LATER_DAYS]).toEqual([1, 7, 30]))
  it('adds the days to the local date, across month and year ends', () => {
    expect(askLaterDate('2026-12-07', 1)).toBe('2026-12-08')
    expect(askLaterDate('2026-12-07', 7)).toBe('2026-12-14')
    expect(askLaterDate('2026-12-07', 30)).toBe('2027-01-06')
    expect(askLaterDate('2026-12-31', 1)).toBe('2027-01-01')
    expect(askLaterDate('2026-01-30', 30)).toBe('2026-03-01')
    expect(askLaterDate('2028-02-28', 1)).toBe('2028-02-29')
  })
})

describe('Dashboard Wishlist card data', () => {
  const TODAY = '2026-12-07'
  const card = (items: WishlistItem[], linked: TransactionRow[] = [], outbox: OutboxItem[] = []) => wishlistCard({ items, linked }, outbox, 'w1', TODAY)
  it('is null when the wallet has no open item: private, other wallet, bought and cancelled are left out', () => {
    expect(card([])).toBeNull()
    const items = [
      item({ id: 'a', wallet_id: null }),
      item({ id: 'b', wallet_id: 'w2' }),
      item({ id: 'c', decision: 'cancelled' }),
      item({ id: 'd' }),
    ]
    const purchase = row({ id: 'p', type: 'expense', account_id: FUND, destination_account_id: null, wishlist_item_id: 'd' })
    expect(card(items, [purchase])).toBeNull()
  })
  it('counts only the open items of the selected wallet and sums what is left', () => {
    const c = card([item({ id: 'a', target_minor: 100000 }), item({ id: 'b', name: 'Phone', target_minor: 50000 }), item({ id: 'x', wallet_id: 'w2' })], [row({ id: 't', amount_minor: 30000, wishlist_item_id: 'a' })])
    expect(c).toMatchObject({ count: 2, totalLeft: 70000 + 50000, more: 0 })
    expect(c?.shown).toHaveLength(2)
  })
  it('orders Still want it? first, then target date (none last), then name', () => {
    const items = [
      item({ id: 'p1', name: 'Zed', target_date: '2027-01-01' }),
      item({ id: 'p2', name: 'Bag' }),
      item({ id: 'p3', name: 'Ant' }),
      item({ id: 'w', name: 'Wait', decision: 'waiting', wait_until: '2026-12-20', target_date: '2026-12-30' }),
      item({ id: 's', name: 'Still', decision: 'waiting', wait_until: '2026-12-01', target_date: '2028-01-01' }),
    ]
    expect(card(items)?.shown.map((r) => r.item.id)).toEqual(['s', 'w', 'p1'])
    expect(card(items)).toMatchObject({ count: 5, more: 2 })
    expect(card(items.slice(0, 3))?.shown.map((r) => r.item.id)).toEqual(['p1', 'p3', 'p2'])
  })
  it('shows at most three items and counts the rest as more', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => item({ id, name: id }))
    expect(card(items)).toMatchObject({ count: 5, more: 2 })
    expect(card(items)?.shown).toHaveLength(3)
  })
  it('a pending funding transfer raises Funded and lowers Left; a pending purchase removes the item', () => {
    const before = card([item()])
    const funded = card([item()], [], [queued('q1', { amount_minor: 25000 })])
    expect(before?.shown[0]?.figures).toMatchObject({ funded: 0, left: 100000 })
    expect(funded?.shown[0]?.figures).toMatchObject({ funded: 25000, left: 75000 })
    expect(funded?.totalLeft).toBe(75000)
    expect(card([item()], [], [queued('q2', { type: 'expense', account_id: FUND, destination_account_id: null })])).toBeNull()
  })
})

describe('link (spec 9.4)', () => {
  it('accepts https and http, trims, and clears with an empty field', () => {
    expect(parseLink('  https://shop.example.com/bike?id=1 ')).toEqual({ ok: true, value: 'https://shop.example.com/bike?id=1' })
    expect(parseLink('HTTP://shop.example')).toEqual({ ok: true, value: 'HTTP://shop.example' })
    expect(parseLink('   ')).toEqual({ ok: true, value: null })
  })
  it('refuses other schemes, spaces and over 2,000 characters', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x.example', 'shop.example.com', 'https://a b.example', 'https://']) expect(parseLink(bad).ok).toBe(false)
    expect(parseLink(`https://x.example/${'a'.repeat(1982)}`).ok).toBe(true)
    expect(parseLink(`https://x.example/${'a'.repeat(1983)}`)).toEqual({ ok: false, error: 'The link must be 2,000 characters or fewer.' })
  })
  it('the item form carries it', () => {
    const r = parseItem({ ...blankItem(), name: 'Bike', target: '100', link: 'javascript:alert(1)' }, '2026-12-05')
    expect(r.ok).toBe(false)
    expect(parseItem({ ...blankItem(), name: 'Bike', target: '100', link: 'https://x.example' }, '2026-12-05')).toMatchObject({ value: { link: 'https://x.example' } })
  })
  it('renders only a safe http(s) address, shown by its host name', () => {
    expect(linkTarget('https://shop.example.com:8443/a/b?c=1')).toEqual({ href: 'https://shop.example.com:8443/a/b?c=1', host: 'shop.example.com:8443' })
    expect(linkTarget('javascript:alert(1)')).toBeNull()
    expect(linkTarget(' https://x.example')).toBeNull()
    expect(linkTarget(null)).toBeNull()
    expect(linkTarget(undefined)).toBeNull()
  })
})

describe('price history (spec 9.4)', () => {
  const TODAY = '2026-12-09'
  const price = (o: Partial<PriceCheck> & { id: string }): PriceCheck => ({ item_id: 'i1', created_by: 'u1', price_minor: 100000, seen_on: '2026-12-01', note: null, created_at: '2026-12-01T10:00:00Z', ...o })
  it('parses amount, date and note', () => {
    expect(parsePrice('i1', { amount: '1499.50', seenOn: TODAY, note: '  Shop  ' }, TODAY)).toEqual({ ok: true, value: { item_id: 'i1', price_minor: 149950, seen_on: TODAY, note: 'Shop' } })
    expect(parsePrice('i1', { ...blankPrice(TODAY), amount: '0' }, TODAY)).toEqual({ ok: false, error: 'The price must be greater than zero.' })
    expect(parsePrice('i1', { ...blankPrice(TODAY), amount: 'abc' }, TODAY).ok).toBe(false)
    expect(parsePrice('i1', { amount: '10', seenOn: '2026-12-10', note: '' }, TODAY)).toEqual({ ok: false, error: 'The date seen cannot be in the future.' })
    expect(parsePrice('i1', { amount: '10', seenOn: '', note: '' }, TODAY).ok).toBe(false)
    expect(parsePrice('i1', { amount: '10', seenOn: TODAY, note: 'x'.repeat(81) }, TODAY).ok).toBe(false)
    expect(parsePrice('i1', { amount: '10', seenOn: TODAY, note: 'x'.repeat(80) }, TODAY).ok).toBe(true)
    expect(blankPrice(TODAY)).toEqual({ amount: '', seenOn: TODAY, note: '' })
  })
  it('latest is the newest seen date, a tie goes to the last logged; lowest only with two or more', () => {
    expect(priceSummary(undefined, 'i1')).toEqual({ entries: [], latest: null, lowest: null })
    const one = priceSummary([price({ id: 'a' })], 'i1')
    expect([one.latest?.id, one.lowest]).toEqual(['a', null])
    const all = [
      price({ id: 'a', seen_on: '2026-12-05', price_minor: 90000, created_at: '2026-12-05T08:00:00Z' }),
      price({ id: 'b', seen_on: '2026-12-05', price_minor: 95000, created_at: '2026-12-06T08:00:00Z' }), // same day, logged later
      price({ id: 'c', seen_on: '2026-12-07', price_minor: 99000, created_at: '2026-12-04T08:00:00Z' }), // newest seen, logged earliest
      price({ id: 'd', seen_on: '2026-11-01', price_minor: 80000 }),
      price({ id: 'x', item_id: 'other', price_minor: 1 }),
    ]
    const s = priceSummary(all, 'i1')
    expect(s.entries.map((p) => p.id)).toEqual(['c', 'b', 'a', 'd'])
    expect(s.latest?.id).toBe('c')
    expect(s.lowest).toBe(80000)
  })
  it('delete: the logger, or whoever may manage the item', () => {
    expect(canDeletePrice({ created_by: 'u1' }, 'u1', false)).toBe(true)
    expect(canDeletePrice({ created_by: 'u2' }, 'u1', false)).toBe(false)
    expect(canDeletePrice({ created_by: null }, 'u1', false)).toBe(false)
    expect(canDeletePrice({ created_by: null }, 'u1', true)).toBe(true)
  })
  it('Use as target fills the edit form with that price and keeps the rest', () => {
    const f = priceAsTarget(item({ link: 'https://x.example' }), { price_minor: 89950 })
    expect(f).toMatchObject({ name: 'Laptop', target: '899.50', link: 'https://x.example', wait: 'keep' })
  })
})

describe('Dashboard card actions (spec 9.4)', () => {
  it('Still want it? decides; Waiting and Planned fund and buy in an active wallet', () => {
    expect(cardActions(item(), 'still_want', false)).toEqual({ decide: true, fund: false, buy: false })
    expect(cardActions(item(), 'planned', false)).toEqual({ decide: false, fund: true, buy: true })
    expect(cardActions(item(), 'waiting', false)).toEqual({ decide: false, fund: true, buy: true })
  })
  it('no Add funds without a funding account; nothing in an archived wallet; nothing for bought or cancelled', () => {
    expect(cardActions(item({ funding_account_id: null }), 'planned', false)).toEqual({ decide: false, fund: false, buy: true })
    expect(cardActions(item(), 'planned', true)).toEqual({ decide: false, fund: false, buy: false })
    expect(cardActions(item(), 'bought', false)).toEqual({ decide: false, fund: false, buy: false })
    expect(cardActions(item(), 'cancelled', false)).toEqual({ decide: false, fund: false, buy: false })
  })
})
