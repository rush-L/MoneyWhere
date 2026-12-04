/** Owner-only "Carry over to next month" setting (spec 12.1): a native checkbox on the shared 44px `.check` row. */
export function RolloverCheck({ checked, onChange, disabled }: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>Carry over to next month</span>
    </label>
  )
}
