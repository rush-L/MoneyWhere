/** The UUID already exists but is not this user's row (or is invisible to them). Never retried. */
export class IntegrityError extends Error {}

/** Shown for a confirmation the server rejected because that occurrence already has a transaction (spec 9.3). */
export const OCCURRENCE_TAKEN_MESSAGE = 'This occurrence was already recorded.'
/** A second confirmation of the same recurring occurrence hit the (rule, occurrence) unique key. A rule violation: BLOCKED, never retried, dropped or rewritten. Its message is what the outbox item shows. */
export class OccurrenceTakenError extends IntegrityError {
  constructor() {
    super(OCCURRENCE_TAKEN_MESSAGE)
  }
}
/** The unique constraint on transactions (recurring_rule_id, occurrence_date). The id's own primary key is a different constraint, so the idempotent same-id replay is never confused with it. */
export const OCCURRENCE_KEY = 'transactions_recurring_occurrence_key'

/** Shown for a purchase the server rejected because that wishlist item already has one (spec 9.4). */
export const ITEM_BOUGHT_MESSAGE = 'This item was already bought.'
/** A second purchase of the same wishlist item hit the one-purchase unique key. A rule violation: BLOCKED, never retried, dropped or rewritten. */
export class ItemBoughtError extends IntegrityError {
  constructor() {
    super(ITEM_BOUGHT_MESSAGE)
  }
}
/** The unique index on transactions (wishlist_item_id) for expenses. Different from the id's own primary key, so a same-id replay is never confused with it. */
export const WISHLIST_PURCHASE_KEY = 'transactions_wishlist_purchase_key'

/** Shown for a confirmation the server rejected because that installment payment already has a transaction (spec 9.5). */
export const PAYMENT_TAKEN_MESSAGE = 'This payment was already recorded.'
/** A second confirmation of the same installment payment hit the (plan, number) unique key. A rule violation: BLOCKED, never retried, dropped or rewritten. */
export class PaymentTakenError extends IntegrityError {
  constructor() {
    super(PAYMENT_TAKEN_MESSAGE)
  }
}
/** The unique constraint on transactions (installment_plan_id, installment_number). Different from the id's own primary key, so a same-id replay is never confused with it. */
export const PAYMENT_KEY = 'transactions_installment_payment_key'

/** Shown for a confirmation the server rejected because that card statement already has an interest expense (spec 7.2). */
export const INTEREST_TAKEN_MESSAGE = 'This interest charge was already recorded.'
/** A second confirmation of the same interest charge hit the (account, statement date) unique key. A rule violation: BLOCKED, never retried, dropped or rewritten. */
export class InterestTakenError extends IntegrityError {
  constructor() {
    super(INTEREST_TAKEN_MESSAGE)
  }
}
/** The unique constraint on transactions (account_id, interest_statement_date). Different from the id's own primary key. */
export const INTEREST_KEY = 'transactions_card_interest_key'
/** SQLSTATE for card terms the database refuses (spec 7.2): an interest link on a card without terms, terms on a non-card or a card without a due day. */
export const CARD_TERMS_CODE = 'MWC01'
export const CARD_TERMS_GONE_MESSAGE = 'This card no longer has card terms.'
export class CardTermsGoneError extends IntegrityError {
  constructor() {
    super(CARD_TERMS_GONE_MESSAGE)
  }
}
/** SQLSTATE for an edit that changes the account or type of an interest expense (spec 7.2). */
export const INTEREST_LOCKED_CODE = 'MWC03'
export const INTEREST_LOCKED_MESSAGE = "This expense is an interest charge, so its account and type can't change."
export class InterestLockedError extends IntegrityError {
  constructor() {
    super(INTEREST_LOCKED_MESSAGE)
  }
}

/** SQLSTATE the database raises when a category's kind does not match the transaction type (income categories, spec 11.1). A rule violation: never retried. */
export const CATEGORY_KIND_CODE = 'MW001'

/** SQLSTATE the database raises for a transaction write (or invitation) on an archived wallet (spec section 5). A rule violation: the outbox item becomes BLOCKED, never retried, never dropped, never rewritten. */
export const WALLET_ARCHIVED_CODE = 'MW002'

/** SQLSTATEs the database raises for a split it refuses (spec 9.6): a participant who is not a current member, shares that are not valid or do not add up, a split on something that is not an expense. Rule violations: BLOCKED, never retried, dropped or rewritten. */
export const SPLIT_MEMBER_CODE = 'MW011'
export const SPLIT_SHARES_CODE = 'MW012'
export const SPLIT_TYPE_CODE = 'MW013'
export const SPLIT_MEMBER_MESSAGE = 'The split includes someone who is no longer a member'
export const SPLIT_SHARES_MESSAGE = "The split's shares do not add up to the amount"
export const SPLIT_TYPE_MESSAGE = 'A transfer cannot be split'
export class SplitRefusedError extends IntegrityError {}
/** The refusal as an error with the spec's message, or null when this is not a split refusal. */
export function splitRefusal(e: unknown): SplitRefusedError | null {
  const code = (e as { code?: string } | null)?.code
  return code === SPLIT_MEMBER_CODE ? new SplitRefusedError(SPLIT_MEMBER_MESSAGE) : code === SPLIT_SHARES_CODE ? new SplitRefusedError(SPLIT_SHARES_MESSAGE) : code === SPLIT_TYPE_CODE ? new SplitRefusedError(SPLIT_TYPE_MESSAGE) : null
}

export type FailureKind = 'network' | 'transient' | 'permanent'

/** Raw PostgREST error plus HTTP status; thrown by the transaction service for the sync engine to classify. */
export interface SendFailure {
  code?: string
  message?: string
  status?: number
}

