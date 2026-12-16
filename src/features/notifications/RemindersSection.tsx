import { useEffect, useState } from 'react'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { Field } from '../../ui/Field'
import { Section } from '../../ui/Section'
import { loadReminderSettings, saveReminderSettings } from './reminderService'
import { isTime, LEAD_DAYS, type LeadDays, type ReminderSettings } from './reminders'

/**
 * Profile > Reminders on this device (spec 16, Reminders). Per user and per device, kept in IndexedDB and removed on
 * sign-out. Needs no connection. Reminders appear in the notification centre and, when on, as device alerts.
 */
export function RemindersSection({ userId }: { userId: string }) {
  const { cache } = useOffline()
  const [settings, setSettings] = useState<ReminderSettings | null>(null)
  const [time, setTime] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void loadReminderSettings(cache, userId).then((s) => {
      if (!live) return
      setSettings(s)
      setTime(s.log.time)
    })
    return () => {
      live = false
    }
  }, [cache, userId])

  async function save(next: ReminderSettings) {
    setError(null)
    try {
      await saveReminderSettings(cache, userId, next)
      setSettings(next)
    } catch {
      setError('Could not save this setting on this device.')
    }
  }

  function changeTime(v: string) {
    setTime(v)
    if (!settings) return
    if (!isTime(v)) return setError('Choose a time, for example 20:00.')
    void save({ ...settings, log: { ...settings.log, time: v } })
  }

  return (
    <Section title="Reminders on this device">
      <p className="field-hint">Reminders appear in your notifications, and as a device alert when alerts are on. They show while MoneyWhere is open or running in the background; nothing is sent while the app is closed.</p>
      {!settings && <p role="status" className="note info">Loading…</p>}
      {settings && (
        <>
          <label className="check">
            <input type="checkbox" checked={settings.log.enabled} onChange={(e) => void save({ ...settings, log: { ...settings.log, enabled: e.target.checked } })} />
            <span>Remind me to log my transactions</span>
          </label>
          {settings.log.enabled && (
            <Field label="Remind me at" hint="Once a day, unless you already recorded a transaction that day.">
              <input type="time" value={time} required onChange={(e) => changeTime(e.target.value)} />
            </Field>
          )}
          <Field label="Card and loan due dates" hint="Reminds you before the due day and on the day itself, while something is left to pay.">
            <select value={settings.leadDays} onChange={(e) => void save({ ...settings, leadDays: Number(e.target.value) as LeadDays })}>
              {LEAD_DAYS.map((d) => <option key={d} value={d}>{d === 1 ? '1 day before' : `${d} days before`}</option>)}
            </select>
          </Field>
          {error && <p role="alert" className="error">{error}</p>}
        </>
      )}
    </Section>
  )
}
