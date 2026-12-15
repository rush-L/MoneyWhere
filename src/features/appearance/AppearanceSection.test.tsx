import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppearanceSection } from './AppearanceSection'
import { APPEARANCE_KEY } from './appearance'

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

describe('AppearanceSection', () => {
  it('defaults to System and shows the hint', () => {
    render(<AppearanceSection />)
    expect((screen.getByRole('radio', { name: 'System' }) as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy()
    expect(screen.getByText('Kept on this device.')).toBeTruthy()
  })
  it('saves the choice and sets data-theme at once', async () => {
    render(<AppearanceSection />)
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
  it('shows the saved choice', () => {
    localStorage.setItem(APPEARANCE_KEY, 'dark')
    render(<AppearanceSection />)
    expect((screen.getByRole('radio', { name: 'Dark' }) as HTMLInputElement).checked).toBe(true)
  })
})
