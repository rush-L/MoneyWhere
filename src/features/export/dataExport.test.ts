import { describe, expect, it } from 'vitest'
import type { Account } from '../accounts/account'
import type { InstallmentPlan } from '../installments/installments'
import type { RecurringRule } from '../recurring/recurring'
import type { FundEntry, ReservedFund } from '../reserved/reserved'
import type { TransactionRow } from '../transactions/transaction'
import type { PriceCheck, WishlistItem } from '../wishlist/wishlist'
import { buildExport, exportFilename, type ExportInput, type WalletExportInput } from './dataExport'

const ME = 'me'
const BELLA = 'bella'
const GONE = 'gone-raw-id'
const NOW = new Date('2026-10-08T12:34:56.000Z')

const tx = (o: Partial<TransactionRow> & { id: string }): TransactionRow => ({
  account_id: 'a1', destination_account_id: null, category_id: 'c1', type: 'expense', amount_minor: 12345, date: '2026-10-01',
  note: null, created_by: ME, paid_by_user_id: ME, version: 7, ...o,
})
const item = (o: Partial<WishlistItem> & { id: string }): WishlistItem => ({
  wallet_id: 'w1', created_by: ME, name: 'Laptop', target_minor: 5000000, funding_account_id: 'a2', category_id: 'c1', target_date: '2027-01-01', wait_until: null, note: 'for work', decision: 'planned', created_at: '2026-10-01T00:00:00Z', ...o,
})
const rule = (o: Partial<RecurringRule> & { id: string }): RecurringRule => ({
  wallet_id: 'w1', type: 'expense', amount_minor: 150000, account_id: 'a1', destination_account_id: null, category_id: 'c1', paid_by_user_id: null, note: 'Rent',
  frequency: 'monthly', interval_count: 1, start_date: '2026-10-01', end_date: null, paused_at: null, created_by: ME, ...o,
})
const plan = (o: Partial<InstallmentPlan> & { id: string }): InstallmentPlan => ({
  wallet_id: 'w1', account_id: 'a2', pay_from_account_id: 'a1', principal_minor: 1000000, fee_minor: 30000, payment_count: 3, first_payment_date: '2026-11-15', note: 'Laptop',
  purchase_transaction_id: 't8', fee_transaction_id: null, ended_at: null, created_by: ME, ...o,
})
const fundRow = (o: Partial<ReservedFund> & { id: string }): ReservedFund => ({
  wallet_id: 'w1', account_id: 'a1', name: 'Christmas', target_amount_minor: 2000000, target_date: '2026-12-20', wishlist_item_id: null, event_id: null, note: 'gifts', created_by: ME, created_at: '2026-10-02T00:00:00Z', ...o,
})
const entryRow = (o: Partial<FundEntry> & { id: string; fund_id: string }): FundEntry => ({
  wallet_id: 'w1', kind: 'reserve', amount_minor: 500000, entry_date: '2026-10-03', note: null, created_by: ME, created_at: '2026-10-03T00:00:00Z', ...o,
})
const account = (o: Partial<Account> & { id: string }): Account => ({
  walletId: 'w1', name: 'Cash', type: 'cash', openingBalanceMinor: 1000, holder: 'Me', currency: 'PHP', currentBalanceMinor: 5000, hasTransactions: true, ...o,
})
const wallet: WalletExportInput = {
  wallet: { id: 'w1', name: 'Home', currency: 'PHP', mode: 'shared_log', role: 'owner', createdAt: '2026-01-01T00:00:00Z', archivedAt: null },
  members: [
    { userId: ME, role: 'owner', displayName: 'Me Myself' },
    { userId: BELLA, role: 'member', displayName: 'Bella' },
  ],
  accounts: [account({ id: 'a1' }), account({ id: 'a2', name: 'Bank', type: 'bank', holder: null })],
  categories: [
    { id: 'c1', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense' },
    { id: 'c2', walletId: 'w1', parentId: 'c1', name: 'Groceries', kind: 'expense' },
  ],
  budgets: [{ id: 'b1', walletId: 'w1', categoryId: 'c1', month: '2026-10-01', amountMinor: 50000, rollover: true }],
  events: [{ id: 'ev1', walletId: 'w1', name: 'Trip', startDate: '2026-10-10', endDate: '2026-10-12', limitMinor: 90000, categoryLimits: [{ categoryId: 'c1', limitMinor: 40000 }], coverAccountIds: [], coverCategoryIds: [], repeat: null, previousEventId: null }],
  transactions: [
    tx({ id: 't1' }),
    tx({ id: 't2', created_by: BELLA, paid_by_user_id: BELLA }),
    tx({ id: 't3', created_by: GONE, paid_by_user_id: GONE }),
    tx({ id: 't4', type: 'transfer', category_id: null, destination_account_id: 'a2', paid_by_user_id: null }),
    tx({ id: 't5', type: 'income', category_id: null, created_by: ME, paid_by_user_id: GONE }),
    tx({ id: 't6', recurring_rule_id: 'r1', occurrence_date: '2026-10-01' }),
    tx({ id: 't7', recurring_rule_id: null, occurrence_date: '2026-09-01' }),
    tx({ id: 't8', installment_plan_id: null, installment_number: null }),
    tx({ id: 't9', type: 'transfer', category_id: null, destination_account_id: 'a2', paid_by_user_id: null, installment_plan_id: 'ip1', installment_number: 2 }),
    tx({ id: 't10', type: 'transfer', category_id: null, destination_account_id: 'a2', paid_by_user_id: null, installment_plan_id: null, installment_number: 1 }),
  ],
  recurringRules: [
    rule({ id: 'r1', paid_by_user_id: BELLA, split_template: { method: 'percentage', shares: [{ user_id: ME, amount_minor: 90000, percentage_bp: 6000 }, { user_id: BELLA, amount_minor: 40000, percentage_bp: 3000 }, { user_id: GONE, amount_minor: 20000, percentage_bp: 1000 }] } }),
    rule({ id: 'r2', type: 'transfer', category_id: null, destination_account_id: 'a2', created_by: null, paused_at: '2026-10-05T00:00:00Z', frequency: 'weekly', interval_count: 2, end_date: '2027-01-01' }),
    rule({ id: 'r3', created_by: GONE, paid_by_user_id: GONE }),
  ],
  recurringSkips: [{ rule_id: 'r1', occurrence_date: '2026-11-01' }],
  wishlistItems: [item({ id: 'i1' }), item({ id: 'i2', created_by: GONE, name: 'Chair' }), item({ id: 'i3', created_by: BELLA })],
  installmentPlans: [plan({ id: 'ip1' }), plan({ id: 'ip2', created_by: GONE, ended_at: '2026-12-01T00:00:00Z', purchase_transaction_id: null, note: null }), plan({ id: 'ip3', created_by: null })],
  reservedFunds: [fundRow({ id: 'f1', schedule_amount_minor: 50000, schedule_frequency: 'monthly', schedule_interval: 1, schedule_start_date: '2026-11-01', schedule_end_date: null }), fundRow({ id: 'f2', name: 'Laptop', created_by: GONE, target_amount_minor: null, target_date: null, note: null, wishlist_item_id: 'i1' })],
  reservedFundSkips: [{ fund_id: 'f1', occurrence_date: '2026-12-01' }, { fund_id: 'f1', occurrence_date: '2026-11-15' }],
  splits: [
    { id: 't1', method: 'equal', payer: ME, shares: [{ user_id: ME, amount_minor: 2500 }, { user_id: BELLA, amount_minor: 2500 }] },
    { id: 't2', method: 'percentage', payer: GONE, shares: [{ user_id: BELLA, amount_minor: 3000, percentage_bp: 3000 }, { user_id: GONE, amount_minor: 3500, percentage_bp: 3500 }, { user_id: null, amount_minor: 3500, percentage_bp: 3500 }] },
  ],
  settlements: [
    { id: 's1', payer_user_id: BELLA, receiver_user_id: ME, amount_minor: 2500, date: '2026-10-05', note: 'cash', created_by: BELLA, created_at: '2026-10-05T01:00:00Z', transfer_transaction_id: 'tr1' },
    { id: 's2', payer_user_id: GONE, receiver_user_id: null, amount_minor: 100, date: '2026-10-06', note: null, created_by: null, created_at: '2026-10-06T01:00:00Z' },
  ],
  reservedFundEntries: [entryRow({ id: 'e1', fund_id: 'f1', occurrence_date: '2026-11-01' }), entryRow({ id: 'e2', fund_id: 'f1', kind: 'release', amount_minor: 100000, created_by: BELLA, note: 'oops' }), entryRow({ id: 'e3', fund_id: 'f2', created_by: null })],
}
const input: ExportInput = {
  userId: ME, exportedAt: NOW, profile: { displayName: 'Me Myself', avatarUrl: 'https://img.example/me.png' }, wallets: [wallet],
  privateWishlistItems: [item({ id: 'p1', wallet_id: null, funding_account_id: null, category_id: null, name: 'Secret gift' })],
  incomeDeclaration: { netMonthlyIncomeMinor: 3000000, workHoursPerWeek: 45 },
}
const doc = buildExport(input)
const w = doc.wallets[0]!
const t = (id: string) => w.transactions.find((x) => x.id === id)!

describe('envelope', () => {
  it('has the schema version, app, UTC time, exporter and counts that match the collections', () => {
    expect(doc.schema_version).toBe(1)
    expect(doc.app).toBe('MoneyWhere')
    expect(doc.exported_at).toBe('2026-10-08T12:34:56.000Z')
    expect(doc.exported_by).toBe(ME)
    expect(doc.counts).toEqual({ wallets: 1, members: 2, accounts: 2, categories: 2, budgets: 1, transactions: 10, recurring_rules: 3, recurring_skips: 1, wishlist_items: 4, installment_plans: 3, loan_extra_payments: 0, events: 1, reserved_funds: 2, splits: 2, settlements: 2, income_plans: 0, income_allocations: 0, receipts: 0 })
    expect(Object.keys(doc)).toEqual(['schema_version', 'app', 'exported_at', 'exported_by', 'notes', 'counts', 'profile', 'wishlist_private_items', 'income_declaration', 'wallets'])
  })
  it('states that shared wallets include other current members transactions', () => {
    expect(doc.notes.join(' ')).toMatch(/other current members/)
    expect(doc.notes.join(' ')).toMatch(/Pending offline changes are not included/)
  })
  it('names the file by date', () => expect(exportFilename(NOW)).toBe('moneywhere-export-2026-10-08.json'))
})

describe('data shape (exact keys)', () => {
  it('profile: display name and avatar only', () => expect(doc.profile).toEqual({ display_name: 'Me Myself', avatar_url: 'https://img.example/me.png' }))
  it('wallet with the user role and members with id, display name and role only', () => {
    expect(Object.keys(w)).toEqual(['id', 'name', 'currency', 'mode', 'created_at', 'your_role', 'archived', 'archived_at', 'members', 'accounts', 'categories', 'budgets', 'recurring_rules', 'recurring_skips', 'card_terms', 'card_interest_skips', 'wishlist_items', 'installment_plans', 'loan_extra_payments', 'events', 'event_adjusters', 'reserved_funds', 'splits', 'settlements', 'income_plans', 'income_allocations', 'receipts', 'transactions'])
    expect(w.your_role).toBe('owner')
    expect(w.archived).toBe(false)
    expect(w.archived_at).toBeNull()
    expect(w.members).toEqual([
      { user_id: ME, display_name: 'Me Myself', role: 'owner' },
      { user_id: BELLA, display_name: 'Bella', role: 'member' },
    ])
  })
  it('accounts carry a derived balance and integer minor units', () => {
    expect(w.accounts[0]).toEqual({
      id: 'a1', name: 'Cash', type: 'cash', holder: 'Me', currency: 'PHP', opening_balance_minor: 1000,
      credit_limit_minor: null, due_day: null,
      balance: { amount_minor: 5000, currency: 'PHP', derived: true },
    })
    expect(w.accounts[1]!.holder).toBeNull()
  })
  it('accounts carry the credit limit and due day (null when absent, also for a snapshot saved before they existed)', () => {
    const card = account({ id: 'c1', name: 'Visa', type: 'credit_card', creditLimitMinor: 5000000, dueDay: 15, currentBalanceMinor: -1200 })
    const doc = buildExport({ ...input, wallets: [{ ...input.wallets[0]!, accounts: [card, account({ id: 'c2', type: 'loan', dueDay: 31 })] }] })
    expect(doc.wallets[0]!.accounts[0]).toMatchObject({ credit_limit_minor: 5000000, due_day: 15, balance: { amount_minor: -1200 } })
    expect(doc.wallets[0]!.accounts[1]).toMatchObject({ credit_limit_minor: null, due_day: 31 })
    expect(doc.schema_version).toBe(1)
  })
  it('categories carry their kind (expense by default for a kind-less snapshot)', () => {
    expect(w.categories.map((c) => c.kind)).toEqual(['expense', 'expense'])
  })
  it('categories export archived_at and color additively, and a snapshot without them exports as active and uncoloured', () => {
    expect(doc.schema_version).toBe(1)
    const withState = buildExport({ ...input, wallets: [{ ...input.wallets[0]!, categories: [{ id: 'c1', walletId: 'w1', parentId: null, name: 'Food', kind: 'expense', archivedAt: '2026-11-01T00:00:00Z', color: 'teal' }] }] })
    expect(withState.wallets[0]!.categories).toEqual([{ id: 'c1', name: 'Food', parent_id: null, kind: 'expense', archived_at: '2026-11-01T00:00:00Z', color: 'teal' }])
    expect(w.categories.map((c) => [c.archived_at, c.color])).toEqual([[null, null], [null, null]])
  })
  it('categories keep the hierarchy; budgets keep YYYY-MM-01 and add the rollover setting and the currency', () => {
    expect(w.categories).toEqual([
      { id: 'c1', name: 'Food', parent_id: null, kind: 'expense', archived_at: null, color: null },
      { id: 'c2', name: 'Groceries', parent_id: 'c1', kind: 'expense', archived_at: null, color: null },
    ])
    expect(w.budgets).toEqual([{ id: 'b1', category_id: 'c1', month: '2026-10-01', amount_minor: 50000, rollover: true, currency: 'PHP' }])
  })
  it('transactions: exact keys, integer amounts, currency, no internal version', () => {
    expect(Object.keys(t('t1'))).toEqual([
      'id', 'type', 'account_id', 'destination_account_id', 'category_id', 'amount_minor', 'currency', 'date', 'note',
      'created_by', 'created_by_label', 'paid_by_user_id', 'paid_by_label', 'recurring_rule_id', 'occurrence_date', 'wishlist_item_id', 'installment_plan_id', 'installment_number', 'reserved_fund_id', 'interest_for_transaction_id', 'interest_statement_date', 'wallet_transfer_id', 'wallet_transfer_leg', 'wallet_transfer_other',
    ])
    for (const x of w.transactions) {
      expect(Number.isInteger(x.amount_minor)).toBe(true)
      expect(x.currency).toBe('PHP')
    }
    expect(t('t1')).toMatchObject({ amount_minor: 12345, created_by: ME, created_by_label: 'Me Myself', paid_by_user_id: ME })
    expect(t('t2')).toMatchObject({ created_by: BELLA, paid_by_label: 'Bella' })
  })
})

describe('installment plans (spec 9.5)', () => {
  const p = (id: string) => w.installment_plans.find((x) => x.id === id)!
  it('plans: exact allowlisted keys, integer amounts and the currency', () => {
    expect(Object.keys(p('ip1'))).toEqual([
      'id', 'account_id', 'pay_from_account_id', 'principal_minor', 'fee_minor', 'currency', 'payment_count', 'first_payment_date', 'note',
      'purchase_transaction_id', 'fee_transaction_id', 'ended', 'annual_rate_bp', 'interest_category_id', 'interest_method', 'created_by', 'created_by_label',
    ])
    expect(p('ip1')).toMatchObject({ principal_minor: 1000000, fee_minor: 30000, currency: 'PHP', payment_count: 3, first_payment_date: '2026-11-15', ended: false, created_by: ME, created_by_label: 'Me Myself' })
    expect(Number.isInteger(p('ip1').principal_minor)).toBe(true)
  })
  it('an ended plan, a deleted purchase and an anonymized or departed creator export as null with the label', () => {
    expect(p('ip2')).toMatchObject({ ended: true, purchase_transaction_id: null, created_by: null, created_by_label: 'Former member' })
    expect(p('ip3')).toMatchObject({ created_by: null, created_by_label: 'Former member' })
  })
  it('transactions carry the link fields: payment, no link, and a number kept after the plan was deleted', () => {
    expect(t('t9')).toMatchObject({ installment_plan_id: 'ip1', installment_number: 2 })
    expect(t('t8')).toMatchObject({ installment_plan_id: null, installment_number: null })
    expect(t('t10')).toMatchObject({ installment_plan_id: null, installment_number: 1 })
    expect(t('t1')).toMatchObject({ installment_plan_id: null, installment_number: null }) // a snapshot row without the fields
  })
  it('adds nothing else: the schema version stays 1 and no plan field leaks outside the allowlist', () => {
    expect(doc.schema_version).toBe(1)
    expect(JSON.stringify(p('ip1'))).not.toMatch(/wallet_id|ended_at|updated_at/)
  })
})

describe('recurring rules and skips (spec 9.3)', () => {
  const r = (id: string) => w.recurring_rules.find((x) => x.id === id)!
  it('rules: exact allowlisted keys, integer amounts and the currency', () => {
    expect(Object.keys(r('r1'))).toEqual([
      'id', 'type', 'account_id', 'destination_account_id', 'category_id', 'amount_minor', 'currency', 'frequency', 'interval', 'start_date', 'end_date',
      'paused', 'note', 'created_by', 'created_by_label', 'paid_by_user_id', 'paid_by_label', 'split_template', 'income_plan_id',
    ])
    expect(r('r1')).toMatchObject({ amount_minor: 150000, currency: 'PHP', frequency: 'monthly', interval: 1, start_date: '2026-10-01', end_date: null, paused: false, note: 'Rent', created_by: ME, paid_by_user_id: BELLA, paid_by_label: 'Bella' })
    expect(r('r2')).toMatchObject({ type: 'transfer', destination_account_id: 'a2', paused: true, frequency: 'weekly', interval: 2, end_date: '2027-01-01', paid_by_user_id: null, paid_by_label: null })
  })
  it('an anonymized or former creator or payer is null + "Former member", and the raw id never appears; no payer has no label', () => {
    expect(r('r2')).toMatchObject({ created_by: null, created_by_label: 'Former member' })
    expect(r('r3')).toMatchObject({ created_by: null, created_by_label: 'Former member', paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(JSON.stringify(doc)).not.toContain(GONE)
    expect(r('r1').paid_by_label).toBe('Bella')
  })
  it('the split template is exported field by field; a participant who is not a current member is null + "Former member"; no template is null', () => {
    expect(r('r1').split_template).toEqual({
      method: 'percentage',
      shares: [
        { user_id: ME, label: 'Me Myself', amount_minor: 90000, percentage_bp: 6000 },
        { user_id: BELLA, label: 'Bella', amount_minor: 40000, percentage_bp: 3000 },
        { user_id: null, label: 'Former member', amount_minor: 20000, percentage_bp: 1000 },
      ],
    })
    expect(r('r2').split_template).toBeNull()
    expect(r('r3').split_template).toBeNull() // also the rule of an older snapshot, where the key is absent
  })
  it('skips carry the rule and the date only', () => {
    expect(w.recurring_skips).toEqual([{ rule_id: 'r1', occurrence_date: '2026-11-01' }])
  })
  it('transactions carry the link; a deleted rule leaves the date with a null rule id; others have both null', () => {
    expect(t('t6')).toMatchObject({ recurring_rule_id: 'r1', occurrence_date: '2026-10-01' })
    expect(t('t7')).toMatchObject({ recurring_rule_id: null, occurrence_date: '2026-09-01' })
    expect(t('t1')).toMatchObject({ recurring_rule_id: null, occurrence_date: null })
  })
  it('drops fields it does not name, even when the input carries them', () => {
    const dirty = { ...input, wallets: [{ ...wallet, recurringRules: [{ ...rule({ id: 'r9' }), secret_field: 'leak-me', paused_at: '2026-10-05T00:00:00Z' }], recurringSkips: [{ rule_id: 'r9', occurrence_date: '2026-11-01', created_by: 'leak-me-too' }] }] } as unknown as ExportInput
    const json = JSON.stringify(buildExport(dirty))
    expect(json).not.toContain('leak-me')
    expect(json).not.toContain('paused_at')
  })
})

describe('former members', () => {
  it('a creator or payer who is not a current member is null + "Former member", and the raw id never appears', () => {
    expect(t('t3')).toMatchObject({ created_by: null, created_by_label: 'Former member', paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(t('t5')).toMatchObject({ created_by: ME, paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(JSON.stringify(doc)).not.toContain(GONE)
  })
  it('a transfer exports with a null payer and no label', () => {
    expect(t('t4')).toMatchObject({ type: 'transfer', destination_account_id: 'a2', category_id: null, paid_by_user_id: null, paid_by_label: null })
  })
  it('an anonymized (deleted-account) creator or payer, stored as null, is "Former member"; a transfer payer stays unlabelled (D9)', () => {
    const anon: WalletExportInput = {
      ...wallet,
      transactions: [
        tx({ id: 'n1', created_by: null, paid_by_user_id: null }),
        tx({ id: 'n2', created_by: ME, paid_by_user_id: null }),
        tx({ id: 'n3', type: 'income', category_id: null, created_by: null, paid_by_user_id: BELLA }),
        tx({ id: 'n4', type: 'transfer', category_id: null, destination_account_id: 'a2', created_by: null, paid_by_user_id: null }),
        tx({ id: 'n5', type: 'transfer', category_id: null, destination_account_id: 'a2', created_by: ME, paid_by_user_id: null }),
      ],
    }
    const x = (id: string) => buildExport({ ...input, wallets: [anon] }).wallets[0]!.transactions.find((r) => r.id === id)!
    expect(x('n1')).toMatchObject({ created_by: null, created_by_label: 'Former member', paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(x('n2')).toMatchObject({ created_by: ME, created_by_label: 'Me Myself', paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(x('n3')).toMatchObject({ created_by: null, created_by_label: 'Former member', paid_by_user_id: BELLA, paid_by_label: 'Bella' })
    expect(x('n4')).toMatchObject({ created_by: null, created_by_label: 'Former member', paid_by_user_id: null, paid_by_label: null })
    expect(x('n5')).toMatchObject({ created_by: ME, paid_by_user_id: null, paid_by_label: null })
  })
  it('membership is per wallet: someone current in one wallet is a former member in another', () => {
    const other: WalletExportInput = { ...wallet, wallet: { ...wallet.wallet, id: 'w2' }, members: [{ userId: ME, role: 'owner', displayName: 'Me Myself' }], transactions: [tx({ id: 'x', created_by: BELLA, paid_by_user_id: BELLA })] }
    const d = buildExport({ ...input, wallets: [wallet, other] })
    expect(d.wallets[1]!.transactions[0]).toMatchObject({ created_by: null, created_by_label: 'Former member' })
    expect(d.wallets[0]!.transactions.find((x) => x.id === 't2')!.created_by).toBe(BELLA)
  })
})

describe('privacy exclusions', () => {
  it('drops anything not explicitly named, even when the input carries it', () => {
    const dirty = {
      ...input,
      profile: { displayName: 'Me', avatarUrl: null, email: 'me@private.example', provider: 'google' },
      wallets: [{
        ...wallet,
        members: [
          { userId: ME, role: 'owner', displayName: 'Me', email: 'me@private.example', avatarUrl: 'https://img.example/b.png', joinedAt: '2026-01-01' },
          { userId: BELLA, role: 'member', displayName: 'Bella', email: 'bella@private.example', avatarUrl: 'https://img.example/bella.png' },
        ],
        transactions: [{ ...tx({ id: 't1' }), outbox: 'x', token: 'secret-token' }],
      }],
    } as unknown as ExportInput
    const json = JSON.stringify(buildExport(dirty))
    for (const leak of ['private.example', 'google', 'secret-token', 'bella.png', 'b.png', 'outbox', 'token', 'email', 'password', 'joinedAt', '"version"']) {
      expect(json).not.toContain(leak)
    }
  })
  it('a user with no wallets exports an empty but valid document', () => {
    const d = buildExport({ userId: ME, exportedAt: NOW, profile: { displayName: null, avatarUrl: null }, wallets: [], privateWishlistItems: [], incomeDeclaration: { netMonthlyIncomeMinor: null, workHoursPerWeek: null } })
    expect(d.counts.wallets).toBe(0)
    expect(JSON.parse(JSON.stringify(d)).wallets).toEqual([])
  })
})

describe('archived wallets', () => {
  it('are exported like any other, flagged with their archived state', () => {
    const archived = { ...wallet, wallet: { ...wallet.wallet, archivedAt: '2026-10-01T00:00:00Z' } }
    const out = buildExport({ ...input, wallets: [archived] })
    expect(out.wallets[0]).toMatchObject({ archived: true, archived_at: '2026-10-01T00:00:00Z', your_role: 'owner' })
    expect(out.wallets[0]!.transactions.length).toBe(wallet.transactions.length)
    expect(out.schema_version).toBe(1)
  })
})

describe('wishlist (spec 9.4)', () => {
  it('exports the wallet items field by field, with the creator as a current member or Former member', () => {
    expect(w.wishlist_items.map((i) => i.id)).toEqual(['i1', 'i2', 'i3'])
    expect(w.wishlist_items[0]).toEqual({
      id: 'i1', name: 'Laptop', target_minor: 5000000, currency: 'PHP', funding_account_id: 'a2', category_id: 'c1', target_date: '2027-01-01', wait_until: null, note: 'for work',
      link: null, decision: 'planned', created_at: '2026-10-01T00:00:00Z', price_history: [], wallet_id: 'w1', created_by: ME, created_by_label: 'Me Myself',
    })
    expect(w.wishlist_items[1]).toMatchObject({ created_by: null, created_by_label: 'Former member' })
    expect(JSON.stringify(w.wishlist_items)).not.toContain(GONE)
  })
  it('exports the private items and the users own declaration', () => {
    expect(doc.wishlist_private_items.map((i) => i.name)).toEqual(['Secret gift'])
    expect(doc.wishlist_private_items[0]).not.toHaveProperty('created_by')
    expect(doc.income_declaration).toEqual({ net_monthly_income_minor: 3000000, work_hours_per_week: 45 })
  })
  it('carries the link on transactions; a link to an item missing from the file reads as a deleted item', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, transactions: [tx({ id: 'l1', wishlist_item_id: 'i1' }), tx({ id: 'l2', wishlist_item_id: 'gone-item' }), tx({ id: 'l3' })] }] })
    const ids = out.wallets[0]!.transactions.map((x) => x.wishlist_item_id)
    expect(ids).toEqual(['i1', 'gone-item', null])
  })
  it('exports the link and each item price history, with the logger as a current member or Former member', () => {
    const p = (o: Partial<PriceCheck> & { id: string; item_id: string }): PriceCheck => ({ created_by: BELLA, price_minor: 4800000, seen_on: '2026-11-20', note: 'Shop', created_at: '2026-11-20T00:00:00Z', ...o })
    const out = buildExport({
      ...input,
      wallets: [{ ...wallet, wishlistItems: [item({ id: 'i1', link: 'https://shop.example/laptop' })] }],
      privateWishlistItems: [item({ id: 'p1', wallet_id: null, funding_account_id: null, category_id: null })],
      wishlistPrices: [p({ id: 'c1', item_id: 'i1' }), p({ id: 'c2', item_id: 'i1', created_by: GONE }), p({ id: 'c3', item_id: 'p1', created_by: ME }), p({ id: 'c4', item_id: 'other' })],
    })
    const it1 = out.wallets[0]!.wishlist_items[0]!
    expect(it1.link).toBe('https://shop.example/laptop')
    expect(it1.price_history).toEqual([
      { id: 'c1', price_minor: 4800000, currency: 'PHP', seen_on: '2026-11-20', note: 'Shop', created_by: BELLA, created_by_label: 'Bella', created_at: '2026-11-20T00:00:00Z' },
      { id: 'c2', price_minor: 4800000, currency: 'PHP', seen_on: '2026-11-20', note: 'Shop', created_by: null, created_by_label: 'Former member', created_at: '2026-11-20T00:00:00Z' },
    ])
    expect(out.wishlist_private_items[0]!.price_history.map((x) => [x.id, x.created_by])).toEqual([['c3', ME]])
    expect(JSON.stringify(out)).not.toContain(GONE)
  })
  it('never exports another members income declaration: only the exporters own is an input', () => {
    const json = JSON.stringify(doc)
    expect(json.match(/net_monthly_income_minor/g)?.length).toBe(1)
  })
})

describe('reserved funds (spec 12.3)', () => {
  it('exports each fund field by field with its entries and the creator as a current member or Former member', () => {
    expect(w.reserved_funds.map((f) => f.id)).toEqual(['f1', 'f2'])
    expect(w.reserved_funds[0]).toEqual({
      id: 'f1', name: 'Christmas', account_id: 'a1', target_amount_minor: 2000000, currency: 'PHP', target_date: '2026-12-20', wishlist_item_id: null, event_id: null, note: 'gifts',
      created_by: ME, created_by_label: 'Me Myself', created_at: '2026-10-02T00:00:00Z',
      schedule: { amount_minor: 50000, currency: 'PHP', frequency: 'monthly', interval: 1, start_date: '2026-11-01', end_date: null },
      skipped_occurrences: ['2026-11-15', '2026-12-01'],
      entries: [
        { id: 'e1', kind: 'reserve', amount_minor: 500000, currency: 'PHP', entry_date: '2026-10-03', occurrence_date: '2026-11-01', allocation_id: null, note: null, created_by: ME, created_by_label: 'Me Myself', created_at: '2026-10-03T00:00:00Z' },
        { id: 'e2', kind: 'release', amount_minor: 100000, currency: 'PHP', entry_date: '2026-10-03', occurrence_date: null, allocation_id: null, note: 'oops', created_by: BELLA, created_by_label: 'Bella', created_at: '2026-10-03T00:00:00Z' },
      ],
    })
    expect(w.reserved_funds[1]).toMatchObject({ schedule: null, skipped_occurrences: [], wishlist_item_id: 'i1', target_amount_minor: null, created_by: null, created_by_label: 'Former member' })
    expect(w.reserved_funds[1]!.entries).toEqual([expect.objectContaining({ id: 'e3', created_by: null, created_by_label: 'Former member' })])
    expect(JSON.stringify(w.reserved_funds)).not.toContain(GONE)
  })
  it('carries the link on transactions; a link to a fund missing from the file reads as a deleted fund; the schema version stays 1', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, transactions: [tx({ id: 'l1', reserved_fund_id: 'f1' }), tx({ id: 'l2', reserved_fund_id: 'gone-fund' }), tx({ id: 'l3' })] }] })
    expect(out.wallets[0]!.transactions.map((x) => x.reserved_fund_id)).toEqual(['f1', 'gone-fund', null])
    expect(out.schema_version).toBe(1)
  })
  it('a wallet without funds exports an empty list', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, reservedFunds: [], reservedFundEntries: [], reservedFundSkips: [] }] })
    expect(out.wallets[0]!.reserved_funds).toEqual([])
    expect(out.counts.reserved_funds).toBe(0)
  })
})

