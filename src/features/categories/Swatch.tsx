import type { CSSProperties } from 'react'
import { swatchColor, type CategoryColor } from './category'

/**
 * A category's colour as a small dot. Decorative (the name is always beside it, so colour is never the only signal).
 * Uncoloured shows the neutral default.
 */
export function Swatch({ color }: { color: CategoryColor | null | undefined }) {
  return <span className="swatch" aria-hidden="true" style={{ '--swatch': swatchColor(color) } as CSSProperties} />
}
