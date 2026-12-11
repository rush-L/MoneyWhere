import { add, assertMinor, formatPeso, parseMinor, sub, type Minor } from '../../domain/finance'
import { monthLabel } from '../budgets/budget'
import type { ForecastReport } from './forecast'
import type { AffordBuffer } from './report'
import { equalShare } from './share'

/**
 * Can I afford this? (spec 13.1 report 20): whether an amount fits the selected wallets' money after what the Forecast already knows is coming. Pure and
 * read-only: it records nothing and is advice. Every sum goes through add/sub, so an unsafe integer makes the answer `{ kind: 'error' }`, never a wrong number.
 */

export type AffordVerdict = 'fits' | 'tight' | 'short'
/** How cards are counted: each in full (the default) or at what is left of the latest statement's minimum payment. */
export type AffordCards = 'full' | 'minimum'

export interface AffordInput {
  amount: Minor
  /** Index into the forecast months (0 = this month). */
  monthIndex: number
  buffer: AffordBuffer
  /** Default 'full'. Ignored for one account. */
  cards?: AffordCards
}

/** The money of whole wallets (or the user's share of them) up to the lowest point's month, as the breakdown lists it. Amounts are signed as they add up. */
export interface WalletsBreakdown {
  kind: 'wallets'
  /** Total Balance - Reserved. */
  spendableNow: Minor
  totalBalance: Minor
  reserved: Minor
  /** Card balances to pay (a deduction): in full, or the minimums when `cardsMode` is 'minimum'. */
  cardsToPay: Minor
  income: Minor
  /** Spending without loan interest (the interest is inside the loan payments). */
  spending: Minor
  loanPayments: Minor
  cardPayments: Minor
  reserving: Minor
  /** Free money by the end of the lowest point's month (My share: the user's free money). */
  free: Minor
  cardsMode: AffordCards
  /** My share only: the whole wallets' free money, the user's equal share of it and the split balance, which add up to `free`. */
  share?: { whole: Minor; equal: Minor; split: Minor }
}

/** One asset account's money up to the lowest point's month. */
export interface AccountBreakdown {
  kind: 'account'
  accountName: string
  walletName: string
  balance: Minor
  /** Reserved money earmarked on the account. */
  earmarked: Minor
  /** balance - earmarked. */
  spendableNow: Minor
  income: Minor
  transfersIn: Minor
  spending: Minor
  transfersOut: Minor
  payments: Minor
  reserving: Minor
  free: Minor
}
export type AffordBreakdown = WalletsBreakdown | AccountBreakdown

export interface AffordAnswer {
  kind: 'answer'
  mode: 'wallets' | 'share' | 'account'
  verdict: AffordVerdict
  amount: Minor
  monthIndex: number
  /** Free money at the end of each forecast month before the purchase. */
  free: Minor[]
  lowestIndex: number
  lowestMonth: string
  /** Lowest free money from the chosen month on, minus the amount. */
  left: Minor
  /** The safety buffer in minor units (0 for None). */
  buffer: Minor
  bufferChoice: AffordBuffer
  /** The first later forecast month index in which it would fit with the buffer; null = not within the horizon. Only set when it doesn't fit. */
  fitsFrom: number | null
  fitsFromMonth: string | null
  /** The number of forecast months (for "Not within the next N months"). */
  horizonMonths: number
  breakdown: AffordBreakdown
  noHistory: boolean
  omitted: string[]
  historyOnly: string[]
  fundsMissing: string[]
  loadingFunds: boolean
  /** Cards counted in full although the minimum was asked for (no minimum payment known). */
  cardsInFull: string[]
  /** My share: wallets left out (no member list or split balance on this device). */
  shareOmitted: string[]
  /** My share: centavos of a wallet's free money at the lowest point that did not divide evenly (magnitude). */
  shareLeftovers: { walletName: string; amount: Minor }[]
  /** One account: its wallet has no scheduled items on this device (only the balance and earmarks count). */
  accountHistoryOnly: boolean
}
export type AffordResult = AffordAnswer | { kind: 'error' } | { kind: 'noShare'; omitted: string[] }

export const AFFORD_OVERFLOW = "Can't compute this amount."
export const noShareMessage = (omitted: readonly string[]): string =>
  `My share can't be worked out: ${omitted.join(', ')} ${omitted.length === 1 ? 'has' : 'have'} no member list or split balances saved on this device. Connect to the internet to refresh it, or switch to Whole wallets.`