describe('split mode (spec 9.6)', () => {
  it('exports the wallet mode', () => {
    expect(w.mode).toBe('shared_log')
    expect(buildExport({ ...input, wallets: [{ ...wallet, wallet: { ...wallet.wallet, mode: 'split' } }] }).wallets[0]!.mode).toBe('split')
  })
  it('exports each split field by field: method, payer and every share with basis points for Percentage only', () => {
    expect(w.splits[0]).toEqual({
      transaction_id: 't1', method: 'equal', currency: 'PHP', paid_by_user_id: ME, paid_by_label: 'Me Myself',
      shares: [{ user_id: ME, label: 'Me Myself', amount_minor: 2500, percentage_bp: null }, { user_id: BELLA, label: 'Bella', amount_minor: 2500, percentage_bp: null }],
    })
    expect(w.splits[1]!.shares.map((x) => x.percentage_bp)).toEqual([3000, 3500, 3500])
  })
  it('a participant who is not a current member, and a deleted account, are null with the label Former member', () => {
    expect(w.splits[1]).toMatchObject({ paid_by_user_id: null, paid_by_label: 'Former member' })
    expect(w.splits[1]!.shares[1]).toEqual({ user_id: null, label: 'Former member', amount_minor: 3500, percentage_bp: 3500 })
    expect(w.splits[1]!.shares[2]).toEqual({ user_id: null, label: 'Former member', amount_minor: 3500, percentage_bp: 3500 })
    expect(JSON.stringify([w.splits, w.settlements])).not.toContain(GONE)
  })
  it('exports each settlement field by field, anonymized parties as null + Former member', () => {
    expect(w.settlements[0]).toEqual({
      id: 's1', payer_user_id: BELLA, payer_label: 'Bella', receiver_user_id: ME, receiver_label: 'Me Myself', amount_minor: 2500, currency: 'PHP', date: '2026-10-05', note: 'cash',
      created_by: BELLA, created_by_label: 'Bella', created_at: '2026-10-05T01:00:00Z', transfer_transaction_id: 'tr1', transfer_wallet_id: 'w1',
    })
    expect(w.settlements[1]).toMatchObject({ payer_user_id: null, payer_label: 'Former member', receiver_user_id: null, created_by: null, transfer_transaction_id: null, transfer_wallet_id: null })
  })
  it('only the named fields can reach the file, whatever the input carries', () => {
    const noisy = { id: 't1', method: 'equal' as const, payer: ME, email: 'x@y.z', shares: [{ user_id: ME, amount_minor: 1, secret: 'x' }] }
    const out = buildExport({ ...input, wallets: [{ ...wallet, splits: [noisy as never] }] })
    expect(JSON.stringify(out.wallets[0]!.splits)).not.toMatch(/x@y\.z|secret/)
  })
  it('a wallet without splits or settlements exports empty lists', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, splits: undefined, settlements: undefined }] })
    expect(out.wallets[0]!.splits).toEqual([])
    expect(out.wallets[0]!.settlements).toEqual([])
  })
})

