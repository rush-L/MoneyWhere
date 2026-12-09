import type { Cache } from '../offline/db/cache'
import { ALERT_TAG, ALERT_TITLE, alertBody, alertSettingsKey, DEFAULT_ALERTS, mayAlert, OPEN_MESSAGE, OPEN_URL, parseAlertSettings, type AlertPermission, type AlertSettings } from './deviceAlerts'
import type { Notice } from './notifications'

/**
 * Device alerts (spec 16): the browser side. Settings live in the IndexedDB cache store under `${userId}:device-alerts`,
 * so sign-out purges them with every snapshot (purgeUserSnapshots) and another user on the device never sees them.
 * Nothing here talks to a server.
 */
export async function loadAlertSettings(cache: Cache | null, userId: string): Promise<AlertSettings> {
  if (!cache) return DEFAULT_ALERTS
  return parseAlertSettings(await cache.get<unknown>(alertSettingsKey(userId)).catch(() => null))
}

export async function saveAlertSettings(cache: Cache | null, userId: string, s: AlertSettings): Promise<void> {
  if (!cache) throw new Error('Settings cannot be saved on this device.')
  await cache.put(alertSettingsKey(userId), s)
}

/** What a page can use to show an alert. Injected so tests never touch real browser notifications. */
export interface AlertEnv {
  permission(): AlertPermission
  request(): Promise<AlertPermission>
  hidden(): boolean
  show(title: string, body: string): Promise<void>
}

const hasNotifications = () => typeof window !== 'undefined' && 'Notification' in window

/** Asks the app's windows to open the notification centre (a tap on an in-page alert, or a message from the service worker). */
export const requestOpenCentre = () => window.dispatchEvent(new Event(OPEN_MESSAGE))

export const browserEnv: AlertEnv = {
  permission: () => (hasNotifications() ? (Notification.permission as AlertPermission) : 'unsupported'),
  async request() {
    if (!hasNotifications()) return 'unsupported'
    return (await Notification.requestPermission()) as AlertPermission
  },
  hidden: () => document.visibilityState === 'hidden',
  async show(title, body) {
    const options = { body, tag: ALERT_TAG, renotify: true, icon: '/icon-192.png', data: { url: OPEN_URL } } as NotificationOptions
    // Through the service worker where there is one (required on Android; its click handler focuses the app and opens the
    // centre). Without one (dev server, first load before it installs) an in-page notification does the same on click.
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined
    if (reg) return reg.showNotification(title, options)
    const n = new Notification(title, options)
    n.onclick = () => {
      window.focus()
      requestOpenCentre()
      n.close()
    }
  },
}

/**
 * Shows one alert for the new notifications when the app is hidden, alerts are on, permission is granted and an
 * un-muted group has something new. `stillCurrent` is re-checked after the settings load: a signed-out user is never alerted.
 * Returns the body shown, or null.
 */
export async function deliverAlert(cache: Cache | null, userId: string, fresh: readonly Notice[], stillCurrent: () => boolean, env: AlertEnv = browserEnv): Promise<string | null> {
  if (fresh.length === 0 || env.permission() !== 'granted' || !env.hidden()) return null
  const settings = await loadAlertSettings(cache, userId)
  if (!stillCurrent() || !mayAlert(settings, env.permission(), env.hidden())) return null
  const body = alertBody(fresh, settings)
  if (!body) return null
  await env.show(ALERT_TITLE, body)
  return body
}
