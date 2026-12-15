import { resolveScheme, type Appearance } from './appearance'

const QUERY = '(prefers-color-scheme: dark)'

let stopWatching: (() => void) | null = null

function mediaQuery(): MediaQueryList | null {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : null
  } catch {
    return null
  }
}

/**
 * Sets data-theme on <html> to the resolved scheme. While the choice is System it follows the device setting live;
 * calling it again replaces the previous subscription. No matchMedia means light.
 */
export function applyAppearance(choice: Appearance): void {
  stopWatching?.()
  stopWatching = null
  const mq = choice === 'system' ? mediaQuery() : null
  const set = () => {
    document.documentElement.dataset.theme = resolveScheme(choice, mq?.matches ?? false)
  }
  set()
  if (mq) {
    mq.addEventListener?.('change', set)
    stopWatching = () => mq.removeEventListener?.('change', set)
  }
}
