import { useEffect, useRef, useState } from 'react'
import { Button } from '../../ui/Button'
import { formatDate } from '../../ui/formatDate'
import { prepareFile, ReceiptFileError } from './prepareFile'
import { formatSize, MSG, RECEIPTS_PER_TRANSACTION, type Receipt } from './receipts'
import type { ReceiptService } from './receiptService'

const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf'

/**
 * One transaction's receipts (spec 9.7): list, Open, Remove and Add receipt. Changes are saved at once.
 * `blocked`: why receipts can't be shown or changed now (offline, not synced); `canChange` mirrors the server's rules (UX only).
 */
export function ReceiptsPanel({ service, transactionId, receipts, canChange, blocked, readOnlyNote, onChanged }: {
  service: ReceiptService | null
  transactionId: string
  receipts: Receipt[] | null
  canChange: boolean
  blocked: string | null
  readOnlyNote?: string | null
  onChanged: () => Promise<void> | void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const mine = (receipts ?? []).filter((r) => r.transactionId === transactionId)
  const imageKey = mine.filter((r) => r.mimeType !== 'application/pdf').map((r) => r.path).join('|')

  // Thumbnails: one short-lived signed link per photo, requested when the list shows. A failure just leaves the icon.
  useEffect(() => {
    if (!service || !imageKey) return
    let live = true
    for (const path of imageKey.split('|')) {
      service.link(path).then((url) => { if (live) setThumbs((t) => ({ ...t, [path]: url })) }, () => {})
    }
    return () => { live = false }
  }, [service, imageKey])

  if (blocked) return <section className="receipts" aria-label="Receipts"><h3 className="receipts-title">Receipts</h3><p role="status" className="note info">{blocked}</p></section>
  if (!service || receipts === null) return <section className="receipts" aria-label="Receipts"><h3 className="receipts-title">Receipts</h3><p role="status" className="field-hint">Loading receipts…</p></section>

  async function open(r: Receipt) {
    setMsg(null)
    const w = window.open('', '_blank') // opened in the tap, so it isn't blocked as a pop-up; filled when the link arrives
    try {
      const url = await service!.link(r.path)
      if (w) {
        w.opener = null
        w.location.href = url
      } else window.location.assign(url)
    } catch (e) {
      w?.close()
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : 'Could not open the receipt.' })
    }
  }

  async function add(file: File | undefined) {
    if (!file) return
    setMsg(null)
    setBusy(true)
    try {
      const { blob, mime } = await prepareFile(file)
      await service!.add(transactionId, blob, mime)
      await onChanged()
      setMsg({ kind: 'ok', text: 'Receipt added.' })
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ReceiptFileError || e instanceof Error ? e.message : 'Could not add the receipt.' })
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  async function remove(r: Receipt) {
    setConfirming(null)
    setMsg(null)
    setBusy(true)
    try {
      await service!.remove(r)
      await onChanged()
      setMsg({ kind: 'ok', text: 'Receipt removed.' })
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : 'Could not remove the receipt.' })
    } finally {
      setBusy(false)
    }
  }

  const full = mine.length >= RECEIPTS_PER_TRANSACTION
  return (
    <section className="receipts" aria-label="Receipts">
      <h3 className="receipts-title">Receipts</h3>
      {canChange && <p className="field-hint">Receipt changes are saved right away.</p>}
      {!canChange && readOnlyNote && <p className="field-hint">{readOnlyNote}</p>}
      {mine.length === 0 ? <p className="field-hint">No receipts yet.</p> : (
        <ul className="receipt-list">
          {mine.map((r, i) => (
            <li key={r.id} className="receipt-item">
              <span className="receipt-thumb" aria-hidden="true">
                {r.mimeType === 'application/pdf' ? 'PDF' : thumbs[r.path] ? <img src={thumbs[r.path]} alt="" loading="lazy" /> : 'IMG'}
              </span>
              <span className="receipt-info">
                <strong>Receipt {i + 1}</strong>
                <small className="tx-meta">{r.mimeType === 'application/pdf' ? 'PDF' : 'Photo'} · {formatSize(r.sizeBytes)} · {formatDate(r.createdAt)}</small>
              </span>
              <span className="actions receipt-actions">
                <Button variant="secondary" onClick={() => void open(r)} disabled={busy}>Open</Button>
                {canChange && (confirming === r.id ? (
                  <>
                    <Button variant="danger" onClick={() => void remove(r)} disabled={busy}>Confirm remove</Button>
                    <Button variant="ghost" onClick={() => setConfirming(null)} disabled={busy}>Cancel</Button>
                  </>
                ) : <Button variant="ghost" className="text-danger" onClick={() => setConfirming(r.id)} disabled={busy}>Remove</Button>)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canChange && (
        <div className="actions">
          <input ref={input} type="file" accept={ACCEPT} hidden onChange={(e) => void add(e.target.files?.[0])} />
          <Button variant="secondary" onClick={() => input.current?.click()} disabled={busy || full}>{busy ? 'Working…' : 'Add receipt'}</Button>
          {full && <small className="field-hint">{MSG.perTx}</small>}
        </div>
      )}
      {msg && <p role={msg.kind === 'error' ? 'alert' : 'status'} className={msg.kind === 'error' ? 'error' : 'note good'}>{msg.text}</p>}
    </section>
  )
}
