import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatMinor, type Minor } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { Segmented } from '../../ui/Segmented'
import { monthLabel } from '../budgets/budget'
import {
  AFFORD_HORIZON_HINT, AFFORD_OVERFLOW, ALL_WALLETS, SHORT_GUIDANCE, VERDICT_LABEL, VERDICT_TONE, accountScope, affordNotes, affordReservedNote, answerSentence, fitsFromSentence, noShareMessage, parseAffordAmount,
  type AffordAnswer, type AffordCards, type AffordInput, type AffordResult,
} from './affordability'
import type { AffordBuffer } from './report'

export { ALL_WALLETS }

/** Where the check came from (a Wishlist item or the Dashboard): shown above the answer and used as the starting amount. */
export interface AffordContext {
  n: number
  source: 'wishlist' | 'dashboard'
  /** The Wishlist item's name; null from the Dashboard (nothing is named). */
  name: string | null
  /** The starting amount; null = empty (the Dashboard). */
  amountMinor: Minor | null
  reservedMinor: Minor
  /** Why all the selected wallets are checked (the item is private or its wallet isn't selected), or null. */
  scopeNote: string | null
}

/** A wallet Check against can name, with its asset accounts. */
export interface AffordWalletOption {
  id: string
  name: string
  accounts: { id: string; name: string }[]
}

const BUFFER_OPTIONS = [['none', 'None'], ['month', 'One month of spending']] as const
const CARDS_OPTIONS = [['full', 'Pay in full'], ['minimum', 'Minimum payment']] as const

/**
 * Report 20 (spec 13.1): does an amount fit after what is already coming? Read-only: it records nothing and changes no other report. The page works the answer
 * out (`compute`) for the chosen scope with the same schedules as the Forecast below; this only asks and shows.
 */
