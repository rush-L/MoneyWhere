import { Money } from '../../ui/Money'
import { Section } from '../../ui/Section'
import { formatDate } from '../../ui/formatDate'
import { COMPARISON_NEEDS_CONNECTION, differenceOf, NOT_ENOUGH_HISTORY, type CompareFigures, type Comparison, type PreviousFigures } from './eventCompare'

/** "₱X more than usual" / "₱X less than usual" / "Same as usual". */
export function DifferenceText({ f }: { f: Pick<CompareFigures, 'difference'> }) {
  const d = differenceOf(f)
  if (d.sign === 'same') return <>Same as usual</>
  return <><Money minor={d.amount} /> {d.sign} than usual</>
}

/** One line under a category: what it spent against usual for the same days. */
export function CompareLine({ f }: { f: CompareFigures | undefined }) {
  if (!f) return null
  return <small className="ev-compare-line">Usual <Money minor={f.usual} /> · <DifferenceText f={f} /></small>
}

/**
 * Compared with normal (spec 12.2): total spent against the usual for the days shown, or why it cannot be shown, and the previous
 * event of the series. `comparison` is null for a snapshot saved before the follow-ups ("Comparison needs a connection").
 */
export function EventComparison({ comparison, previous, spent, spentByCategory, categoryName }: { comparison: Comparison | null; previous: PreviousFigures | null; spent: number; spentByCategory: ReadonlyMap<string, number>; categoryName: (id: string) => string }) {
  return (
    <>
      <div className="card">
        <Section title="Compared with normal">
          {comparison === null ? <p className="ev-empty">{COMPARISON_NEEDS_CONNECTION}</p>
            : comparison.kind === 'unavailable' ? <p className="ev-empty">{NOT_ENOUGH_HISTORY}</p>
            : (
              <ul className="attention">
                <li><div className="ev-row"><span>Spent</span><Money minor={comparison.total.spent} /></div></li>
                <li><div className="ev-row"><span>Usual for {comparison.daysShown} {comparison.daysShown === 1 ? 'day' : 'days'}</span><Money minor={comparison.total.usual} /></div></li>
                <li><div className="ev-row"><strong><DifferenceText f={comparison.total} /></strong></div></li>
              </ul>
            )}
        </Section>
      </div>
      {previous && (
        <div className="card">
          <Section title="Previous event">
            <p className="ev-prev-head"><strong>{previous.event.name}</strong><small>{formatDate(previous.event.startDate)} to {formatDate(previous.event.endDate)}</small></p>
            <ul className="attention">
              <li><div className="ev-row"><span>Budget</span><Money minor={previous.event.limitMinor} /></div></li>
              <li><div className="ev-row"><span>Spent then</span><Money minor={previous.spent} /></div></li>
              <li><div className="ev-row"><span>Spent now</span><Money minor={spent} /></div></li>
              {[...new Set([...previous.byCategory.keys(), ...spentByCategory.keys()])]
                .sort((a, b) => (previous.byCategory.get(b) ?? 0) - (previous.byCategory.get(a) ?? 0) || a.localeCompare(b))
                .map((id) => (
                  <li key={id}>
                    <div className="ev-row"><span>{categoryName(id)}</span><span className="ev-prev-fig"><Money minor={previous.byCategory.get(id) ?? 0} /> then · <Money minor={spentByCategory.get(id) ?? 0} /> now</span></div>
                  </li>
                ))}
            </ul>
          </Section>
        </div>
      )}
    </>
  )
}
