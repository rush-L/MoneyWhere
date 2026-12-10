import { describe, expect, it } from 'vitest'
import type { ExportReceipt } from '../receipts/receipts'
import { buildReceiptsZip, receiptsZipFilename } from './receiptDownload'

const rec = (id: string, tx: string, mime: ExportReceipt['mimeType'] = 'image/jpeg'): ExportReceipt => ({ id, transactionId: tx, mimeType: mime, sizeBytes: 3, createdAt: '2026-10-02T00:00:00Z', uploadedBy: null, path: `secret/${id}` })

describe('buildReceiptsZip', () => {
  it('adds every file, skips and counts one that fails, and reports progress', async () => {
    const by: Record<string, ExportReceipt[]> = { w1: [rec('r1', 't1'), rec('r2', 't1', 'application/pdf')], w2: [rec('r3', 't9')] }
    const source = {
      listForExport: async (w: string) => by[w] ?? [],
      download: async (path: string) => { if (path === 'secret/r2') throw new Error('gone'); return new Blob(['abc']) },
    }
    const labels: string[] = []
    const r = await buildReceiptsZip(source, [{ id: 'w1' }, { id: 'w2' }], (p) => labels.push(p.label))
    expect(r.added).toBe(2)
    expect(r.skipped).toBe(1)
    expect(labels).toContain('Downloading receipt 3 of 3…')
    expect(r.blob.type).toBe('application/zip')
    expect(r.blob.size).toBe(2 * (30 + 21 + 3) + 2 * (46 + 21) + 22) // two 21-character names
  })
  it('makes an empty valid ZIP when nothing is attached', async () => {
    const r = await buildReceiptsZip({ listForExport: async () => [], download: async () => new Blob() }, [{ id: 'w1' }])
    expect(r).toMatchObject({ added: 0, skipped: 0 })
    expect(r.blob.size).toBe(22)
  })
  it('names the file by date', () => expect(receiptsZipFilename(new Date('2026-12-10T05:00:00Z'))).toBe('moneywhere-receipts-2026-12-10.zip'))
})
