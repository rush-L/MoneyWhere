import type { ReactNode } from 'react'
import { creditDisplay, creditLimitInfo, dueLabel, type CreditDisplay, type LimitStatus } from '../../domain/finance'
import { Badge, type Tone } from '../../ui/Badge'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'
import { todayLocal } from '../transactions/transaction'
import { ACCOUNT_TYPE_LABELS, isBelowZeroAsset, isCreditType, type Account } from './account'

const STATE_LABEL: Record<CreditDisplay['state'], string> = { owed: 'Owed', paid_off: 'Paid off', in_credit: 'In credit' }

/** "Owed ₱12,000.00", "Paid off", "In credit ₱500.00": a credit account's signed balance, never shown as a minus amount (spec 7.1). */
export function CreditAmount({ balance }: { balance: number }) {
  const d = creditDisplay(balance)
  return <>{STATE_LABEL[d.state]}{d.state !== 'paid_off' && <> <Money minor={d.amount} /></>}</>
}

const LIMIT_BADGE: Record<LimitStatus, { tone: Tone; label: string }> = {
  normal: { tone: 'good', label: 'Within limit' },
  warning: { tone: 'caution', label: 'Near limit' },
  over: { tone: 'over', label: 'Over limit' },
}

/**
 * One account. Shows the balance the page already computed (server aggregate plus pending items); the credit figures
 * come from the finance domain. `pendingOnly`: no server transaction yet, but queued ones use it, so the badge must not
 * say "saved". `children` is the slot for the owner's actions.
 */
export function AccountCard({ account: a, pendingOnly, today = todayLocal(), installmentsLeft, reserved, statementDay, children }: { account: Account; pendingOnly: boolean; today?: string; /** A card's statement day from its card terms (spec 7.2). */ statementDay?: number | null; /** Reserved on this asset account (spec 12.3): shown when it holds a fund. Undefined = none or unknown. */ reserved?: number; /** Credit and loan accounts with an active installment plan (spec 9.5): the schedule's remaining amount. A schedule figure only; the balance above is what is owed. */ installmentsLeft?: number; children?: ReactNode }) {
  const belowZero = isBelowZeroAsset(a)
  const credit = isCreditType(a.type)
  const limit = credit && a.type === 'credit_card' && a.creditLimitMinor ? creditLimitInfo(a.creditLimitMinor, a.currentBalanceMinor) : null
  const due = credit ? dueLabel(a.dueDay ?? null, a.currentBalanceMinor, today) : null
  return (
    <li className="card account">
      <div className="account-top">
        <strong>{a.name}</strong>
        <Badge>{ACCOUNT_TYPE_LABELS[a.type]}</Badge>
      </div>
      {a.holder && <small className="account-holder">Holder: {a.holder}</small>}
      <div className="account-balance">
        <small>{credit ? 'What you owe' : 'Current balance'}</small>
        <b>{credit ? <CreditAmount balance={a.currentBalanceMinor} /> : <Money minor={a.currentBalanceMinor} />}</b>
      </div>
      {!credit && reserved !== undefined && <small className="account-reserved"><Money minor={reserved} /> reserved</small>}
      {credit && installmentsLeft !== undefined && <small className="account-installments">Installments: <Money minor={installmentsLeft} /> left</small>}
      {limit && (
        <div className="account-limit">
          <Meter percent={limit.percentUsed} status={limit.status === 'over' ? 'exceeded' : limit.status} label={`${a.name} credit limit used`} />
          <span><Money minor={limit.used} /> of <Money minor={limit.limit} /> limit</span>
          <span className={limit.available < 0 ? 'error' : 'account-available'}>
            {limit.available < 0 ? <>Over the limit by <Money minor={-limit.available} /></> : <>Available credit <Money minor={limit.available} /></>}
          </span>
          <Badge tone={LIMIT_BADGE[limit.status].tone}>{LIMIT_BADGE[limit.status].label}</Badge>
        </div>
      )}
      {credit && a.dueDay != null && (
        <small className="account-due">{statementDay != null && <>Statement on day {statementDay} · </>}Due on day {a.dueDay} of the month{due && <> · <b>{due}</b></>}</small>
      )}
      <small className="account-opening">Opening balance {credit && a.openingBalanceMinor !== 0 ? <CreditAmount balance={a.openingBalanceMinor} /> : <Money minor={a.openingBalanceMinor} />}</small>
      {(belowZero || a.hasTransactions || pendingOnly) && (
        <div className="account-tags">
          {belowZero && <Badge tone="caution">Below zero</Badge>}
          {a.hasTransactions && <Badge tone="info">Has transactions</Badge>}
          {pendingOnly && <Badge tone="pending">Transactions waiting to sync</Badge>}
        </div>
      )}
      {children}
    </li>
  )
}
