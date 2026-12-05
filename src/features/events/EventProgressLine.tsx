import type { ReactNode } from 'react'
import type { BudgetLine } from '../../domain/finance'
import { Badge } from '../../ui/Badge'
import { percentLabel, statusBadge } from '../../ui/budgetStatus'
import { Meter } from '../../ui/Meter'
import { Money } from '../../ui/Money'

/**
 * One event limit (the event budget or a category limit): spent of limit, the shared status badge and percentage, the Budgets
 * meter and *Left* / *Over by* (spec 12.2). Every figure comes from the domain line; nothing is derived here. `title` is the
 * heading (a name, or a name with a swatch); `children` is a slot below the figures.
 */
export function EventProgressLine({ title, label, line, children }: { title: ReactNode; label: string; line: BudgetLine; children?: ReactNode }) {
  const badge = statusBadge(line)
  const pct = percentLabel(line.percentUsed, line.status) // null when the limit is zero or below: no percentage
  return (
    <div className="budget-progress">
      <div className="bp-head">
        <strong className="with-swatch">{title}</strong>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <Meter percent={line.percentUsed} status={line.status} label={label} />
      <div className="bp-figures">
        <span><Money minor={line.spent} /> of <Money minor={line.budget} /></span>
        {pct && <span>{pct}</span>}
      </div>
      {line.over && line.remaining < 0 ? (
        <span className="error">Over by <Money minor={-line.remaining} /></span>
      ) : (
        <span className="bp-remaining">Left <Money minor={line.remaining} /></span>
      )}
      {children}
    </div>
  )
}
