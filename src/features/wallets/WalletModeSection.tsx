import { useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Button } from '../../ui/Button'
import { Section } from '../../ui/Section'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { isArchived, MODE_ARCHIVED_MESSAGE, MODE_OFFLINE_MESSAGE, type Wallet, type WalletMode } from './wallet'
import { createWalletService } from './walletService'

/**
 * Owner only (spec section 5). Shared Log <-> Split. Online only, never queued; refused while archived (the database refuses it too, MW002).
 * Forward-only: turning Split on splits no existing expense, turning it off removes no split or settlement.
 */
export function WalletModeSection({ wallet, onChanged }: { wallet: Wallet; onChanged: (mode: WalletMode) => void }) {
  const { online } = useOffline()
  const service = useMemo(() => (supabase ? createWalletService(supabase) : null), [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const archived = isArchived(wallet)
  const next: WalletMode = wallet.mode === 'split' ? 'shared_log' : 'split'
  const blocked = archived ? MODE_ARCHIVED_MESSAGE : !online ? MODE_OFFLINE_MESSAGE : null

  async function change() {
    if (!service) return
    setBusy(true)
    setError(null)
    try {
      await service.setMode(wallet.id, next)
      onChanged(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the mode. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <Section title="Wallet mode">
        <p className="group-note"><b>{wallet.mode === 'split' ? 'Split' : 'Shared Log'}</b>{wallet.mode === 'split' ? ': expenses can be split between members, and the wallet shows who owes whom and lets members settle up.' : ': every transaction stands on its own, with no balancing between members.'}</p>
        <p className="group-note">{next === 'split' ? 'Turning Split on splits no existing expense. Older expenses can be split by editing them.' : 'Turning Split off stops new splits. Existing splits, balances and settle up stay visible and usable.'}</p>
        {blocked && <p role="status" className="note">{blocked}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="actions">
          <Button variant="secondary" disabled={!!blocked || busy} onClick={() => void change()}>{busy ? 'Changing…' : next === 'split' ? 'Switch to Split' : 'Switch to Shared Log'}</Button>
        </div>
      </Section>
    </div>
  )
}
