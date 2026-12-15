import { formatPeso } from '../../domain/finance'
import { Button } from '../../ui/Button'
import { formatDate } from '../../ui/formatDate'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { describeEntrySync } from '../offline/syncLabels'

/**
 * Queued reserve / release entries the server refused (BLOCKED) or that lost to a deleted fund (CONFLICT), spec 14. They count nowhere
 * and stay listed, with their message and Dismiss, until the user dismisses them. `fundId` limits the list to one fund.
 */
export function FundEntryIssues({ walletId, fundId, fundName }: { walletId: string; fundId?: string; fundName: (id: string) => string | null }) {
  const { fundEntryItems = NO_ENTRY_ITEMS, discardItem } = useOffline()
  const issues = fundEntryItems.filter((i) => i.wallet_id === walletId && (fundId === undefined || i.fund_id === fundId) && (i.status === 'BLOCKED' || i.status === 'CONFLICT'))
  if (issues.length === 0) return null
  return (
    <>
      {issues.map((i) => {
        const d = describeEntrySync(i.status as 'BLOCKED' | 'CONFLICT', i.last_error)
        const name = fundName(i.fund_id) ?? 'a deleted fund'
        return (
          <div key={i.id} role="status" className="note" data-testid="entry-issue">
            <strong>{i.payload.kind === 'reserve' ? `Reserve ${formatPeso(i.payload.amount_minor)} into ${name}` : `Release ${formatPeso(i.payload.amount_minor)} from ${name}`}</strong> · {formatDate(i.payload.entry_date)} · {d.text}
            <div className="actions"><Button variant="secondary" onClick={() => void discardItem(i.id)}>Dismiss</Button></div>
          </div>
        )
      })}
    </>
  )
}
