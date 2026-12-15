import { useState } from 'react'
import { Button } from '../../ui/Button'
import type { QueuedReceiptView } from '../offline/receipts/receiptQueue'
import { DISCARD_RECEIPT_CONFIRM, failedReceiptsTitle } from './pendingReceipts'
import { formatSize } from './receipts'

/**
 * Receipts kept on this device that could not be uploaded (spec 9.7.2): one line per file with the reason, Retry and Discard.
 * Discard asks first. Renders nothing when there are none. The caller passes only this wallet's "Not uploaded" receipts.
 */
export function QueuedReceiptsPanel({ receipts, onRetry, onDiscard }: {
  receipts: readonly QueuedReceiptView[]
  onRetry: (id: string) => void | Promise<void>
  onDiscard: (id: string) => void | Promise<void>
}) {
  const [confirming, setConfirming] = useState<string | null>(null)
  if (receipts.length === 0) return null
  return (
    <section className="receipts" aria-label={failedReceiptsTitle(receipts.length)}>
      <h3 className="receipts-title">{failedReceiptsTitle(receipts.length)}</h3>
      <ul className="receipt-list">
        {receipts.map((r, i) => (
          <li key={r.id} className="receipt-item">
            <span className="receipt-thumb" aria-hidden="true">{r.mime === 'application/pdf' ? 'PDF' : 'IMG'}</span>
            <span className="receipt-info">
              <strong>{r.mime === 'application/pdf' ? 'PDF' : 'Photo'} · {formatSize(r.size)}</strong>
              {r.last_error && <small className="error">{r.last_error}</small>}
            </span>
            <span className="actions receipt-actions">
              {confirming === r.id ? (
                <>
                  <small role="status" className="field-hint">{DISCARD_RECEIPT_CONFIRM}</small>
                  <Button variant="danger" onClick={() => { setConfirming(null); void onDiscard(r.id) }} aria-label={`Confirm discard receipt ${i + 1}`}>Confirm discard</Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" onClick={() => void onRetry(r.id)} aria-label={`Retry receipt ${i + 1}`}>Retry</Button>
                  <Button variant="ghost" className="text-danger" onClick={() => setConfirming(r.id)} aria-label={`Discard receipt ${i + 1}`}>Discard</Button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
