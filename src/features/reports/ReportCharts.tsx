import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatPeso } from '../../domain/finance'
import { monthLabel } from '../budgets/budget'
import { abbreviateMinor } from './report'

export interface ChartBar { dataKey: string; label: string; color: string }

/**
 * Decorative: the table or list next to every chart carries the exact amounts, so the SVG is hidden from assistive
 * technology and not focusable (accessibilityLayer off). Values are integer minor units; only the axis labels are
 * abbreviated (display only), tooltips show the exact amount. Loaded lazily, so Recharts is a separate chunk.
 */
export default function ReportChart({ rows, bars, stacked = false, selectedMonth, onSelectMonth }: {
  rows: Record<string, string | number>[]
  bars: ChartBar[]
  stacked?: boolean
  selectedMonth: string
  onSelectMonth: (month: string) => void
}) {
  const many = rows.length > 6
  return (
    <div className="chart" aria-hidden="true">
      <ResponsiveContainer width="100%" height={240} minWidth={0}>
        <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <CartesianGrid vertical={false} stroke="var(--c-border)" />
          {/* Up to 12 months: every label up to six, otherwise a smaller font and Recharts drops the labels that would overlap (the tooltip and tables still name every month) */}
          <XAxis dataKey="name" tick={{ fontSize: many ? 11 : 12, fill: 'var(--c-muted)' }} tickLine={false} axisLine={{ stroke: 'var(--c-border-strong)' }} interval={many ? 'preserveStartEnd' : 0} minTickGap={2} />
          <YAxis width={52} tick={{ fontSize: 12, fill: 'var(--c-muted)' }} tickLine={false} axisLine={false} allowDecimals={false} tickFormatter={(v: number) => abbreviateMinor(v)} />
          <Tooltip formatter={(v) => formatPeso(Number(v))} labelFormatter={(_, p) => { const m = p?.[0]?.payload?.month; return typeof m === 'string' ? monthLabel(m) : '' }} cursor={{ fill: 'var(--c-surface-2)' }} contentStyle={{ fontSize: 13, maxWidth: 240 }} />
          {bars.map((b) => (
            <Bar
              key={b.dataKey}
              dataKey={b.dataKey}
              name={b.label}
              fill={b.color}
              stackId={stacked ? 'stack' : undefined}
              stroke={stacked ? 'var(--c-surface)' : undefined}
              maxBarSize={many ? 24 : 36}
              onClick={(_, i) => { const m = rows[i]?.month; if (typeof m === 'string') onSelectMonth(m) }}
              isAnimationActive={false}
            >
              {rows.map((r) => <Cell key={String(r.month)} fillOpacity={r.month === selectedMonth ? 1 : 0.6} />)}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
      <ul className="chart-legend">
        {bars.map((b) => (
          <li key={b.dataKey}><span className="chart-swatch" style={{ background: b.color }} />{b.label}</li>
        ))}
      </ul>
    </div>
  )
}
