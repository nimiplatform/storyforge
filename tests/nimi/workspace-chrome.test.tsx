import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  syncNowMock,
  reloadLibraryMock,
  importGuestMock,
  discardGuestMock,
} = vi.hoisted(() => ({
  syncNowMock: vi.fn(),
  reloadLibraryMock: vi.fn(),
  importGuestMock: vi.fn(),
  discardGuestMock: vi.fn(),
}))

vi.mock('../../src/lib/nimi/runtime-session', async () => {
  const actual = await vi.importActual<typeof import('../../src/lib/nimi/runtime-session')>(
    '../../src/lib/nimi/runtime-session',
  )
  return {
    ...actual,
    syncNowToNimiRuntime: syncNowMock,
    reloadLibraryFromNimiRuntime: reloadLibraryMock,
    importGuestDraftsToCurrentAccount: importGuestMock,
    discardGuestDrafts: discardGuestMock,
  }
})

import NimiWorkspaceBanner from '../../src/components/nimi/NimiWorkspaceBanner'
import NimiStorageBackupCard from '../../src/components/nimi/NimiStorageBackupCard'
import DataManagementPanel from '../../src/components/data/DataManagementPanel'
import { HomeBackup } from '../../src/components/home/HomeTools'
import { DialogProvider } from '../../src/components/shared/Dialog'
import { ToastProvider } from '../../src/components/shared/Toast'
import { setNimiModeForTesting } from '../../src/lib/nimi/mode'
import {
  resetNimiSessionForTesting,
  useNimiSessionStore,
  type NimiSessionState,
} from '../../src/lib/nimi/runtime-session'
import type { HomeData } from '../../src/components/home/useHomeData'
import type { Project } from '../../src/lib/types'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mounted: Array<{ host: HTMLDivElement; root: Root }> = []

async function mountComponent(element: React.ReactElement): Promise<HTMLDivElement> {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  mounted.push({ host, root })
  await act(async () => {
    root.render(element)
  })
  return host
}

function setSessionState(patch: Partial<NimiSessionState>): void {
  useNimiSessionStore.setState(patch)
}

function createEmptyHomeData(): HomeData {
  return {
    projects: [],
    worlds: [],
    works: [],
    rows: [],
    runs: [],
    imports: [],
    releases: [],
    products: [],
  }
}

