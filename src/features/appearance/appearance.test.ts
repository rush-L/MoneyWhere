import { describe, expect, it } from 'vitest'
import { APPEARANCE_KEY, readAppearance, resolveScheme, saveAppearance } from './appearance'

const fake = (initial: Record<string, string> = {}) => {
  const data = { ...initial }
  return { data, storage: { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) } as unknown as Storage }
}
const throwing = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } } as unknown as Storage

describe('readAppearance', () => {
  it('defaults to system when missing or invalid', () => {
    expect(readAppearance(fake().storage)).toBe('system')
    expect(readAppearance(fake({ [APPEARANCE_KEY]: 'purple' }).storage)).toBe('system')
    expect(readAppearance(fake({ [APPEARANCE_KEY]: '' }).storage)).toBe('system')
  })
  it('reads the three valid choices', () => {
    for (const v of ['system', 'light', 'dark'] as const) expect(readAppearance(fake({ [APPEARANCE_KEY]: v }).storage)).toBe(v)
  })
  it('uses system when storage is missing or throws', () => {
    expect(readAppearance(null)).toBe('system')
    expect(readAppearance(throwing)).toBe('system')
  })
})

describe('saveAppearance', () => {
  it('stores the choice', () => {
    const f = fake()
    expect(saveAppearance('dark', f.storage)).toBe(true)
    expect(f.data[APPEARANCE_KEY]).toBe('dark')
  })
  it('never throws when storage is missing or blocked', () => {
    expect(saveAppearance('light', throwing)).toBe(false)
    expect(saveAppearance('light', null)).toBe(false)
  })
})

describe('resolveScheme', () => {
  it('system follows the device; light and dark ignore it', () => {
    expect(resolveScheme('system', true)).toBe('dark')
    expect(resolveScheme('system', false)).toBe('light')
    expect(resolveScheme('light', true)).toBe('light')
    expect(resolveScheme('dark', false)).toBe('dark')
  })
})
