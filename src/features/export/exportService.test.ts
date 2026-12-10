import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { ExportError, loadExport } from './exportService'

const ME = 'me'
type Tables = Record<string, unknown[]>

/** Minimal PostgREST stand-in: filters are ignored (one wallet), but `.range()` pages exactly like the real server. */
function fakeClient(tables: Tables, opts: { failOn?: string } = {}) {
  const calls: Record<string, number> = {}
  const from = (table: string) => {
    let slice: [number, number] | null = null
    const result = () => {
      calls[table] = (calls[table] ?? 0) + 1
      if (opts.failOn === table) return Promise.resolve({ data: null, error: { code: 'x', message: 'boom' } })
      const rows = tables[table] ?? []
      return Promise.resolve({ data: slice ? rows.slice(slice[0], slice[1] + 1) : rows, error: null })
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'gte', 'lt', 'not']) b[m] = () => b
    b.range = (a: number, z: number) => ((slice = [a, z]), b)
    b.returns = result
    b.maybeSingle = () => result().then((r) => ({ ...r, data: (r.data as unknown[] | null)?.[0] ?? null }))
    return b
  }
  const rpc = (fn: string) => Promise.resolve({ data: tables[fn] ?? [], error: null })
  return { client: { from, rpc } as unknown as SupabaseClient, calls }
}