describe('Nimi non-intrusive chrome: NimiWorkspaceBanner & Data & Backup card', () => {
  beforeEach(() => {
    setNimiModeForTesting(true)
    resetNimiSessionForTesting()
    syncNowMock.mockReset()
    reloadLibraryMock.mockReset()
    importGuestMock.mockReset()
    discardGuestMock.mockReset()
  })

  afterEach(async () => {
    while (mounted.length > 0) {
      const item = mounted.pop()!
      await act(async () => item.root.unmount())
      item.host.remove()
    }
    resetNimiSessionForTesting()
    setNimiModeForTesting(null)
  })

  it('returns null (0px intrusion) in normal guest mode and all normal connected/hydrating/syncing/dirty states', async () => {
    const host = await mountComponent(createElement(NimiWorkspaceBanner))

    // 1. Default guest-preview
    expect(host.innerHTML).toBe('')
    expect(host.querySelector('[data-testid="nimi-workspace-banner"]')).toBeNull()

    // 2. Normal connected & synced
    await act(async () => {
      setSessionState({
        connectionStatus: 'connected',
        syncStatus: 'synced',
        accountDisplayName: 'Alice',
        hasUncommittedLocalChanges: false,
        conflict: null,
        lastError: null,
        pendingGuestImport: null,
      })
    })
    expect(host.innerHTML).toBe('')

    // 3. Hydrating
    await act(async () => {
      setSessionState({
        connectionStatus: 'hydrating',
        syncStatus: 'syncing',
      })
    })
    expect(host.innerHTML).toBe('')

    // 4. Connected & syncing
    await act(async () => {
      setSessionState({
        connectionStatus: 'connected',
        syncStatus: 'syncing',
      })
    })
    expect(host.innerHTML).toBe('')

    // 5. Connected & dirty (pending debounced commit)
    await act(async () => {
      setSessionState({
        connectionStatus: 'connected',
        syncStatus: 'dirty',
        hasUncommittedLocalChanges: true,
      })
    })
    expect(host.innerHTML).toBe('')

    // 6. Transient disconnect with NO uncommitted edits (<nimi-shell> owns transient reconnect notices)
    await act(async () => {
      setSessionState({
        connectionStatus: 'disconnected-retained',
        syncStatus: 'synced',
        hasUncommittedLocalChanges: false,
      })
    })
    expect(host.innerHTML).toBe('')
  })

  it('renders one-time pendingGuestImport banner and dismissible importNotice feedback without persistent status bar', async () => {
    setSessionState({
      connectionStatus: 'connected',
      syncStatus: 'synced',
      pendingGuestImport: {
        projectCount: 2,
        workCount: 2,
        chapterCount: 5,
        projectNames: ['Draft A', 'Draft B'],
      },
    })
    importGuestMock.mockImplementationOnce(async () => {
      setSessionState({ pendingGuestImport: null })
      return { ok: true, importedProjects: 2 }
    })

    const host = await mountComponent(createElement(NimiWorkspaceBanner))
    expect(host.querySelector('[data-testid="nimi-workspace-banner"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="nimi-guest-import-banner"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="nimi-storage-alert"]')).toBeNull()

    const confirmButton = host.querySelector<HTMLButtonElement>('[data-testid="nimi-guest-import-confirm"]')!
    await act(async () => {
      confirmButton.click()
    })

    expect(importGuestMock).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[data-testid="nimi-guest-import-banner"]')).toBeNull()
    expect(host.querySelector('[data-testid="nimi-import-notice"]')).not.toBeNull()

    const dismissButton = host.querySelector<HTMLButtonElement>('[data-testid="nimi-import-notice-dismiss"]')!
    await act(async () => {
      dismissButton.click()
    })
    expect(host.innerHTML).toBe('')
  })

  it('supports discarding pendingGuestImport cleanly', async () => {
    setSessionState({
      connectionStatus: 'connected',
      syncStatus: 'synced',
      pendingGuestImport: {
        projectCount: 1,
        workCount: 1,
        chapterCount: 1,
        projectNames: ['Guest Trial'],
      },
    })
    discardGuestMock.mockImplementationOnce(async () => {
      setSessionState({ pendingGuestImport: null })
    })

    const host = await mountComponent(createElement(NimiWorkspaceBanner))
    const discardButton = host.querySelector<HTMLButtonElement>('[data-testid="nimi-guest-import-discard"]')!
    await act(async () => {
      discardButton.click()
    })

    expect(discardGuestMock).toHaveBeenCalledTimes(1)
    expect(host.innerHTML).toBe('')
  })

  it('renders actionable storage alert on conflict, error, and uncommitted-disconnected states', async () => {
    const host = await mountComponent(createElement(NimiWorkspaceBanner))

    // 1. Conflict state -> shows storage alert + Reload remote + Retry sync
    await act(async () => {
      setSessionState({
        connectionStatus: 'connected',
        syncStatus: 'conflict',
        hasUncommittedLocalChanges: true,
        conflict: {
          scopeKey: 'book-1',
          manifestPath: 'books/book-1/manifest.json',
          expectedSha256: 'abc123',
          detectedAt: Date.now(),
        },
      })
    })
    expect(host.querySelector('[data-testid="nimi-storage-alert"]')).not.toBeNull()
    const reloadButton = host.querySelector<HTMLButtonElement>('[data-testid="nimi-reload-remote-button"]')
    expect(reloadButton).not.toBeNull()
    reloadLibraryMock.mockResolvedValueOnce({ ok: true })
    await act(async () => {
      reloadButton!.click()
    })
    expect(reloadLibraryMock).toHaveBeenCalledTimes(1)

    // 2. Sync error state -> shows storage alert with error text, no duplicate notice bar
    await act(async () => {
      setSessionState({
        connectionStatus: 'connected',
        syncStatus: 'error',
        conflict: null,
        hasUncommittedLocalChanges: true,
        lastError: 'Storage quota exceeded',
      })
    })
    expect(host.querySelector('[data-testid="nimi-storage-alert"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="nimi-storage-status"]')?.textContent).toContain('Storage quota exceeded')
    expect(host.querySelector('[data-testid="nimi-reload-remote-button"]')).toBeNull()
    expect(host.querySelector('[data-testid="nimi-import-notice"]')).toBeNull()

    syncNowMock.mockResolvedValueOnce({ ok: false, error: 'Storage quota exceeded' })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="nimi-sync-button"]')!.click()
    })
    expect(syncNowMock).toHaveBeenCalledWith({ interactive: true })
    expect(host.querySelector('[data-testid="nimi-import-notice"]')).toBeNull()

    // 3. Uncommitted-disconnected state -> shows alert with Reconnect & sync action
    await act(async () => {
      setSessionState({
        connectionStatus: 'disconnected-retained',
        syncStatus: 'uncommitted-disconnected',
        hasUncommittedLocalChanges: true,
        lastError: null,
      })
    })
    expect(host.querySelector('[data-testid="nimi-storage-alert"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="nimi-sync-button"]')).not.toBeNull()

    // 4. Disconnected-retained with hasUncommittedLocalChanges even if syncStatus is dirty -> still alerts
    await act(async () => {
      setSessionState({
        connectionStatus: 'disconnected-retained',
        syncStatus: 'dirty',
        hasUncommittedLocalChanges: true,
      })
    })
    expect(host.querySelector('[data-testid="nimi-storage-alert"]')).not.toBeNull()
  })

  it('renders native NimiStorageBackupCard in Data & Backup (HomeBackup) with manual sync and conflict reload actions', async () => {
    setSessionState({
      connectionStatus: 'connected',
      syncStatus: 'synced',
      accountDisplayName: 'Alice',
      lastSyncedAt: Date.UTC(2026, 5, 1, 12, 0, 0),
    })

    const host = await mountComponent(
      createElement(
        DialogProvider,
        null,
        createElement(HomeBackup, {
          data: createEmptyHomeData(),
          projectId: 0,
          open: async () => {},
        }),
      ),
    )

    const card = host.querySelector('[data-testid="nimi-storage-backup-card"]')
    expect(card).not.toBeNull()
    expect(card!.querySelector('[data-testid="nimi-backup-storage-status"]')?.textContent).toContain('Alice')
    expect(card!.querySelector('[data-testid="nimi-backup-reload-remote-button"]')).toBeNull()

    // Trigger manual sync
    syncNowMock.mockResolvedValueOnce({ ok: true, committedBooks: 1, indexSizeBytes: 512 })
    await act(async () => {
      card!.querySelector<HTMLButtonElement>('[data-testid="nimi-backup-sync-button"]')!.click()
    })
    expect(syncNowMock).toHaveBeenCalledWith({ interactive: true })
    expect(card!.querySelector('[data-testid="nimi-backup-feedback"]')?.getAttribute('role')).toBe('status')

    // Activate conflict -> Reload remote button appears and invokes reloadLibraryFromNimiRuntime
    await act(async () => {
      setSessionState({
        syncStatus: 'conflict',
        conflict: {
          scopeKey: 'book-2',
          manifestPath: 'books/book-2/manifest.json',
          expectedSha256: 'deadbeef',
          detectedAt: Date.now(),
        },
      })
    })
    const reloadButton = card!.querySelector<HTMLButtonElement>('[data-testid="nimi-backup-reload-remote-button"]')
    expect(reloadButton).not.toBeNull()
    reloadLibraryMock.mockResolvedValueOnce({ ok: true })
    await act(async () => {
      reloadButton!.click()
    })
    expect(reloadLibraryMock).toHaveBeenCalledTimes(1)
  })

  it('renders panel variant cleanly and omits card in HomeBackup when Nimi mode is disabled', async () => {
    setSessionState({
      connectionStatus: 'guest-preview',
      syncStatus: 'local-guest',
    })
    const panelHost = await mountComponent(createElement(NimiStorageBackupCard, { variant: 'panel' }))
    expect(panelHost.querySelector('[data-testid="nimi-storage-backup-card"]')).not.toBeNull()

    // Blocked guest sync delegates to Nimi Center without showing an error feedback message
    syncNowMock.mockResolvedValueOnce({
      ok: false,
      blocked: true,
      gate: { ok: false, reason: 'signed-out', reasonCode: 'NIMI_CONNECTION_REQUIRED', prompted: true },
    })
    await act(async () => {
      panelHost.querySelector<HTMLButtonElement>('[data-testid="nimi-backup-sync-button"]')!.click()
    })
    expect(panelHost.querySelector('[data-testid="nimi-backup-feedback"]')).toBeNull()

    // Non-Nimi mode: HomeBackup must not render NimiStorageBackupCard
    setNimiModeForTesting(false)
    const nonNimiHost = await mountComponent(
      createElement(
        DialogProvider,
        null,
        createElement(HomeBackup, {
          data: createEmptyHomeData(),
          projectId: 0,
          open: async () => {},
        }),
      ),
    )
    expect(nonNimiHost.querySelector('[data-testid="nimi-storage-backup-card"]')).toBeNull()
  })

  it('mounts NimiStorageBackupCard inside standalone DataManagementPanel in Nimi mode without duplicating when embedded in HomeBackup', async () => {
    const stubProject = {
      id: 1,
      workspaceUid: 'ws-test-backup-card',
      workspacePurpose: 'novel-studio',
      name: 'Test Novel',
      activeWorldId: null,
      activeWorkId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as unknown as Project

    const standaloneHost = await mountComponent(
      createElement(
        MemoryRouter,
        null,
        createElement(
          ToastProvider,
          null,
          createElement(
            DialogProvider,
            null,
            createElement(DataManagementPanel, { project: stubProject }),
          ),
        ),
      ),
    )
    expect(standaloneHost.querySelectorAll('[data-testid="nimi-storage-backup-card"]')).toHaveLength(1)

    const embeddedHost = await mountComponent(
      createElement(
        MemoryRouter,
        null,
        createElement(
          ToastProvider,
          null,
          createElement(
            DialogProvider,
            null,
            createElement(DataManagementPanel, { project: stubProject, embeddedInHomeBackup: true }),
          ),
        ),
      ),
    )
    expect(embeddedHost.querySelectorAll('[data-testid="nimi-storage-backup-card"]')).toHaveLength(0)

    setNimiModeForTesting(false)
    const nonNimiPanelHost = await mountComponent(
      createElement(
        MemoryRouter,
        null,
        createElement(
          ToastProvider,
          null,
          createElement(
            DialogProvider,
            null,
            createElement(DataManagementPanel, { project: stubProject }),
          ),
        ),
      ),
    )
    expect(nonNimiPanelHost.querySelectorAll('[data-testid="nimi-storage-backup-card"]')).toHaveLength(0)
  })
})