export function AffordabilitySection({ months, compute, wallets, scope, onScope, buffer, onBuffer, showCards, shareOn, context }: {
  /** The forecast months (the When choices). */
  months: readonly string[]
  compute: (input: AffordInput) => AffordResult
  /** The included wallets and their asset accounts: Check against is offered when there is more than one choice. */
  wallets: readonly AffordWalletOption[]
  scope: string
  onScope: (scope: string) => void
  buffer: AffordBuffer
  onBuffer: (b: AffordBuffer) => void
  /** Cards is offered: the scope is not one account and some card balance is owed. */
  showCards: boolean
  /** The Reports My share toggle is on. */
  shareOn: boolean
  context?: AffordContext
}) {
  const [text, setText] = useState(() => (context && context.amountMinor !== null ? formatMinor(context.amountMinor) : ''))
  const [monthIndex, setMonthIndex] = useState(0)
  const [cards, setCards] = useState<AffordCards>('full') // not remembered
  const ref = useRef<HTMLDivElement>(null)
  const amountRef = useRef<HTMLInputElement>(null)
  // Coming from the Wishlist or the Dashboard: bring the card into view once (it is rendered only after the reports have loaded); from the Dashboard focus the empty Amount.
  // Guarded: jsdom has no scrollIntoView.
  const contextN = context?.n
  const fromDashboard = context?.source === 'dashboard'
  useEffect(() => {
    if (contextN === undefined) return
    const el = ref.current
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' })
    if (fromDashboard) amountRef.current?.focus({ preventScroll: true })
  }, [contextN, fromDashboard])

  const parsed = parseAffordAmount(text)
  const index = Math.min(monthIndex, Math.max(0, months.length - 1))
  const amount = parsed.ok ? parsed.amount : null
  const effectiveCards: AffordCards = showCards ? cards : 'full'
  const result = useMemo(() => (amount === null ? null : compute({ amount, monthIndex: index, buffer, cards: effectiveCards })), [amount, compute, index, buffer, effectiveCards])
  const message = text.trim() === '' ? null : parsed.ok ? null : parsed.message
  const answer = result?.kind === 'answer' ? result : null
  const showReserved = !!context && context.reservedMinor > 0
  const choices = (wallets.length > 1 ? 1 : 0) + wallets.length + wallets.reduce((n, w) => n + w.accounts.length, 0)

  return (
    <div className="card" ref={ref}>
      <Section title="Can I afford this?">
        <div className="afford-form">
          <Field label="Amount (₱)" error={message}>
            <input ref={amountRef} inputMode="decimal" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={message ? true : undefined} />
          </Field>
          <Field label="When" hint={AFFORD_HORIZON_HINT}>
            <select value={index} onChange={(e) => setMonthIndex(Number(e.target.value))}>
              {months.map((m, i) => <option key={m} value={i}>{i === 0 ? `This month (${monthLabel(m)})` : monthLabel(m)}</option>)}
            </select>
          </Field>
          {choices > 1 && (
            <Field label="Check against">
              <select value={scope} onChange={(e) => onScope(e.target.value)}>
                {wallets.length > 1 && <option value={ALL_WALLETS}>All selected wallets</option>}
                {wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                {wallets.filter((w) => w.accounts.length > 0).map((w) => (
                  <optgroup key={w.id} label={`${w.name} accounts`}>
                    {w.accounts.map((a) => <option key={a.id} value={accountScope(a.id)}>{a.name}</option>)}
                  </optgroup>
                ))}
              </select>
            </Field>
          )}
          <div className="afford-buffer">
            <span>Safety buffer</span>
            <Segmented label="Safety buffer" value={buffer} options={BUFFER_OPTIONS} onChange={onBuffer} />
          </div>
          {showCards && (
            <div className="afford-buffer">
              <span>Cards</span>
              <Segmented label="Cards" value={cards} options={CARDS_OPTIONS} onChange={setCards} />
            </div>
          )}
        </div>
        {context?.name && <p className="afford-context"><strong>Checking:</strong> {context.name}</p>}
        {context?.scopeNote && <p className="note info">{context.scopeNote}</p>}
        {showReserved && <p className="muted report-hint">{affordReservedNote(context.reservedMinor)}</p>}
        <div role="status" aria-live="polite" aria-label="Affordability answer" className="afford-result">
          {result?.kind === 'error' && <p className="note">{AFFORD_OVERFLOW}</p>}
          {result?.kind === 'noShare' && <p className="note">{noShareMessage(result.omitted)}</p>}
          {answer && <Answer a={answer} />}
        </div>
        {answer && (
          <ul className="afford-notes">
            {affordNotes(answer, shareOn).map((n) => <li key={n} className="muted report-hint">{n}</li>)}
          </ul>
        )}
      </Section>
    </div>
  )
}

function Answer({ a }: { a: AffordAnswer }) {
  const later = fitsFromSentence(a)
  const b = a.breakdown
  const month = monthLabel(a.lowestMonth)
  return (
    <>
      <div className="afford-verdict">
        <Badge tone={VERDICT_TONE[a.verdict]}>{VERDICT_LABEL[a.verdict]}</Badge>
        <p>{answerSentence(a)}</p>
      </div>
      {later && <p>{later}</p>}
      {a.verdict === 'short' && <p className="muted">{SHORT_GUIDANCE}</p>}
      <dl className="afford-list" aria-label="How this is worked out">
        {b.kind === 'account' ? (
          <>
            <Line label="Account balance" sub={b.accountName} minor={b.balance} />
            {b.earmarked !== 0 && <Line label="Reserved on this account" minor={b.earmarked} prefix="−" />}
            {b.income !== 0 && <Line label="Scheduled income in" minor={b.income} prefix="+" />}
            {b.transfersIn !== 0 && <Line label="Transfers in" minor={b.transfersIn} prefix="+" />}
            {b.spending !== 0 && <Line label="Scheduled spending" minor={b.spending} prefix="−" />}
            {b.transfersOut !== 0 && <Line label="Transfers out" minor={b.transfersOut} prefix="−" />}
            {b.payments !== 0 && <Line label="Payments from this account" minor={b.payments} prefix="−" />}
            {b.reserving !== 0 && <Line label="Scheduled reserving" minor={b.reserving} prefix="−" />}
            <Line label={`Free money by the end of ${month}`} minor={b.free} strong />
          </>
        ) : (
          <>
            <Line label="Spendable now" sub={<>Total Balance <Money minor={b.totalBalance} /> minus Reserved <Money minor={b.reserved} /></>} minor={b.spendableNow} />
            {b.cardsToPay !== 0 && <Line label={b.cardsMode === 'minimum' ? 'Card minimum payments' : 'Card balances to pay'} minor={b.cardsToPay} prefix="−" />}
            <Line label="Income expected" minor={b.income} prefix="+" />
            <Line label="Spending expected" sub="without loan interest" minor={b.spending} prefix="−" />
            {b.loanPayments !== 0 && <Line label="Loan payments" minor={b.loanPayments} prefix="−" />}
            {b.cardPayments !== 0 && <Line label="Card installment payments" minor={b.cardPayments} prefix="−" />}
            {b.reserving !== 0 && <Line label="Scheduled reserving" minor={b.reserving} prefix="−" />}
            {b.share ? (
              <>
                <Line label={`Free money of the whole wallets by the end of ${month}`} minor={b.share.whole} />
                <Line label="Your equal share" minor={b.share.equal} />
                <Line label="Split balance" minor={b.share.split} />
                <Line label={`Your free money by the end of ${month}`} minor={b.free} strong />
              </>
            ) : (
              <Line label={`Free money by the end of ${month}`} minor={b.free} strong />
            )}
          </>
        )}
        <Line label="This purchase" minor={a.amount} prefix="−" />
        <Line label="Left" minor={a.left} strong />
        <Line label="Safety buffer" minor={a.buffer} />
      </dl>
    </>
  )
}

function Line({ label, sub, minor, prefix, strong }: { label: string; sub?: ReactNode; minor: Minor; prefix?: string; strong?: boolean }) {
  return (
    <div className={`afford-line${strong ? ' is-strong' : ''}`}>
      <dt>{label}{sub && <small>{sub}</small>}</dt>
      <dd className={minor < 0 ? 'neg' : undefined}><Money minor={minor} prefix={prefix} /></dd>
    </div>
  )
}
