import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { Button } from './Button'
import { useBackLayer } from '../features/navigation/useBackLayer'

/**
 * Container only. Children stay mounted while closed, so a parent that owns form state never loses it.
 * `sheet`: on phones the dialog is a bottom sheet (centred modal from 640px). `initialFocusRef`: focused when the dialog opens.
 * `dismissible` false (e.g. while saving) blocks Esc, backdrop click, the Close button and system Back.
 */
export function Dialog({ open, onClose, title, dismissible = true, sheet = false, initialFocusRef, children }: { open: boolean; onClose: () => void; title: string; dismissible?: boolean; sheet?: boolean; initialFocusRef?: RefObject<HTMLElement | null>; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useBackLayer(open, () => { if (dismissible) onClose() }) // system Back = the Close button; swallowed while saving
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      d.showModal()
      initialFocusRef?.current?.focus() // otherwise the browser focuses the first control, the Close button
    } else if (!open && d.open) d.close()
  }, [open, initialFocusRef])
  return (
    <dialog
      ref={ref}
      className={sheet ? 'dialog dialog-sheet' : 'dialog'}
      aria-labelledby={id}
      onCancel={(e) => { if (!dismissible) e.preventDefault() }}
      // Only a dialog that is really closed while `open` is still true was dismissed (Escape). A programmatic close() after
      // `open` went false must not call back, and neither may that close's event when it lands after a quick reopen.
      onClose={() => { if (open && !ref.current?.open) onClose() }}
      onClick={(e) => { if (dismissible && e.target === e.currentTarget) onClose() }}
    >
      <div className="dialog-head">
        <h2 id={id}>{title}</h2>
        <Button variant="ghost" disabled={!dismissible} onClick={onClose}>Close</Button>
      </div>
      {children}
    </dialog>
  )
}