const wallets = [{ id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', created_at: '2026-01-01', wallet_members: [{ role: 'owner' }] }]
const base = (extra: Tables = {}): Tables => ({
  reserved_funds: [],
  reserved_fund_entries: [],
  reserved_fund_skips: [],
  profiles: [{ id: ME, display_name: 'Me', avatar_url: null, created_at: 'a', updated_at: 'b' }],
  wallets,
  list_wallet_members: [{ user_id: ME, role: 'owner', joined_at: 'x', display_name: 'Me', avatar_url: null }],
  account_summaries: [],
  categories: [],
  budgets: [],
  events: [],
  event_category_limits: [],
  transactions: [],
  recurring_rules: [],
  recurring_skips: [],
  wishlist_items: [],
  ...extra,
})
const txRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i}`, account_id: 'a1', destination_account_id: null, category_id: 'c1', type: 'expense', amount_minor: i + 1,
    date: '2026-10-01', note: null, created_by: ME, paid_by_user_id: ME, version: 1,
  }))
const budgetRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `b${i}`, wallet_id: 'w1', category_id: 'c1', month: '2026-10-01', amount_minor: i + 1 }))

describe('loadExport', () => {
  it('includes the wallet splits and settlements through the member-scoped reads', async () => {
    const transaction_splits = [{ transaction_id: 't0', method: 'equal', transactions: { paid_by_user_id: ME }, shares: [{ user_id: ME, amount_minor: 1, percentage_bp: null }, { user_id: null, amount_minor: 2, percentage_bp: null }] }]
    const split_settlements = [{ id: 's1', payer_user_id: null, receiver_user_id: ME, amount_minor: 5, date: '2026-10-01', note: null, created_by: null, created_at: 'x', transfer_transaction_id: 'tr1' }]
    const doc = await loadExport(fakeClient(base({ transaction_splits, split_settlements })).client, ME)
    expect(doc.counts).toMatchObject({ splits: 1, settlements: 1 })
    expect(doc.wallets[0]!.splits[0]).toMatchObject({ transaction_id: 't0', method: 'equal', paid_by_user_id: ME, shares: [{ user_id: ME, amount_minor: 1 }, { user_id: null, label: 'Former member', amount_minor: 2 }] })
    expect(doc.wallets[0]!.settlements[0]).toMatchObject({ id: 's1', payer_user_id: null, receiver_user_id: ME, created_by: null, transfer_transaction_id: 'tr1' })
  })
  it('includes the wallet income plans and allocations with their lines, through the member-scoped reads', async () => {
    const line = { position: 0, dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 2000, fixed_minor: null }
    const income_plans = [{ id: 'p1', wallet_id: 'w1', name: 'Normal Salary', created_by: ME, created_at: 'x', income_plan_lines: [line] }]
    const income_allocations = [{ id: 'a1', wallet_id: 'w1', transaction_id: 't0', plan_id: 'p1', plan_name: 'Normal Salary', created_by: ME, created_at: 'y', income_allocation_lines: [line], income: { id: 't0', amount_minor: 100000, date: '2026-10-01', paid_by_user_id: ME } }]
    const doc = await loadExport(fakeClient(base({ income_plans, income_allocations })).client, ME)
    expect(doc.counts).toMatchObject({ income_plans: 1, income_allocations: 1 })
    expect(doc.wallets[0]!.income_plans[0]).toMatchObject({ id: 'p1', name: 'Normal Salary', lines: [{ position: 0, other_label: 'Savings', pct_bp: 2000 }] })
    expect(doc.wallets[0]!.income_allocations[0]).toMatchObject({ id: 'a1', transaction_id: 't0', plan_id: 'p1', lines: [{ other_label: 'Savings' }] })
  })
  it('includes a fund schedule, the occurrence dates of its entries and its skipped occurrences', async () => {
    const reserved_funds = [{ id: 'f1', wallet_id: 'w1', account_id: 'a1', name: 'Christmas', target_amount_minor: null, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: ME, created_at: 'x', schedule_amount_minor: 50000, schedule_frequency: 'weekly', schedule_interval: 2, schedule_start_date: '2026-11-01', schedule_end_date: '2027-01-01' }]
    const reserved_fund_entries = [{ id: 'e1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 5000, entry_date: '2026-11-01', note: null, created_by: ME, created_at: 'y', occurrence_date: '2026-11-01' }]
    const doc = await loadExport(fakeClient(base({ reserved_funds, reserved_fund_entries, reserved_fund_skips: [{ fund_id: 'f1', occurrence_date: '2026-11-15' }] })).client, ME)
    expect(doc.wallets[0]!.reserved_funds[0]).toMatchObject({
      schedule: { amount_minor: 50000, frequency: 'weekly', interval: 2, start_date: '2026-11-01', end_date: '2027-01-01' },
      skipped_occurrences: ['2026-11-15'],
      entries: [{ id: 'e1', occurrence_date: '2026-11-01' }],
    })
  })
  it('includes the wallet reserved funds with their entries, and the link on transactions', async () => {
    const reserved_funds = [{ id: 'f1', wallet_id: 'w1', account_id: 'a1', name: 'Christmas', target_amount_minor: 100000, target_date: null, wishlist_item_id: null, event_id: null, note: null, created_by: ME, created_at: 'x' }]
    const reserved_fund_entries = [{ id: 'e1', fund_id: 'f1', wallet_id: 'w1', kind: 'reserve', amount_minor: 5000, entry_date: '2026-11-01', note: null, created_by: ME, created_at: 'y' }]
    const doc = await loadExport(fakeClient(base({ reserved_funds, reserved_fund_entries, transactions: [{ ...txRows(1)[0], reserved_fund_id: 'f1' }] })).client, ME)
    expect(doc.counts.reserved_funds).toBe(1)
    expect(doc.wallets[0]!.reserved_funds[0]).toMatchObject({ id: 'f1', name: 'Christmas', created_by: ME, entries: [{ id: 'e1', kind: 'reserve', amount_minor: 5000 }] })
    expect(doc.wallets[0]!.transactions[0]!.reserved_fund_id).toBe('f1')
  })
  it('includes the wallet events with their category limits, an event without follow-ups reading as all / no repeat / no adjustments', async () => {
    const events = [{ id: 'e1', wallet_id: 'w1', name: 'Trip', start_date: '2026-10-10', end_date: '2026-10-12', limit_minor: 90000 }]
    const event_category_limits = [{ event_id: 'e1', wallet_id: 'w1', category_id: 'c1', limit_minor: 40000 }]
    const doc = await loadExport(fakeClient(base({ events, event_category_limits })).client, ME)
    expect(doc.counts.events).toBe(1)
    expect(doc.wallets[0]!.events).toEqual([{
      id: 'e1', name: 'Trip', start_date: '2026-10-10', end_date: '2026-10-12', limit_minor: 90000, currency: 'PHP', category_limits: [{ category_id: 'c1', limit_minor: 40000 }],
      cover: { account_ids: [], category_ids: [] }, repeat: null, previous_event_id: null, adjustments: [],
    }])
    expect(doc.wallets[0]!.event_adjusters).toEqual([])
    expect(doc.schema_version).toBe(1)
  })
  it('includes the cover, repeat, previous event and adjustments (transaction id and kind) of each event, and the members allowed to adjust', async () => {
    const events = [
      { id: 'e1', wallet_id: 'w1', name: 'Trip', start_date: '2025-10-10', end_date: '2025-10-12', limit_minor: 90000, repeat_kind: 'yearly', repeat_months: null, previous_event_id: null },
      { id: 'e2', wallet_id: 'w1', name: 'Trip', start_date: '2026-10-10', end_date: '2026-10-12', limit_minor: 90000, repeat_kind: 'months', repeat_months: 3, previous_event_id: 'e1' },
    ]
    const event_cover_accounts = [{ event_id: 'e2', account_id: 'a1' }]
    const event_cover_categories = [{ event_id: 'e2', category_id: 'c1' }]
    const event_adjustments = [{ event_id: 'e2', transaction_id: 't9', kind: 'added' }, { event_id: 'e2', transaction_id: 't1', kind: 'excluded' }]
    const doc = await loadExport(fakeClient(base({ events, event_cover_accounts, event_cover_categories, event_adjustments, event_adjusters: [{ user_id: ME }, { user_id: 'gone' }] })).client, ME)
    const [e1, e2] = doc.wallets[0]!.events
    expect(e1).toMatchObject({ repeat: { kind: 'yearly', months: null }, previous_event_id: null })
    expect(e2).toMatchObject({
      cover: { account_ids: ['a1'], category_ids: ['c1'] }, repeat: { kind: 'months', months: 3 }, previous_event_id: 'e1',
      adjustments: [{ transaction_id: 't1', kind: 'excluded' }, { transaction_id: 't9', kind: 'added' }],
    })
    expect(Object.keys(e2!.adjustments[0]!)).toEqual(['transaction_id', 'kind']) // no creator, no timestamp
    expect(doc.wallets[0]!.event_adjusters).toEqual([{ user_id: ME, display_name: 'Me' }]) // only a current member is exported
  })
  it('includes the wallet recurring rules, their skips and the transaction link fields', async () => {
    const rule = { id: 'r1', wallet_id: 'w1', type: 'expense', amount_minor: 150000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: null, note: 'Rent', frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null, paused_at: null, created_by: ME }
    const linked = { ...txRows(1)[0]!, recurring_rule_id: 'r1', occurrence_date: '2026-10-01' }
    const doc = await loadExport(fakeClient(base({ recurring_rules: [rule], recurring_skips: [{ rule_id: 'r1', occurrence_date: '2026-11-01' }], transactions: [linked] })).client, ME)
    expect(doc.counts).toMatchObject({ recurring_rules: 1, recurring_skips: 1, transactions: 1 })
    expect(doc.wallets[0]!.recurring_rules[0]).toMatchObject({ id: 'r1', amount_minor: 150000, frequency: 'monthly', interval: 1, created_by: ME })
    expect(doc.wallets[0]!.recurring_skips).toEqual([{ rule_id: 'r1', occurrence_date: '2026-11-01' }])
    expect(doc.wallets[0]!.transactions[0]).toMatchObject({ recurring_rule_id: 'r1', occurrence_date: '2026-10-01' })
  })
  it('includes the wallet installment plans and the payment link fields', async () => {
    const plan = { id: 'ip1', wallet_id: 'w1', account_id: 'a1', pay_from_account_id: null, principal_minor: 1000000, fee_minor: 0, payment_count: 3, first_payment_date: '2026-11-15', note: 'Laptop', purchase_transaction_id: null, fee_transaction_id: null, ended_at: null, created_by: ME }
    const payment = { ...txRows(1)[0]!, installment_plan_id: 'ip1', installment_number: 2 }
    const doc = await loadExport(fakeClient(base({ installment_plans: [plan], transactions: [payment] })).client, ME)
    expect(doc.counts).toMatchObject({ installment_plans: 1, transactions: 1 })
    expect(doc.wallets[0]!.installment_plans[0]).toMatchObject({ id: 'ip1', principal_minor: 1000000, payment_count: 3, created_by: ME })
    expect(doc.wallets[0]!.transactions[0]).toMatchObject({ installment_plan_id: 'ip1', installment_number: 2 })
  })
  it('includes the wishlist items the user can see: private ones separately, wallet ones under their wallet, plus their own declaration', async () => {
    const mk = (id: string, wallet_id: string | null) => ({ id, wallet_id, created_by: ME, name: id, target_minor: 100, funding_account_id: null, category_id: null, target_date: null, wait_until: null, note: null, decision: 'planned', created_at: 'x' })
    const profile = { id: ME, display_name: 'Me', avatar_url: null, created_at: 'a', updated_at: 'b', net_monthly_income_minor: 3000000, work_hours_per_week: 40 }
    const doc = await loadExport(fakeClient(base({ profiles: [profile], wishlist_items: [mk('priv', null), mk('shared', 'w1'), mk('other-wallet', 'w9')] })).client, ME)
    expect(doc.wishlist_private_items.map((i) => i.id)).toEqual(['priv'])
    expect(doc.wallets[0]!.wishlist_items.map((i) => i.id)).toEqual(['shared'])
    expect(doc.income_declaration).toEqual({ net_monthly_income_minor: 3000000, work_hours_per_week: 40 })
  })
  it('exports every one of 2,500 transactions and 1,200 budgets (paged past the 1000-row cap)', async () => {
    const { client, calls } = fakeClient(base({ transactions: txRows(2500), budgets: budgetRows(1200) }))
    const doc = await loadExport(client, ME)
    expect(doc.counts.transactions).toBe(2500)
    expect(doc.counts.budgets).toBe(1200)
    expect(new Set(doc.wallets[0]!.transactions.map((t) => t.id)).size).toBe(2500)
    expect(calls.transactions).toBe(3)
    expect(calls.budgets).toBe(2)
  })
  it('exactly 1000 rows needs a second, empty page and still returns all of them', async () => {
    const doc = await loadExport(fakeClient(base({ transactions: txRows(1000) })).client, ME)
    expect(doc.counts.transactions).toBe(1000)
  })
  it('reports progress and builds the envelope from the signed-in user', async () => {
    const seen: string[] = []
    const doc = await loadExport(fakeClient(base()).client, ME, (p) => seen.push(p.label))
    expect(doc.exported_by).toBe(ME)
    expect(doc.profile.display_name).toBe('Me')
    expect(seen.length).toBeGreaterThanOrEqual(3)
  })
  it('a failed read fails the whole export with a safe message (never a partial file)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(loadExport(fakeClient(base({ transactions: txRows(3) }), { failOn: 'transactions' }).client, ME)).rejects.toThrow(ExportError)
    spy.mockRestore()
  })
})
