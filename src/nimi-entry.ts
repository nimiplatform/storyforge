import { installRuntimeDiagnostics, recordRuntimeDiagnosticError } from './lib/diagnostics/runtime-errors'
import { acknowledgeBootstrapModuleLoadV1, reserveBootstrapModuleReloadV1 } from './lib/module-load-recovery'
import { getStartupLocale, prepareStartupLocale } from './i18n/browser-locale'
import emergency from './i18n/emergency.json'

/**
 * Dedicated Nimi novel-only bootstrap entry.
 * Never activates upstream Showcase mode, never registers a Service Worker,
 * and never imports non-novel product routes.
 */
async function startNimiNovelStudio() {
  installRuntimeDiagnostics()
  const locale = await prepareStartupLocale()
  document.documentElement.lang = locale
  const [{ prepareProjectCopyLocale }, { prepareCanonContextLocale }] = await Promise.all([
    import('./i18n/project-copy'),
    import('./i18n/canon-context'),
  ])
  await Promise.all([
    prepareProjectCopyLocale(locale),
    prepareCanonContextLocale(locale),
  ])
  await import('./nimi-main')
}

void startNimiNovelStudio()
  .then(() => {
    acknowledgeBootstrapModuleLoadV1(() => window.sessionStorage)
  })
  .catch((error: unknown) => {
    recordRuntimeDiagnosticError(error, 'bootstrap')
    const root = document.getElementById('root')
    const locale = getStartupLocale()
    const copy = emergency[locale].bootstrap
    document.documentElement.lang = locale
    if (reserveBootstrapModuleReloadV1(error, () => window.sessionStorage)) {
      if (root) root.textContent = copy.reloadOnce
      window.setTimeout(() => window.location.reload(), 300)
      return
    }
    if (root) {
      root.textContent = copy.failed
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.textContent = copy.reload
      retry.onclick = () => window.location.reload()
      root.append(retry)
    }
  })
