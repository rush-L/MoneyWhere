import { assertMinor, parseMinor } from '../../domain/finance'

export interface ProfileRow {
  id: string
  display_name: string | null
  avatar_url: string | null
  created_at: string
  updated_at: string
  /** The private income declaration (spec 9.4). Absent on a row read before the columns existed. */
  net_monthly_income_minor?: number | null
  work_hours_per_week?: number | null
}

export interface Profile {
  id: string
  displayName: string | null
  avatarUrl: string | null
  createdAt: string
  updatedAt: string
  netMonthlyIncomeMinor: number | null
  workHoursPerWeek: number | null
}

export function profileFromRow(r: ProfileRow): Profile {
  return { id: r.id, displayName: r.display_name, avatarUrl: r.avatar_url, createdAt: r.created_at, updatedAt: r.updated_at, netMonthlyIncomeMinor: r.net_monthly_income_minor ?? null, workHoursPerWeek: r.work_hours_per_week ?? null }
}

export interface ProfileInput {
  displayName: string
  avatarUrl: string
}

/** Validates form input and returns DB-ready values (empty -> null). Mirrors the DB CHECK constraints. */
export function parseProfileInput(
  input: ProfileInput,
): { ok: true; value: { display_name: string | null; avatar_url: string | null } } | { ok: false; error: string } {
  const name = input.displayName.trim()
  if (name.length > 50) return { ok: false, error: 'Display name must be 50 characters or fewer.' }
  const url = input.avatarUrl.trim()
  if (url) {
    let valid = url.length <= 2048 && !/\s/.test(url)
    try {
      valid = valid && new URL(url).protocol === 'https:'
    } catch {
      valid = false
    }
    if (!valid) return { ok: false, error: 'Avatar must be a valid https:// image URL.' }
  }
  return { ok: true, value: { display_name: name || null, avatar_url: url || null } }
}

export interface IncomeInput {
  income: string
  hours: string
}

/** Both are optional and clearable (empty -> null). Income is a peso amount > 0 in integer minor units; hours a whole number 1 to 80. Mirrors the DB CHECKs. */
export function parseIncomeInput(i: IncomeInput): { ok: true; value: { net_monthly_income_minor: number | null; work_hours_per_week: number | null } } | { ok: false; error: string } {
  const incomeText = i.income.trim()
  let income: number | null = null
  if (incomeText) {
    try {
      income = assertMinor(parseMinor(incomeText))
    } catch {
      return { ok: false, error: 'Enter your monthly income as an amount, e.g. 30000 or 30000.50.' }
    }
    if (income <= 0) return { ok: false, error: 'Your monthly income must be greater than zero.' }
  }
  const hoursText = i.hours.trim()
  let hours: number | null = null
  if (hoursText) {
    if (!/^\d{1,2}$/.test(hoursText) || Number(hoursText) < 1 || Number(hoursText) > 80) return { ok: false, error: 'Work hours per week must be a whole number from 1 to 80.' }
    hours = Number(hoursText)
  }
  return { ok: true, value: { net_monthly_income_minor: income, work_hours_per_week: hours } }
}
