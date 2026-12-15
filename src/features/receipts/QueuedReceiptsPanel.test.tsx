// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QueuedReceiptView } from '../offline/receipts/receiptQueue'
import { QueuedReceiptsPanel } from './QueuedReceiptsPanel'

afterEach(cleanup)

const rec = (id: string, o: Partial<QueuedReceiptView> = {}): QueuedReceiptView => ({
  id, user_id: 'A', wallet_id: 'w1', transaction_id: 't1', mime: 'image/jpeg', size: 340 * 1024, created_at: '2026-12-11T00:00:00Z', status: 'FAILED', attempt_count: 5, last_error: 'This wallet has reached its 100 receipts.', ...o,
})

describe('QueuedReceiptsPanel', () => {
  it('shows nothing without Not uploaded receipts', () => {
    const { container } = render(<QueuedReceiptsPanel receipts={[]} onRetry={vi.fn()} onDiscard={vi.fn()} />)
    expect(container.textContent).toBe('')
  })
  it('titles the count and lists each file with its size and reason', () => {
    render(<QueuedReceiptsPanel receipts={[rec('r1'), rec('r2', { mime: 'application/pdf', size: 1024 * 1024 * 1.5, last_error: 'The transaction was not saved, so this receipt could not be added.' })]} onRetry={vi.fn()} onDiscard={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Receipts not uploaded (2)' })).toBeTruthy()
    expect(screen.getByText('Photo · 340 KB')).toBeTruthy()
    expect(screen.getByText('PDF · 1.5 MB')).toBeTruthy()
    expect(screen.getByText('This wallet has reached its 100 receipts.')).toBeTruthy()
    expect(screen.getByText('The transaction was not saved, so this receipt could not be added.')).toBeTruthy()
  })
  it('Retry calls back with the receipt id', () => {
    const onRetry = vi.fn()
    render(<QueuedReceiptsPanel receipts={[rec('r1'), rec('r2')]} onRetry={onRetry} onDiscard={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry receipt 2' }))
    expect(onRetry).toHaveBeenCalledWith('r2')
  })
  it('Discard asks first, and Cancel keeps the receipt', () => {
    const onDiscard = vi.fn()
    render(<QueuedReceiptsPanel receipts={[rec('r1')]} onRetry={vi.fn()} onDiscard={onDiscard} />)
    fireEvent.click(screen.getByRole('button', { name: 'Discard receipt 1' }))
    expect(onDiscard).not.toHaveBeenCalled()
    expect(screen.getByText('Remove this receipt from this device? It was not uploaded.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onDiscard).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Discard receipt 1' })).toBeTruthy()
  })
  it('confirming the discard removes that receipt only', () => {
    const onDiscard = vi.fn()
    render(<QueuedReceiptsPanel receipts={[rec('r1'), rec('r2')]} onRetry={vi.fn()} onDiscard={onDiscard} />)
    fireEvent.click(screen.getByRole('button', { name: 'Discard receipt 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard receipt 2' }))
    expect(onDiscard).toHaveBeenCalledTimes(1)
    expect(onDiscard).toHaveBeenCalledWith('r2')
  })
})
