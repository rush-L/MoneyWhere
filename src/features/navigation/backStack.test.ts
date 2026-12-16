// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackStack, installBackGuard } from './backStack'

describe('backStack decisions', () => {
  let t = 0
  const mk = () => createBackStack(() => t)
  beforeEach(() => { t = 1000 })

  it('closes only the top overlay per press', () => {
    const nav = mk()
    const a = vi.fn(), b = vi.fn()
    nav.pushLayer(a)
    nav.pushLayer(b)
    expect(nav.handleBack().action).toBe('layer')
    expect(b).toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
  })

  it('an overlay wins over a sub-page', () => {
    const nav = mk()
    const page = vi.fn(), ov = vi.fn()
    nav.pushLayer(ov)
    nav.pushLayer(page, 'page')
    nav.handleBack()
    expect(ov).toHaveBeenCalled()
    expect(page).not.toHaveBeenCalled()
  })

  it('a removed layer is no longer called, so the next Back is not swallowed', () => {
    const nav = mk()
    const a = vi.fn()
    nav.pushLayer(a)()
    nav.visit('wallets')
    expect(nav.handleBack()).toEqual({ action: 'dashboard', page: 'dashboard' })
    expect(a).not.toHaveBeenCalled()
  })

  it('a sub-page handler runs as action page; innermost is last in document order', () => {
    const nav = mk()
    document.body.innerHTML = '<header id="outer"></header><div><header id="inner"></header></div>'
    const outer = vi.fn(), inner = vi.fn()
    const el = (id: string) => () => document.getElementById(id)
    // child effects register first, then the parent
    nav.pushLayer(inner, 'page', el('inner'))
    nav.pushLayer(outer, 'page', el('outer'))
    expect(nav.handleBack().action).toBe('page')
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('goes back through the tabs, then to Dashboard', () => {
    const nav = mk()
    nav.visit('wallets'); nav.visit('reports'); nav.visit('reports')
    expect(nav.handleBack()).toEqual({ action: 'dashboard', page: 'wallets' })
    expect(nav.handleBack()).toEqual({ action: 'dashboard', page: 'dashboard' })
    expect(nav.handleBack().action).toBe('exit-hint')
  })

  it('falls back to Dashboard when the tab history is empty', () => {
    const nav = mk()
    nav.visit('profile')
    expect(nav.previous()).toBe('dashboard')
    expect(nav.previous()).toBe('dashboard')
  })

  it('caps the tab history', () => {
    const nav = mk()
    for (let i = 0; i < 60; i++) nav.visit(i % 2 ? 'wallets' : 'reports')
    let n = 0
    while (nav.handleBack().action === 'dashboard') n++
    expect(n).toBeLessThanOrEqual(20)
  })

  it('exits on a second Back within 2 s and shows the hint again after 2 s', () => {
    const nav = mk()
    expect(nav.handleBack().action).toBe('exit-hint')
    t += 1999
    expect(nav.handleBack().action).toBe('exit')
    expect(nav.handleBack().action).toBe('exit-hint')
    t += 2000
    expect(nav.handleBack().action).toBe('exit-hint')
  })
})

describe('installBackGuard', () => {
  const pop = (state: unknown) => window.dispatchEvent(new PopStateEvent('popstate', { state }))
  let remove: () => void
  afterEach(() => { remove?.(); history.replaceState(null, '', '/') })

  it('pushes one guard entry and keeps the URL', () => {
    history.replaceState(null, '', '/?a=1#/join/tok')
    const before = history.length
    remove = installBackGuard(createBackStack(), { goTo: vi.fn(), showHint: vi.fn() })
    expect(history.length).toBe(before + 1)
    expect(history.state).toEqual({ mwGuard: true })
    expect(location.pathname + location.search + location.hash).toBe('/?a=1#/join/tok')
  })

  it('does not push again after a reload (guard state present)', () => {
    history.replaceState({ mwGuard: true }, '')
    const before = history.length
    remove = installBackGuard(createBackStack(), { goTo: vi.fn(), showHint: vi.fn() })
    expect(history.length).toBe(before)
  })

  it('re-pushes the guard after a handled Back and goes to the previous tab', () => {
    const nav = createBackStack()
    const goTo = vi.fn(), showHint = vi.fn()
    remove = installBackGuard(nav, { goTo, showHint })
    nav.visit('wallets')
    const len = history.length
    pop({ mwBase: true })
    expect(goTo).toHaveBeenCalledWith('dashboard')
    expect(history.length).toBe(len + 1)
    expect(history.state).toEqual({ mwGuard: true })
    expect(showHint).not.toHaveBeenCalled()
  })

  it('ignores popstates of other entries', () => {
    const nav = createBackStack()
    const handle = vi.spyOn(nav, 'handleBack')
    remove = installBackGuard(nav, { goTo: vi.fn(), showHint: vi.fn() })
    pop({ mwGuard: true })
    pop(null)
    expect(handle).not.toHaveBeenCalled()
  })

  it('on Dashboard shows the hint and stays unguarded, so the next press leaves the app; re-arms after the window', () => {
    vi.useFakeTimers()
    try {
      const nav = createBackStack()
      const showHint = vi.fn(), hideHint = vi.fn()
      remove = installBackGuard(nav, { goTo: vi.fn(), showHint, hideHint })
      history.replaceState({ mwBase: true }, '') // the press moved the window onto the base entry
      const len = history.length
      pop({ mwBase: true })
      expect(showHint).toHaveBeenCalledTimes(1)
      expect(history.length).toBe(len) // nothing pushed: a second press goes past the app
      vi.advanceTimersByTime(2000)
      expect(history.length).toBe(len + 1) // window over: guarded again
      expect(history.state).toEqual({ mwGuard: true })
      expect(hideHint).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('a tap during the exit window re-arms the guard and ends the window', () => {
    vi.useFakeTimers()
    try {
      const nav = createBackStack()
      const showHint = vi.fn()
      remove = installBackGuard(nav, { goTo: vi.fn(), showHint })
      history.replaceState({ mwBase: true }, '')
      const len = history.length
      pop({ mwBase: true })
      window.dispatchEvent(new Event('pointerdown'))
      expect(history.length).toBe(len + 1)
      history.replaceState({ mwBase: true }, '')
      pop({ mwBase: true })
      expect(showHint).toHaveBeenCalledTimes(2) // a hint again, not an exit
    } finally { vi.useRealTimers() }
  })
})
