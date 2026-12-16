import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { backStack } from './backStack'
import { Dialog } from '../../ui/Dialog'
import { PageHeader } from '../../ui/PageHeader'

afterEach(() => { cleanup(); backStack.reset() })

describe('Back layers in the UI', () => {
  it('closes only the top of two stacked dialogs', () => {
    const a = vi.fn(), b = vi.fn()
    render(<><Dialog open onClose={a} title="A">x</Dialog><Dialog open onClose={b} title="B">x</Dialog></>)
    act(() => { backStack.handleBack() })
    expect(b).toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
  })

  it('swallows Back while a dialog is not dismissible', () => {
    const onClose = vi.fn()
    render(<Dialog open onClose={onClose} title="A" dismissible={false}>x</Dialog>)
    expect(backStack.handleBack().action).toBe('layer')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a dialog closed by its own control unregisters, so Back goes on to the tab', () => {
    const { rerender } = render(<Dialog open onClose={() => {}} title="A">x</Dialog>)
    expect(backStack.layerCount()).toBe(1)
    rerender(<Dialog open={false} onClose={() => {}} title="A">x</Dialog>)
    expect(backStack.layerCount()).toBe(0)
    backStack.visit('wallets')
    expect(backStack.handleBack().action).toBe('dashboard')
  })

  it('Back on a sub-page calls its onBack; the innermost of nested pages wins', () => {
    const outer = vi.fn(), inner = vi.fn()
    render(<div><PageHeader title="Outer" onBack={outer} /><div><PageHeader title="Inner" onBack={inner} /></div></div>)
    expect(backStack.handleBack().action).toBe('page')
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('a PageHeader without onBack registers nothing', () => {
    render(<PageHeader title="Top" />)
    expect(backStack.layerCount()).toBe(0)
  })
})
