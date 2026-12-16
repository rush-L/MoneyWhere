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

/** Guard entries kept above the base entry, refilled on each tap or key press. */
export const GUARD_DEPTH = 5

interface GuardState { mwGuard?: boolean; mwBase?: boolean; mwDepth?: number }

/** 0 = base entry, 1.. = guard entries, undefined = not ours. States written before depths were stored count as 0 / 1. */
function depthOf(s: GuardState | null): number | undefined {
  if (!s) return undefined
  if (typeof s.mwDepth === 'number') return s.mwDepth
  if (s.mwBase) return 0
  if (s.mwGuard) return 1
  return undefined
}

/**
 * Keeps guard entries above the base entry. A Back press lands on the entry below (popstate) and the decision runs.
 *
 * Chrome skips, on Back, any entry that was current when the page added an entry without a user activation since the last
 * Back. So the guards are not re-pushed after a press: up to GUARD_DEPTH of them are pushed during a tap or key press
 * (`pointerup`/`keydown` carry the activation), and each Back press uses one. Only when they run out without a tap is one
 * pushed again as a best effort.
 *
 * After the "press back again" hint the app jumps to its base entry and pushes nothing, so a second press within the window
 * leaves the app natively (a web app cannot close itself, and history.back() from the first entry of a standalone window
 * does nothing). The window ends after `exitWindowMs` (one guard is pushed again) or on the next tap or key (guards refilled).
 * Overlays closed by their own controls need no history work. A reload keeps the existing entries (history.state survives
 * it), so none are added twice. Other history writers must keep `history.state` when they replaceState. Popstates of other
 * entries (hash links) are ignored.
 */
export function installBackGuard(nav: BackStack, hooks: { goTo: (page: string) => void; showHint: () => void; hideHint?: () => void }, win: Window = window, exitWindowMs = EXIT_WINDOW_MS, guardDepth = GUARD_DEPTH): () => void {
  const h = win.history
  const url = () => win.location.pathname + win.location.search + win.location.hash
  const depth = () => depthOf(h.state as GuardState | null)
  const push = (d: number) => h.pushState({ mwGuard: true, mwDepth: d } satisfies GuardState, '', url())
  if (depth() === undefined) {
    h.replaceState({ ...((h.state as object | null) ?? {}), mwBase: true, mwDepth: 0 }, '')
    push(1)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let exitWindow = false
  /** Set while our own jump to the base entry is on its way, so its popstate is not taken for a press. */
  let jumping = false
  const endWindow = () => {
    clearTimeout(timer)
    timer = undefined
    if (!exitWindow) return
    exitWindow = false
    nav.clearHint()
    hooks.hideHint?.()
  }
  /** Window over without a tap: one guard again (no activation, so Chrome may still skip it until the next tap). */
  const onWindowEnd = () => {
    endWindow()
    if (depth() === 0) push(1)
  }
  const onPop = (e: PopStateEvent) => {
    const d = depthOf(e.state as GuardState | null)
    if (d === undefined) return
    if (jumping && d === 0) { jumping = false; return }
    jumping = false
    const r = nav.handleBack()
    if (r.action === 'exit' || r.action === 'exit-hint') {
      if (r.action === 'exit-hint') {
        exitWindow = true
        hooks.showHint()
        clearTimeout(timer)
        timer = setTimeout(onWindowEnd, exitWindowMs)
      }
      // Sit unguarded on the base entry: the next press leaves the app.
      if (d > 0) { jumping = true; h.go(-d) }
      return
    }
    if (d === 0) push(1) // guards used up without a tap
    if (r.action === 'dashboard' && r.page) hooks.goTo(r.page)
  }
  /** A tap or key press: ends the exit window and refills the guards while the activation lets Chrome keep them. */
  const onActivity = () => {
    endWindow()
    const d = depth()
    if (d === undefined) return
    for (let i = d + 1; i <= guardDepth; i++) push(i)
  }
  win.addEventListener('popstate', onPop)
  win.addEventListener('pointerup', onActivity, true)
  win.addEventListener('keydown', onActivity, true)
  return () => {
    clearTimeout(timer)
    win.removeEventListener('popstate', onPop)
    win.removeEventListener('pointerup', onActivity, true)
    win.removeEventListener('keydown', onActivity, true)
  }
}
