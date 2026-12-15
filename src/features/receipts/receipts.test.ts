import { describe, expect, it } from 'vitest'
import { checkPickedFile, chunk, countByTransaction, deleteNote, fitWithin, formatSize, MSG, parseReceipt, RECEIPT_MAX_BYTES } from './receipts'

describe('checkPickedFile', () => {
  it('photos of any size are resized on the device; PDFs up to 2 MB pass as they are', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) expect(checkPickedFile({ type, size: 9_000_000 })).toEqual({ ok: true, kind: 'image' })
    expect(checkPickedFile({ type: 'application/pdf', size: RECEIPT_MAX_BYTES })).toEqual({ ok: true, kind: 'pdf' })
    expect(checkPickedFile({ type: 'application/pdf', size: RECEIPT_MAX_BYTES + 1 })).toEqual({ ok: false, message: MSG.size })
    expect(checkPickedFile({ type: 'application/pdf', size: 0 })).toEqual({ ok: false, message: MSG.type })
  })
  it('refuses every other type, including HEIC, GIF, SVG and HTML', () => {
    for (const type of ['image/heic', 'image/gif', 'image/svg+xml', 'text/html', 'application/zip', ''])
      expect(checkPickedFile({ type, size: 10 })).toEqual({ ok: false, message: MSG.type })
  })
})

describe('fitWithin', () => {
  it('shrinks the longest side to 2000 px keeping the aspect, never enlarges', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 2000, height: 1500 })
    expect(fitWithin(1500, 6000)).toEqual({ width: 500, height: 2000 })
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 })
    expect(fitWithin(2000, 2000)).toEqual({ width: 2000, height: 2000 })
    expect(fitWithin(100000, 1)).toEqual({ width: 2000, height: 1 }) // never 0 px
  })
  it('an unreadable size gives 0, never a guess', () => {
    expect(fitWithin(0, 100)).toEqual({ width: 0, height: 0 })
    expect(fitWithin(Number.NaN, 100)).toEqual({ width: 0, height: 0 })
  })
})

describe('helpers', () => {
  it('formats sizes for display', () => {
    expect(formatSize(500)).toBe('500 B')
    expect(formatSize(340 * 1024)).toBe('340 KB')
    expect(formatSize(1.5 * 1024 * 1024)).toBe('1.5 MB')
  })
  it('counts attached receipts per transaction, ignoring detached ones', () => {
    const m = countByTransaction([{ transactionId: 'a' }, { transactionId: 'a' }, { transactionId: 'b' }, { transactionId: null }])
    expect([...m]).toEqual([['a', 2], ['b', 1]])
  })
  it('names the receipts in the delete confirmation only when there are some', () => {
    expect(deleteNote(undefined)).toBeNull()
    expect(deleteNote(0)).toBeNull()
    expect(deleteNote(1)).toBe('Its receipt will be deleted too.')
    expect(deleteNote(3)).toBe('Its 3 receipts will be deleted too.')
  })
  it('chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
  })
  it('parses only the allowlisted columns and drops unexpected rows', () => {
    const row = { id: 'r', transaction_id: 't', path: 'w/r.jpg', mime_type: 'image/jpeg', size_bytes: 12, created_at: '2026-12-09T00:00:00Z', uploaded_by: 'u', wallet_id: 'w' }
    expect(parseReceipt(row)).toEqual({ id: 'r', transactionId: 't', path: 'w/r.jpg', mimeType: 'image/jpeg', sizeBytes: 12, createdAt: '2026-12-09T00:00:00Z' })
    expect(parseReceipt({ ...row, transaction_id: null })!.transactionId).toBeNull()
    expect(parseReceipt({ ...row, mime_type: 'text/html' })).toBeNull()
    expect(parseReceipt({ ...row, id: 1 })).toBeNull()
    expect(parseReceipt(null)).toBeNull()
  })
})
