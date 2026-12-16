import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Dialog } from './Dialog'
import { backStack, installBackGuard } from '../features/navigation/backStack'

afterEach(cleanup)
const dlg = (c: HTMLElement) => c.querySelector('dialog') as HTMLDialogElement

describe('Dialog', () => {
  it('opens when open becomes true and closes when it becomes false', () => {
    const { container, rerender } = render(<Dialog open={false} onClose={() => {}} title="T">x</Dialog>)
    expect(dlg(container).open).toBe(false)
    rerender(<Dialog open onClose={() => {}} title="T">x</Dialog>)
    expect(dlg(container).open).toBe(true)
    rerender(<Dialog open={false} onClose={() => {}} title="T">x</Dialog>)
    expect(dlg(container).open).toBe(false)
  })

  it('calls onClose from the Close button', async () => {
    const onClose = vi.fn()
    const { getByRole } = render(<Dialog open onClose={onClose} title="T">x</Dialog>)
    await userEvent.click(getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('disables Close when not dismissible', () => {
    const { getByRole } = render(<Dialog open onClose={() => {}} title="T" dismissible={false}>x</Dialog>)
    expect((getByRole('button', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('ignores a stale close event while the dialog is open again', () => {
    const onClose = vi.fn()
    const { container } = render(<Dialog open onClose={onClose} title="T">x</Dialog>)
    expect(dlg(container).open).toBe(true)
    fireEvent(dlg(container), new Event('close'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('calls onClose when the dialog was closed natively (Escape) while open is still true', () => {
    const onClose = vi.fn()
    const { container } = render(<Dialog open onClose={onClose} title="T">x</Dialog>)
    dlg(container).removeAttribute('open')
    fireEvent(dlg(container), new Event('close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not call onClose for its own programmatic close', () => {
    const onClose = vi.fn()
    const { container, rerender } = render(<Dialog open onClose={onClose} title="T">x</Dialog>)
    rerender(<Dialog open={false} onClose={onClose} title="T">x</Dialog>)
    expect(onClose).not.toHaveBeenCalled()
    expect(dlg(container).open).toBe(false)
  })

  it('system Back (popstate) closes an open Dialog', () => {
    const onClose = vi.fn()
    render(<Dialog open onClose={onClose} title="T">x</Dialog>)
    const remove = installBackGuard(backStack, { goTo: () => {}, showHint: () => {} })
    window.dispatchEvent(new PopStateEvent('popstate', { state: { mwBase: true } }))
    expect(onClose).toHaveBeenCalledTimes(1)
    remove()
    backStack.reset()
  })
})
