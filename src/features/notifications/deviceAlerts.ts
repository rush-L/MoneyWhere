/**
 * Device alerts (spec 16): pure rules. No React, no IndexedDB, no browser APIs.
 *
 * The running app shows the device's own notification when the centre computes something new while the app is not
 * visible. Every key is considered once per device: whatever is new is recorded as alerted whether or not an alert is
 * shown (visible, off, muted, no permission), so turning alerts on or returning to the background never brings a burst
 * of old ones. The alert says only how many are new per group: never a wallet, account, member, item or amount.
 */
import { GROUP_ORDER, GROUP_TITLE, type Group, type Notice, type ReadState } from './notifications'

/** Groups a user can be alerted about, in group order. Activity is fetched only when the centre opens, so it never alerts. */
export const ALERT_GROUPS: readonly Group[] = GROUP_ORDER.filter((g) => g !== 'activity')

export const ALERT_TITLE = 'MoneyWhere'
/** One alert at a time: a new one replaces the previous. */
export const ALERT_TAG = 'moneywhere-notices'
/** Where a tapped alert opens the app when no window is open; also posted to an open window. Must match public/notification-click.js. */
export const OPEN_PARAM = 'notifications'
export const OPEN_URL = `/?${OPEN_PARAM}=open`
export const OPEN_MESSAGE = 'moneywhere:open-notifications'

/** Per user, per device (IndexedDB cache key `${userId}:device-alerts`, purged on sign-out). */
export interface AlertSettings {
  enabled: boolean
  /** Groups switched off. Stored as the muted ones so every group is on at first. */
  muted: Group[]
}
export const DEFAULT_ALERTS: AlertSettings = { enabled: false, muted: [] }
export const alertSettingsKey = (userId: string) => `${userId}:device-alerts`

/** Accepts only what this module wrote; anything else is the default (off). */
export function parseAlertSettings(v: unknown): AlertSettings {
  if (!v || typeof v !== 'object') return DEFAULT_ALERTS
  const o = v as { enabled?: unknown; muted?: unknown }
  const muted = Array.isArray(o.muted) ? ALERT_GROUPS.filter((g) => (o.muted as unknown[]).includes(g)) : []
  return { enabled: o.enabled === true, muted }
}

export function setGroup(s: AlertSettings, group: Group, on: boolean): AlertSettings {
  const muted = on ? s.muted.filter((g) => g !== group) : ALERT_GROUPS.filter((g) => g === group || s.muted.includes(g))
  return { ...s, muted }
}

/** The browser's notification permission, or `unsupported` (no Notification API, e.g. iOS Safari outside a Home Screen app). */
export type AlertPermission = 'unsupported' | 'default' | 'granted' | 'denied'

export type AlertStatus = 'unsupported' | 'blocked' | 'on' | 'off'

export function alertStatus(s: AlertSettings, permission: AlertPermission): AlertStatus {
  if (permission === 'unsupported') return 'unsupported'
  if (permission === 'denied') return 'blocked'
  return s.enabled && permission === 'granted' ? 'on' : 'off'
}

/** Listed notifications that are neither read nor already considered for an alert on this device. */
export function newForAlert(read: ReadState, notices: readonly Notice[]): Notice[] {
  const seen = new Set([...read.readKeys, ...(read.alertedKeys ?? [])])
  return notices.filter((n) => n.group !== 'activity' && !seen.has(n.key))
}

/** Records the keys as alerted. Returns the same object when nothing changes. */
export function markAlerted(read: ReadState, notices: readonly Notice[]): ReadState {
  const have = new Set(read.alertedKeys ?? [])
  const add = [...new Set(notices.map((n) => n.key))].filter((k) => !have.has(k))
  return add.length === 0 ? read : { ...read, alertedKeys: [...(read.alertedKeys ?? []), ...add] }
}

/** After a compute: whatever is listed and new is recorded as alerted, so it is never alerted later. */
export const settleAlerts = (read: ReadState, notices: readonly Notice[]): ReadState => markAlerted(read, newForAlert(read, notices))

/** "2 new in Bills & dues · 1 in Splits": counts per un-muted group in group order, or null when there is nothing to say. */
export function alertBody(fresh: readonly Notice[], s: AlertSettings): string | null {
  const parts: string[] = []
  for (const g of ALERT_GROUPS) {
    if (s.muted.includes(g)) continue
    const n = fresh.filter((f) => f.group === g).length
    if (n > 0) parts.push(`${n} ${parts.length === 0 ? 'new in ' : 'in '}${GROUP_TITLE[g]}`)
  }
  return parts.length === 0 ? null : parts.join(' · ')
}

/** Whether an alert may be shown at all right now (the body decides whether there is anything to say). */
export const mayAlert = (s: AlertSettings, permission: AlertPermission, hidden: boolean): boolean => hidden && alertStatus(s, permission) === 'on'
