import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { ASK_LATER_DAYS, ASK_LATER_LABEL, type AskLaterDays } from './wishlist'

/** "Ask me later" choices (spec 9.4), shared by the Wishlist tab and the Dashboard card. Needs a connection. */
export function AskLaterDialog({ open, online, onClose, onPick }: { open: boolean; online: boolean; onClose: () => void; onPick: (days: AskLaterDays) => void }) {
  return (
    <Dialog open={open} onClose={onClose} sheet title="Ask me again">
      {open && (
        <div className="section">
          <p className="field-hint">We'll ask Still want it? again on that date.</p>
          <div className="actions wl-decide">
            {ASK_LATER_DAYS.map((d) => <Button key={d} variant="secondary" disabled={!online} onClick={() => onPick(d)}>{ASK_LATER_LABEL[d]}</Button>)}
          </div>
        </div>
      )}
    </Dialog>
  )
}
