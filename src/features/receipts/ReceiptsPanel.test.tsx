// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReceiptsPanel } from './ReceiptsPanel'
import type { Receipt } from './receipts'
import type { ReceiptService } from './receiptService'

afterEach(cleanup)

const r = (id: string, tx: string | null, mime: Receipt['mimeType'] = 'application/pdf'): Receipt => ({ id, transactionId: tx, path: `w/${id}`, mimeType: mime, sizeBytes: 2048, createdAt: '2026-12-09T03:00:00Z' })
const svc = (over: Partial<ReceiptService> = {}) => ({ link: vi.fn().mockResolvedValue('https://x.supabase.co/s'), add: vi.fn(), remove: vi.fn().mockResolvedValue(undefined), list: vi.fn(), cleanUpDetached: vi.fn(), clearWallet: vi.fn(), ...over }) as unknown as ReceiptService

describe('ReceiptsPanel', () => {
  it('offline or unsynced: shows why, no list and no actions', () => {
    render(<ReceiptsPanel service={svc()} transactionId="t" receipts={[r('a', 't')]} canChange blocked="Receipts need a connection." onChanged={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('Receipts need a connection.')
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('lists only this transaction’s receipts; a member who may not change them sees Open only', () => {
    render(<ReceiptsPanel service={svc()} transactionId="t" receipts={[r('a', 't'), r('b', 'other'), r('c', null)]} canChange={false} blocked={null} onChanged={() => {}} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText(/PDF · 2 KB/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add receipt' })).toBeNull()
  })
  it('Remove asks to confirm, then removes and reloads', async () => {
    const s = svc()
    const onChanged = vi.fn()
    render(<ReceiptsPanel service={s} transactionId="t" receipts={[r('a', 't')]} canChange blocked={null} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(s.remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(s.remove).toHaveBeenCalledWith(r('a', 't'))
    expect(screen.getByRole('status').textContent).toBe('Receipt removed.')
  })
  it('at 5 receipts Add is disabled and says why', () => {
    render(<ReceiptsPanel service={svc()} transactionId="t" receipts={['a', 'b', 'c', 'd', 'e'].map((id) => r(id, 't'))} canChange blocked={null} onChanged={() => {}} />)
    expect((screen.getByRole('button', { name: 'Add receipt' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('This transaction already has 5 receipts.')).toBeTruthy()
  })
  it('refuses a file type before contacting the server', async () => {
    const s = svc()
    const { container } = render(<ReceiptsPanel service={s} transactionId="t" receipts={[]} canChange blocked={null} onChanged={() => {}} />)
    const input = container.querySelector('input[type=file]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.gif', { type: 'image/gif' })] } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Use a photo (JPEG, PNG or WebP) or a PDF.'))
    expect(s.add).not.toHaveBeenCalled()
  })
})