/** Where Can I afford this? checks: all the selected wallets, one wallet (its id) or one account of a wallet (`account:<id>`). */
export const ALL_WALLETS = 'all'
const ACCOUNT_PREFIX = 'account:'
export const accountScope = (accountId: string): string => `${ACCOUNT_PREFIX}${accountId}`
export const accountOfScope = (scope: string): string | null => (scope.startsWith(ACCOUNT_PREFIX) ? scope.slice(ACCOUNT_PREFIX.length) : null)

const clampIndex = (i: number, last: number) => Math.min(Math.max(0, Math.trunc(i)), last)

/**
 * The answer from a series of free money at the end of each month (before the purchase): the lowest point from the chosen month on, what is left,
 * the verdict and the first later month that would fit. Shared by whole wallets, My share and one account. Throws RangeError on overflow.
 */
function answerFromSeries(s: { free: readonly Minor[]; months: readonly string[]; amount: Minor; monthIndex: number; buffer: Minor; bufferChoice: AffordBuffer }) {
  const { free, months } = s
  const last = months.length - 1
  const amount = assertMinor(s.amount)
  const monthIndex = clampIndex(s.monthIndex, last)
  let lowestIndex = monthIndex
  for (let i = monthIndex; i <= last; i++) if ((free[i] ?? 0) < (free[lowestIndex] ?? 0)) lowestIndex = i
  const lowest = free[lowestIndex] ?? 0
  const left = sub(lowest, amount)
  const buffer = assertMinor(s.buffer)
  const verdict: AffordVerdict = left >= buffer ? 'fits' : left >= 0 ? 'tight' : 'short'
  let fitsFrom: number | null = null
  if (verdict !== 'fits') {
    // min over i >= k of free[i], built from the end, so the first k that works is the earliest.
    const suffixMin: Minor[] = []
    let m = Number.POSITIVE_INFINITY
    for (let i = last; i >= 0; i--) {
      m = Math.min(m, free[i] ?? 0)
      suffixMin[i] = m
    }
    for (let k = monthIndex + 1; k <= last; k++) {
      if (sub(suffixMin[k] ?? 0, amount) >= buffer) {
        fitsFrom = k
        break
      }
    }
  }
  return {
    verdict, amount, monthIndex, free: [...free], lowestIndex, lowest, lowestMonth: months[lowestIndex] ?? '', left, buffer, bufferChoice: s.bufferChoice,
    fitsFrom, fitsFromMonth: fitsFrom === null ? null : (months[fitsFrom] ?? null), horizonMonths: months.length,
  }
}

type Delta = { income: Minor; spending: Minor; loanPayments: Minor; cardPayments: Minor; reserving: Minor; net: Minor }

/** One forecast's free money at the end of each month: Spendable now - cards + each month's net (this month: what is still expected). */
export function freeSeries(f: ForecastReport, cards: AffordCards) {
  const spendableNow = sub(f.todayTotalBalance, f.reservedNow)
  const cardsToPay = cards === 'minimum' ? f.cardsAtMinimum : f.cardsToPay
  const base = sub(spendableNow, cardsToPay)
  // Per month deltas (this month: what is still expected).
  const deltas = f.months.map((m, i): Delta => {
    const s = f.scheduled[i]
    const income = i === 0 ? f.remaining.income : m.income
    const spending = sub(i === 0 ? f.remaining.spent : m.spent, s?.interest ?? 0)
    const loanPayments = s?.loanPayments ?? 0
    const cardPayments = s?.cardPayments ?? 0
    const reserving = f.funds[i]?.reserving ?? 0
    return { income, spending, loanPayments, cardPayments, reserving, net: sub(sub(sub(sub(income, spending), loanPayments), cardPayments), reserving) }
  })
  const free: Minor[] = []
  let running = base
  for (const d of deltas) {
    running = add(running, d.net)
    free.push(running)
  }
  return { spendableNow, cardsToPay, base, deltas, free }
}

