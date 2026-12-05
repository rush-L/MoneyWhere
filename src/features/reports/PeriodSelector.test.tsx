import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PeriodSelector } from './PeriodSelector'
import type { ReportPeriod } from './report'

const NOW = new Date(2026, 11, 5)
afterEach(cleanup)

const setup = (period: ReportPeriod, endMonth: string, length?: number) => {
  const onPeriod = vi.fn()
  const onStep = vi.fn()
  const onRange = vi.fn()
  render(<PeriodSelector period={period} endMonth={endMonth} now={NOW} length={length} onPeriod={onPeriod} onStep={onStep} onRange={onRange} />)
  return { onPeriod, onStep, onRange }
}

describe('PeriodSelector', () => {
  it('offers 6 months, 12 months and Year with the current one pressed', () => {
    setup('12m', '2026-12-01')
    expect(screen.getByRole('button', { name: '12 months' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '6 months' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByRole('button', { name: 'Year' }).getAttribute('aria-pressed')).toBe('false')
  })
  it('choosing another period reports it; choosing the current one does nothing', async () => {
    const { onPeriod } = setup('6m', '2026-12-01')
    await userEvent.click(screen.getByRole('button', { name: '6 months' }))
    expect(onPeriod).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Year' }))
    expect(onPeriod).toHaveBeenCalledWith('year')
  })
  it('labels the window and disables › at the current month (6 and 12 months)', () => {
    setup('12m', '2026-12-01')
    expect(screen.getByText('Jan – Dec 2026')).toBeTruthy()
    expect((screen.getByRole('button', { name: /^Later/ }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('‹ steps back and names the earlier window; › steps forward when not at the current month', async () => {
    const { onStep } = setup('6m', '2026-10-01')
    const back = screen.getByRole('button', { name: /^Earlier/ })
    expect(back.getAttribute('aria-label')).toContain('Apr – Sep 2026')
    await userEvent.click(back)
    expect(onStep).toHaveBeenLastCalledWith(-1)
    await userEvent.click(screen.getByRole('button', { name: /^Later/ }))
    expect(onStep).toHaveBeenLastCalledWith(1)
  })
  it('Year steps by a year, ends at the current month this year and disables › in the current year', async () => {
    const { onStep } = setup('year', '2026-12-01')
    expect(screen.getByText('Jan – Dec 2026')).toBeTruthy()
    expect((screen.getByRole('button', { name: /^Later/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: /^Earlier/ }).getAttribute('aria-label')).toContain('Jan – Dec 2025')
    await userEvent.click(screen.getByRole('button', { name: /^Earlier/ }))
    expect(onStep).toHaveBeenCalledWith(-1)
  })
  it('a past year can step forward', () => {
    setup('year', '2025-12-01')
    expect((screen.getByRole('button', { name: /^Later/ }) as HTMLButtonElement).disabled).toBe(false)
  })
  it('offers Custom, and Custom shows From and To with the months of the window', () => {
    setup('custom', '2026-10-01', 3)
    expect(screen.getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByLabelText('From') as HTMLSelectElement).value).toBe('2026-08-01')
    expect((screen.getByLabelText('To') as HTMLSelectElement).value).toBe('2026-10-01')
    expect(screen.getByText('Aug – Oct 2026')).toBeTruthy()
    expect(screen.getByText('3 months')).toBeTruthy()
  })
  it('the other periods show no From / To', () => {
    setup('6m', '2026-10-01')
    expect(screen.queryByLabelText('From')).toBeNull()
  })
  it('a valid custom choice is applied; 25 months is refused with the message and not applied', async () => {
    const { onRange } = setup('custom', '2026-12-01', 6)
    await userEvent.selectOptions(screen.getByLabelText('From'), '2026-10-01')
    expect(onRange).toHaveBeenLastCalledWith({ from: '2026-10-01', to: '2026-12-01' })
    onRange.mockClear()
    await userEvent.selectOptions(screen.getByLabelText('From'), '2024-12-01')
    expect(onRange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('Choose 24 months or fewer.')
  })
  it('Custom steps by its own length: › is disabled when the next window would end after this month', async () => {
    const { onStep } = setup('custom', '2026-10-01', 3)
    expect((screen.getByRole('button', { name: /^Later/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: /^Earlier/ }).getAttribute('aria-label')).toContain('May – Jul 2026')
    await userEvent.click(screen.getByRole('button', { name: /^Earlier/ }))
    expect(onStep).toHaveBeenCalledWith(-1)
  })
})
