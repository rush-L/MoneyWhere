import { useEffect, useState } from 'react'
import { useOffline } from '../offline/hooks/OfflineProvider'
import { Section } from '../../ui/Section'
import { browserEnv, loadAlertSettings, saveAlertSettings, type AlertEnv } from './deviceAlertService'
import { ALERT_GROUPS, alertStatus, setGroup, type AlertSettings } from './deviceAlerts'
import { GROUP_TITLE } from './notifications'

const STATUS_TEXT = {
  on: 'On',
  off: 'Off',
  blocked: 'Blocked by the browser. To allow alerts, open this site’s settings in your browser (usually the icon next to the address) and allow notifications.',
  unsupported: 'Not available on this browser. On iPhone and iPad, add MoneyWhere to the Home Screen first (iOS 16.4 or later) and open it from there.',
} as const

/**
 * Profile > Notifications on this device (spec 16, Device alerts). Per user and per device, kept in IndexedDB and removed
 * on sign-out. Needs no connection. Turning alerts on asks the browser for permission.
 */
export function DeviceAlertsSection({ userId, env = browserEnv }: { userId: string; env?: AlertEnv }) {
  const { cache } = useOffline()
  const [settings, setSettings] = useState<AlertSettings | null>(null)
  const [permission, setPermission] = useState(() => env.permission())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void loadAlertSettings(cache, userId).then((s) => live && setSettings(s))
    // The permission can change in the browser's settings while the page is open: read it again on return.
    const onVisible = () => document.visibilityState === 'visible' && setPermission(env.permission())
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [cache, userId, env])

  const status = settings ? alertStatus(settings, permission) : null

  async function save(next: AlertSettings) {
    setError(null)
    try {
      await saveAlertSettings(cache, userId, next)
      setSettings(next)
    } catch {
      setError('Could not save this setting on this device.')
    }
  }

  async function toggle(on: boolean) {
    if (!settings) return
    setBusy(true)
    try {
      if (on && permission !== 'granted') {
        const p = await env.request().catch(() => env.permission())
        setPermission(p)
        if (p !== 'granted') return
      }
      await save({ ...settings, enabled: on })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Notifications on this device">
      <p className="field-hint">An alert on this device when something new appears in your notifications while MoneyWhere is open in the background. Nothing is sent while the app is closed. Alerts only say how many are new in each group, never names or amounts.</p>
      {!settings && <p role="status" className="note info">Loading…</p>}
      {settings && status && (
        <>
          {status !== 'unsupported' && (
            <label className="check">
              <input type="checkbox" checked={status === 'on'} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
              <span>Device alerts</span>
            </label>
          )}
          <p role="status" className={status === 'on' ? 'note good' : 'note info'}>{STATUS_TEXT[status]}</p>
          {status === 'on' && (
            <fieldset className="filter-group">
              <legend>Alert me about</legend>
              {ALERT_GROUPS.map((g) => (
                <label key={g} className="check">
                  <input type="checkbox" checked={!settings.muted.includes(g)} disabled={busy} onChange={(e) => void save(setGroup(settings, g, e.target.checked))} />
                  <span>{GROUP_TITLE[g]}</span>
                </label>
              ))}
            </fieldset>
          )}
          {error && <p role="alert" className="error">{error}</p>}
        </>
      )}
    </Section>
  )
}