/** The breakdown lines summed over the months up to and including `upTo`. */
function linesUpTo(deltas: readonly Delta[], upTo: number) {
  const part = deltas.slice(0, upTo + 1)
  const sumOf = (pick: (d: Delta) => Minor) => part.reduce((t, d) => add(t, pick(d)), 0)
  return { income: sumOf((d) => d.income), spending: sumOf((d) => d.spending), loanPayments: sumOf((d) => d.loanPayments), cardPayments: sumOf((d) => d.cardPayments), reserving: sumOf((d) => d.reserving) }
}

const unique = (names: readonly string[]) => [...new Set(names)]

export function affordability(f: ForecastReport, input: AffordInput): AffordResult {
  try {
    if (f.months.length === 0) return { kind: 'error' }
    const cards = input.cards ?? 'full'
    const fs = freeSeries(f, cards)
    const buffer = input.buffer === 'month' ? (f.months[1]?.spent ?? 0) : 0
    const r = answerFromSeries({ free: fs.free, months: f.months.map((m) => m.month), amount: input.amount, monthIndex: input.monthIndex, buffer, bufferChoice: input.buffer })
    const { lowest, ...rest } = r
    return {
      kind: 'answer',
      mode: 'wallets',
      ...rest,
      breakdown: {
        kind: 'wallets',
        spendableNow: fs.spendableNow,
        totalBalance: f.todayTotalBalance,
        reserved: f.reservedNow,
        cardsToPay: fs.cardsToPay,
        ...linesUpTo(fs.deltas, r.lowestIndex),
        free: lowest,
        cardsMode: cards,
      },
      noHistory: f.basis.length === 0,
      omitted: f.omitted,
      historyOnly: f.historyOnly,
      fundsMissing: f.fundsMissing,
      loadingFunds: f.loadingFunds,
      cardsInFull: cards === 'minimum' ? unique(f.cardsInFullAtMinimum) : [],
      shareOmitted: [],
      shareLeftovers: [],
      accountHistoryOnly: false,
    }
  } catch (e) {
    if (e instanceof RangeError) return { kind: 'error' }
    throw e
  }
}

/** One wallet as My share needs it: its own forecast, the number of its current members and the user's split balance today (null = not saved on this device). */
export interface ShareWalletInput {
  name: string
  forecast: ForecastReport
  memberCount: number | null
  splitToday: Minor | null
}

/**
 * The user's own answer (My share): per wallet the free money divided equally among its current members (toward zero) plus the user's split balance today,
 * summed over the wallets (the same equal + split rule as My share of Net Worth). A wallet without a member list or a split balance is named and left out, never counted
 * in full; none left = `noShare`. The buffer is the sum of each wallet's equal share of next month's Expected spending. `forecastOmitted` are wallets the Forecast leaves out.
 */
