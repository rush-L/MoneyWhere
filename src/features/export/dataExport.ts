/**
 * Phase D10: the data-export document (spec 17.1). Pure: no network, no React, no Supabase. It only reshapes data that
 * was already read through the user's own RLS-authorized reads. Every output object is built field by field, so a
 * field that is not named here (an email, an avatar of someone else, a token) can never reach the file, whatever the
 * input carries.
 */
import { receiptZipPath, type ExportReceipt } from '../receipts/receipts'
import type { Account } from '../accounts/account'
import type { Budget } from '../budgets/budget'
import type { CardTermsRow, InterestSkip } from '../cards/cards'
import type { InstallmentPlan } from '../installments/installments'
import { kindOf, type Category } from '../categories/category'
import type { EventAdjustment, WalletEvent } from '../events/events'
import type { Profile } from '../profile/profile'
import type { RecurringRule, RecurringSkip } from '../recurring/recurring'
import { fundSchedule, type FundEntry, type FundSkip, type ReservedFund } from '../reserved/reserved'
import type { Settlement } from '../split/split'
import type { Allocation, IncomePlan, PlanLine } from '../incomePlans/incomePlans'
import type { SplitExpense } from '../../domain/finance'
import type { TransactionRow } from '../transactions/transaction'
import type { WalletTransferInfo } from '../walletTransfers/walletTransfer'
import type { PriceCheck, WishlistItem } from '../wishlist/wishlist'
import { FORMER_MEMBER, type Member } from '../wallets/membership'
import type { Wallet } from '../wallets/wallet'

export const EXPORT_SCHEMA_VERSION = 1
export const EXPORT_APP_NAME = 'MoneyWhere'

export interface WalletExportInput {
  wallet: Wallet
  members: readonly Pick<Member, 'userId' | 'role' | 'displayName'>[]
  accounts: readonly Account[]
  categories: readonly Category[]
  budgets: readonly Budget[]
  /** The wallet's events with their category limits, cover, repeat and previous event (spec 12.2). */
  events: readonly WalletEvent[]
  /** The wallet's event adjustments and the members allowed to adjust (spec 12.2). Optional so callers without them still build a file. */
  eventAdjustments?: readonly EventAdjustment[]
  eventAdjusters?: readonly string[]
  transactions: readonly TransactionRow[]
  /** What the user may know about the other side of each transfer to another wallet of this wallet (spec 10.1). Optional so callers without them still build a file. */
  walletTransfers?: readonly WalletTransferInfo[]
  recurringRules: readonly RecurringRule[]
  recurringSkips: readonly RecurringSkip[]
  /** The wishlist items of this wallet (spec 9.4). */
  wishlistItems: readonly WishlistItem[]
  /** The installment plans of this wallet (spec 9.5). */
  installmentPlans: readonly InstallmentPlan[]
  /** The reserved funds of this wallet and their entries (spec 12.3). */
  reservedFunds: readonly ReservedFund[]
  reservedFundEntries: readonly FundEntry[]
  /** The skipped scheduled reserves of this wallet's funds (spec 12.3). */
  reservedFundSkips: readonly FundSkip[]
  /** The wallet's split expenses and settlements (spec 9.6). Optional so callers without Split mode data still build a file. */
  splits?: readonly SplitExpense[]
  settlements?: readonly Settlement[]
  /** The wallet's income plans and allocations with their lines (spec 12.4). Optional so callers without them still build a file. */
  incomePlans?: readonly IncomePlan[]
  incomeAllocations?: readonly Allocation[]
  /** Card terms and Not charged marks (spec 7.2). Optional so callers without them still build a file. */
  cardTerms?: readonly CardTermsRow[]
  cardInterestSkips?: readonly InterestSkip[]
  /** Receipts attached to this wallet's transactions (spec 17.1). Optional so callers without them still build a file. */
  receipts?: readonly ExportReceipt[]
}

export interface ExportInput {
  userId: string
  exportedAt: Date
  profile: Pick<Profile, 'displayName' | 'avatarUrl'>
  wallets: readonly WalletExportInput[]
  /** The user's own private wishlist items (no wallet). */
  privateWishlistItems: readonly WishlistItem[]
  /** Price entries of every item above (spec 9.4), matched by item id. Optional so callers without them still build a file. */
  wishlistPrices?: readonly PriceCheck[]
  /** The user's own income declaration, never anyone else's. */
  incomeDeclaration: { netMonthlyIncomeMinor: number | null; workHoursPerWeek: number | null }
}

