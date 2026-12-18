import { useState } from 'react'
import { AlertTriangle, CloudOff, RefreshCw, Upload } from 'lucide-react'
import {
  discardGuestDrafts,
  importGuestDraftsToCurrentAccount,
  reloadLibraryFromNimiRuntime,
  syncNowToNimiRuntime,
  useNimiSessionStore,
} from '../../lib/nimi/runtime-session'
import { useTranslation } from '../../i18n'

/**
 * Strictly transient actionable notices for Nimi mode.
 *
 * Ownership boundary:
 * - `<nimi-shell>` / Nimi Center owns sign-in, PC connection status, transient
 *   reconnect notices, and model selection.
 * - In normal guest mode (`guest-preview`) and normal connected mode (`connected`
 *   / `hydrating` / `syncing` / `dirty` with no actionable issue), this component
 *   returns `null` (0px top intrusion) so StoryForge's full-bleed hero header stays intact.
 * - Renders ONLY when user action or feedback is genuinely required:
 *   1. One-time post-connect guest draft import (`pendingGuestImport.projectCount > 0`)
 *   2. Actionable storage issue (`conflict`, `error`, or `uncommitted-disconnected` /
 *      `disconnected-retained` with uncommitted local edits)
 *   3. Active `importNotice` feedback banner
 */
