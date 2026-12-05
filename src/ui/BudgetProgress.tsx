import type { ReactNode } from 'react'
import type { BudgetLine } from '../domain/finance'
import { Badge } from './Badge'
import { carryLabel, percentLabel, statusBadge } from './budgetStatus'
import { Meter } from './Meter'
import { Money } from './Money'

/**
 * One budget's progress, shared by the Dashboard and the Budgets page so the same budget reads the same on both.
 * `line` is the domain's budget line (limit = amount + carry-over); nothing is derived here. `swatch` is the category's colour dot, drawn beside the name. `children` is the slot for actions.
 */
export function BudgetProgress({ name, line, swatch, children }: { name: string; line: BudgetLine; swatch?: ReactNode; children?: ReactNode }) {
  const badge = statusBadge(line)
  const pct = percentLabel(line.percentUsed, line.status) // null when the limit is zero or below: no percentage is shown
  const carry = carryLabel(line.carryIn)
  return (
    <div className="budget-progress">
      <div className="bp-head">
        <strong className="with-swatch">{swatch}{name}</strong>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <Meter percent={line.percentUsed} status={line.status} label={`${name} budget used`} />
      <div className="bp-figures">
        <span><Money minor={line.spent} /> of <Money minor={line.budget} /></span>
        {pct && <span>{pct}</span>}
      </div>
      {carry && (
        <div className="bp-carry">
          <span>Budget <Money minor={line.amount} /> <span>{carry}</span></span>
          <span>Budget incl. carry-over <Money minor={line.budget} /></span>
        </div>
      )}
      {line.over ? (
        <span className="error">{line.remaining === 0 && line.percentUsed !== null ? 'Budget fully used' : <>Over budget by <Money minor={-line.remaining} /></>}</span>
      ) : (
        <span className="bp-remaining"><Money minor={line.remaining} /> remaining</span>
      )}
      {children}
    </div>
  )
}
