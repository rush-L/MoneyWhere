import { formatPeso, type Minor } from '../../domain/finance'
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

/** The preview line under the payment amounts: "Fee ₱300.00: split equally among 3". null when there is no fee. */
export function feeSplitPreview(purchase: SplitFormState, fee: Minor): string | null {
  if (fee <= 0) return null
  const f = feeSplitState(purchase)
  const n = f.included.length
  if (f.choice === 'equal' && n > 0) return `Fee ${formatPeso(fee)}: split equally among ${n}`
  if (f.choice === 'percentage' && n > 0) return `Fee ${formatPeso(fee)}: split by percentage among ${n}`
  return `Fee ${formatPeso(fee)}: not split`
}
