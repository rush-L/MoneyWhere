import { useRef, type ReactNode } from 'react'
import { Button } from './Button'
import { useBackLayer } from '../features/navigation/useBackLayer'

/** `level` 2 for a page that sits under another page heading (the wallet sections under the wallet name). */
export function PageHeader({ title, onBack, backLabel, actions, level = 1 }: { title: string; onBack?: () => void; backLabel?: string; actions?: ReactNode; level?: 1 | 2 }) {
  const ref = useRef<HTMLElement>(null)
  useBackLayer(!!onBack, () => onBack?.(), { kind: 'page', element: () => ref.current }) // system Back = the Back button
  const Heading = level === 2 ? 'h2' : 'h1'
  return (
    <header ref={ref} className="page-head">
      {onBack && <Button variant="ghost" className="back" onClick={onBack}>← {backLabel ?? 'Back'}</Button>}
      <Heading>{title}</Heading>
      {actions && <div className="actions">{actions}</div>}
    </header>
  )
}
