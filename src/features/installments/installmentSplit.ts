import { formatBp, formatPeso, type Minor, type Participant, type SplitData } from '../../domain/finance'
import { EMPTY_SPLIT, type SplitFormState } from '../split/splitForm'

/**
 * The split state of the fee of a new installment purchase (spec 9.5 "Split of the fee"): the purchase's participants.
 * Equal and Percentages carry over as they are; Exact amounts become Equal among the same people (exact amounts cannot be scaled to
 * another total); Not split gives a fee that is not split. `keep` cannot occur for a new purchase and is treated as Not split.
 * The fee's shares come from buildSplit(feeState, fee, payer, people, null): the usual rounding and leftover rule, the same payer.
 */
export function feeSplitState(purchase: SplitFormState): SplitFormState {
  switch (purchase.choice) {
    case 'equal':
    case 'exact':
      return { ...EMPTY_SPLIT, choice: 'equal', included: [...purchase.included] }
    case 'percentage':
      return { ...EMPTY_SPLIT, choice: 'percentage', included: [...purchase.included], percent: { ...purchase.percent } }
    default:
      return EMPTY_SPLIT
  }
}

/** Shown when the converted expense's split is not saved on this device: the fee starts Not split rather than guessing. */
export const FEE_SPLIT_NOT_SAVED = "This expense's split isn't saved on this device yet, so its fee starts as Not split."
export const feeLeftOutNote = (name: string) => `${name} is no longer a member and was left out of the fee's split.`

/**
 * The Split section's starting state for the FEE of an existing expense converted to a plan (spec 9.5 path 2), from that expense's stored split and the wallet's
 * CURRENT members. The carry-over rule is feeSplitState's: Equal and Percentage keep their participants (and percentages), Exact becomes Equal among the same people,
 * an unsplit expense gives a fee that is Not split. A participant who is not a current member (left, removed, or null = a deleted account) is dropped with a note;
 * Equal is recomputed among the rest by buildSplit, Percentage keeps the remaining percentages (the section then shows "Y% still to assign"). Nobody left: Not split.
 *   undefined existing  the expense's split is not known on this device: Not split with FEE_SPLIT_NOT_SAVED, never a guess
 *   people null         no member list: Not split (the section explains it)
 */
export function convertFeeSplitState(existing: SplitData | null | undefined, people: readonly Participant[] | null): { state: SplitFormState; notes: string[] } {
  if (existing === undefined) return { state: EMPTY_SPLIT, notes: [FEE_SPLIT_NOT_SAVED] }
  if (existing === null || people === null) return { state: EMPTY_SPLIT, notes: [] }
  const current = new Set(people.map((p) => p.id))
  const kept = existing.shares.filter((s) => s.user_id !== null && current.has(s.user_id))
  const notes = existing.shares.filter((s) => s.user_id === null || !current.has(s.user_id)).map((s) => feeLeftOutNote(s.user_id === null ? 'A deleted account' : 'Former member'))
  if (kept.length === 0) return { state: EMPTY_SPLIT, notes }
  const included = kept.map((s) => s.user_id as string)
  if (existing.method === 'percentage') {
    return { state: { ...EMPTY_SPLIT, choice: 'percentage', included, percent: Object.fromEntries(kept.map((s) => [s.user_id as string, s.percentage_bp != null ? formatBp(s.percentage_bp) : ''])) }, notes }
  }
  return { state: { ...EMPTY_SPLIT, choice: 'equal', included }, notes } // Equal, and Exact turned into Equal
}

/** The fee line for the convert dialog: the chosen method as it will be saved (an Exact choice made in the section reads as such). */
export function convertFeePreview(state: SplitFormState, fee: Minor): string | null {
  if (fee > 0 && state.choice === 'exact' && state.included.length > 0) return `Fee ${formatPeso(fee)}: split by exact amounts among ${state.included.length}`
  return feeSplitPreview(state, fee)
}

/** The preview line under the payment amounts: "Fee ₱300.00: split equally among 3". null when there is no fee. */
export function feeSplitPreview(purchase: SplitFormState, fee: Minor): string | null {
  if (fee <= 0) return null
  const f = feeSplitState(purchase)
  const n = f.included.length
  if (f.choice === 'equal' && n > 0) return `Fee ${formatPeso(fee)}: split equally among ${n}`
  if (f.choice === 'percentage' && n > 0) return `Fee ${formatPeso(fee)}: split by percentage among ${n}`
  return `Fee ${formatPeso(fee)}: not split`
}
