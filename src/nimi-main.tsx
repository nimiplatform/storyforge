import '@nimiplatform/app-shell'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router'
import NimiNovelApp from './NimiNovelApp'
import ErrorBoundary from './components/shared/ErrorBoundary'
import { DialogProvider } from './components/shared/Dialog'
import { ToastProvider } from './components/shared/Toast'
import StartupFailure from './components/system/StartupFailure'
import { initializeLanguage } from './i18n'
import { openCurrentSchema } from './lib/db/ensure-schema'
import { validateRegistry } from './lib/registry/validate'
import { applyStoryForgeTheme, resolveStoryForgeTheme } from './lib/theme-bootstrap'
import { installRuntimeDiagnostics, recordRuntimeDiagnosticError } from './lib/diagnostics/runtime-errors'
import { assertFrozenNovelTablePartition } from './lib/nimi/novel-tables'
import { initNimiRuntimeSession } from './lib/nimi/runtime-session'
import { usePromptStore } from './stores/prompt'
import { useWorkflowStore } from './stores/workflow'
import './index.css'

initializeLanguage()
let savedTheme: string | null = null
try {
  savedTheme = localStorage.getItem('storyforge-theme')
} catch {
  // Use default theme when browser storage is restricted.
}
applyStoryForgeTheme(resolveStoryForgeTheme(savedTheme))
installRuntimeDiagnostics()

async function bootstrapNimiNovelStudio() {
  // 1. Validate canonical StoryForge table registries & frozen 80-table novel partition.
  validateRegistry()
  assertFrozenNovelTablePartition()

  // 2. Open isolated guest Dexie working DB (`storyforge-guest`) immediately so
  // Hosted Web opens directly into a full local novel studio with zero login wall.
  await openCurrentSchema()

  const retiredHistory = await (await import('./stores/retired-history-cleanup')).retireKnownHistoryDataV1()
  if (retiredHistory.unresolved.length) {
    console.warn('[history-retirement] Preserved unresolved legacy categories:', retiredHistory.unresolved)
  }

  try {
    await usePromptStore.getState().init()
  } catch (error) {
    console.error('[nimi-bootstrap] prompt store init failed:', error)
  }

  try {
    await useWorkflowStore.getState().init()
  } catch (error) {
    console.error('[nimi-bootstrap] workflow store init failed:', error)
  }

  // 3. Attach passive `<nimi-shell>` listeners (never pops login on guest cold visit).
  void initNimiRuntimeSession()

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <DialogProvider>
        <ErrorBoundary>
          <HashRouter>
            <ToastProvider>
              <NimiNovelApp />
            </ToastProvider>
          </HashRouter>
        </ErrorBoundary>
      </DialogProvider>
    </React.StrictMode>,
  )
}

void bootstrapNimiNovelStudio().catch((error: unknown) => {
  recordRuntimeDiagnosticError(error, 'bootstrap')
  const message = error instanceof Error ? error.message : String(error)
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <StartupFailure message={message} onRetry={() => window.location.reload()} />
    </React.StrictMode>,
  )
})