export function affordabilityMine(wallets: readonly ShareWalletInput[], input: AffordInput, forecastOmitted: readonly string[] = []): AffordResult {
  try {
    const shareOmitted = wallets.filter((w) => w.memberCount === null || w.splitToday === null).map((w) => w.name)
    const included = wallets.flatMap((w) => (w.memberCount !== null && w.splitToday !== null ? [{ w, n: w.memberCount, split: w.splitToday }] : []))
    const first = included[0]
    if (!first) return { kind: 'noShare', omitted: shareOmitted }
    const cards = input.cards ?? 'full'
    const months = first.w.forecast.months.map((m) => m.month)
    if (months.length === 0) return { kind: 'error' }
    const parts = included.map((x) => ({ ...x, fs: freeSeries(x.w.forecast, cards) }))
    const mine = months.map((_, i) => parts.reduce((t, p) => add(t, add(equalShare(p.fs.free[i] ?? 0, p.n).share, p.split)), 0))
    const buffer = input.buffer === 'month' ? parts.reduce((t, p) => add(t, equalShare(p.w.forecast.months[1]?.spent ?? 0, p.n).share), 0) : 0
    const r = answerFromSeries({ free: mine, months, amount: input.amount, monthIndex: input.monthIndex, buffer, bufferChoice: input.buffer })
    const at = r.lowestIndex
    const sum = (pick: (p: (typeof parts)[number]) => Minor) => parts.reduce((t, p) => add(t, pick(p)), 0)
    const lines = parts.map((p) => linesUpTo(p.fs.deltas, at))
    const lineSum = (pick: (l: (typeof lines)[number]) => Minor) => lines.reduce((t, l) => add(t, pick(l)), 0)
    const shareLeftovers = parts.flatMap((p) => {
      const rem = equalShare(p.fs.free[at] ?? 0, p.n).remainder
      return rem === 0 ? [] : [{ walletName: p.w.name, amount: Math.abs(rem) }]
    })
    const { lowest, ...rest } = r
    return {
      kind: 'answer',
      mode: 'share',
      ...rest,
      breakdown: {
        kind: 'wallets',
        spendableNow: sum((p) => p.fs.spendableNow),
        totalBalance: sum((p) => p.w.forecast.todayTotalBalance),
        reserved: sum((p) => p.w.forecast.reservedNow),
        cardsToPay: sum((p) => p.fs.cardsToPay),
        income: lineSum((l) => l.income),
        spending: lineSum((l) => l.spending),
        loanPayments: lineSum((l) => l.loanPayments),
        cardPayments: lineSum((l) => l.cardPayments),
        reserving: lineSum((l) => l.reserving),
        free: lowest,
        cardsMode: cards,
        share: { whole: sum((p) => p.fs.free[at] ?? 0), equal: sum((p) => equalShare(p.fs.free[at] ?? 0, p.n).share), split: sum((p) => p.split) },
      },
      noHistory: parts.every((p) => p.w.forecast.basis.length === 0),
      omitted: unique([...forecastOmitted, ...parts.flatMap((p) => p.w.forecast.omitted)]),
      historyOnly: unique(parts.flatMap((p) => p.w.forecast.historyOnly)),
      fundsMissing: unique(parts.flatMap((p) => p.w.forecast.fundsMissing)),
      loadingFunds: parts.some((p) => p.w.forecast.loadingFunds),
      cardsInFull: cards === 'minimum' ? unique(parts.flatMap((p) => p.w.forecast.cardsInFullAtMinimum)) : [],
      shareOmitted,
      shareLeftovers,
      accountHistoryOnly: false,
    }
  } catch (e) {
    if (e instanceof RangeError) return { kind: 'error' }
    throw e
  }
}

/** What one account's check needs: its money today and the scheduled money to and from it, one entry per forecast month (index 0 = what is still to come this month). */
export interface AccountAffordInput {
  accountName: string
  walletName: string
  months: readonly string[]
  /** The account's balance today (pending items included) and the Reserved money earmarked on it. */
  balance: Minor
  earmarked: Minor
  flows: { income: Minor; transfersIn: Minor; spending: Minor; transfersOut: Minor; payments: Minor; reserving: Minor }[]
  /** The wallet has no scheduled items on this device: only the balance and the earmarks count. */
  historyOnly: boolean
  /** The wallet's funds can't be loaded (its reserved money is unknown) / are still loading. */
  fundsMissing: boolean
  loadingFunds: boolean
}

/**
 * One asset account (spec 13.1 report 20, One account): balance - earmarked + each month's scheduled money in (income, transfers in) minus out (spending, transfers out,
 * payments from it, reserving of its funds). The wallet's usual income and spending, budgets and card balances are not tied to an account and never counted.
 * The buffer is next month's scheduled money out of it.
 */
export function accountAffordability(a: AccountAffordInput, input: AffordInput): AffordResult {
  try {
    if (a.months.length === 0) return { kind: 'error' }
    const none = { income: 0, transfersIn: 0, spending: 0, transfersOut: 0, payments: 0, reserving: 0 }
    const flows = a.months.map((_, i) => a.flows[i] ?? none)
    const spendableNow = sub(a.balance, a.earmarked)
    const free: Minor[] = []
    let running = spendableNow
    for (const f of flows) {
      running = add(running, sub(sub(sub(sub(add(f.income, f.transfersIn), f.spending), f.transfersOut), f.payments), f.reserving))
      free.push(running)
    }
    const out = (f: (typeof flows)[number]) => add(add(add(f.spending, f.transfersOut), f.payments), f.reserving)
    const next = flows[1]
    const buffer = input.buffer === 'month' && next ? out(next) : 0
    const r = answerFromSeries({ free, months: a.months, amount: input.amount, monthIndex: input.monthIndex, buffer, bufferChoice: input.buffer })
    const part = flows.slice(0, r.lowestIndex + 1)
    const sumOf = (pick: (f: (typeof flows)[number]) => Minor) => part.reduce((t, f) => add(t, pick(f)), 0)
    const { lowest, ...rest } = r
    return {
      kind: 'answer',
      mode: 'account',
      ...rest,
      breakdown: {
        kind: 'account',
        accountName: a.accountName,
        walletName: a.walletName,
        balance: a.balance,
        earmarked: a.earmarked,
        spendableNow,
        income: sumOf((f) => f.income),
        transfersIn: sumOf((f) => f.transfersIn),
        spending: sumOf((f) => f.spending),
        transfersOut: sumOf((f) => f.transfersOut),
        payments: sumOf((f) => f.payments),
        reserving: sumOf((f) => f.reserving),
        free: lowest,
      },
      noHistory: false,
      omitted: [],
      historyOnly: [],
      fundsMissing: a.fundsMissing ? [a.walletName] : [],
      loadingFunds: a.loadingFunds,
      cardsInFull: [],
      shareOmitted: [],
      shareLeftovers: [],
      accountHistoryOnly: a.historyOnly,
    }
  } catch (e) {
    if (e instanceof RangeError) return { kind: 'error' }
    throw e
  }
}