/**
 * A creator/payer reference: the id only while that person is a CURRENT member of the wallet; otherwise null + a label.
 * A null id means a deleted account (Former member), except a transfer's payer (`nobody`): a transfer has none.
 */
function person(id: string | null, names: ReadonlyMap<string, string | null>, nobody = false): { id: string | null; label: string | null } {
  if (id === null) return { id: null, label: nobody ? null : FORMER_MEMBER }
  if (!names.has(id)) return { id: null, label: FORMER_MEMBER }
  return { id, label: names.get(id) ?? null }
}

/** The fields of a wishlist item that are exported, in one place so the private and wallet lists cannot differ. */
const wishlistFields = (i: WishlistItem, currency: string, prices: readonly PriceCheck[], names: ReadonlyMap<string, string | null>) => ({
  id: i.id,
  name: i.name,
  target_minor: i.target_minor,
  currency,
  funding_account_id: i.funding_account_id,
  category_id: i.category_id,
  target_date: i.target_date,
  wait_until: i.wait_until,
  note: i.note,
  link: i.link ?? null,
  decision: i.decision,
  created_at: i.created_at,
  price_history: prices
    .filter((p) => p.item_id === i.id)
    .map((p) => {
      const by = person(p.created_by, names)
      return { id: p.id, price_minor: p.price_minor, currency, seen_on: p.seen_on, note: p.note, created_by: by.id, created_by_label: by.label, created_at: p.created_at }
    }),
})

const exportLine = (l: PlanLine, position: number) => ({ position, dest_kind: l.dest_kind, category_id: l.category_id, fund_id: l.fund_id, other_label: l.other_label, pct_bp: l.pct_bp, fixed_minor: l.fixed_minor })

