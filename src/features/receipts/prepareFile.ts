import { checkPickedFile, fitWithin, MSG, RECEIPT_MAX_BYTES, type ReceiptMime } from './receipts'

export class ReceiptFileError extends Error {}

/**
 * Turns a picked file into what is uploaded (spec 9.7): a photo is decoded, resized to at most 2000 px and re-encoded as
 * JPEG (which also drops its embedded metadata, such as location); a PDF is sent as it is. Never uploads a file it
 * could not check. Browser only (canvas).
 */
export async function prepareFile(file: File): Promise<{ blob: Blob; mime: ReceiptMime }> {
  const c = checkPickedFile(file)
  if (!c.ok) throw new ReceiptFileError(c.message)
  if (c.kind === 'pdf') return { blob: file, mime: 'application/pdf' }
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new ReceiptFileError(MSG.unreadable)
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height)
    if (width === 0) throw new ReceiptFileError(MSG.unreadable)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new ReceiptFileError(MSG.unreadable)
    ctx.fillStyle = '#fff' // a transparent PNG becomes white, not black, as JPEG
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(bitmap, 0, 0, width, height)
    for (const quality of [0.82, 0.7, 0.55]) {
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', quality))
      if (!blob) throw new ReceiptFileError(MSG.unreadable)
      if (blob.size <= RECEIPT_MAX_BYTES) return { blob, mime: 'image/jpeg' }
    }
    throw new ReceiptFileError(MSG.size)
  } finally {
    bitmap.close()
  }
}
