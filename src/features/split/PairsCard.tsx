import { formatPeso, pairDetail, type Minor, type PairBalance, type SplitExpense } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { formatDate } from '../../ui/formatDate'
import { Section } from '../../ui/Section'
import { State } from '../../ui/State'
import { asDebt, canSettlePair, openPairs, pairText, splitExpenseTitle, type OpenPair, type Settlement } from './split'

interface Props {
  pairs: readonly PairBalance[]
  expenses: readonly SplitExpense[]
  settlements: readonly Settlement[]
  userId: string
  isOwner: boolean
  /** Settle up needs a connection and a confirmed (not saved) view, like the suggested payments. */
  canWrite: boolean
  busy: boolean
  label: (id: string | null) => string
  /** Category id -> name, or null when unknown: the detail then says "Split expense". */
  categoryNames: ReadonlyMap<string, string> | null
  onSettle: (p: { payer: string; receiver: string; amount: Minor }) => void
}

/**
 * Pairwise debts (spec 9.6): what is open between each two people, before netting. The user's own pairs first, everyone else's in a collapsed
 * section; each pair opens to the split expenses and settlements behind it and offers Settle up to the people who may record it.
 */
export function PairsCard(props: Props) {
  const { pairs, userId, label } = props
  const { mine, others } = openPairs(pairs, userId, label)
  return (
    <div className="card">
      <Section title="Between you and…">
        <PairList list={mine} {...props} />
      </Section>
      <details className="pair-others">
        <summary>Between others</summary>
        <PairList list={others} {...props} />
      </details>
    </div>
  )
}

function PairList({ list, ...p }: Props & { list: OpenPair[] }) {
  if (list.length === 0) return <State kind="empty">Nothing open</State>
  return (
    <ul className="balance-list">
      {list.map((d) => (
        <PairRow key={`${d.debtor ?? ''}|${d.creditor ?? ''}`} pair={d} {...p} />
      ))}
    </ul>
  )
}

function PairRow({ pair, pairs, expenses, settlements, userId, isOwner, canWrite, busy, label, categoryNames, onSettle }: Props & { pair: OpenPair }) {
  const fmt = formatPeso
  const bal = pairs.find((x) => asDebt(x).debtor === pair.debtor && asDebt(x).creditor === pair.creditor)!
  const detail = pairDetail(expenses, settlements, bal.a, bal.b)
  const settle = canSettlePair(pair, userId, isOwner)
  const possessive = (id: string | null) => (id === userId ? 'Your' : `${label(id)}'s`)
  return (
    <li className="balance-row pair-row">
      <details className="pair">
        <summary>{pairText(pair, label, userId, fmt)}</summary>
        <ul className="balance-list pair-detail">
          {detail.map((x) =>
            x.kind === 'expense' ? (
              <li key={`e-${x.id}`} className="balance-name">
                <span>{x.date ? `${formatDate(x.date)} · ` : ''}{splitExpenseTitle(x, categoryNames)}{x.type === 'income' && <> <Badge tone="info">Income</Badge></>}</span>
                <small className="tx-meta">{`${possessive(x.type === 'income' ? x.creditor : x.debtor)} share · ${pairText({ debtor: x.debtor, creditor: x.creditor, amount: x.amount }, label, userId, fmt)}`}</small>
              </li>
            ) : (
              <li key={`s-${x.id}`} className="balance-name">
                <span>{`${x.payer === userId ? 'You' : label(x.payer)} paid ${x.receiver === userId ? 'you' : label(x.receiver)} ${fmt(x.amount)}`}</span>
                {x.date && <small className="tx-meta">{formatDate(x.date)}</small>}
              </li>
            ),
          )}
        </ul>
      </details>
      {settle && (
        <Button variant="secondary" disabled={!canWrite || busy} onClick={() => onSettle({ payer: pair.debtor!, receiver: pair.creditor!, amount: pair.amount })}>
          Settle up
        </Button>
      )}
    </li>
  )
}
