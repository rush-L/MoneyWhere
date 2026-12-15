import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { Section } from '../../ui/Section'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { createReceiptService } from '../receipts/receiptService'
import { formatSize } from '../receipts/receipts'
import { createWalletService } from '../wallets/walletService'
import { downloadExport } from './downloadExport'
import { downloadReceiptsZip, buildReceiptsZip, type ReceiptsProgress } from './receiptDownload'
import { loadExport, type ExportProgress } from './exportService'

/** Online only: the file comes from fresh server reads, never from the device's offline copy. */
export function ExportSection({ userId }: { userId: string }) {
  const { online, items } = useOffline()
  const [busy, setBusy] = useState<ExportProgress | null>(null)
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  // Receipts (spec 17.1): a summary of the attached receipts, then one ZIP of the files.
  const [summary, setSummary] = useState<{ count: number; bytes: number } | null>(null)
  const [summaryFailed, setSummaryFailed] = useState(false)
  const [zipBusy, setZipBusy] = useState<ReceiptsProgress | null>(null)
  const [zipMessage, setZipMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  useEffect(() => {
    if (!online || !supabase) return
    let live = true
    const receipts = createReceiptService(supabase)
    createWalletService(supabase).list(userId)
      .then(async (mine) => {
        let count = 0
        let bytes = 0
        for (const w of mine) for (const r of await receipts.listForExport(w.id)) { count++; bytes += r.sizeBytes }
        if (live) { setSummary({ count, bytes }); setSummaryFailed(false) }
      })
      .catch(() => { if (live) setSummaryFailed(true) })
    return () => { live = false }
  }, [online, userId])

  async function runReceipts() {
    if (!supabase) return
    setZipMessage(null)
    setZipBusy({ done: 0, total: 1, label: 'Starting…' })
    try {
      const mine = await createWalletService(supabase).list(userId)
      const { blob, added, skipped } = await buildReceiptsZip(createReceiptService(supabase), mine, setZipBusy)
      if (added > 0) downloadReceiptsZip(blob)
      const text = added === 0 && skipped === 0 ? 'No receipts to download.' : `Downloaded ${added} receipt${added === 1 ? '' : 's'}.${skipped > 0 ? ` ${skipped} couldn't be read and were left out.` : ''}`
      setZipMessage({ kind: skipped > 0 ? 'error' : 'ok', text })
    } catch (e) {
      setZipMessage({ kind: 'error', text: e instanceof Error && e.message ? e.message : 'Could not download your receipts.' })
    } finally {
      setZipBusy(null)
    }
  }

  async function run() {
    if (!supabase) return
    setMessage(null)
    setBusy({ done: 0, total: 1, label: 'Starting…' })
    try {
      const doc = await loadExport(supabase, userId, setBusy)
      downloadExport(doc)
      setMessage({ kind: 'ok', text: `Exported ${doc.counts.transactions} transactions from ${doc.counts.wallets} wallets.` })
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Could not export your data.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <Section title="Export your data">
      <p className="note">
        Downloads one JSON file with your profile, your wallets and everything in them that you can see, including other current
        members&apos; transactions in shared wallets. It lists your receipts (details only); the receipt files come with Download receipts below.
        It is created in your browser and sent nowhere. It contains financial data, so keep it safe.
      </p>
      {items.length > 0 && <p role="status" className="note">You have {items.length} unsynced change{items.length === 1 ? '' : 's'} on this device. Pending changes are not included in the export.</p>}
      {!online && <p role="status" className="note">Export needs an internet connection.</p>}
      {busy && <p role="status" className="note">{busy.label} ({busy.done}/{busy.total})</p>}
      {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'error' : 'note good'}>{message.text}</p>}
      <div className="actions">
        <Button variant="secondary" onClick={run} disabled={!online || !supabase || busy !== null || zipBusy !== null}>{busy ? 'Exporting…' : 'Export my data'}</Button>
      </div>
      <h3>Receipts</h3>
      <p className="note">One ZIP with the receipt files of your wallets, in folders by wallet and transaction.</p>
      {online && summary && <p role="status" className="note">{summary.count > 0 ? `${summary.count} receipt${summary.count === 1 ? '' : 's'} · ${formatSize(summary.bytes)}` : 'No receipts to download.'}</p>}
      {online && summaryFailed && !summary && <p role="status" className="note">Could not check your receipts.</p>}
      {zipBusy && <p role="status" className="note">{zipBusy.label} ({zipBusy.done}/{zipBusy.total})</p>}
      {zipMessage && <p role={zipMessage.kind === 'error' ? 'alert' : 'status'} className={zipMessage.kind === 'error' ? 'error' : 'note good'}>{zipMessage.text}</p>}
      <div className="actions">
        <Button variant="secondary" onClick={runReceipts} disabled={!online || !supabase || zipBusy !== null || busy !== null || summary?.count === 0}>{zipBusy ? 'Downloading…' : 'Download receipts'}</Button>
      </div>
    </Section>
  )
}
