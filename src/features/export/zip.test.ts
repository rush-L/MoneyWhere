import { describe, expect, it } from 'vitest'
import { buildZip, crc32, dosDateTime, zipParts, ZipError } from './zip'

const bytes = (s: string) => new TextEncoder().encode(s)
function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const D = new Date(2026, 11, 10, 13, 45, 30)

describe('crc32', () => {
  it('matches the standard check value', () => expect(crc32(bytes('123456789'))).toBe(0xcbf43926))
  it('is 0 for no data', () => expect(crc32(new Uint8Array())).toBe(0))
})

describe('dosDateTime', () => {
  it('packs local date and time in 2-second steps', () => {
    const { time, date } = dosDateTime(D)
    expect(date).toBe(((2026 - 1980) << 9) | (12 << 5) | 10)
    expect(time).toBe((13 << 11) | (45 << 5) | 15)
  })
  it('clamps a date before 1980', () => expect(dosDateTime(new Date(1970, 5, 5)).date).toBe((0 << 9) | (1 << 5) | 1))
})

describe('zipParts', () => {
  it('an empty ZIP is just the 22-byte end record', () => {
    const z = join(zipParts([]))
    expect(z.length).toBe(22)
    expect(view(z).getUint32(0, true)).toBe(0x06054b50)
    expect(view(z).getUint16(10, true)).toBe(0)
  })
  it('writes local headers, data, central directory and end record that read back', () => {
    const files = [{ name: 'receipts/w/t/a.jpg', data: bytes('123456789'), date: D }, { name: 'b.pdf', data: bytes(''), date: D }]
    const z = join(zipParts(files))
    const v = view(z)
    const eocd = z.length - 22
    expect(v.getUint32(eocd, true)).toBe(0x06054b50)
    expect(v.getUint16(eocd + 8, true)).toBe(2)
    expect(v.getUint16(eocd + 10, true)).toBe(2)
    let cd = v.getUint32(eocd + 16, true)
    expect(v.getUint32(eocd + 12, true)).toBe(eocd - cd)
    for (const f of files) {
      expect(v.getUint32(cd, true)).toBe(0x02014b50)
      expect(v.getUint16(cd + 10, true)).toBe(0) // STORE
      expect(v.getUint32(cd + 16, true)).toBe(crc32(f.data))
      expect(v.getUint32(cd + 20, true)).toBe(f.data.length)
      expect(v.getUint32(cd + 24, true)).toBe(f.data.length)
      const n = v.getUint16(cd + 28, true)
      expect(new TextDecoder().decode(z.subarray(cd + 46, cd + 46 + n))).toBe(f.name)
      const lh = v.getUint32(cd + 42, true)
      expect(v.getUint32(lh, true)).toBe(0x04034b50)
      expect(v.getUint32(lh + 14, true)).toBe(crc32(f.data))
      expect(v.getUint16(lh + 26, true)).toBe(n)
      expect(new TextDecoder().decode(z.subarray(lh + 30 + n, lh + 30 + n + f.data.length))).toBe(new TextDecoder().decode(f.data))
      cd += 46 + n
    }
    expect(cd).toBe(eocd)
  })
  it('refuses a name that is not ASCII or is empty', () => {
    expect(() => zipParts([{ name: 'café.jpg', data: bytes('x'), date: D }])).toThrow(ZipError)
    expect(() => zipParts([{ name: '', data: bytes('x'), date: D }])).toThrow(ZipError)
  })
  it('refuses more entries than a classic ZIP holds', () => {
    const e = { name: 'a', data: new Uint8Array(), date: D }
    expect(() => zipParts(new Array(65535).fill(e))).toThrow('too many')
  })
})

describe('buildZip', () => {
  it('returns a zip Blob of the right size', () => {
    const b = buildZip([{ name: 'a.txt', data: bytes('hello'), date: D }])
    expect(b.type).toBe('application/zip')
    expect(b.size).toBe(30 + 5 + 5 + 46 + 5 + 22)
  })
})
