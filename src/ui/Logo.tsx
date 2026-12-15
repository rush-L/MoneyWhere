import { useId } from 'react'

type Variant = 'color' | 'mono-light' | 'mono-gold'

// [left arch light/dark, right arch fold-shadow/light/end]. The right arch starts dark where it folds over the left.
const STOPS: Record<Variant, [string, string, string, string, string]> = {
  color: ['#F3D77E', '#B98E1E', '#0A5E5A', '#2CC9C4', '#0EA5A6'],
  'mono-light': ['#FFFFFF', '#D9DEE5', '#A9B4C2', '#FFFFFF', '#E6EAEF'],
  'mono-gold': ['#F3D77E', '#B98E1E', '#8A6A12', '#E9C75A', '#D4AF37'],
}

// The ribbon "M": two stroked arches whose feet are cut flat by the viewBox bottom. Thick strokes keep it legible at 16px.
const LEFT_ARCH = 'M6.5 42 L17 13.5 Q20.5 4 24 13.5 L35 42'
const RIGHT_ARCH = 'M35 42 L45.5 13.5 Q49 4 52.5 13.5 L63.5 42'

/**
 * Brand mark with an optional live-text wordmark. The wordmark ("Money" in currentColor, "Where" in --c-highlight)
 * is designed for the Deep Navy chrome only: gold text fails AA on light surfaces.
 */
export function Logo({ variant = 'color', wordmark = false, className }: { variant?: Variant; wordmark?: boolean; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '') // unique per instance: a hidden duplicate must not own the gradients
  const [g1, g2, t1, t2, t3] = STOPS[variant]
  const mark = (
    <svg className="logo-mark" viewBox="0 2 70 38" {...(wordmark ? { 'aria-hidden': true } : { role: 'img', 'aria-label': 'MoneyWhere' })}>
      <defs>
        <linearGradient id={`${id}l`} gradientUnits="userSpaceOnUse" x1="4" y1="40" x2="34" y2="6">
          <stop offset="0" stopColor={g2} /><stop offset=".55" stopColor={g1} /><stop offset="1" stopColor={g2} />
        </linearGradient>
        <linearGradient id={`${id}r`} gradientUnits="userSpaceOnUse" x1="35" y1="40" x2="66" y2="20">
          <stop offset="0" stopColor={t1} /><stop offset=".45" stopColor={t2} /><stop offset="1" stopColor={t3} />
        </linearGradient>
      </defs>
      <g fill="none" strokeWidth="11" strokeLinejoin="round">
        <path d={LEFT_ARCH} stroke={`url(#${id}l)`} />
        <path d={RIGHT_ARCH} stroke={`url(#${id}r)`} />
      </g>
    </svg>
  )
  if (!wordmark) return <span className={`logo ${className ?? ''}`}>{mark}</span>
  return (
    <span className={`logo logo-${variant} ${className ?? ''}`}>
      {mark}
      <span className="logo-word"><span>Money</span><span className="logo-where">Where</span></span>
    </span>
  )
}
