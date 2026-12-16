import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { freshStores } from '../offline/testing'
import type { Cache } from '../offline/db/cache'
import { DeviceAlertsSection } from './DeviceAlertsSection'
import { loadAlertSettings, requestOpenCentre, saveAlertSettings, type AlertEnv } from './deviceAlertService'
import { OPEN_MESSAGE, type AlertPermission } from './deviceAlerts'
import { takeOpenParam, useOpenFromAlert } from './useOpenFromAlert'

let cache: Cache
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => ({ cache }) }))

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})
beforeEach(async () => {
  cache = (await freshStores()).cache
})
afterEach(cleanup)

const env = (initial: AlertPermission, answer: AlertPermission = initial) => {
  let p = initial
  const request = vi.fn(async () => (p = answer))
  const e: AlertEnv = { permission: () => p, request, hidden: () => false, show: vi.fn(async () => {}) }
  return { env: e, request }
}

describe('DeviceAlertsSection', () => {
  it('is off by default; turning it on asks for permission, saves and shows the seven group switches', async () => {
    const { env: e, request } = env('default', 'granted')
    render(<DeviceAlertsSection userId="u1" env={e} />)
    const box = await screen.findByRole('checkbox', { name: 'Device alerts' })
    expect((box as HTMLInputElement).checked).toBe(false)
    expect(screen.getByText('Off')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Alert me about' })).toBeNull()
    await userEvent.click(box)
    expect(request).toHaveBeenCalledTimes(1)
    await screen.findByText('On')
    expect(await loadAlertSettings(cache, 'u1')).toEqual({ enabled: true, muted: [] })
    const groups = screen.getByRole('group', { name: 'Alert me about' })
    expect(groups.querySelectorAll('input[type=checkbox]:checked')).toHaveLength(7)
  })

  it('a group switch mutes that group; turning alerts off keeps the group choice', async () => {
    await saveAlertSettings(cache, 'u1', { enabled: true, muted: [] })
    const { env: e } = env('granted')
    render(<DeviceAlertsSection userId="u1" env={e} />)
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Splits' }))
    await waitFor(async () => expect(await loadAlertSettings(cache, 'u1')).toEqual({ enabled: true, muted: ['splits'] }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Device alerts' }))
    await screen.findByText('Off')
    expect(await loadAlertSettings(cache, 'u1')).toEqual({ enabled: false, muted: ['splits'] })
  })

  it('a refused permission shows Blocked and saves nothing', async () => {
    const { env: e } = env('default', 'denied')
    render(<DeviceAlertsSection userId="u1" env={e} />)
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Device alerts' }))
    await screen.findByText(/Blocked by the browser/)
    expect((screen.getByRole('checkbox', { name: 'Device alerts' }) as HTMLInputElement).checked).toBe(false)
    expect(await loadAlertSettings(cache, 'u1')).toEqual({ enabled: false, muted: [] })
  })

  it('an unsupported browser shows the Home Screen hint and no switch', async () => {
    const { env: e } = env('unsupported')
    render(<DeviceAlertsSection userId="u1" env={e} />)
    await screen.findByText(/Not available on this browser.*Home Screen/)
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('settings are per user', async () => {
    await saveAlertSettings(cache, 'u1', { enabled: true, muted: [] })
    const { env: e } = env('granted')
    render(<DeviceAlertsSection userId="u2" env={e} />)
    expect(((await screen.findByRole('checkbox', { name: 'Device alerts' })) as HTMLInputElement).checked).toBe(false)
  })
})

describe('opening the centre from a tapped alert', () => {
  it('reads ?notifications=open once and removes only that parameter', () => {
    history.replaceState(null, '', '/?add=voice&notifications=open#x')
    expect(takeOpenParam()).toBe(true)
    expect(window.location.search).toBe('?add=voice')
    expect(window.location.hash).toBe('#x')
    expect(takeOpenParam()).toBe(false)
    history.replaceState(null, '', '/')
  })

  it('opens from the URL on mount and from an in-page alert click', () => {
    history.replaceState(null, '', '/?notifications=open')
    const open = vi.fn()
    const { unmount } = renderHook(() => useOpenFromAlert(open))
    expect(open).toHaveBeenCalledTimes(1)
    act(() => requestOpenCentre())
    expect(open).toHaveBeenCalledTimes(2)
    unmount()
    window.dispatchEvent(new Event(OPEN_MESSAGE))
    expect(open).toHaveBeenCalledTimes(2)
  })
})
