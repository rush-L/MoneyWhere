import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyAppearance } from './applyAppearance'

type Listener = () => void
function mockMedia(initial: boolean) {
  const listeners = new Set<Listener>()
  const mq = {
    matches: initial,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  }
  window.matchMedia = vi.fn(() => mq) as unknown as typeof window.matchMedia
  return { listeners, set(v: boolean) { mq.matches = v; listeners.forEach((l) => l()) } }
}
const theme = () => document.documentElement.dataset.theme
const original = window.matchMedia

afterEach(() => {
  applyAppearance('light')
  window.matchMedia = original
  delete document.documentElement.dataset.theme
})

describe('applyAppearance', () => {
  it('sets the explicit scheme', () => {
    mockMedia(true)
    applyAppearance('light')
    expect(theme()).toBe('light')
    applyAppearance('dark')
    expect(theme()).toBe('dark')
  })
  it('system follows the device and its live changes, and stops after another choice', () => {
    const m = mockMedia(false)
    applyAppearance('system')
    expect(theme()).toBe('light')
    m.set(true)
    expect(theme()).toBe('dark')
    m.set(false)
    expect(theme()).toBe('light')
    applyAppearance('dark')
    expect(m.listeners.size).toBe(0)
    m.set(false)
    expect(theme()).toBe('dark')
  })
  it('does not stack listeners when system is applied twice', () => {
    const m = mockMedia(true)
    applyAppearance('system')
    applyAppearance('system')
    expect(m.listeners.size).toBe(1)
  })
  it('falls back to light without matchMedia', () => {
    ;(window as { matchMedia?: unknown }).matchMedia = undefined
    applyAppearance('system')
    expect(theme()).toBe('light')
  })
})
