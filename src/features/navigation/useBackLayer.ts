import { useEffect, useRef } from 'react'
import { backStack, type BackKind } from './backStack'

/**
 * While `active`, a system Back press calls `onBack` (see backStack.ts for the order). `kind` 'page' is a sub-page whose
 * `element` getter orders it against other sub-pages. The latest `onBack` and getter are used without re-registering.
 */
export function useBackLayer(active: boolean, onBack: () => void, opts: { kind?: BackKind; element?: () => Element | null } = {}) {
  const latest = useRef({ onBack, element: opts.element })
  useEffect(() => { latest.current = { onBack, element: opts.element } })
  const kind = opts.kind ?? 'overlay'
  useEffect(() => {
    if (!active) return
    return backStack.pushLayer(() => latest.current.onBack(), kind, () => latest.current.element?.() ?? null)
  }, [active, kind])
}