/**
 * network   Supabase unreachable (browser "online" proves nothing): keep PENDING, stop the run, retry on reconnect.
 * transient 5xx / auth hiccup / unknown: FAILED, retried on the next trigger.
 * permanent RLS, FK, CHECK, integrity: BLOCKED. Retrying cannot help and must not alter the transaction.
 */
export function classifyFailure(e: unknown): FailureKind {
  if (e instanceof IntegrityError) return 'permanent'
  if (e instanceof TypeError) return 'network' // fetch() rejects with TypeError when offline
  const f = (e ?? {}) as SendFailure
  const msg = (f.message ?? '').toLowerCase()
  if (f.status === 0 || (!f.code && /failed to fetch|networkerror|network request failed|load failed/.test(msg))) return 'network'
  if (f.status === 401 || f.code === 'PGRST301' || f.code === 'PGRST303') return 'transient' // token expired; refresh then retry
  if ((f.status ?? 0) >= 500 || f.code?.startsWith('08')) return 'transient'
  if (f.code === '42501' || f.code === CATEGORY_KIND_CODE || f.code === WALLET_ARCHIVED_CODE || f.code === SPLIT_MEMBER_CODE || f.code === SPLIT_SHARES_CODE || f.code === SPLIT_TYPE_CODE || f.code === SETTLEMENT_TRANSFER_CODE || f.code === WALLET_TRANSFER_CODE || f.code === CARD_TERMS_CODE || f.code === INTEREST_LOCKED_CODE || f.code === LOAN_EXTRA_LOCKED_CODE || f.code === LOAN_EXTRA_DELETE_CODE || f.code === LOAN_EXTRA_PAID_OFF_CODE || /^(22|23)/.test(f.code ?? '') || f.code?.startsWith('PGRST') || (f.status ?? 0) >= 400) return 'permanent'
  return 'transient'
}

export const describeFailure = (e: unknown) => {
  const f = (e ?? {}) as SendFailure
  return (e instanceof Error ? e.message : [f.code, f.message].filter(Boolean).join(': ') || 'Unknown error').slice(0, 300)
}

/** Shown for an edit the server refused because the expense was spent from a reserved fund (spec 12.3): its type and account are locked. */
export const FUND_LINK_LOCKED_MESSAGE = "This expense was spent from a reserved fund, so its account and type can't change."
/** SQLSTATE the database raises when a fund-linked expense changes type or account (spec 12.3). A rule violation: BLOCKED, never retried, dropped or rewritten. */
export const FUND_LINK_LOCKED_CODE = 'MW009'
export class FundLinkLockedError extends IntegrityError {
  constructor() {
    super(FUND_LINK_LOCKED_MESSAGE)
  }
}

/** Shown for an edit or delete the server refused because the transfer belongs to a settlement (spec 9.6). */
export const SETTLEMENT_TRANSFER_MESSAGE = 'This transfer belongs to a settlement. Delete the settlement in Balances instead.'
/** SQLSTATE the database raises for a direct edit or delete of a settlement's transfer (spec 9.6). A rule violation: BLOCKED, never retried, dropped or rewritten. */
export const SETTLEMENT_TRANSFER_CODE = 'MW024'
export class SettlementTransferLockedError extends IntegrityError {
  constructor() {
    super(SETTLEMENT_TRANSFER_MESSAGE)
  }
}

/** Shown for an edit or delete the server refused because the transfer moves money between two wallets (spec 10.1). */
export const WALLET_TRANSFER_MESSAGE = 'This transfer moves money between two wallets. Edit or delete it from its details, online.'
/** SQLSTATE the database raises for a direct edit or delete of either side of a transfer to another wallet (spec 10.1). A rule violation: BLOCKED, never retried, dropped or rewritten. */
export const WALLET_TRANSFER_CODE = 'MW025'
export class WalletTransferLockedError extends IntegrityError {
  constructor() {
    super(WALLET_TRANSFER_MESSAGE)
  }
}

/** Shown for an edit the server refused because the transfer is an extra payment of a loan schedule (spec 9.5, Loan follow-ups). */
export const LOAN_EXTRA_LOCKED_MESSAGE = "This transfer is an extra payment of a loan schedule, so its amount, accounts and date can't change. Delete it to undo the extra payment."
/** SQLSTATE the database raises for an edit of an extra payment's amount, accounts, type or date. A rule violation: BLOCKED, never retried, dropped or rewritten. */
export const LOAN_EXTRA_LOCKED_CODE = 'MWL01'
export class LoanExtraLockedError extends IntegrityError {
  constructor() {
    super(LOAN_EXTRA_LOCKED_MESSAGE)
  }
}
/** Shown for a delete of an extra payment's transfer while a payment recorded after it exists. */
export const LOAN_EXTRA_DELETE_MESSAGE = 'Delete the payments recorded after this extra payment first.'
export const LOAN_EXTRA_DELETE_CODE = 'MWL02'
export class LoanExtraDeleteError extends IntegrityError {
  constructor() {
    super(LOAN_EXTRA_DELETE_MESSAGE)
  }
}
/** Shown for a delete of an earlier extra payment's transfer while the loan is paid off (spec 9.5, Loan safety): delete the payoff payment first. */
export const LOAN_EXTRA_PAID_OFF_MESSAGE = 'This loan is paid off. Delete the payoff payment first.'
export const LOAN_EXTRA_PAID_OFF_CODE = 'MWL03'
export class LoanExtraPaidOffError extends IntegrityError {
  constructor() {
    super(LOAN_EXTRA_PAID_OFF_MESSAGE)
  }
}
