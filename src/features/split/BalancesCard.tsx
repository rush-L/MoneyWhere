import { formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { SummaryCard } from '../../ui/SummaryCard'
import { NEEDS_CONNECTION, PENDING_NOTE, positionText, type BalancesCard as Card } from './split'

/** The Dashboard's Balances card (spec 9.6): the user's own position, or "Balances need a connection" when the saved snapshot has no splits. Nothing when hidden. */
export function BalancesCard({ card, onOpen }: { card: Card; onOpen: () => void }) {
  if (card.kind === 'hidden') return null
  return (
    <SummaryCard
      label="Balances"
      tone={card.kind === 'position' && card.position.state === 'owes' ? 'over' : undefined}
      note={<>{card.kind === 'position' && card.pending ? <>{PENDING_NOTE}. </> : null}<Button variant="ghost" onClick={onOpen}>View balances</Button></>}
    >
      {card.kind === 'needs-connection' ? NEEDS_CONNECTION : positionText(card.position, formatPeso)}
    </SummaryCard>
  )
}