describe('income plans (spec 12.4)', () => {
  const line = (o: Record<string, unknown> = {}) => ({ dest_kind: 'other' as const, category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 2000, fixed_minor: null, ...o })
  const incomePlans = [{ id: 'p1', wallet_id: 'w1', name: 'Normal Salary', created_by: ME, created_at: 'x', lines: [line(), line({ dest_kind: 'category', category_id: 'c1', other_label: null, pct_bp: null, fixed_minor: 300000 })] }, { id: 'p2', wallet_id: 'w1', name: 'Old', created_by: GONE, created_at: 'y', lines: [line()] }]
  const incomeAllocations = [{ id: 'a1', wallet_id: 'w1', transaction_id: 't1', plan_id: null, plan_name: 'Old', created_by: null, created_at: 'z', lines: [line({ dest_kind: 'fund', fund_id: null, other_label: null })], income: { id: 't1', amount_minor: 100000, date: '2026-10-01', paid_by_user_id: ME } }]
  it('exports plans and allocations with their lines, the creator only while a current member, and counts them', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, incomePlans, incomeAllocations }] })
    const w = out.wallets[0]!
    expect(out.counts).toMatchObject({ income_plans: 2, income_allocations: 1 })
    expect(w.income_plans[0]).toEqual({
      id: 'p1', name: 'Normal Salary', currency: 'PHP', created_by: ME, created_by_label: expect.any(String), created_at: 'x',
      lines: [
        { position: 0, dest_kind: 'other', category_id: null, fund_id: null, other_label: 'Savings', pct_bp: 2000, fixed_minor: null },
        { position: 1, dest_kind: 'category', category_id: 'c1', fund_id: null, other_label: null, pct_bp: null, fixed_minor: 300000 },
      ],
    })
    expect(w.income_plans[1]).toMatchObject({ created_by: null, created_by_label: 'Former member' })
    expect(w.income_allocations[0]).toMatchObject({ id: 'a1', transaction_id: 't1', plan_id: null, plan_name: 'Old', auto_applied: false, created_by: null, created_by_label: 'Former member', lines: [{ position: 0, dest_kind: 'fund', fund_id: null }] })
    expect(JSON.stringify([w.income_plans, w.income_allocations])).not.toContain(GONE)
  })
  it('exports only the allowlisted fields', () => {
    const noisy = { ...incomeAllocations[0]!, email: 'x@y.z', income: { id: 't1', amount_minor: 1, date: 'd', paid_by_user_id: ME } }
    const out = buildExport({ ...input, wallets: [{ ...wallet, incomeAllocations: [noisy as never] }] })
    expect(JSON.stringify(out.wallets[0]!.income_allocations)).not.toMatch(/x@y\.z|paid_by|amount_minor":1/)
  })
  it('a wallet without plans exports empty lists', () => {
    const out = buildExport({ ...input, wallets: [{ ...wallet, incomePlans: undefined, incomeAllocations: undefined }] })
    expect(out.wallets[0]!.income_plans).toEqual([])
    expect(out.wallets[0]!.income_allocations).toEqual([])
  })
})

