/* global self, URL */
/*
 * MoneyWhere device alerts (spec 16). Imported by the generated service worker (vite.config.ts, workbox.importScripts).
 * It only handles a tap on an alert: it brings an open MoneyWhere window to the front and asks it to open the
 * notification centre, or opens the app at /?notifications=open. It adds no caching; the app shell precache is unchanged.
 * The message type and URL must match src/features/notifications/deviceAlerts.ts.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const client = windows.find((c) => new URL(c.url).origin === self.location.origin)
      if (client) {
        try {
          await client.focus()
        } catch {
          // focusing can be refused; the centre still opens when the user returns
        }
        client.postMessage({ type: 'moneywhere:open-notifications' })
        return
      }
      await self.clients.openWindow('/?notifications=open')
    })(),
  )
})