export function buildExport(input: ExportInput) {
  const wallets = input.wallets.map(({ wallet, members, accounts, categories, budgets, transactions, walletTransfers, recurringRules, recurringSkips, wishlistItems, installmentPlans, events, eventAdjustments = [], eventAdjusters = [], reservedFunds, reservedFundEntries, reservedFundSkips, splits = [], settlements = [], incomePlans = [], incomeAllocations = [], cardTerms = [], cardInterestSkips = [], receipts = [] }) => {
    const names = new Map(members.map((m) => [m.userId, m.displayName] as const))
    return {
      id: wallet.id,
      name: wallet.name,
      currency: wallet.currency,
      mode: wallet.mode,
      created_at: wallet.createdAt,
      your_role: wallet.role,
      archived: !!wallet.archivedAt,
      archived_at: wallet.archivedAt ?? null, // additive: schema_version stays 1 (income categories' `kind` was added the same way)
      members: members.map((m) => ({ user_id: m.userId, display_name: m.displayName, role: m.role })),
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        holder: a.holder,
        currency: a.currency,
        opening_balance_minor: a.openingBalanceMinor,
        // Credit cards and loans (spec 7.1), additive: schema_version stays 1. Null for an asset account and when not set.
        credit_limit_minor: a.creditLimitMinor ?? null,
        due_day: a.dueDay ?? null,
        balance: { amount_minor: a.currentBalanceMinor, currency: a.currency, derived: true },
      })),
      categories: categories.map((c) => ({ id: c.id, name: c.name, parent_id: c.parentId, kind: kindOf(c), archived_at: c.archivedAt ?? null, color: c.color ?? null })), // additive (spec 11.2): schema_version stays 1
      budgets: budgets.map((b) => ({ id: b.id, category_id: b.categoryId, month: b.month, amount_minor: b.amountMinor, rollover: b.rollover === true, currency: wallet.currency })),
      // Recurring rules (spec 9.3), field by field. A null payer is "whoever confirms" (or an anonymized payer): no label for it.
      recurring_rules: recurringRules.map((r) => {
        const by = person(r.created_by, names)
        const paid = person(r.paid_by_user_id, names, true)
        return {
          id: r.id,
          type: r.type,
          account_id: r.account_id,
          destination_account_id: r.destination_account_id,
          category_id: r.category_id,
          amount_minor: r.amount_minor,
          currency: wallet.currency,
          frequency: r.frequency,
          interval: r.interval_count,
          start_date: r.start_date,
          end_date: r.end_date,
          paused: r.paused_at !== null,
          note: r.note,
          created_by: by.id,
          created_by_label: by.label,
          paid_by_user_id: paid.id,
          paid_by_label: paid.label,
          // The split template (spec 9.3), field by field; null = none (also a rule saved before templates). A participant who is not a current member is null + "Former member".
          split_template: r.split_template
            ? {
                method: r.split_template.method,
                shares: r.split_template.shares.map((sh) => {
                  const who = person(sh.user_id, names)
                  return { user_id: who.id, label: who.label, amount_minor: sh.amount_minor, percentage_bp: sh.percentage_bp ?? null }
                }),
              }
            : null,
          income_plan_id: r.income_plan_id ?? null, // the plan applied automatically to confirmed incomes (spec 9.3); null = none
        }
      }),
      recurring_skips: recurringSkips.map((s) => ({ rule_id: s.rule_id, occurrence_date: s.occurrence_date })),
      // Card terms and Not charged marks (spec 7.2), field by field. Additive: schema_version stays 1. Rates are basis points (1% = 100).
      card_terms: cardTerms.map((c) => ({ account_id: c.account_id, statement_day: c.statement_day, track_from: c.track_from, rate_bps: c.rate_bps, min_pct_bps: c.min_pct_bps, min_amount_minor: c.min_amount_minor === null ? null : Number(c.min_amount_minor), currency: wallet.currency })),
      card_interest_skips: cardInterestSkips.map((s) => ({ account_id: s.account_id, statement_date: s.statement_date })),
      // Wishlist items of this wallet (spec 9.4), field by field. Additive: schema_version stays 1.
      wishlist_items: wishlistItems.map((i) => {
        const by = person(i.created_by, names)
        return { ...wishlistFields(i, wallet.currency, input.wishlistPrices ?? [], names), wallet_id: wallet.id, created_by: by.id, created_by_label: by.label }
      }),
      // Installment plans (spec 9.5), field by field. Additive: schema_version stays 1. Nulled purchase / fee ids mean that expense was deleted.
      installment_plans: installmentPlans.map((p) => {
        const by = person(p.created_by, names)
        return {
          id: p.id,
          account_id: p.account_id,
          pay_from_account_id: p.pay_from_account_id,
          principal_minor: p.principal_minor,
          fee_minor: p.fee_minor,
          currency: wallet.currency,
          payment_count: p.payment_count,
          first_payment_date: p.first_payment_date,
          note: p.note,
          purchase_transaction_id: p.purchase_transaction_id,
          fee_transaction_id: p.fee_transaction_id,
          ended: p.ended_at !== null,
          annual_rate_bp: p.annual_rate_bp ?? 0, // loan schedules (spec 9.5): 0 = no interest
          interest_category_id: p.interest_category_id ?? null,
          interest_method: p.interest_method ?? 'annuity', // loan schedules with a rate (spec 9.5, Loan follow-ups): 'annuity' or 'add_on'
          created_by: by.id,
          created_by_label: by.label,
        }
      }),
      // Extra payments of loan schedules (spec 9.5, Loan follow-ups): exactly these eight fields (term_mode: 'lower' or 'shorten', an older record = 'lower'), read from each plan's extras. created_by is null for a former member. Additive: schema_version stays 1.
      loan_extra_payments: installmentPlans.flatMap((p) =>
        (p.extras ?? []).map((x) => ({ id: x.id, plan_id: p.id, transaction_id: x.transaction_id, after_payment: x.after_payment, amount_minor: x.amount_minor, created_at: x.created_at, created_by: person(x.created_by, names).id, term_mode: x.term_mode ?? 'lower' })),
      ),
      // Events (spec 12.2), field by field. Additive: schema_version stays 1. They carry no user reference.
      events: events.map((e) => ({
        id: e.id,
        name: e.name,
        start_date: e.startDate,
        end_date: e.endDate,
        limit_minor: e.limitMinor,
        currency: wallet.currency,
        category_limits: e.categoryLimits.map((l) => ({ category_id: l.categoryId, limit_minor: l.limitMinor })),
        // Follow-ups (spec 12.2), additive: [] = every account / category; repeat null = none. Adjustments carry no user reference.
        cover: { account_ids: [...e.coverAccountIds], category_ids: [...e.coverCategoryIds] },
        repeat: e.repeat ? (e.repeat.kind === 'yearly' ? { kind: 'yearly' as const, months: null } : { kind: 'months' as const, months: e.repeat.months }) : null,
        previous_event_id: e.previousEventId,
        adjustments: eventAdjustments.filter((a) => a.eventId === e.id).map((a) => ({ transaction_id: a.transactionId, kind: a.kind })).sort((a, b) => a.transaction_id.localeCompare(b.transaction_id)),
      })),
      // Members the owner allowed to adjust event expenses: current members only (the permission ends with the membership).
      event_adjusters: eventAdjusters.filter((id) => names.has(id)).map((id) => ({ user_id: id, display_name: names.get(id) ?? null })),
      // Reserved funds (spec 12.3) with their reserve / release entries, field by field. Additive: schema_version stays 1.
      // `schedule` is the optional reserve schedule (null = none); an entry's occurrence_date links it to a scheduled occurrence; `skipped_occurrences` are the skipped dates.
      reserved_funds: reservedFunds.map((f) => {
        const by = person(f.created_by, names)
        const sch = fundSchedule(f)
        return {
          id: f.id,
          name: f.name,
          account_id: f.account_id,
          target_amount_minor: f.target_amount_minor,
          currency: wallet.currency,
          target_date: f.target_date,
          wishlist_item_id: f.wishlist_item_id,
          event_id: f.event_id,
          note: f.note,
          created_by: by.id,
          created_by_label: by.label,
          created_at: f.created_at,
          schedule: sch ? { amount_minor: sch.amountMinor, currency: wallet.currency, frequency: sch.frequency, interval: sch.interval, start_date: sch.startDate, end_date: sch.endDate } : null,
          skipped_occurrences: reservedFundSkips.filter((k) => k.fund_id === f.id).map((k) => k.occurrence_date).sort(),
          entries: reservedFundEntries
            .filter((e) => e.fund_id === f.id)
            .map((e) => {
              const who = person(e.created_by, names)
              return { id: e.id, kind: e.kind, amount_minor: e.amount_minor, currency: wallet.currency, entry_date: e.entry_date, occurrence_date: e.occurrence_date ?? null, allocation_id: e.allocation_id ?? null, note: e.note, created_by: who.id, created_by_label: who.label, created_at: e.created_at }
            }),
        }
      }),
      // Expense splits (spec 9.6), field by field: the method, the percentages (basis points, Percentage only) and each share in minor units. A participant who is
      // not a current member is exported as null + "Former member" (a deleted account too). Additive: schema_version stays 1.
      splits: splits.map((x) => {
        const payer = person(x.payer, names)
        return {
          transaction_id: x.id,
          method: x.method,
          currency: wallet.currency,
          paid_by_user_id: payer.id,
          paid_by_label: payer.label,
          shares: x.shares.map((sh) => {
            const who = person(sh.user_id, names)
            return { user_id: who.id, label: who.label, amount_minor: sh.amount_minor, percentage_bp: sh.percentage_bp ?? null }
          }),
        }
      }),
      settlements: settlements.map((st) => {
        const payer = person(st.payer_user_id, names)
        const receiver = person(st.receiver_user_id, names)
        const by = person(st.created_by, names)
        return {
          id: st.id,
          payer_user_id: payer.id,
          payer_label: payer.label,
          receiver_user_id: receiver.id,
          receiver_label: receiver.label,
          amount_minor: st.amount_minor,
          currency: wallet.currency,
          date: st.date,
          note: st.note,
          created_by: by.id,
          created_by_label: by.label,
          created_at: st.created_at,
          transfer_transaction_id: st.transfer_transaction_id ?? null, // the transfer recorded with it (spec 9.6); null for a plain settlement
          transfer_wallet_id: st.transfer_transaction_id ? (st.transfer_wallet_id ?? wallet.id) : null, // that transfer's wallet: this one or another (spec 9.6)
        }
      }),
      // Income plans (spec 12.4): allowlisted field by field. A line's amount is a percentage (basis points) or a fixed minor amount; a null category_id /
      // fund_id on a category / fund line is a deleted destination. Line amounts are computed, never stored, so they are not exported. Additive: schema_version stays 1.
      income_plans: incomePlans.map((p) => {
        const by = person(p.created_by, names)
        return { id: p.id, name: p.name, currency: wallet.currency, created_by: by.id, created_by_label: by.label, created_at: p.created_at, lines: p.lines.map(exportLine) }
      }),
      income_allocations: incomeAllocations.map((a) => {
        const by = person(a.created_by, names)
        return { id: a.id, transaction_id: a.transaction_id, plan_id: a.plan_id, plan_name: a.plan_name, auto_applied: a.auto_applied === true, currency: wallet.currency, created_by: by.id, created_by_label: by.label, created_at: a.created_at, lines: a.lines.map(exportLine) }
      }),
      // Receipt details (spec 17.1), field by field: never the storage path or a link. `file` is the entry's name in the receipts ZIP. Additive: schema_version stays 1.
      receipts: receipts.map((r) => {
        const by = person(r.uploadedBy, names)
        return { id: r.id, transaction_id: r.transactionId, mime_type: r.mimeType, size_bytes: r.sizeBytes, created_at: r.createdAt, uploaded_by: by.id, uploaded_by_label: by.label, file: receiptZipPath(wallet.id, r.transactionId, r.id, r.mimeType) }
      }),
      transactions: transactions.map((t) => {
        const leg = (walletTransfers ?? []).find((x) => x.transaction_id === t.id)
        const by = person(t.created_by, names)
        const paid = person(t.paid_by_user_id, names, t.type === 'transfer')
        return {
          id: t.id,
          type: t.type,
          account_id: t.account_id,
          destination_account_id: t.destination_account_id,
          category_id: t.category_id,
          amount_minor: t.amount_minor,
          currency: wallet.currency,
          date: t.date,
          note: t.note,
          created_by: by.id,
          created_by_label: by.label,
          paid_by_user_id: paid.id,
          paid_by_label: paid.label,
          recurring_rule_id: t.recurring_rule_id ?? null, // null with a date = from a deleted recurring rule
          occurrence_date: t.occurrence_date ?? null,
          wishlist_item_id: t.wishlist_item_id ?? null, // null with no item = not linked; an id with no item in this file = from a deleted wishlist item
          installment_plan_id: t.installment_plan_id ?? null, // null with a number = from a deleted installment plan
          installment_number: t.installment_number ?? null,
          reserved_fund_id: t.reserved_fund_id ?? null, // null with no fund = not linked; an id with no fund in this file = from a deleted fund
          interest_for_transaction_id: t.interest_for_transaction_id ?? null, // the loan payment this interest expense was recorded with (spec 9.5)
          interest_statement_date: t.interest_statement_date ?? null, // set on a confirmed card interest charge (spec 7.2)
          // One side of a transfer to another wallet (spec 10.1): the link id and direction. The other wallet and its account only for a member of both wallets; never for a member of one.
          wallet_transfer_id: t.wallet_transfer_id ?? null,
          wallet_transfer_leg: t.wallet_transfer_leg ?? null,
          wallet_transfer_other: leg?.state === 'both' ? { wallet_id: leg.other_wallet_id, wallet_name: leg.other_wallet_name, account_id: leg.other_account_id, account_name: leg.other_account_name } : null,
        }
      }),
    }
  })
  const sum = (f: (w: (typeof wallets)[number]) => number) => wallets.reduce((n, w) => n + f(w), 0)
  return {
    schema_version: EXPORT_SCHEMA_VERSION,
    app: EXPORT_APP_NAME,
    exported_at: input.exportedAt.toISOString(),
    exported_by: input.userId,
    notes: [
      'Generated in your browser from the data you can currently read. Pending offline changes are not included.',
      'A shared wallet includes transactions created by other current members, because you can already see them in the app.',
      'People who are no longer members of a wallet are exported as null with the label "Former member".',
      'Account balances are derived (computed from the opening balance and transactions), not stored values. Amounts are integer minor units.',
    ],
    counts: {
      wallets: wallets.length,
      members: sum((w) => w.members.length),
      accounts: sum((w) => w.accounts.length),
      categories: sum((w) => w.categories.length),
      budgets: sum((w) => w.budgets.length),
      events: sum((w) => w.events.length),
      transactions: sum((w) => w.transactions.length),
      recurring_rules: sum((w) => w.recurring_rules.length),
      recurring_skips: sum((w) => w.recurring_skips.length),
      wishlist_items: sum((w) => w.wishlist_items.length) + input.privateWishlistItems.length,
      installment_plans: sum((w) => w.installment_plans.length),
      loan_extra_payments: sum((w) => w.loan_extra_payments.length),
      reserved_funds: sum((w) => w.reserved_funds.length),
      splits: sum((w) => w.splits.length),
      settlements: sum((w) => w.settlements.length),
      income_plans: sum((w) => w.income_plans.length),
      income_allocations: sum((w) => w.income_allocations.length),
      receipts: sum((w) => w.receipts.length),
    },
    profile: { display_name: input.profile.displayName, avatar_url: input.profile.avatarUrl },
    // Private items (no wallet) belong to the exporting user alone (spec 9.4); the declaration is theirs alone too.
    wishlist_private_items: input.privateWishlistItems.map((i) => wishlistFields(i, 'PHP', input.wishlistPrices ?? [], new Map([[input.userId, input.profile.displayName]]))),
    income_declaration: { net_monthly_income_minor: input.incomeDeclaration.netMonthlyIncomeMinor, work_hours_per_week: input.incomeDeclaration.workHoursPerWeek },
    wallets,
  }
}

export type ExportDocument = ReturnType<typeof buildExport>

export const exportFilename = (now: Date) => `moneywhere-export-${now.toISOString().slice(0, 10)}.json`
