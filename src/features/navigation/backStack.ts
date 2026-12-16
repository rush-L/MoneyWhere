/**
 * Back button handling for the installed app (spec: Back button). The app has no router, so every screen is React state and
 * the window has one history entry. One sentinel entry (see `installBackGuard`) turns each system Back into a call to
 * `handleBack`, which decides what that press does. Pure and clock-injectable; the browser binding is at the bottom.
 */
export type BackAction = 'layer' | 'page' | 'dashboard' | 'exit-hint' | 'exit'
export type BackKind = 'overlay' | 'page'
export interface BackResult { action: BackAction; /** 'dashboard': the tab to open */ page?: string }

export const EXIT_WINDOW_MS = 2000
const TAB_HISTORY_CAP = 20
const HOME = 'dashboard'

interface Layer { kind: BackKind; handler: () => void; el: () => Element | null }

export function createBackStack(clock: () => number = Date.now, exitWindowMs = EXIT_WINDOW_MS) {
  const layers: Layer[] = []
  let tabs: string[] = [HOME]
  let hintAt: number | null = null

  /** Innermost sub-page = last in document order (child effects run before parent ones, so registration order is no use). */
  function innermostPage(): Layer | undefined {
    let best: Layer | undefined
    for (const l of layers) {
      if (l.kind !== 'page') continue
      const a = best?.el()
      const b = l.el()
      if (!best || !a || !b || a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) best = l
    }
    return best
  }

  return {
    /** Registers a handler; returns its remover. Overlays always win over sub-pages; among overlays the latest wins. */
    pushLayer(handler: () => void, kind: BackKind = 'overlay', el: () => Element | null = () => null): () => void {
      const layer: Layer = { kind, handler, el }
      layers.push(layer)
      return () => { const i = layers.indexOf(layer); if (i >= 0) layers.splice(i, 1) }
    },
    layerCount: () => layers.length,
    /** Records the tab the user is on (consecutive repeats ignored, history capped). */
    visit(page: string) {
      if (tabs[tabs.length - 1] === page) return
      tabs.push(page)
      if (tabs.length > TAB_HISTORY_CAP) tabs = tabs.slice(-TAB_HISTORY_CAP)
    },
    current: () => tabs[tabs.length - 1] ?? HOME,
    /** Leaves the current tab and returns the one before it (Dashboard when there is none). */
    previous(): string {
      if (tabs.length > 1) tabs.pop()
      else tabs = [HOME]
      return tabs[tabs.length - 1] ?? HOME
    },
    handleBack(now: number = clock()): BackResult {
      const overlay = [...layers].reverse().find((l) => l.kind === 'overlay')
      const layer = overlay ?? innermostPage()
      if (layer) {
        hintAt = null
        layer.handler()
        return { action: overlay ? 'layer' : 'page' }
      }
      if (this.current() !== HOME) {
        hintAt = null
        return { action: 'dashboard', page: this.previous() }
      }
      if (hintAt !== null && now - hintAt < exitWindowMs) {
        hintAt = null
        return { action: 'exit' }
      }
      hintAt = now
      return { action: 'exit-hint' }
    },
    /** Ends the "press back again" window (the user did something else). */
    clearHint() { hintAt = null },
    reset() { layers.length = 0; tabs = [HOME]; hintAt = null },
  }
}

export type BackStack = ReturnType<typeof createBackStack>
export const backStack: BackStack = createBackStack()

interface GuardState { mwGuard?: boolean; mwBase?: boolean }

/**
 * Keeps exactly one guard entry above the base entry. A Back press lands on the base entry (popstate); the decision runs and
 * the guard is pushed again. After the "press back again" hint the guard is NOT pushed: the app then sits on its base entry,
 * so a second press within the window leaves the app natively (a web app cannot close itself, and history.back() from the
 * first entry of a standalone window does nothing). The guard is re-armed when the window ends or on the next tap or key.
 * Overlays closed by their own controls need no history work: there is only ever the one entry. A reload keeps the existing
 * guard (history.state survives it), so none is added twice. Other history writers must keep `history.state` when they
 * replaceState. Popstates of other entries (hash links) are ignored.
 */
export function installBackGuard(nav: BackStack, hooks: { goTo: (page: string) => void; showHint: () => void; hideHint?: () => void }, win: Window = window, exitWindowMs = EXIT_WINDOW_MS): () => void {
  const h = win.history
  const url = () => win.location.pathname + win.location.search + win.location.hash
  const state = (): GuardState | null => h.state as GuardState | null
  if (!state()?.mwGuard) {
    h.replaceState({ ...(state() ?? {}), mwBase: true }, '')
    h.pushState({ mwGuard: true }, '', url())
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Pushes the guard again when the app sits unguarded on its base entry (only during the exit window). */
  const arm = () => {
    clearTimeout(timer)
    timer = undefined
    if (!state()?.mwBase) return
    nav.clearHint()
    hooks.hideHint?.()
    h.pushState({ mwGuard: true }, '', url())
  }
  const onPop = (e: PopStateEvent) => {
    const s = e.state as GuardState | null
    if (!s?.mwBase) return
    const r = nav.handleBack()
    if (r.action === 'exit') return // stay unguarded: the next press leaves the app
    if (r.action === 'exit-hint') {
      hooks.showHint()
      clearTimeout(timer)
      timer = setTimeout(arm, exitWindowMs)
      return
    }
    h.pushState({ mwGuard: true }, '', url())
    if (r.action === 'dashboard' && r.page) hooks.goTo(r.page)
  }
  const onActivity = () => { if (timer !== undefined) arm() }
  win.addEventListener('popstate', onPop)
  win.addEventListener('pointerdown', onActivity, true)
  win.addEventListener('keydown', onActivity, true)
  return () => {
    clearTimeout(timer)
    win.removeEventListener('popstate', onPop)
    win.removeEventListener('pointerdown', onActivity, true)
    win.removeEventListener('keydown', onActivity, true)
  }
}
