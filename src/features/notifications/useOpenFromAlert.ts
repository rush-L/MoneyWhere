import { useEffect, useRef } from 'react'
import { OPEN_MESSAGE, OPEN_PARAM } from './deviceAlerts'

/** Removes `?notifications=open` from the address (keeping everything else) and says whether it was there. */
export function takeOpenParam(): boolean {
  const url = new URL(window.location.href)
  if (url.searchParams.get(OPEN_PARAM) !== 'open') return false
  url.searchParams.delete(OPEN_PARAM)
  history.replaceState(history.state, '', url.pathname + url.search + url.hash)
  return true
}

/**
 * A tapped device alert (spec 16) opens the notification centre: from the service worker's message to an open window,
 * from an in-page alert's click, or, when the app had to be opened, from `/?notifications=open` (read once).
 */
export function useOpenFromAlert(openCentre: () => unknown) {
  const ref = useRef(openCentre)
  useEffect(() => {
    ref.current = openCentre
  }, [openCentre])
  useEffect(() => {
    const open = () => void ref.current()
    if (takeOpenParam()) open()
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { type?: unknown } | null)?.type === OPEN_MESSAGE) open()
    }
    const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null
    window.addEventListener(OPEN_MESSAGE, open)
    sw?.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener(OPEN_MESSAGE, open)
      sw?.removeEventListener('message', onMessage)
    }
  }, [])
}
