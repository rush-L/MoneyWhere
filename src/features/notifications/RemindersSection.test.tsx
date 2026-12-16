import { IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { freshStores } from '../offline/testing'
import type { Cache } from '../offline/db/cache'
import { RemindersSection } from './RemindersSection'
import { loadReminderSettings } from './reminderService'

let cache: Cache
vi.mock('../offline/hooks/OfflineProvider', () => ({ useOffline: () => ({ cache }) }))

beforeAll(() => {
  ;(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange = IDBKeyRange
})
beforeEach(async () => {
  cache = (await freshStores()).cache
})
afterEach(cleanup)

describe('RemindersSection', () => {
  it('log reminder is off by default; turning it on shows the time and saves on this device', async () => {
    render(<RemindersSection userId="u1" />)
    const box = await screen.findByRole('checkbox', { name: 'Remind me to log my transactions' })
    expect((box as HTMLInputElement).checked).toBe(false)
    expect(screen.queryByLabelText(/Remind me at/)).toBeNull()
    await userEvent.click(box)
    const time = await screen.findByLabelText(/Remind me at/)
    expect((time as HTMLInputElement).value).toBe('20:00')
    fireEvent.change(time, { target: { value: '07:45' } })
    await waitFor(async () => expect((await loadReminderSettings(cache, 'u1')).log).toEqual({ enabled: true, time: '07:45' }))
  })
  it('the due lead time offers 1, 3, 5 and 7 days (3 at first) and saves the choice', async () => {
    render(<RemindersSection userId="u1" />)
    const select = (await screen.findByLabelText(/Card and loan due dates/)) as HTMLSelectElement
    expect(select.value).toBe('3')
    expect([...select.options].map((o) => o.value)).toEqual(['1', '3', '5', '7'])
    await userEvent.selectOptions(select, '7')
    await waitFor(async () => expect((await loadReminderSettings(cache, 'u1')).leadDays).toBe(7))
  })
  it('a cleared time is refused and not saved', async () => {
    render(<RemindersSection userId="u1" />)
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Remind me to log my transactions' }))
    fireEvent.change(await screen.findByLabelText(/Remind me at/), { target: { value: '' } })
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Choose a time, for example 20:00.')
    expect((await loadReminderSettings(cache, 'u1')).log.time).toBe('20:00')
  })
})
