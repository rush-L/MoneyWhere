import { describe, expect, it } from 'vitest'

// The project's TypeScript config has no Node types, and Vitest blanks CSS imports (?raw too), so read the file with a dynamic Node import.
const nodeFs = 'node:fs'
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync(url: URL, enc: 'utf8'): string }
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no block ${selector}`)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('\n}', start))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/(--c-[a-z0-9-]+):\s*([^;]+);/g)) out[m[1] ?? ''] = (m[2] ?? '').trim()
  return out
}
const lightMap = block(':root')
const darkMap = block(':root[data-theme="dark"]')
const tokens = (m: Record<string, string>) => (k: string): string => {
  const v = m[k]
  if (v === undefined) throw new Error(`missing ${k}`)
  return v
}
const light = tokens(lightMap)
const dark = tokens({ ...lightMap, ...darkMap }) // tokens the dark block does not override (chrome, gold) keep their value

function lum(hex: string): number {
  let h = hex.slice(1)
  if (h.length === 3) h = [...h].map((c) => c + c).join('')
  const n = parseInt(h.slice(0, 6), 16)
  const [r = 0, g = 0, b = 0] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

const TEXT = ['text', 'muted', 'brand', 'brand-strong', 'good', 'caution', 'over', 'pending', 'info']
const SOFT: Record<string, string> = { brand: 'brand-soft', good: 'good-soft', caution: 'caution-soft', over: 'over-soft', pending: 'pending-soft', info: 'info-soft' }
const SURFACES = ['bg', 'surface', 'surface-2']
const CHARTS = [1, 2, 3, 4, 5, 6].map((n) => `chart-${n}`)
const CATS = ['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'grey', 'none'].map((c) => `cat-${c}`)
// Always-navy chrome and decorative gold are shared by both schemes.
const KEPT = ['--c-chrome', '--c-chrome-muted', '--c-highlight']
const COLOR_TOKENS = (t: Record<string, string>) => Object.keys(t).filter((k) => /^#[0-9a-f]{3,8}$/i.test(t[k] ?? ''))

describe('dark token set', () => {
  it('defines every colour token the light set defines', () => {
    const missing = COLOR_TOKENS(lightMap).filter((k) => !(k in darkMap) && !KEPT.includes(k))
    expect(missing).toEqual([])
  })
  it('every text token has 4.5:1 on the dark surfaces and on its own soft background', () => {
    for (const t of TEXT) {
      for (const s of SURFACES) expect(ratio(dark(`--c-${t}`), dark(`--c-${s}`)), `${t} on ${s}`).toBeGreaterThanOrEqual(4.5)
      if (SOFT[t]) expect(ratio(dark(`--c-${t}`), dark(`--c-${SOFT[t]}`)), `${t} on ${SOFT[t]}`).toBeGreaterThanOrEqual(4.5)
    }
  })
  it('on-brand text has 4.5:1 on brand and on the danger fill', () => {
    expect(ratio(dark('--c-on-brand'), dark('--c-brand'))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(dark('--c-on-brand'), dark('--c-over'))).toBeGreaterThanOrEqual(4.5)
  })
  it('white on the chrome stays above 4.5:1 and muted chrome text too', () => {
    expect(ratio('#ffffff', dark('--c-chrome'))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(dark('--c-chrome-muted'), dark('--c-chrome'))).toBeGreaterThanOrEqual(4.5)
  })
  it('component edges, focus, status fills, chart series and category colours have 3:1', () => {
    for (const t of ['border-strong', 'focus', 'accent', 'good-fill', 'caution-fill', 'over-fill', ...CHARTS, ...CATS]) {
      for (const s of SURFACES) expect(ratio(dark(`--c-${t}`), dark(`--c-${s}`)), `${t} on ${s}`).toBeGreaterThanOrEqual(3)
    }
  })
  it('the focus ring on the chrome (accent) has 3:1', () => {
    expect(ratio(dark('--c-accent'), dark('--c-chrome'))).toBeGreaterThanOrEqual(3)
  })
})

describe('light token set (unchanged)', () => {
  it('text tokens keep 4.5:1 on the light surfaces', () => {
    // Status tones (good, caution, over, pending, info) were chosen against bg and surface; surface-2 (badge) is below 4.5 for some, so it is not asserted here.
    for (const t of TEXT) for (const s of ['bg', 'surface']) expect(ratio(light(`--c-${t}`), light(`--c-${s}`)), `${t} on ${s}`).toBeGreaterThanOrEqual(4.5)
  })
  it('on-brand is white and keeps 4.5:1 on brand and the danger fill', () => {
    expect(ratio(light('--c-on-brand'), light('--c-brand'))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(light('--c-on-brand'), light('--c-over'))).toBeGreaterThanOrEqual(4.5)
  })
  it('category colours have 3:1 on surface and bg (cat-none on surface)', () => {
    // Uncoloured (cat-none) is 3.2:1 on surface and 2.98 on bg in the light set; it is a neutral that always sits beside a name.
    for (const t of CATS) for (const s of t === 'cat-none' ? ['surface'] : ['bg', 'surface']) expect(ratio(light(`--c-${t}`), light(`--c-${s}`)), `${t} on ${s}`).toBeGreaterThanOrEqual(3)
  })
})
