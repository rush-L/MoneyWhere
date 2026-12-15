/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'MoneyWhere',
        short_name: 'MoneyWhere',
        description: 'Personal and shared money tracking',
        theme_color: '#0B1F33',
        background_color: '#F8F6F0',
        display: 'standalone',
        start_url: '/',
        shortcuts: [{ name: 'Voice add', short_name: 'Voice add', description: 'Speak a transaction', url: '/?add=voice', icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }] }],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // app-shell caching only; no data sync yet. notification-click.js only handles a tap on a device alert (spec 16).
      workbox: { navigateFallback: '/index.html', importScripts: ['notification-click.js'] },
    }),
  ],
  // Two projects so only the PGlite suites get a longer hook timeout: each *.rls.test.ts boots PGlite and replays every
  // migration in beforeAll, which exceeds the 10s default under CPU load and silently skips the whole file.
  // Test timeouts (5s) and unit-test hook timeouts are unchanged.
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      // Component tests (*.test.tsx) run in jsdom; every other suite stays on node.
      { extends: true, test: { name: 'components', include: ['src/**/*.test.tsx'], environment: 'jsdom', setupFiles: ['src/test/dialog.ts'] } },
      { extends: true, test: { name: 'rls', include: ['supabase/tests/**/*.test.ts'], hookTimeout: 60_000 } },
    ],
  },
})
