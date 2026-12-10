import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { Section } from '../../ui/Section'
import { NO_ENTRY_ITEMS } from '../offline/outbox/fundEntryOutbox'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { archiveBlockReason, ARCHIVE_OFFLINE_MESSAGE, ARCHIVE_PENDING_MESSAGE, hasPendingForWallet, isArchived, type Wallet } from './wallet'
import { createWalletService } from './walletService'

/**
 * Owner only. Online only, never queued. The database decides (archive_wallet / unarchive_wallet); this explains the
 * effects and refuses unsafe states early: offline, or queued changes for this wallet on this device (never discarded).
 */
export function ArchiveWalletSection({ wallet, onChanged }: { wallet: Wallet; onChanged: (archived: boolean) => void }) {
  const { online, items: txItems, budgetItems, fundEntryItems = NO_ENTRY_ITEMS, eventChoiceItems } = useOffline()
  const items = useMemo(() => [...txItems, ...budgetItems, ...fundEntryItems, ...eventChoiceItems], [txItems, budgetItems, fundEntryItems, eventChoiceItems])
  const itemsRef = useRef(items) // re-read when the archive is confirmed, not as it was when the dialog opened
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const service = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null)

  const archived = isArchived(wallet)
  const blocked = archived ? (online ? null : ARCHIVE_OFFLINE_MESSAGE) : archiveBlockReason(online, items, wallet.id)
  const close = () => {
    setOpen(false)
    setNote(null)
  }

  async function run(archive: boolean) {
    if (!service) return
    setNote(null)
    if (!navigator.onLine) return setNote({ kind: 'error', text: ARCHIVE_OFFLINE_MESSAGE })
    if (archive && hasPendingForWallet(itemsRef.current, wallet.id)) return setNote({ kind: 'error', text: ARCHIVE_PENDING_MESSAGE })
    setBusy(true)
    try {
      await (archive ? service.archive(wallet.id) : service.unarchive(wallet.id))
    } catch (e) {
      setNote({ kind: 'error', text: e instanceof Error ? e.message : `Could not ${archive ? 'archive' : 'unarchive'} the wallet. Nothing was changed.` })
      setBusy(false)
      return
    }
    setBusy(false)
    setOpen(false)
    onChanged(archive)
  }

  return (
    <div className="card">
      <Section title={archived ? 'Archived wallet' : 'Archive wallet'}>
        <p className="group-note">
          {archived
            ? 'This wallet is archived: nobody can add, edit or delete its transactions. Unarchiving restores that exactly as before. Invite links that were revoked stay revoked.'
            : 'Makes this wallet read-only for transactions, for everyone. Nothing is deleted and you can unarchive it at any time.'}
        </p>
        {blocked && <p role="status" className="note">{blocked}</p>}
        {!open && note && <p role={note.kind === 'error' ? 'alert' : 'status'} className={note.kind === 'error' ? 'error' : 'note good'}>{note.text}</p>}
        <div className="actions">
          {archived ? (
            <Button variant="secondary" disabled={!!blocked || busy} onClick={() => void run(false)}>{busy ? 'Unarchiving…' : 'Unarchive wallet'}</Button>
          ) : (
            <Button variant="secondary" disabled={!!blocked} onClick={() => setOpen(true)}>Archive wallet…</Button>
          )}
        </div>
      </Section>
      <Dialog open={open} onClose={close} title={`Archive “${wallet.name}”?`} dismissible={!busy}>
        <ul className="group-note effects">
          <li>Transactions become read-only for everyone: no one can add, edit or delete them.</li>
          <li>Open invite links are revoked, and no new ones can be created until you unarchive.</li>
          <li>Nothing is deleted. Balances, budgets and the dashboard figures do not change.</li>
          <li>You can unarchive it at any time. Revoked invite links are not restored.</li>
        </ul>
        {note && <p role={note.kind === 'error' ? 'alert' : 'status'} className={note.kind === 'error' ? 'error' : 'note good'}>{note.text}</p>}
        <div className="actions">
          <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
          <Button onClick={() => void run(true)} disabled={busy || !online || !!blocked}>{busy ? 'Archiving…' : 'Archive wallet'}</Button>
        </div>
      </Dialog>
    </div>
  )
}
