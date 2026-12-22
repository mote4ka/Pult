import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { initializeLanguage } from './i18n'
import App from './App'
import { observeAgents } from './state/agents'
import './app.css'
import './features/appearance.css'

const root = document.getElementById('root')
void initializeLanguage(isTauri() ? preference => invoke<string>('configure_language', { preference }) : undefined)
  .then(() => {
    if (isTauri()) {
      const stop = observeAgents()
      import.meta.hot?.dispose(stop)
    }
    if (root) createRoot(root).render(<StrictMode><App /></StrictMode>)
  })
