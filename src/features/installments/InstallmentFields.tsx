import { formatPeso } from '../../domain/finance'
import { isCreditType, type Account } from '../accounts/account'
import type { Category } from '../categories/category'
import { CategoryPicker } from '../categories/CategoryPicker'
import { formatDay } from '../transactions/transaction'
import { Field } from '../../ui/Field'
import { MAX_PAYMENTS, MIN_PAYMENTS, paymentDates, type PlanFormInput } from './installments'

/**
 * The plan fields shared by the add-expense form ("Pay in installments") and the convert dialog (spec 9.5): fee, the fee's
 * category, number of payments, first payment date, Pay from, and a preview of the payment amounts. `value` holds the
 * EFFECTIVE values (defaults filled in by the caller); `onChange` takes a patch. Phone layout first: one column.
 */
export function InstallmentFields({ value, onChange, accounts, categories, preview, feeSplitNote = null, firstDateValid, disabled }: {
  value: PlanFormInput
  onChange: (patch: Partial<PlanFormInput>) => void
  accounts: readonly Account[]
  categories: readonly Category[]
  /** From previewText(); null while the inputs are not valid yet. */
  preview: string | null
  /** The fee's split line (feeSplitPreview), shown under the preview in a Split wallet when there is a fee. */
  feeSplitNote?: string | null
  /** The first payment date to preview from, when it is a valid date. */
  firstDateValid: string | null
  disabled: boolean
}) {
  const sources = accounts.filter((a) => !isCreditType(a.type))
  const count = Number(value.count)
  const dates = firstDateValid && Number.isInteger(count) && count >= MIN_PAYMENTS && count <= MAX_PAYMENTS ? paymentDates(firstDateValid, count) : null
  return (
    <div className="inst-fields">
      <Field label="Fee (₱, optional)" hint="A flat fee. It is recorded as a second expense on the card on the purchase date.">
        <input inputMode="decimal" enterKeyHint="next" value={value.fee} placeholder="0.00" onChange={(e) => onChange({ fee: e.target.value })} disabled={disabled} />
      </Field>
      {value.fee.trim() !== '' && value.fee.trim() !== '0' && value.fee.trim() !== '0.00' && (
        <CategoryPicker categories={categories} kind="expense" value={value.feeCategoryId} onChange={(feeCategoryId) => onChange({ feeCategoryId })} disabled={disabled} label="Fee category" />
      )}
      <div className="inst-row">
        <Field label={`Number of payments (${MIN_PAYMENTS} to ${MAX_PAYMENTS})`}>
          <input inputMode="numeric" enterKeyHint="next" value={value.count} onChange={(e) => onChange({ count: e.target.value })} disabled={disabled} />
        </Field>
        <Field label="First payment date">
          <input type="date" value={value.firstDate} onChange={(e) => onChange({ firstDate: e.target.value })} disabled={disabled} />
        </Field>
      </div>
      <Field label="Pay from (optional)" hint="The source suggested when you confirm a payment.">
        <select value={value.payFromId} onChange={(e) => onChange({ payFromId: e.target.value })} disabled={disabled}>
          <option value="">None</option>
          {sources.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <Field label="Plan note (optional)"><input value={value.note} maxLength={500} onChange={(e) => onChange({ note: e.target.value })} disabled={disabled} /></Field>
      {preview && (
        <p role="status" className="note info" data-testid="inst-preview">
          {preview}
          {dates && <> · <time dateTime={dates[0]}>{formatDay(dates[0]!)}</time> to <time dateTime={dates[dates.length - 1]}>{formatDay(dates[dates.length - 1]!)}</time></>}
        </p>
      )}
      {preview && feeSplitNote && <p role="status" className="note info" data-testid="inst-fee-split">{feeSplitNote}</p>}
    </div>
  )
}

/** Peso text for the preview. */
export const pesoText = (m: number) => formatPeso(m)
