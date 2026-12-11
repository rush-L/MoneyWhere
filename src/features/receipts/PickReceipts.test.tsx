// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PickReceipts } from './PickReceipts'
import { prepareFile } from './prepareFile'
import type { PickedReceipt } from './pendingReceipts'

vi.mock('./prepareFile', async (orig) => {
  const real = await orig<typeof import('./prepareFile')>()
  return {
    ...real,
    prepareFile: vi.fn(async (f: File) => {
      if (f.name.endsWith('.txt')) throw new real.ReceiptFileError('Use a photo (JPEG, PNG or WebP) or a PDF.')
      return { blob: new Blob(['abc']), mime: f.type === 'application/pdf' ? 'application/pdf' : 'image/jpeg' }
    }),
  }
})

afterEach(cleanup)

function Host({ online = true, start = [], canKeep }: { online?: boolean; start?: PickedReceipt[]; canKeep?: boolean }) {
  const [picked, setPicked] = useState<PickedReceipt[]>(start)
  return <PickReceipts picked={picked} onChange={setPicked} online={online} busy={false} canKeep={canKeep} />
}
const file = (name: string, type: string) => new File(['x'], name, { type })
const pick = (files: File[]) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })
const item = (key: string): PickedReceipt => ({ key, blob: new Blob(['x']), mime: 'image/jpeg', size: 1 })

describe('PickReceipts', () => {
  it('lists a picked file and Remove takes it out', async () => {
    render(<Host />)
    pick([file('a.jpg', 'image/jpeg'), file('b.pdf', 'application/pdf')])
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2))
    expect(screen.getByText(/Photo · 3 B/)).toBeTruthy()
    expect(screen.getByText(/PDF · 3 B/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove receipt 1' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })
  it('shows a refused file inline and keeps the others', async () => {
    render(<Host />)
    pick([file('a.jpg', 'image/jpeg'), file('n.txt', 'text/plain')])
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Use a photo (JPEG, PNG or WebP) or a PDF.'))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })
  it('clears the refusal message when the parent clears the picked list', async () => {
    const props = { onChange: () => {}, online: true, busy: false }
    const { rerender } = render(<PickReceipts picked={[item('k')]} {...props} />)
    pick([file('n.txt', 'text/plain')])
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Use a photo (JPEG, PNG or WebP) or a PDF.'))
    rerender(<PickReceipts picked={[]} {...props} />)
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
  it('caps at 5: extra files are dropped and Add receipt is disabled', async () => {
    render(<Host />)
    pick(Array.from({ length: 7 }, (_, i) => file(`p${i}.jpg`, 'image/jpeg')))
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(5))
    expect((screen.getByRole('button', { name: 'Add receipt' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toMatch(/up to 5/)
  })
  it('offline and the device can keep them: the picker and the kept-on-device hint', async () => {
    render(<Host online={false} canKeep />)
    expect(screen.getByText('Kept on this device and uploaded once this transaction syncs.')).toBeTruthy()
    expect(screen.queryByText(/Receipts need a connection/)).toBeNull()
    pick([file('a.jpg', 'image/jpeg')])
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    expect((screen.getByRole('button', { name: 'Add receipt' }) as HTMLButtonElement).disabled).toBe(false)
  })
  it('offline without storage: the note, no Add button, picked files stay with Remove', () => {
    render(<Host online={false} start={[item('k')]} />)
    expect(screen.getByRole('status').textContent).toBe('Receipts need a connection. Add them from Edit once this transaction has synced.')
    expect(screen.queryByRole('button', { name: 'Add receipt' })).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Remove receipt 1' })).toBeTruthy()
  })

  // "Working…" race (batch/42 fix): a photo still being prepared must never be left out of its save or carried to the next transaction.
  function FormHost({ saved }: { saved: PickedReceipt[][] }) {
    const [picked, setPicked] = useState<PickedReceipt[]>([])
    const [preparing, setPreparing] = useState(false)
    const [reset, setReset] = useState(0)
    const clear = () => { setPicked([]); setReset((n) => n + 1) }
    return (
      <>
        <PickReceipts picked={picked} onChange={setPicked} online busy={false} onPreparing={setPreparing} resetKey={reset} />
        <button type="button" disabled={preparing} onClick={() => { saved.push(picked); clear() }}>Save</button>
        <button type="button" onClick={clear}>Reset</button>
      </>
    )
  }
  const deferredPrepare = () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    vi.mocked(prepareFile).mockImplementationOnce(async () => {
      await gate
      return { blob: new Blob(['late']), mime: 'image/jpeg' }
    })
    return () => release()
  }
  it('disables Save while a photo is being prepared, then saves it with its transaction', async () => {
    const saved: PickedReceipt[][] = []
    render(<FormHost saved={saved} />)
    const release = deferredPrepare()
    pick([file('slow.jpg', 'image/jpeg')])
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true))
    release()
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(saved).toHaveLength(1)
    expect(saved[0]).toHaveLength(1)
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })
  it('drops a photo that finishes after the list was reset: it never joins the next transaction', async () => {
    const saved: PickedReceipt[][] = []
    render(<FormHost saved={saved} />)
    const release = deferredPrepare()
    pick([file('slow.jpg', 'image/jpeg')])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Working…' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Reset' })) // a dismissed confirmation clears the list mid-prepare
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add receipt' })).toBeTruthy())
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(saved).toEqual([[]])
  })
})
