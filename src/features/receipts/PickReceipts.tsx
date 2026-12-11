import { useEffect, useRef, useState } from 'react'
import { Button } from '../../ui/Button'
import { canPickMore, PICK_CAP_NOTE, PICK_KEPT_NOTE, PICK_OFFLINE_NOTE, type PickedReceipt } from './pendingReceipts'
import { prepareFile, ReceiptFileError } from './prepareFile'
import { formatSize, RECEIPTS_PER_TRANSACTION } from './receipts'

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf'

/**
 * Receipts picked while adding a transaction (spec 9.7.1). Each file is checked and prepared at pick time, so a refused
 * file shows its message before Save. Nothing is stored here: the files are uploaded after the transaction is saved online, or
 * (offline, when the device can keep them) kept on this device until the queued transaction syncs (spec 9.7.2).
 */
export function PickReceipts({ picked, onChange, online, busy, canKeep = false, onPreparing, resetKey = 0 }: {
  picked: PickedReceipt[]
  onChange: (update: (prev: PickedReceipt[]) => PickedReceipt[]) => void
  online: boolean
  busy: boolean
  /** The device can keep receipts for a queued transaction (IndexedDB available). Offline without it: no picker. */
  canKeep?: boolean
  /** Told when files start and finish being prepared: the form disables Save meanwhile, so a photo is never left out of its save. */
  onPreparing?: (preparing: boolean) => void
  /** Bumped by the form when it clears the picked list (a save, a dismissed confirmation): files still being prepared are dropped, never carried to the next transaction. */
  resetKey?: number
}) {
  const input = useRef<HTMLInputElement>(null)
  const [preparing, setPreparing] = useState(false)
  const latestReset = useRef(resetKey)
  useEffect(() => {
    latestReset.current = resetKey
  }, [resetKey])
  const reportPreparing = useRef(onPreparing)
  useEffect(() => {
    reportPreparing.current = onPreparing
  }, [onPreparing])
  const [error, setError] = useState<string | null>(null)
  const room = RECEIPTS_PER_TRANSACTION - picked.length
  // A save (or a dismissed confirmation) clears the picked list; an earlier refusal message goes with it.
  const [seen, setSeen] = useState(picked)
  if (seen !== picked) { setSeen(picked); if (picked.length === 0 && error) setError(null) }

  async function pick(files: File[]) {
    if (input.current) input.current.value = ''
    if (files.length === 0) return
    setError(null)
    setPreparing(true)
    reportPreparing.current?.(true)
    const startedAt = latestReset.current
    const ready: PickedReceipt[] = []
    let message: string | null = null
    for (const f of files) {
      if (ready.length >= room) {
        message = PICK_CAP_NOTE
        break
      }
      try {
        const { blob, mime } = await prepareFile(f)
        ready.push({ key: crypto.randomUUID(), blob, mime, size: blob.size })
      } catch (e) {
        message = e instanceof ReceiptFileError || e instanceof Error ? e.message : 'Could not read this file.'
      }
    }
    const stale = latestReset.current !== startedAt // the list was cleared while these were prepared: they belong to no transaction now
    if (ready.length && !stale) onChange((prev) => [...prev, ...ready].slice(0, RECEIPTS_PER_TRANSACTION))
    setError(stale ? null : message)
    setPreparing(false)
    reportPreparing.current?.(false)
  }

  return (
    <section className="receipts" aria-label="Receipts (optional)">
      <h3 className="receipts-title">Receipts (optional)</h3>
      {online ? <p className="field-hint">Uploaded after the transaction is saved.</p> : canKeep ? <p className="field-hint">{PICK_KEPT_NOTE}</p> : <p role="status" className="note info">{PICK_OFFLINE_NOTE}</p>}
      {picked.length > 0 && (
        <ul className="receipt-list">
          {picked.map((p, i) => (
            <li key={p.key} className="receipt-item">
              <span className="receipt-thumb" aria-hidden="true">{p.mime === 'application/pdf' ? 'PDF' : 'IMG'}</span>
              <span className="receipt-info">
                <strong>Receipt {i + 1}</strong>
                <small className="tx-meta">{p.mime === 'application/pdf' ? 'PDF' : 'Photo'} · {formatSize(p.size)}</small>
              </span>
              <span className="actions receipt-actions">
                <Button variant="ghost" className="text-danger" onClick={() => onChange((prev) => prev.filter((x) => x.key !== p.key))} disabled={busy} aria-label={`Remove receipt ${i + 1}`}>Remove</Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {(online || canKeep) && (
        <div className="actions">
          <input ref={input} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void pick(Array.from(e.target.files ?? []))} />
          <Button variant="secondary" onClick={() => input.current?.click()} disabled={busy || preparing || !canPickMore(picked.length)}>{preparing ? 'Working…' : 'Add receipt'}</Button>
          {!canPickMore(picked.length) && <small className="field-hint">{PICK_CAP_NOTE}</small>}
        </div>
      )}
      {error && <p role="alert" className="error">{error}</p>}
    </section>
  )
}
