import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './app/App'
import './index.css'
import { readAppearance } from './features/appearance/appearance'
import { applyAppearance } from './features/appearance/applyAppearance'

registerSW({ immediate: true })
applyAppearance(readAppearance()) // before the first render: no flash, also on the sign-in screen

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
