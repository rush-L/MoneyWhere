/**
 * A minimal ZIP writer for the receipts download (spec 17.1). Pure: STORE method (no compression: receipts are already
 * JPEG / PNG / WebP / PDF), ASCII names only, classic zip32 (no zip64), so the limits are checked and refused with a plain message.
 */

/** Message is always safe to show. */
export class ZipError extends Error {}

export interface ZipEntry {
  name: string
  data: Uint8Array
  /** Stored as the file's modified time (DOS format, local time, 2-second steps, 1980-2107). */
  date: Date
}

const MAX32 = 0xffffffff
const MAX_ENTRIES = 0xffff - 1

const TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** DOS time and date words; a date outside 1980-2107 is clamped. */
export function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.min(2107, Math.max(1980, d.getFullYear()))
  const clamped = d.getFullYear() < 1980
  const month = clamped ? 1 : d.getMonth() + 1
  const day = clamped ? 1 : d.getDate()
  const h = clamped ? 0 : d.getHours()
  const m = clamped ? 0 : d.getMinutes()
  const s = clamped ? 0 : d.getSeconds()
  return { time: (h << 11) | (m << 5) | (s >> 1), date: ((year - 1980) << 9) | (month << 5) | day }
}

function asciiBytes(name: string): Uint8Array {
  if (name.length === 0 || name.length > 0xffff) throw new ZipError('A file name in the ZIP is not valid.')
  const out = new Uint8Array(name.length)
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i)
    if (c < 0x20 || c > 0x7e) throw new ZipError('A file name in the ZIP has characters that are not supported.')
    out[i] = c
  }
  return out
}

/** The ZIP as byte parts, in file order (concatenate them, or hand them to a Blob). */
export function zipParts(entries: readonly ZipEntry[]): Uint8Array[] {
  if (entries.length > MAX_ENTRIES) throw new ZipError('There are too many receipts for one ZIP file.')
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  let centralSize = 0
  for (const e of entries) {
    const name = asciiBytes(e.name)
    if (e.data.length > MAX32) throw new ZipError('A receipt is too large for a ZIP file.')
    const { time, date } = dosDateTime(e.date)
    const crc = crc32(e.data)
    const size = e.data.length

    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 10, true) // version needed
    local.setUint16(6, 0, true) // flags
    local.setUint16(8, 0, true) // method: STORE
    local.setUint16(10, time, true)
    local.setUint16(12, date, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, size, true)
    local.setUint32(22, size, true)
    local.setUint16(26, name.length, true)
    local.setUint16(28, 0, true)

    const cd = new DataView(new ArrayBuffer(46))
    cd.setUint32(0, 0x02014b50, true)
    cd.setUint16(4, 20, true) // version made by
    cd.setUint16(6, 10, true)
    cd.setUint16(8, 0, true)
    cd.setUint16(10, 0, true)
    cd.setUint16(12, time, true)
    cd.setUint16(14, date, true)
    cd.setUint32(16, crc, true)
    cd.setUint32(20, size, true)
    cd.setUint32(24, size, true)
    cd.setUint16(28, name.length, true)
    // extra, comment, disk, internal and external attributes stay 0
    cd.setUint32(42, offset, true)

    parts.push(new Uint8Array(local.buffer), name, e.data)
    central.push(new Uint8Array(cd.buffer), name)
    offset += 30 + name.length + size
    centralSize += 46 + name.length
    if (offset > MAX32 || offset + centralSize + 22 > MAX32) throw new ZipError('The receipts are too large for one ZIP file.')
  }
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, entries.length, true)
  end.setUint16(10, entries.length, true)
  end.setUint32(12, centralSize, true)
  end.setUint32(16, offset, true)
  return [...parts, ...central, new Uint8Array(end.buffer)]
}

export function buildZip(entries: readonly ZipEntry[]): Blob {
  return new Blob(zipParts(entries) as BlobPart[], { type: 'application/zip' })
}
