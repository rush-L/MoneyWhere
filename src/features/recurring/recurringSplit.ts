import { formatBp, formatMinor, type Participant, type SplitData } from '../../domain/finance'
import { partyLabeler } from '../split/split'
import { EMPTY_SPLIT, type SplitFormState } from '../split/splitForm'

/** Shown when a rule from a snapshot saved before templates existed is confirmed: its split is unknown, not absent (spec 14). */
export const TEMPLATE_NOT_SAVED = "This rule's split isn't saved on this device yet."

/** One participant of a template who is no longer a current member (left, removed or deleted their account). */
export const leftOutNote = (name: string) => `${name} is no longer a member and was left out of this split.`

/**
 * The Split section's starting state when confirming a recurring expense (spec 9.3), from the rule's template and the wallet's CURRENT members.
 * Pure: the form's amount and payer are applied by buildSplit as for any hand-entered split (Equal and Percentage are recomputed for the amount,
 * leftover centavos go to the form's payer), so this only decides who takes part and which typed values are kept.
 *
 *   undefined template   a snapshot from before templates existed: Not split, with TEMPLATE_NOT_SAVED
 *   null template        no template: Not split
 *   people null          no saved member list: Not split (the section explains it)
 *   a participant who is not a current member (or is null = deleted account) is dropped with a note; Equal is recomputed among the rest,
 *   Exact keeps the remaining amounts and Percentage the remaining percentages (the form then shows what is still to assign).
 *   nobody left          Not split, with the notes
 */
export function templateSplitState(template: SplitData | null | undefined, people: readonly Participant[] | null): { state: SplitFormState; notes: string[] } {
  if (template === undefined) return { state: EMPTY_SPLIT, notes: [TEMPLATE_NOT_SAVED] }
  if (template === null || people === null) return { state: EMPTY_SPLIT, notes: [] }
  const current = new Set(people.map((p) => p.id))
  const label = partyLabeler(template.shares.map((s) => s.user_id), new Map(people.map((p) => [p.id, p.name])))
  const kept = template.shares.filter((s) => s.user_id !== null && current.has(s.user_id))
  const notes = template.shares.filter((s) => s.user_id === null || !current.has(s.user_id)).map((s) => leftOutNote(label(s.user_id)))
  if (kept.length === 0) return { state: EMPTY_SPLIT, notes }
  const ids = kept.map((s) => s.user_id as string)
  return {
    state: {
      choice: template.method,
      included: ids,
      exact: Object.fromEntries(kept.map((s) => [s.user_id as string, formatMinor(s.amount_minor)])),
      percent: Object.fromEntries(kept.map((s) => [s.user_id as string, s.percentage_bp != null ? formatBp(s.percentage_bp) : ''])),
      // The amounts were entered for the rule's amount: a form amount that differs asks for them again, as the expense edit form does.
      exactBase: template.method === 'exact' ? template.shares.reduce((t, s) => t + s.amount_minor, 0) : null,
    },
    notes,
  }
}

/** Whether a rule's template names someone who is not a current member (the Recurring page's "Split needs updating"). false while the member list is unknown. */
export const templateNeedsUpdate = (template: SplitData | null | undefined, memberIds: ReadonlySet<string> | null): boolean =>
  !!template && memberIds !== null && template.shares.some((s) => s.user_id === null || !memberIds.has(s.user_id))
