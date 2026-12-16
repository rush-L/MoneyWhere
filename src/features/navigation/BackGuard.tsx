import { useEffect, useRef, useState } from 'react'
import { Toast } from '../../ui/Toast'
import { backStack, EXIT_WINDOW_MS, installBackGuard } from './backStack'
import { useBackLayer } from './useBackLayer'

/** Signed-in shell only: records tab visits, installs the Back guard, shows the "press back again" notice. */
export function BackGuard({ page, onNavigate, inviteOpen, onCloseInvite }: { page: string; onNavigate: (page: string) => void; inviteOpen: boolean; onCloseInvite: () => void }) {
  const [hint, setHint] = useState(false)
  const navigate = useRef(onNavigate)
  useEffect(() => { navigate.current = onNavigate })
  useEffect(() => { backStack.visit(page) }, [page])
  useBackLayer(inviteOpen, onCloseInvite)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const remove = installBackGuard(backStack, {
      goTo: (p) => navigate.current(p),
      showHint: () => { setHint(true); clearTimeout(timer); timer = setTimeout(() => setHint(false), EXIT_WINDOW_MS) },
      hideHint: () => { clearTimeout(timer); setHint(false) },
    })
    return () => { remove(); clearTimeout(timer) }
  }, [])
  return <Toast message={hint ? 'Press back again to exit' : null} />
}
