/** A short notice above the bottom nav (sidebar layout from 1024px). The live region stays mounted so the text is announced. */
export function Toast({ message }: { message: string | null }) {
  return (
    <div className="toast" role="status" aria-live="polite">
      {message && <p className="note info">{message}</p>}
    </div>
  )
}