describe('receipts (spec 17.1)', () => {
  const rec = (o: object = {}) => ({ id: 'r1', transactionId: 't1', mimeType: 'image/jpeg' as const, sizeBytes: 1234, createdAt: '2026-10-02T00:00:00Z', uploadedBy: BELLA, path: 'w1/secret/r1.jpg', ...o })
  const withReceipts = (rs: object[]) => buildExport({ ...input, wallets: [{ ...input.wallets[0]!, receipts: rs as never }] })
  it('exports details only, with the ZIP file name, and no path or link', () => {
    const d = withReceipts([{ ...rec(), signedUrl: 'https://x/s?token=abc', extra: 'nope' }, rec({ id: 'r2', mimeType: 'application/pdf', uploadedBy: ME })])
    expect(d.wallets[0]!.receipts[0]).toEqual({ id: 'r1', transaction_id: 't1', mime_type: 'image/jpeg', size_bytes: 1234, created_at: '2026-10-02T00:00:00Z', uploaded_by: BELLA, uploaded_by_label: 'Bella', file: 'receipts/w1/t1/r1.jpg' })
    expect(d.wallets[0]!.receipts[1]!.file).toBe('receipts/w1/t1/r2.pdf')
    const json = JSON.stringify(d)
    expect(json).not.toMatch(/secret|token=abc|nope|signedUrl|"path"/)
    expect(d.counts.receipts).toBe(2)
  })
  it('a former member or unknown uploader is null with the Former member label', () => {
    const d = withReceipts([rec({ uploadedBy: GONE }), rec({ id: 'r3', uploadedBy: null })])
    for (const r of d.wallets[0]!.receipts) expect(r).toMatchObject({ uploaded_by: null, uploaded_by_label: 'Former member' })
  })
  it('is empty without receipts', () => expect(w.receipts).toEqual([]))
})