/** What a Wishlist item asks the card to check: its target minus what is reserved in its fund, never below zero. */
export const wishlistAffordAmount = (target: Minor, fundReserved: Minor): Minor => Math.max(0, sub(target, fundReserved))

export const AMOUNT_EMPTY = 'Enter an amount.'
export const AMOUNT_INVALID = 'Enter an amount like 1500 or 1500.50.'
export const AMOUNT_ZERO = 'The amount must be greater than zero.'

export type AmountParse = { ok: true; amount: Minor } | { ok: false; message: string }

/** The Amount field: greater than zero, in the existing amount format. Empty, invalid and zero give a message and no answer. */
export function parseAffordAmount(text: string): AmountParse {
  const t = text.trim()
  if (t === '') return { ok: false, message: AMOUNT_EMPTY }
  let amount: Minor
  try {
    amount = parseMinor(t)
  } catch (e) {
    return { ok: false, message: e instanceof RangeError ? AFFORD_OVERFLOW : AMOUNT_INVALID }
  }
  if (amount <= 0) return { ok: false, message: AMOUNT_ZERO }
  return { ok: true, amount }
}

// ---- sentences (exactly the wording of the spec) ----------------------------------------------------------------

export function answerSentence(a: AffordAnswer): string {
  const lowest = a.lowestIndex > a.monthIndex ? ` The lowest point is ${monthLabel(a.lowestMonth)}.` : ''
  if (a.verdict === 'fits') return `Fits: about ${formatPeso(a.left)} left after upcoming commitments.${lowest}`
  if (a.verdict === 'tight') return `It fits, but leaves about ${formatPeso(a.left)}, less than one month of spending (${formatPeso(a.buffer)}).${lowest}`
  return `Doesn't fit yet: about ${formatPeso(sub(0, a.left))} short.${lowest}`
}

/** Only for Tight and Doesn't fit yet. */
export function fitsFromSentence(a: AffordAnswer): string | null {
  if (a.verdict === 'fits') return null
  return a.fitsFromMonth !== null ? `It would fit in ${monthLabel(a.fitsFromMonth)}.` : `Not within the next ${a.horizonMonths} months at this pace.`
}

export const SHORT_GUIDANCE = "Waiting, saving up with a wishlist item or a reserved fund, or a smaller amount can help. Paying by card doesn't change this: a card balance is paid from the same money."
export const VERDICT_LABEL: Record<AffordVerdict, string> = { fits: 'Fits', tight: 'Tight', short: "Doesn't fit yet" }
export const VERDICT_TONE: Record<AffordVerdict, 'good' | 'caution' | 'info'> = { fits: 'good', tight: 'caution', short: 'info' }