export default function NimiWorkspaceBanner() {
  const { lang } = useTranslation()
  const isZh = lang.startsWith('zh')
  const {
    connectionStatus,
    syncStatus,
    hasUncommittedLocalChanges,
    lastError,
    conflict,
    pendingGuestImport,
    guestImportBusy,
  } = useNimiSessionStore()
  const [syncingClick, setSyncingClick] = useState(false)
  const [reloadingClick, setReloadingClick] = useState(false)
  const [importNotice, setImportNotice] = useState<string | null>(null)

  const hasPendingGuestImport = Boolean(pendingGuestImport && pendingGuestImport.projectCount > 0)
  const isConflict = syncStatus === 'conflict' || Boolean(conflict)
  const isUncommittedDisconnected =
    syncStatus === 'uncommitted-disconnected'
    || (connectionStatus === 'disconnected-retained' && hasUncommittedLocalChanges)
  const isSyncError = syncStatus === 'error'
  const hasStorageAlert = isConflict || isUncommittedDisconnected || isSyncError
  const showImportNotice = Boolean(importNotice) && !(isSyncError && lastError === importNotice)

  if (!hasStorageAlert && !hasPendingGuestImport && !showImportNotice) {
    return null
  }

  const handleSyncClick = async () => {
    if (syncingClick || reloadingClick) return
    setSyncingClick(true)
    setImportNotice(null)
    try {
      const result = await syncNowToNimiRuntime({ interactive: true })
      if (!result.ok && !result.blocked && result.error) {
        const latest = useNimiSessionStore.getState()
        if (latest.syncStatus !== 'error' || latest.lastError !== result.error) {
          setImportNotice(result.error)
        }
      }
    } finally {
      setSyncingClick(false)
    }
  }

  const handleImportGuest = async () => {
    setImportNotice(null)
    const result = await importGuestDraftsToCurrentAccount()
    if (result.ok) {
      setImportNotice(
        isZh
          ? `已导入 ${result.importedProjects} 个本地试用项目并提交到 Nimi PC 托管书库。`
          : `Imported ${result.importedProjects} local guest project(s) and committed to your Nimi PC library.`,
      )
    } else if (!result.blocked && result.error) {
      setImportNotice(
        isZh
          ? `导入提交未完成（本地试用草稿已保留，未丢失）：${result.error}`
          : `Import commit did not complete (local guest drafts preserved): ${result.error}`,
      )
    }
  }

  const handleDiscardGuest = async () => {
    setImportNotice(null)
    await discardGuestDrafts()
  }

  const handleReloadRemote = async () => {
    if (reloadingClick || syncingClick) return
    setReloadingClick(true)
    setImportNotice(null)
    try {
      const result = await reloadLibraryFromNimiRuntime()
      if (!result.ok && result.error) {
        const latest = useNimiSessionStore.getState()
        if (latest.syncStatus !== 'error' || latest.lastError !== result.error) {
          setImportNotice(result.error)
        }
      }
    } finally {
      setReloadingClick(false)
    }
  }

  const alertText = (() => {
    if (isConflict) {
      return isZh
        ? 'Nimi PC 书库存在并发更新冲突（本地修改已保留，尚未覆盖远端）'
        : 'Nimi PC library conflict detected (local edits preserved)'
    }
    if (isUncommittedDisconnected) {
      return isZh
        ? '与 Nimi PC 连接已断开 · 本地修改尚未提交（重连后可同步）'
        : 'Disconnected from Nimi PC · Local edits uncommitted'
    }
    return lastError
      ? (isZh ? `同步到 Nimi PC 未完成：${lastError}` : `Nimi PC sync failed: ${lastError}`)
      : (isZh ? '同步到 Nimi PC 时发生错误（本地修改已保留）' : 'Failed to sync with Nimi PC (local edits preserved)')
  })()

  const syncActionLabel = isUncommittedDisconnected
    ? (isZh ? '重连并同步' : 'Reconnect & sync')
    : (isZh ? '重试同步' : 'Retry sync')

  return (
    <div className="w-full shrink-0" data-testid="nimi-workspace-banner">
      {hasStorageAlert && (
        <div
          role="alert"
          data-testid="nimi-storage-alert"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs border-b bg-amber-950/85 border-amber-500/40 text-amber-100"
        >
          <div className="flex items-center gap-2 min-w-0">
            {isUncommittedDisconnected ? (
              <CloudOff className="w-3.5 h-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            )}
            <span className="truncate font-medium" data-testid="nimi-storage-status">{alertText}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isConflict && (
              <button
                type="button"
                disabled={reloadingClick || syncingClick || syncStatus === 'syncing' || connectionStatus === 'hydrating'}
                onClick={() => void handleReloadRemote()}
                data-testid="nimi-reload-remote-button"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-400/50 bg-amber-900/40 hover:bg-amber-900/70 text-amber-100 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                {isZh ? '加载 Nimi PC 最新版本' : 'Reload remote'}
              </button>
            )}
            <button
              type="button"
              disabled={syncingClick || reloadingClick || syncStatus === 'syncing' || connectionStatus === 'hydrating'}
              onClick={() => void handleSyncClick()}
              data-testid="nimi-sync-button"
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded border border-current/25 hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              <Upload className="w-3 h-3" aria-hidden="true" />
              {syncActionLabel}
            </button>
          </div>
        </div>
      )}

      {hasPendingGuestImport && pendingGuestImport && (
        <div
          role="region"
          aria-label={isZh ? '本地试用草稿导入确认' : 'Local guest draft import confirmation'}
          data-testid="nimi-guest-import-banner"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs bg-amber-950/90 border-b border-amber-500/40 text-amber-100"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              {isZh
                ? `检测到未登录前的本地草稿（${pendingGuestImport.projectCount} 个项目、${pendingGuestImport.chapterCount} 章），是否导入到当前 Nimi 书库？`
                : `Found local guest drafts created before sign-in (${pendingGuestImport.projectCount} project(s), ${pendingGuestImport.chapterCount} chapter(s)). Import them into your Nimi library?`}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={guestImportBusy}
              onClick={() => void handleImportGuest()}
              data-testid="nimi-guest-import-confirm"
              className="px-2.5 py-1 rounded bg-amber-500 text-slate-950 font-medium hover:bg-amber-400 disabled:opacity-50 transition-colors"
            >
              {guestImportBusy
                ? (isZh ? '正在导入并提交…' : 'Importing…')
                : (isZh ? '导入到当前书库' : 'Import to library')}
            </button>
            <button
              type="button"
              disabled={guestImportBusy}
              onClick={() => void handleDiscardGuest()}
              data-testid="nimi-guest-import-discard"
              className="px-2.5 py-1 rounded border border-amber-400/40 text-amber-100 hover:bg-amber-900/60 disabled:opacity-50 transition-colors"
            >
              {isZh ? '丢弃本地草稿' : 'Discard drafts'}
            </button>
          </div>
        </div>
      )}

      {showImportNotice && importNotice && (
        <div
          role="status"
          data-testid="nimi-import-notice"
          className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs bg-bg-elevated border-b border-border text-text-secondary"
        >
          <span className="truncate">{importNotice}</span>
          <button
            type="button"
            onClick={() => setImportNotice(null)}
            data-testid="nimi-import-notice-dismiss"
            className="text-text-muted hover:text-text-primary shrink-0"
          >
            {isZh ? '关闭' : 'Dismiss'}
          </button>
        </div>
      )}
    </div>
  )
}
