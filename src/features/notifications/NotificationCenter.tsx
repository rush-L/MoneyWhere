import { useEffect, useId, useRef } from 'react'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { State } from '../../ui/State'
import { ACTIVITY_LIMIT } from './notificationService'
import { badgeText, bellLabel, GROUP_ORDER, GROUP_TITLE, missingNote, OFFLINE_ACTIVITY_NOTE, type Notice } from './notifications'
import { useBackLayer } from '../navigation/useBackLayer'
import { useNotifications } from './useNotifications'
import { useOpenFromAlert } from './useOpenFromAlert'

/**
 * Header bell with its unread badge, and the notification centre it opens (spec 16): a full-screen panel on phones, a side
 * panel from 640px. A native modal dialog gives the focus trap, Escape and the inert page behind it. Opening changes no data.
 */
export function NotificationCenter({ userId, onNavigate }: { userId: string; onNavigate: (n: Notice) => void }) {
  const { open, openCentre, close, loading, notices, missing, unread, isNew, activity } = useNotifications(userId)
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useBackLayer(open, close) // system Back closes the panel
  useOpenFromAlert(openCentre) // a tapped device alert (spec 16) opens the centre
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal() // focus lands on Close, the first control
    else if (!open && d.open) d.close() // the browser returns focus to the bell
  }, [open])

  const badge = badgeText(unread)
  const activityLines = activity.kind === 'ready' ? activity.notices : []
  const byGroup = (g: (typeof GROUP_ORDER)[number]) => (g === 'activity' ? activityLines : notices.filter((n) => n.group === g))
  const nothing = !loading && notices.length === 0 && activityLines.length === 0 && (activity.kind === 'ready' || activity.kind === 'idle')
  const note = missingNote(missing)
  const truncated = activity.kind === 'ready' && activity.truncated

  const pick = (n: Notice) => {
    close()
    onNavigate(n)
  }

  return (
    <>
      <button type="button" className="bell" aria-label={bellLabel(unread)} aria-haspopup="dialog" onClick={() => void openCentre()}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10.3 20a1.9 1.9 0 0 0 3.4 0" /></svg>
        {badge && <span className="bell-badge" aria-hidden="true">{badge}</span>}
      </button>
      <dialog
        ref={ref}
        className="notice-panel"
        aria-labelledby={titleId}
        onClose={() => { if (open && !ref.current?.open) close() }} // Escape closes it natively; a late event from the previous close finds it open again and is ignored
        onClick={(e) => { if (e.target === e.currentTarget) close() }} // the backdrop (tablet and desktop side panel)
      >
        <div className="notice-head">
          <h2 id={titleId}>Notifications</h2>
          <Button variant="ghost" onClick={close}>Close</Button>
        </div>
        {open && (
          <div className="notice-body">
            {loading && <State kind="loading">Loading…</State>}
            {note && <p role="status" className="note">{note}</p>}
            {nothing && <State kind="empty">You&apos;re all caught up</State>}
            {!loading && GROUP_ORDER.map((g) => {
              const list = byGroup(g)
              const status = g === 'activity' ? (activity.kind === 'offline' ? OFFLINE_ACTIVITY_NOTE : activity.kind === 'error' ? 'Could not load activity. Please try again.' : activity.kind === 'loading' ? 'Checking activity…' : null) : null
              const more = g === 'activity' && truncated
              if (list.length === 0 && !status && !more) return null
              return (
                <section key={g} className="notice-group" aria-label={GROUP_TITLE[g]}>
                  <h3>{GROUP_TITLE[g]}</h3>
                  {status && <p role="status" className="note info">{status}</p>}
                  {more && <p role="status" className="note info">{`Showing the latest ${ACTIVITY_LIMIT.toLocaleString('en-US')} new transactions. There may be more.`}</p>}
                  {list.length > 0 && (
                    <ul className="notice-list">
                      {list.map((n) => (
                        <li key={n.key}>
                          <button type="button" className={`notice-item${n.urgent ? ' urgent' : ''}`} onClick={() => pick(n)}>
                            <strong>{n.text}</strong>
                            <span className="notice-meta">
                              <span>{n.walletName}</span>
                              {n.overdue && <Badge tone="over">Overdue</Badge>}
                              {g !== 'activity' && isNew(n.key) && <Badge tone="info">New</Badge>}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </dialog>
    </>
  )
}
