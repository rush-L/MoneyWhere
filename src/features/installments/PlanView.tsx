import { useState, type ReactNode } from 'react'
import { formatPeso, formatRate } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Money } from '../../ui/Money'
import { formatDay, todayLocal } from '../transactions/transaction'
import { PAYMENT_STATUS_LABEL, paymentStatus, planDates, planMethod, planProgress, planRate, planSchedule, planViewWindow, progressText, sortedExtras, type InstallmentPlan } from './installments'

/**
 * The plan view: the purchase, the fee and every payment with its state (spec 9.5); extra payments as their own rows after the payment
 * they follow; a plan with more than 24 payments lists 12 at a time with "Show all N payments". `extra` is the Extra payment button: any
 * member may use it, `reason` says why it is disabled.
 */
export function PlanView({ plan, isCard, accountName, categoryName, handled, today, extra }: {
  plan: InstallmentPlan
  isCard: boolean
  accountName: (id: string | null) => string
  categoryName: (id: string | null | undefined) => string
  handled: ReadonlySet<string>
  today: string
  extra?: { onOpen: () => void; reason: string | null; enabled: boolean }
}) {
  const [showAll, setShowAll] = useState(false)
  const { amounts, rows: amort, notNeededRows, paidOff } = planSchedule(plan)
  const dates = planDates(plan)
  const g = planProgress(plan, handled)
  const win = planViewWindow(plan.payment_count, g.next?.number ?? null, showAll)
  const extras = sortedExtras(plan)
  const extrasAfter = (n: number) => extras.filter((x) => x.after_payment === n)
  const payoffId = paidOff ? extras[extras.length - 1]?.id : undefined // the last extra of a paid-off plan is the payoff, whatever mode it was stored with
  const extraLabel = (x: (typeof extras)[number]) => (x.id === payoffId ? 'Pays off the loan' : x.term_mode === 'shorten' ? 'Shortens the term' : 'Lowers the payment')
  const extraRow = (x: (typeof extras)[number]) => (
    <li key={`extra-${x.id}`} className="due-item extra-row" data-testid="extra-row">
      <div className="due-top">
        <div className="due-body">
          <strong className="due-title">Extra payment</strong>
          <small className="tx-meta">{extraLabel(x)}</small>
          <small className="tx-meta">Recorded <time dateTime={todayLocal(new Date(x.created_at))}>{formatDay(todayLocal(new Date(x.created_at)))}</time></small>
        </div>
        <strong className="due-amount"><Money minor={x.amount_minor} /></strong>
      </div>
    </li>
  )
  const totalInterest = amort?.reduce((s, r) => s + r.interest, 0) ?? 0
  const items: ReactNode[] = []
  // Extras placed before the first listed payment (after payment `start`) lead the list, so a just-recorded extra is always visible.
  extrasAfter(win.start).forEach((x) => items.push(extraRow(x)))
  for (let i = win.start; i < win.end; i++) {
    const amount = amounts[i]!
    const row = amort?.[i]
    const status = paymentStatus(plan, dates[i]!, handled.has(`${plan.id}|${i + 1}`), today, notNeededRows[i], paidOff)
    items.push(
      <li key={i} className="due-item">
        <div className="due-top">
          <div className="due-body">
            <strong className="due-title">Payment {i + 1} of {plan.payment_count}</strong>
            <small className="tx-meta"><time dateTime={dates[i]}>{formatDay(dates[i]!)}</time></small>
            <span><Badge tone={status === 'recorded' || status === 'paid_off' ? 'good' : status === 'due' ? 'over' : status === 'upcoming' ? 'caution' : 'neutral'}>{PAYMENT_STATUS_LABEL[status]}</Badge></span>
          </div>
          <strong className="due-amount"><Money minor={amount} /></strong>
        </div>
        {row && !notNeededRows[i] && (
          <dl className="amort-split">
            <div><dt>Interest</dt><dd><Money minor={row.interest} /></dd></div>
            <div><dt>Principal</dt><dd><Money minor={row.principal} /></dd></div>
            <div><dt>Left after</dt><dd><Money minor={row.balance} /></dd></div>
          </dl>
        )}
      </li>,
    )
    extrasAfter(i + 1).forEach((x) => items.push(extraRow(x)))
  }
  return (
    <div className="inst-view">
      <p className="note">{accountName(plan.account_id)} · {progressText(g, formatPeso)}{plan.pay_from_account_id ? ` · Pay from ${accountName(plan.pay_from_account_id)}` : ''}</p>
      {plan.note?.trim() && <p>{plan.note}</p>}
      {g.shortenedTo !== null && <p className="note" data-testid="term-shortened">Term shortened: the last payment is payment {g.shortenedTo} on <time dateTime={dates[g.shortenedTo - 1]}>{formatDay(dates[g.shortenedTo - 1]!)}</time>.</p>}
      {amort && (
        <p className="note">
          {formatRate(planRate(plan))} a year{planMethod(plan) === 'add_on' ? ' (add-on)' : ''} on <Money minor={plan.principal_minor} /> · interest recorded as {categoryName(plan.interest_category_id)} when each payment is confirmed · total interest{' '}
          <Money minor={totalInterest} />
        </p>
      )}
      {extra && (
        <div className="actions">
          <Button variant="secondary" disabled={!extra.enabled || extra.reason !== null} onClick={extra.onOpen}>Extra payment</Button>
          {extra.reason && <small className="note" role="status">{extra.reason}</small>}
        </div>
      )}
      <ul className="due-list">
        {isCard && (
          <li className="due-item">
            <div className="due-top">
              <div className="due-body">
                <strong className="due-title">Purchase</strong>
                <small className="tx-meta">{plan.purchase_transaction_id ? 'Recorded as an expense on the card' : 'Purchase deleted'}</small>
              </div>
              <strong className="due-amount"><Money minor={plan.principal_minor} /></strong>
            </div>
          </li>
        )}
        {plan.fee_minor > 0 && (
          <li className="due-item">
            <div className="due-top">
              <div className="due-body">
                <strong className="due-title">Fee</strong>
                <small className="tx-meta">{plan.fee_transaction_id ? 'Recorded as an expense on the card' : 'Fee expense deleted'}</small>
              </div>
              <strong className="due-amount"><Money minor={plan.fee_minor} /></strong>
            </div>
          </li>
        )}
        {items}
      </ul>
      {(win.windowed || (showAll && plan.payment_count > 24)) && (
        <div className="inst-window">
          {win.windowed && <small className="tx-meta">Showing payments {win.start + 1} to {win.end} of {plan.payment_count}</small>}
          <Button variant="secondary" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${plan.payment_count} payments`}</Button>
        </div>
      )}
    </div>
  )
}
