import type { ReactNode } from 'react'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'
import { SummaryCard } from '../../ui/SummaryCard'
import { formatDate } from '../../ui/formatDate'
import type { FundView } from './reserved'

export interface AccountReserve {
  id: string
  name: string
  balance: number
  reserved: number
  /** balance - reserved; negative = over-reserved. */
  free: number
}

/** One fund: name, account, Reserved, target with progress, target date, link and creator. `children` is the slot for actions. */
export function FundCard({ view, accountName, creator, link, children }: { view: FundView; accountName: string; creator: string; link: string | null; children?: ReactNode }) {
  const { fund, progress } = view
  return (
    <div className="card rf-fund">
      <div className="rf-head">
        <strong className="rf-name">{fund.name}</strong>
        <small className="rf-account">{accountName}</small>
      </div>
      <div className="rf-figure">
        <small>Reserved</small>
        <b><Money minor={view.reserved} /></b>
        {view.overspent > 0 && <Badge tone="over">Overspent by <Money minor={view.overspent} /></Badge>}
      </div>
      {progress && fund.target_amount_minor !== null && (
        <>
          <Meter percent={Math.min(100, progress.percent)} status="normal" label={`${fund.name} reserved`} />
          <div className="rf-line">
            <span>Target <Money minor={fund.target_amount_minor} /></span>
            {progress.full ? <strong>Fully reserved</strong> : <span>{progress.percent}% · Left to reserve <Money minor={progress.left} /></span>}
          </div>
        </>
      )}
      <p className="rf-meta">
        {fund.target_date && <span>Target date {formatDate(fund.target_date)}</span>}
        {link && <span>{link}</span>}
        <span>Added by {creator}</span>
      </p>
      {fund.note && <p className="rf-note">{fund.note}</p>}
      {children}
    </div>
  )
}

/**
 * The Reserved view of a wallet (spec 12.3): Reserved and Available to spend, per asset account its balance, Reserved and Free, then the
 * funds. Presentation only: every figure arrives computed.
 */
export function ReservedOverview({ totalBalance, reserved, available, accounts, funds, accountName, creator, link, onOpen }: {
  totalBalance: number
  reserved: number
  available: number
  accounts: readonly AccountReserve[]
  funds: readonly FundView[]
  accountName: (id: string) => string
  creator: (view: FundView) => string
  link: (view: FundView) => string | null
  onOpen: (id: string) => void
}) {
  return (
    <>
      <div className="summary-grid">
        <SummaryCard label="Reserved" note="Set aside in funds. Still in your accounts."><Money minor={reserved} /></SummaryCard>
        <SummaryCard label="Available to spend" tone={available < 0 ? 'over' : undefined} note={<>Total Balance <Money minor={totalBalance} /> minus Reserved{available < 0 && <> · <Badge tone="over">Over-reserved</Badge></>}</>}>
          <Money minor={available} />
        </SummaryCard>
      </div>
      {accounts.length > 0 && (
        <section className="rf-accounts" aria-label="Accounts">
          <h3>Accounts</h3>
          <ul className="rf-account-list">
            {accounts.map((a) => (
              <li key={a.id} className="card">
                <strong>{a.name}</strong>
                <dl>
                  <div><dt>Balance</dt><dd><Money minor={a.balance} /></dd></div>
                  <div><dt>Reserved</dt><dd><Money minor={a.reserved} /></dd></div>
                  <div><dt>Free</dt><dd className={a.free < 0 ? 'error' : undefined}><Money minor={a.free} /></dd></div>
                </dl>
                {a.free < 0 && <Badge tone="over">Over-reserved by <Money minor={-a.free} /></Badge>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="rf-funds" aria-label="Funds">
        <h3>Funds <small className="wl-count">{funds.length}</small></h3>
        <ul className="rf-fund-list">
          {funds.map((v) => (
            <li key={v.fund.id}>
              <FundCard view={v} accountName={accountName(v.fund.account_id)} creator={creator(v)} link={link(v)}>
                <div className="actions"><Button variant="secondary" onClick={() => onOpen(v.fund.id)} aria-label={`Open ${v.fund.name}`}>Open</Button></div>
              </FundCard>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
