import { useState } from 'react'
import { AlertTriangle, Cloud, CloudOff, HardDrive, Loader2, RefreshCw, Upload } from 'lucide-react'
import {
  reloadLibraryFromNimiRuntime,
  syncNowToNimiRuntime,
  useNimiSessionStore,
} from '../../lib/nimi/runtime-session'
import { useTranslation } from '../../i18n'

export interface NimiStorageBackupCardProps {
  /**
   * Visual container style matching the host surface:
   * - `paper`: Home Data & Backup page (`lf-paper` + `lf-action`)
   * - `panel`: Workspace DataManagementPanel card (`bg-bg-surface` + `border`)
   */
  readonly variant?: 'paper' | 'panel'
}

type FeedbackState = { readonly kind: 'success' | 'error'; readonly text: string } | null

/**
 * Native Data & Backup card for Nimi managed storage posture and explicit manual sync / conflict reload.
 *
 * Lives strictly inside StoryForge's Data & Backup surfaces instead of intruding on global headers.
 */
export default function NimiStorageBackupCard({ variant = 'paper' }: NimiStorageBackupCardProps) {
  const { lang } = useTranslation()
  const isZh = lang.startsWith('zh')
  const {
    connectionStatus,
    syncStatus,
    accountDisplayName,
    hasUncommittedLocalChanges,
    lastSyncedAt,
    lastError,
    conflict,
  } = useNimiSessionStore()
  const [busyAction, setBusyAction] = useState<'sync' | 'reload' | null>(null)
  const [feedback, setFeedback] = useState<FeedbackState>(null)

  const hasConflict = syncStatus === 'conflict' || Boolean(conflict)
  const isUncommittedDisconnected =
    syncStatus === 'uncommitted-disconnected'
    || (connectionStatus === 'disconnected-retained' && hasUncommittedLocalChanges)
  const isDisconnectedRetained = connectionStatus === 'disconnected-retained' && !isUncommittedDisconnected
  const isError = syncStatus === 'error'
  const isBusy = busyAction !== null || syncStatus === 'syncing' || connectionStatus === 'hydrating'

  const handleSync = async () => {
    if (isBusy) return
    setBusyAction('sync')
    setFeedback(null)
    try {
      const result = await syncNowToNimiRuntime({ interactive: true })
      if (result.ok) {
        setFeedback({
          kind: 'success',
          text: isZh
            ? '已同步到 Nimi PC 托管书库。'
            : 'Synced to your Nimi PC managed library.',
        })
      } else if (!result.blocked && result.error) {
        setFeedback({ kind: 'error', text: result.error })
      }
    } finally {
      setBusyAction(null)
    }
  }

  const handleReloadRemote = async () => {
    if (isBusy) return
    setBusyAction('reload')
    setFeedback(null)
    try {
      const result = await reloadLibraryFromNimiRuntime()
      if (result.ok) {
        setFeedback({
          kind: 'success',
          text: isZh
            ? '已从 Nimi PC 重新加载最新书库版本。'
            : 'Reloaded the latest library snapshot from Nimi PC.',
        })
      } else if (result.error) {
        setFeedback({ kind: 'error', text: result.error })
      }
    } finally {
      setBusyAction(null)
    }
  }

  const heading = isZh ? 'Nimi PC 托管书库' : 'Nimi PC Managed Library'

  const postureLabel = (() => {
    if (connectionStatus === 'guest-preview') {
      return isZh ? '本地试用草稿' : 'Local guest draft'
    }
    if (connectionStatus === 'hydrating') {
      return isZh ? '正在加载书库…' : 'Loading library…'
    }
    if (hasConflict) {
      return isZh ? '存在更新冲突' : 'Sync conflict'
    }
    if (isUncommittedDisconnected) {
      return isZh ? '已断开 · 有未同步修改' : 'Disconnected · Uncommitted edits'
    }
    if (isDisconnectedRetained) {
      return isZh ? '已暂时断开' : 'Temporarily disconnected'
    }
    if (isError) {
      return isZh ? '同步未完成' : 'Sync error'
    }
    if (syncStatus === 'syncing') {
      return isZh ? '正在同步…' : 'Syncing…'
    }
    if (syncStatus === 'dirty') {
      return isZh ? '有待提交修改' : 'Pending changes'
    }
    return accountDisplayName
      ? (isZh ? `已连接 · ${accountDisplayName}` : `Connected · ${accountDisplayName}`)
      : (isZh ? '已连接到 Nimi PC' : 'Connected to Nimi PC')
  })()

  const postureDescription = (() => {
    if (connectionStatus === 'guest-preview') {
      return isZh
        ? '当前作品仅保存在浏览器本地试用空间，尚未同步到 Nimi PC。需要跨设备托管保存时，可手动点击下方按钮连接并同步。'
        : 'Works are currently saved only in your browser local guest space and are not synced to Nimi PC. Click below whenever you want to connect and sync to Nimi PC.'
    }
    if (connectionStatus === 'hydrating') {
      return isZh
        ? '正在从 Nimi PC 托管书库加载作品数据…'
        : 'Loading your novel library from Nimi PC…'
    }
    if (hasConflict) {
      return isZh
        ? '检测到 Nimi PC 托管书库存在并发更新冲突。本地修改已保留，尚未覆盖远端；你可以加载 Nimi PC 最新版本，或重试提交。'
        : 'A concurrent update conflict was detected on Nimi PC. Local edits are preserved and remote data has not been overwritten. Reload the latest version from Nimi PC or retry syncing.'
    }
    if (isUncommittedDisconnected) {
      return isZh
        ? '与 Nimi PC 的连接暂时断开，当前本地修改已保留。重连后会自动同步，也可以点击下方按钮立即重连并同步。'
        : 'Temporarily disconnected from Nimi PC with local edits preserved. Changes sync automatically after reconnecting, or you can reconnect and sync now.'
    }
    if (isDisconnectedRetained) {
      return isZh
        ? '与 Nimi PC 的连接已暂时断开，当前书库视图已保留。重连后可继续同步。'
        : 'Temporarily disconnected from Nimi PC. Your current library view is retained.'
    }
    if (isError) {
      return lastError
        ? (isZh ? `最近一次同步未完成（本地修改已保留）：${lastError}` : `Last sync did not complete (local edits preserved): ${lastError}`)
        : (isZh ? '最近一次同步未完成，本地修改已保留，请重试同步。' : 'Last sync did not complete. Local edits are preserved; please retry.')
    }
    if (syncStatus === 'syncing') {
      return isZh
        ? '正在将书库变更提交到 Nimi PC 托管书库…'
        : 'Committing library changes to your Nimi PC managed library…'
    }
    if (syncStatus === 'dirty') {
      return isZh
        ? '已连接到 Nimi PC 托管书库，存在待提交的本地修改。变更会自动同步，也可以立即手动同步。'
        : 'Connected to your Nimi PC managed library with local edits pending commit. Changes sync automatically, or you can sync now.'
    }
    return isZh
      ? '作品已与 Nimi PC 托管书库保持同步，可随时手动触发立即同步。'
      : 'Your novel library is synced with Nimi PC. You can also trigger a manual sync anytime.'
  })()

  const lastSyncedText = lastSyncedAt != null
    ? (isZh
        ? `最近同步：${new Date(lastSyncedAt).toLocaleString(lang)}`
        : `Last synced: ${new Date(lastSyncedAt).toLocaleString(lang)}`)
    : null

  const syncButtonLabel = busyAction === 'sync' || syncStatus === 'syncing'
    ? (isZh ? '正在同步…' : 'Syncing…')
    : (isZh ? '同步到 Nimi PC' : 'Sync to Nimi PC')

  const reloadButtonLabel = busyAction === 'reload'
    ? (isZh ? '正在加载最新版本…' : 'Reloading…')
    : (isZh ? '加载 Nimi PC 最新版本' : 'Reload latest from Nimi PC')

  const StatusIcon = (() => {
    if (connectionStatus === 'guest-preview') return HardDrive
    if (hasConflict || isError) return AlertTriangle
    if (isUncommittedDisconnected || isDisconnectedRetained) return CloudOff
    return Cloud
  })()

  if (variant === 'panel') {
    const iconToneClass =
      hasConflict || isUncommittedDisconnected || isError
        ? 'w-5 h-5 text-amber-400 shrink-0'
        : connectionStatus === 'connected'
          ? 'w-5 h-5 text-emerald-400 shrink-0'
          : 'w-5 h-5 text-text-secondary shrink-0'

    const badgeToneClass =
      hasConflict || isUncommittedDisconnected || isError
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : connectionStatus === 'connected'
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
          : 'border-border bg-bg-elevated text-text-secondary'

    return (
      <section
        className="bg-bg-surface border border-border rounded-lg p-4 space-y-3"
        data-testid="nimi-storage-backup-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <StatusIcon className={iconToneClass} aria-hidden="true" />
            <h3 className="text-sm font-semibold text-text-primary">{heading}</h3>
          </div>
          <span
            className={`text-xs px-2 py-0.5 rounded-full border ${badgeToneClass}`}
            data-testid="nimi-backup-storage-status"
          >
            {postureLabel}
          </span>
        </div>

        <p className="text-xs text-text-muted leading-relaxed">{postureDescription}</p>
        {lastSyncedText && <p className="text-[11px] text-text-muted">{lastSyncedText}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleSync()}
            data-testid="nimi-backup-sync-button"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-accent text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
          >
            {busyAction === 'sync' || syncStatus === 'syncing'
              ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              : <Upload className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{syncButtonLabel}</span>
          </button>

          {hasConflict && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleReloadRemote()}
              data-testid="nimi-backup-reload-remote-button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition-colors"
            >
              {busyAction === 'reload'
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>{reloadButtonLabel}</span>
            </button>
          )}
        </div>

        {feedback && (
          <p
            role={feedback.kind === 'error' ? 'alert' : 'status'}
            data-testid="nimi-backup-feedback"
            className={`text-xs ${feedback.kind === 'error' ? 'text-error' : 'text-success'}`}
          >
            {feedback.text}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="lf-paper" data-testid="nimi-storage-backup-card">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h3 className="!mb-0 flex items-center gap-2">
          <StatusIcon className="w-5 h-5 shrink-0" aria-hidden="true" />
          <span>{heading}</span>
        </h3>
        <span className="home-tag" data-testid="nimi-backup-storage-status">{postureLabel}</span>
      </div>

      <p>{postureDescription}</p>
      {lastSyncedText && <p className="text-xs">{lastSyncedText}</p>}

      <div className="home-actions">
        <button
          type="button"
          className="lf-action lf-action-primary"
          disabled={isBusy}
          onClick={() => void handleSync()}
          data-testid="nimi-backup-sync-button"
        >
          {busyAction === 'sync' || syncStatus === 'syncing'
            ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            : <Upload className="w-4 h-4" aria-hidden="true" />}
          <span>{syncButtonLabel}</span>
        </button>

        {hasConflict && (
          <button
            type="button"
            className="lf-action"
            disabled={isBusy}
            onClick={() => void handleReloadRemote()}
            data-testid="nimi-backup-reload-remote-button"
          >
            {busyAction === 'reload'
              ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              : <RefreshCw className="w-4 h-4" aria-hidden="true" />}
            <span>{reloadButtonLabel}</span>
          </button>
        )}
      </div>

      {feedback && (
        <p
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          data-testid="nimi-backup-feedback"
          className={`mt-3 text-xs ${feedback.kind === 'error' ? 'text-error' : 'text-success'}`}
        >
          {feedback.text}
        </p>
      )}
    </section>
  )
}
