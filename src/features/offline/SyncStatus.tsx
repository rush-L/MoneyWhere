import { Badge } from '../../ui/Badge'
import { useOffline } from './hooks/OfflineProvider'
import { NO_ENTRY_ITEMS } from './outbox/fundEntryOutbox'
import type { QueuedReceiptView } from './receipts/receiptQueue'

const NO_RECEIPTS: readonly QueuedReceiptView[] = Object.freeze([])

/** Header: ✓ Synced / ↻ Pending sync / ⚠ Sync issue, plus Offline and Live. Details live on each transaction. */
export function SyncStatus() {
  const { items: txItems, budgetItems, fundEntryItems = NO_ENTRY_ITEMS, eventChoiceItems, online, realtime, queuedReceipts = NO_RECEIPTS } = useOffline()
  const items = [...txItems, ...budgetItems, ...fundEntryItems, ...eventChoiceItems]
  const itemIssues = items.filter((i) => i.status === 'FAILED' || i.status === 'BLOCKED' || i.status === 'CONFLICT')
  // Receipts kept on this device (spec 9.7.2): Not uploaded counts as an issue, Waiting as pending.
  const receiptIssues = queuedReceipts.filter((r) => r.status === 'FAILED').length
  const issues = itemIssues.length + receiptIssues
  const pending = items.length - itemIssues.length + (queuedReceipts.length - receiptIssues)
  const tone = issues ? 'over' : pending > 0 ? 'pending' : online ? 'good' : 'neutral'
  return (
    <Badge tone={tone} role="status" title={issues ? 'Some changes did not sync. Open Transactions for details.' : undefined}>
      {!online && 'Offline · '}
      {issues > 0 ? `⚠ Sync issue (${issues})` : pending > 0 ? `↻ Pending sync (${pending})` : online ? '✓ Synced' : 'Showing saved data'}
      {realtime !== 'DISCONNECTED' && <span title={`Live updates: ${realtime.toLowerCase()}`}>{realtime === 'CONNECTED' ? ' · Live' : realtime === 'CONNECTING' ? ' · …' : ' · Live off'}</span>}
    </Badge>
  )
}