export const AFFORD_ESTIMATE_NOTE = 'An estimate from your balances and the Forecast below; nothing is recorded.'
export const AFFORD_SHARED_NOTE = "In Whole wallets, shared wallets count in full (the whole wallet's money and commitments)."
export const AFFORD_SHARE_NOTE = "My share: each wallet's free money is divided equally among its current members, plus what you're owed and minus what you owe in split wallets, as in My share of Net Worth."
export const AFFORD_MINIMUM_NOTE = "Paying only the minimum leaves the rest of the card balance owed and interest will follow. Later statements' minimums aren't counted."
export const AFFORD_ACCOUNT_NOTE = "For one account only what is scheduled to or from it counts. The wallet's usual income and spending and its card balances aren't split by account."
export const AFFORD_ACCOUNT_SHARE_NOTE = "My share doesn't apply to one account: it is checked in full."
export const AFFORD_NO_HISTORY_NOTE = "There isn't enough history to estimate usual income and spending, so only balances and scheduled items are counted."
export const AFFORD_HORIZON_HINT = 'Change the forecast length below to look further ahead.'
export const affordReservedNote = (reserved: Minor) => `${formatPeso(reserved)} already reserved in its fund isn't counted again.`

const list = (names: readonly string[]) => names.join(', ')

/** The notes under the answer, in order; only those that apply. `shareOn` = the Reports My share toggle is on (it doesn't apply to one account). */
export function affordNotes(a: AffordAnswer, shareOn = false): string[] {
  const out = [AFFORD_ESTIMATE_NOTE]
  if (a.mode === 'account') {
    out.push(AFFORD_ACCOUNT_NOTE)
    if (a.accountHistoryOnly && a.breakdown.kind === 'account') out.push(`No scheduled items are saved on this device for ${a.breakdown.walletName}, so only the account's balance and reserved money are counted.`)
    if (shareOn) out.push(AFFORD_ACCOUNT_SHARE_NOTE)
  } else {
    out.push(a.mode === 'share' ? AFFORD_SHARE_NOTE : AFFORD_SHARED_NOTE)
    if (a.shareOmitted.length > 0) out.push(`My share leaves out ${list(a.shareOmitted)}: its saved data has no member list or split balances. Connect to the internet to refresh it.`)
    for (const l of a.shareLeftovers) out.push(`${formatPeso(l.amount)} of ${l.walletName}'s free money couldn't be split evenly.`)
    if (a.breakdown.kind === 'wallets' && a.breakdown.cardsMode === 'minimum') {
      out.push(AFFORD_MINIMUM_NOTE)
      if (a.cardsInFull.length > 0) out.push(`Counted in full (no minimum payment known): ${list(a.cardsInFull)}.`)
    }
    if (a.noHistory) out.push(AFFORD_NO_HISTORY_NOTE)
    if (a.omitted.length > 0) out.push(`Left out: ${list(a.omitted)} (no Net Worth data to forecast from).`)
    if (a.historyOnly.length > 0) out.push(`Forecast from history only for ${list(a.historyOnly)}: no scheduled items or card-installment deductions are counted, so each card's whole balance counts.`)
  }
  for (const name of a.fundsMissing) out.push(`Reserved money in ${name} isn't known on this device yet, so the money left may be lower.`)
  if (a.loadingFunds) out.push('Reserved funds are still loading, so the money left may be lower.')
  return out
}

// ---- where the check starts ----------------------------------------------------------------------------------------

/** What opens Reports at this card: a Wishlist item or the Dashboard's wallet. */
export interface AffordPrefill { source: 'wishlist' | 'dashboard'; amountMinor: number | null; walletId: string | null; name: string | null; reservedMinor: number }

/** The Dashboard's Can I afford this?: no amount, no item name, nothing reserved. */
export const dashboardAffordPrefill = (walletId: string): AffordPrefill => ({ source: 'dashboard', amountMinor: null, walletId, name: null, reservedMinor: 0 })

/**
 * Where Check against starts: the target's wallet when it is one of the included wallets, otherwise all of them with a note that says why. Never changes the
 * Reports wallet selection.
 */
export function affordStart(target: { walletId: string | null; source: 'wishlist' | 'dashboard' }, walletIds: readonly string[]): { scope: string; scopeNote: string | null } {
  if (target.walletId !== null && walletIds.includes(target.walletId)) return { scope: target.walletId, scopeNote: null }
  if (target.source === 'dashboard') return { scope: ALL_WALLETS, scopeNote: "This wallet isn't selected in Reports, so all the selected wallets are checked." }
  return {
    scope: ALL_WALLETS,
    scopeNote: target.walletId === null ? 'This item is private, so all the selected wallets are checked.' : "This item's wallet isn't selected in Reports, so all the selected wallets are checked.",
  }
}
