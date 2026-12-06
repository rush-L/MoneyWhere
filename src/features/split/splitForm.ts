import { assertMinor, computeEqual, computeExact, computePercentage, formatBp, formatMinor, formatPeso, parseMinor, parsePercentBp, type Minor, type Participant, type SplitData, type SplitShare } from '../../domain/finance'

/** "100.50" -> 10050; null when it is not a valid amount. */
export function parseMinorStrict(s: string): Minor | null {
  try {
    return assertMinor(parseMinor(s.trim()))
  } catch {
    return null
  }
}

/** none = Not split; keep = leave the stored split exactly as it is (an edit of an expense whose split includes someone who left). */
export type SplitChoice = 'equal' | 'exact' | 'percentage' | 'none' | 'keep'

export interface SplitFormState {
  choice: SplitChoice
  /** Ids of the people who take part (Equal, Exact and Percentage alike). */
  included: string[]
  /** Typed amounts / percentages per person. */
  exact: Record<string, string>
  percent: Record<string, string>
  /** The expense amount the typed Exact amounts were entered for; when the amount moves, they must be entered again. */
  exactBase: Minor | null
}

export const EMPTY_SPLIT: SplitFormState = { choice: 'none', included: [], exact: {}, percent: {}, exactBase: null }

/**
 * The Split section's starting state. New expense: "Split equally" among every current member when `defaultEqual` (a Split wallet, not a voice or linked entry) and the list is known,
 * otherwise Not split. Edit: the stored split. One that names someone who is not a current member (or whose members are unknown) starts as
 * `keep`: it is saved unchanged unless the person picks a new split (spec 9.6: an unchanged split is allowed even if a participant left).
 */
export function initialSplitState(o: { defaultEqual: boolean; existing: SplitData | null; people: readonly Participant[] | null }): SplitFormState {
  const { existing, people } = o
  if (existing) {
    const ids = new Set((people ?? []).map((p) => p.id))
    const allCurrent = people !== null && existing.shares.every((s) => s.user_id !== null && ids.has(s.user_id))
    if (!allCurrent) return { ...EMPTY_SPLIT, choice: 'keep' }
    const included = existing.shares.map((s) => s.user_id as string)
    return {
      choice: existing.method,
      included,
      exact: Object.fromEntries(existing.shares.map((s) => [s.user_id as string, formatMinor(s.amount_minor)])),
      percent: Object.fromEntries(existing.shares.map((s) => [s.user_id as string, s.percentage_bp != null ? formatBp(s.percentage_bp) : ''])),
      exactBase: existing.method === 'exact' ? existing.shares.reduce((t, s) => t + s.amount_minor, 0) : null,
    }
  }
  if (o.defaultEqual && people && people.length > 0) return { ...EMPTY_SPLIT, choice: 'equal', included: people.map((p) => p.id) }
  return EMPTY_SPLIT
}

/** The Exact amounts were typed for another amount: they must be entered again before saving. */
export const exactNeedsReentry = (s: SplitFormState, amount: Minor | null): boolean => s.choice === 'exact' && s.exactBase !== null && amount !== null && amount !== s.exactBase

export type BuiltSplit =
  | { ok: true; split: SplitData | null; leftover: { userId: string; minor: Minor } | null }
  | { ok: false; error: string }

/**
 * The split the form will send, exactly as it will be stored (shares in minor units; Percentage as basis points).
 * `payerId`: the payer, who takes the leftover centavos when they take part. `amount`: the expense amount, null while it is not valid yet.
 */
export function buildSplit(s: SplitFormState, amount: Minor | null, payerId: string | null, people: readonly Participant[], existing: SplitData | null): BuiltSplit {
  if (s.choice === 'none') return { ok: true, split: null, leftover: null }
  if (s.choice === 'keep') {
    if (!existing) return { ok: true, split: null, leftover: null }
    if (amount !== null && amount !== existing.shares.reduce((t, x) => t + x.amount_minor, 0)) return { ok: false, error: 'The amount changed, and this split includes someone who is no longer a member. Choose a new split or Not split.' }
    return { ok: true, split: existing, leftover: null }
  }
  if (amount === null || amount <= 0) return { ok: false, error: 'Enter the amount first, then the split.' }
  const chosen = people.filter((p) => s.included.includes(p.id))
  if (chosen.length === 0) return { ok: false, error: 'Choose at least one person to split with.' }
  if (s.choice === 'equal') {
    const r = computeEqual(amount, chosen, payerId)
    return r.ok ? { ok: true, split: r.split, leftover: r.leftover } : r
  }
  if (s.choice === 'exact') {
    if (exactNeedsReentry(s, amount)) return { ok: false, error: 'The amount changed. Enter each person’s share again.' }
    const entries: { id: string; amount: Minor }[] = []
    for (const p of chosen) {
      const v = parseMinorStrict(s.exact[p.id] ?? '')
      if (v === null) return { ok: false, error: `Enter a valid share for ${p.name}.` }
      entries.push({ id: p.id, amount: v })
    }
    const r = computeExact(amount, entries)
    return r.ok ? { ok: true, split: r.split, leftover: null } : r
  }
  const entries: (Participant & { bp: number })[] = []
  for (const p of chosen) {
    const bp = parsePercentBp(s.percent[p.id] ?? '')
    if (bp === null) return { ok: false, error: `Enter a percentage from 0 to 100 for ${p.name}, with up to two decimals.` }
    entries.push({ ...p, bp })
  }
  const r = computePercentage(amount, entries, payerId)
  return r.ok ? { ok: true, split: r.split, leftover: r.leftover } : r
}

/**
 * What is missing from an Exact or Percentage split whose typed values are all valid but do not add up: "₱50.00 still to assign" / "25% still to assign"
 * (or how much is over). null when nothing is missing, a value is not valid yet, or the amount is not known.
 */
export function stillToAssign(s: SplitFormState, amount: Minor | null, people: readonly Participant[]): string | null {
  if (amount === null || amount <= 0 || (s.choice !== 'exact' && s.choice !== 'percentage') || exactNeedsReentry(s, amount)) return null
  const chosen = people.filter((p) => s.included.includes(p.id))
  if (chosen.length === 0) return null
  if (s.choice === 'exact') {
    const values = chosen.map((p) => parseMinorStrict(s.exact[p.id] ?? ''))
    if (values.some((v) => v === null)) return null
    const diff = amount - values.reduce<number>((t, v) => t + (v as number), 0)
    return diff > 0 ? `${formatPeso(diff)} still to assign` : diff < 0 ? `${formatPeso(-diff)} over the amount` : null
  }
  const values = chosen.map((p) => parsePercentBp(s.percent[p.id] ?? ''))
  if (values.some((v) => v === null)) return null
  const diff = 10000 - values.reduce<number>((t, v) => t + (v as number), 0)
  return diff > 0 ? `${formatBp(diff)}% still to assign` : diff < 0 ? `${formatBp(-diff)}% over 100%` : null
}

/** Shares keyed by participant, for showing each person's stored share. */
export const shareMap = (split: SplitData | null): Map<string | null, SplitShare> => new Map((split?.shares ?? []).map((s) => [s.user_id, s]))
