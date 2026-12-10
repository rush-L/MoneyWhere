import { describe, expect, it, vi } from 'vitest'
import { addOutcomeNotice, canPickMore, uploadPicked, type PickedReceipt } from './pendingReceipts'

const pk = (key: string): PickedReceipt => ({ key, blob: new Blob(['x']), mime: 'image/jpeg', size: 1 })

describe('canPickMore', () => {
  it('allows up to 5', () => {
    expect(canPickMore(0)).toBe(true)
    expect(canPickMore(4)).toBe(true)
    expect(canPickMore(5)).toBe(false)
  })
})

describe('addOutcomeNotice', () => {
  const base = { result: 'synced' as const, firstError: null }
  it('no picks: the notice is unchanged', () => {
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 0, added: 0 })).toBe('Saved')
    expect(addOutcomeNotice({ ...base, result: 'queued', savedNotice: 'Saved to device · Pending sync', picked: 0, added: 0 })).toBe('Saved to device · Pending sync')
  })
  it('queued: the receipts were not kept', () => {
    expect(addOutcomeNotice({ ...base, result: 'queued', savedNotice: 'Saved to device · Pending sync', picked: 2, added: 0 }))
      .toBe('Saved to device · Pending sync. The receipts were not kept: add them from Edit once this transaction has synced.')
    expect(addOutcomeNotice({ ...base, result: 'queued', savedNotice: 'Saved to device · Pending sync', picked: 1, added: 0 }))
      .toBe('Saved to device · Pending sync. The receipt was not kept: add it from Edit once this transaction has synced.')
  })
  it('all added', () => {
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 1, added: 1 })).toBe('Saved · 1 receipt added.')
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 3, added: 3 })).toBe('Saved · 3 receipts added.')
    expect(addOutcomeNotice({ ...base, savedNotice: 'Installment plan created. The purchase is on the card now.', picked: 2, added: 2 })).toBe('Installment plan created. The purchase is on the card now. 2 receipts added.')
  })
  it('some failed', () => {
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 2, added: 1, firstError: 'This wallet has reached its 100 receipts.' }))
      .toBe('Saved. 1 of 2 receipts was not added: This wallet has reached its 100 receipts. Add it from Edit.')
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 3, added: 1, firstError: 'Could not reach the server.' }))
      .toBe('Saved. 2 of 3 receipts were not added: Could not reach the server. Add them from Edit.')
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved', picked: 1, added: 0, firstError: 'No.' })).toBe('Saved. The receipt was not added: No. Add it from Edit.')
  })
  it('keeps an event-choice note and appends', () => {
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved. The event choice was not changed: Gone.', picked: 1, added: 1 })).toBe('Saved. The event choice was not changed: Gone. 1 receipt added.')
    expect(addOutcomeNotice({ ...base, savedNotice: 'Saved. The event choice was not changed: Gone.', picked: 2, added: 1, firstError: 'Bad' }))
      .toBe('Saved. The event choice was not changed: Gone. 1 of 2 receipts was not added: Bad. Add it from Edit.')
  })
})

describe('uploadPicked', () => {
  it('uploads in order, continues after a failure and never throws', async () => {
    const add = vi.fn(async (_tx: string, blob: Blob) => { if (add.mock.calls.length === 2) throw new Error('Nope.'); void blob })
    const r = await uploadPicked(add, 'tx1', [pk('a'), pk('b'), pk('c')])
    expect(r).toEqual({ added: 2, firstError: 'Nope.' })
    expect(add).toHaveBeenCalledTimes(3)
    expect(add.mock.calls.every((c) => c[0] === 'tx1')).toBe(true)
  })
  it('nothing picked: nothing sent', async () => {
    const add = vi.fn()
    expect(await uploadPicked(add, 'tx', [])).toEqual({ added: 0, firstError: null })
    expect(add).not.toHaveBeenCalled()
  })
})