describe('loan extra payments (spec 9.5, Loan follow-ups)', () => {
  const extras = [
    { id: 'x1', transaction_id: 't1', after_payment: 2, amount_minor: 250000, created_at: '2026-12-01T00:00:00Z', created_by: BELLA },
    { id: 'x2', transaction_id: 't2', after_payment: 5, amount_minor: 100, created_at: '2026-12-02T00:00:00Z', created_by: null },
    { id: 'x3', transaction_id: 't3', after_payment: 5, amount_minor: 100, created_at: '2026-12-02T00:00:00Z', created_by: 'someone-who-left', term_mode: 'shorten' as const },
  ]
  const base = input.wallets[0]!
  const withExtras = () => buildExport({ ...input, wallets: [{ ...base, installmentPlans: [{ ...base.installmentPlans[0]!, interest_method: 'add_on', extras }, ...base.installmentPlans.slice(1)] }] })
  it('lists exactly the allowed fields, with the plan id and a null creator for a former member', () => {
    const d = withExtras()
    expect(Object.keys(d.wallets[0]!.loan_extra_payments[0]!)).toEqual(['id', 'plan_id', 'transaction_id', 'after_payment', 'amount_minor', 'created_at', 'created_by', 'term_mode'])
    expect(d.wallets[0]!.loan_extra_payments[0]).toEqual({ id: 'x1', plan_id: base.installmentPlans[0]!.id, transaction_id: 't1', after_payment: 2, amount_minor: 250000, created_at: '2026-12-01T00:00:00Z', created_by: BELLA, term_mode: 'lower' })
    expect(d.wallets[0]!.loan_extra_payments.map((x) => x.term_mode)).toEqual(['lower', 'lower', 'shorten'])
    expect(d.wallets[0]!.loan_extra_payments.map((x) => x.created_by)).toEqual([BELLA, null, null])
    expect(d.counts.loan_extra_payments).toBe(3)
    expect(d.wallets[0]!.installment_plans[0]!.interest_method).toBe('add_on')
  })
  it('is empty, and a plan without the field is annuity', () => {
    expect(w.loan_extra_payments).toEqual([])
    expect(w.installment_plans.every((p) => p.interest_method === 'annuity')).toBe(true)
  })
})
