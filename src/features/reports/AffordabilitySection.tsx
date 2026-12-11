import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { formatMinor, type Minor } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { Field } from '../../ui/Field'
import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { Segmented } from '../../ui/Segmented'
import { monthLabel } from '../budgets/budget'
import {
  AFFORD_HORIZON_HINT, AFFORD_OVERFLOW, SHORT_GUIDANCE, VERDICT_LABEL, VERDICT_TONE, affordNotes, affordReservedNote, affordability, answerSentence, fitsFromSentence, parseAffordAmount, type AffordAnswer,
} from './affordability'
import type { ForecastReport } from './forecast'
import type { AffordBuffer } from './report'

/** Where the check came from (a Wishlist item): shown above the answer and used as the starting amount. */
export interface AffordContext {
  n: number
  name: string
  amountMinor: Minor
  reservedMinor: Minor
  /** Why all the selected wallets are checked (the item is private or its wallet isn't selected), or null. */
  scopeNote: string | null
}

export const ALL_WALLETS = 'all'

const BUFFER_OPTIONS = [['none', 'None'], ['month', 'One month of spending']] as const

/**
 * Report 20 (spec 13.1): does an amount fit after what is already coming? Read-only: it records nothing and changes no other report. The forecast it reads
 * is the one of the chosen scope (all the selected wallets, or one), computed by the page with the same schedules as the Forecast below.
 */
export function AffordabilitySection({ forecast, wallets, scope, onScope, buffer, onBuffer, context }: {
  forecast: ForecastReport
  /** The included wallets: Check against is offered when there is more than one. */
  wallets: readonly { id: string; name: string }[]
  scope: string
  onScope: (scope: string) => void
  buffer: AffordBuffer
  onBuffer: (b: AffordBuffer) => void
  context?: AffordContext
}) {
  const [text, setText] = useState(() => (context ? formatMinor(context.amountMinor) : ''))
  const [monthIndex, setMonthIndex] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  // Coming from the Wishlist: bring the card into view once (it is rendered only after the reports have loaded). Guarded: jsdom has no scrollIntoView.
  const contextN = context?.n
  useEffect(() => {
    if (contextN === undefined) return
    const el = ref.current
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' })
  }, [contextN])

  const parsed = parseAffordAmount(text)
  const index = Math.min(monthIndex, Math.max(0, forecast.months.length - 1))
  const amount = parsed.ok ? parsed.amount : null
  const result = useMemo(() => (amount === null ? null : affordability(forecast, { amount, monthIndex: index, buffer })), [amount, forecast, index, buffer])
  const message = text.trim() === '' ? null : parsed.ok ? null : parsed.message
  const answer = result?.kind === 'answer' ? result : null
  const showReserved = !!context && context.reservedMinor > 0

  return (
    <div className="card" ref={ref}>
      <Section title="Can I afford this?">
        <div className="afford-form">
          <Field label="Amount (₱)" error={message}>
            <input inputMode="decimal" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={message ? true : undefined} />
          </Field>
          <Field label="When" hint={AFFORD_HORIZON_HINT}>
            <select value={index} onChange={(e) => setMonthIndex(Number(e.target.value))}>
              {forecast.months.map((m, i) => <option key={m.month} value={i}>{i === 0 ? `This month (${monthLabel(m.month)})` : monthLabel(m.month)}</option>)}
            </select>
          </Field>
          {wallets.length > 1 && (
            <Field label="Check against">
              <select value={scope} onChange={(e) => onScope(e.target.value)}>
                <option value={ALL_WALLETS}>All selected wallets</option>
                {wallets.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </Field>
          )}
          <div className="afford-buffer">
            <span>Safety buffer</span>
            <Segmented label="Safety buffer" value={buffer} options={BUFFER_OPTIONS} onChange={onBuffer} />
          </div>
        </div>
        {context && <p className="afford-context"><strong>Checking:</strong> {context.name}</p>}
        {context?.scopeNote && <p className="note info">{context.scopeNote}</p>}
        {showReserved && <p className="muted report-hint">{affordReservedNote(context.reservedMinor)}</p>}
        <div role="status" aria-live="polite" aria-label="Affordability answer" className="afford-result">
          {result?.kind === 'error' && <p className="note">{AFFORD_OVERFLOW}</p>}
          {answer && <Answer a={answer} />}
        </div>
        {answer && (
          <ul className="afford-notes">
            {affordNotes(answer).map((n) => <li key={n} className="muted report-hint">{n}</li>)}
          </ul>
        )}
      </Section>
    </div>
  )
}

function Answer({ a }: { a: AffordAnswer }) {
  const later = fitsFromSentence(a)
  const b = a.breakdown
  return (
    <>
      <div className="afford-verdict">
        <Badge tone={VERDICT_TONE[a.verdict]}>{VERDICT_LABEL[a.verdict]}</Badge>
        <p>{answerSentence(a)}</p>
      </div>
      {later && <p>{later}</p>}
      {a.verdict === 'short' && <p className="muted">{SHORT_GUIDANCE}</p>}
      <dl className="afford-list" aria-label="How this is worked out">
        <Line label="Spendable now" sub={<>Total Balance <Money minor={b.totalBalance} /> minus Reserved <Money minor={b.reserved} /></>} minor={b.spendableNow} />
        {b.cardsToPay !== 0 && <Line label="Card balances to pay" minor={b.cardsToPay} prefix="−" />}
        <Line label="Income expected" minor={b.income} prefix="+" />
        <Line label="Spending expected" sub="without loan interest" minor={b.spending} prefix="−" />
        {b.loanPayments !== 0 && <Line label="Loan payments" minor={b.loanPayments} prefix="−" />}
        {b.cardPayments !== 0 && <Line label="Card installment payments" minor={b.cardPayments} prefix="−" />}
        {b.reserving !== 0 && <Line label="Scheduled reserving" minor={b.reserving} prefix="−" />}
        <Line label={`Free money by the end of ${monthLabel(a.lowestMonth)}`} minor={b.free} strong />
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
