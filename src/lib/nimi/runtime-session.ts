import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeBlockedResult,
  type NimiShellElement,
  type NimiShellEvents,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell'
import Dexie from 'dexie'
import { create } from 'zustand'
import {
  abortAllActiveNimiAIOperations,
  classifyNimiSlotPosture,
  getActiveNimiScope,
  getAttachedNimiShell,
  getCachedNimiSlotState,
  isNimiSlotPassivelyReady,
  registerActiveNimiAIAbortController,
  resetNimiBridgeState,
  setActiveNimiScopeState,
  setAttachedNimiShellState,
  setCachedNimiSlotStates,
  updateCachedNimiSlotState,
  type NimiSlotAvailability,
} from './runtime-bridge-state'

export {
  abortAllActiveNimiAIOperations,
  classifyNimiSlotPosture,
  getActiveNimiScope,
  getAttachedNimiShell,
  getCachedNimiSlotState,
  isNimiSlotPassivelyReady,
  registerActiveNimiAIAbortController,
  type NimiSlotAvailability,
}
import {
  STORYFORGE_GUEST_DATABASE_NAME,
  StoryForgeDB,
  deleteStoryForgeDatabase,
  getActiveStoryForgeDb,
  getActiveStoryForgeDbName,
  subscribeStoryForgeDbMutations,
  switchStoryForgeDatabase,
} from '../db/schema'
import {
  captureNovelTablesSnapshot,
  clearAllNovelTables,
  commitNovelDatabaseToRuntime,
  copyNovelTablesVerbatim,
  createNimiStorageSyncTrackingState,
  hydrateNovelDatabaseFromRuntime,
  inspectGuestDatabase,
  isNimiStorageConflictError,
  restoreNovelTablesSnapshot,
  type GuestDraftSummary,
  type NimiStorageSyncTrackingState,
} from './managed-storage'
import { NIMI_NOVEL_TABLE_SET } from './novel-tables'
import { formatNimiFeatureLabel } from './feature-labels'
import { resetObservedNimiEmbeddingSpace } from '../ai/adapters/embedding-adapter'
import { useProjectStore } from '../../stores/project'
import { useChapterStore } from '../../stores/chapter'
import { usePromptStore } from '../../stores/prompt'
import { useWorkflowStore } from '../../stores/workflow'
import { useCharacterStore } from '../../stores/character'
import { useOutlineStore } from '../../stores/outline'
import { useWorldviewStore } from '../../stores/worldview'
import { useForeshadowStore } from '../../stores/foreshadow'
import { useNoteStore } from '../../stores/note'
import { useStoryArcStore } from '../../stores/story-arc'
import { useCodexStore } from '../../stores/codex'
import { useFactLedgerStore } from '../../stores/fact-ledger'
import { useKnowledgeLedgerStore } from '../../stores/knowledge-ledger'
import { useReviewResultStore } from '../../stores/review-result'
import { useCompanionStore } from '../../stores/companion'
import { useAIGenerationSessionStore } from '../../stores/ai-generation-session'

export type NimiConnectionStatus =
  | 'guest-preview'
  | 'hydrating'
  | 'connected'
  | 'disconnected-retained'

export type NimiSyncStatus =
  | 'local-guest'
  | 'synced'
  | 'dirty'
  | 'syncing'
  | 'uncommitted-disconnected'
  | 'conflict'
  | 'error'

export interface NimiStorageConflictDetails {
  readonly scopeKey: string
  readonly manifestPath: string
  readonly expectedSha256: string | null
  readonly detectedAt: number
}

export interface NimiSessionState {
  readonly connectionStatus: NimiConnectionStatus
  readonly syncStatus: NimiSyncStatus
  readonly activeDatabaseName: string
  readonly activeViewKey: string | null
  readonly accountDisplayName: string | null
  readonly hasUncommittedLocalChanges: boolean
  readonly lastSyncedAt: number | null
  readonly lastError: string | null
  readonly conflict: NimiStorageConflictDetails | null
  readonly pendingGuestImport: GuestDraftSummary | null
  readonly guestImportBusy: boolean
  readonly revocationLatched: boolean
  readonly slots: Record<string, NimiShellSlotState>
  /** Monotonic epoch incremented on account switch / sign-out / hydration so workspace UI remounts cleanly. */
  readonly workspaceEpoch: number
}

const INITIAL_SESSION_STATE: NimiSessionState = {
  connectionStatus: 'guest-preview',
  syncStatus: 'local-guest',
  activeDatabaseName: STORYFORGE_GUEST_DATABASE_NAME,
  activeViewKey: null,
  accountDisplayName: null,
  hasUncommittedLocalChanges: false,
  lastSyncedAt: null,
  lastError: null,
  conflict: null,
  pendingGuestImport: null,
  guestImportBusy: false,
  revocationLatched: false,
  slots: {},
  workspaceEpoch: 0,
}

export const useNimiSessionStore = create<NimiSessionState>(() => ({ ...INITIAL_SESSION_STATE }))

const DEBOUNCED_SYNC_DELAY_MS = 1200
const NIMI_ACCOUNT_DB_PATTERN = /^storyforge-nimi-[0-9a-f]{16}$/u

/**
 * Exact 6 revocation / pause reason codes defined by `@nimiplatform/app-shell@0.27.0`
 * (`REVOCATION_REASON_CODES` in `elements/nimi-shell.ts`).
 */
export const NIMI_REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
] as const)

let attachedShell: NimiShellElement | null = null
let activeScope: NimiAppScope | null = null
let activeAccountDbName: string | null = null
let activeViewKey: string | null = null
let retainedDisconnectViewKey: string | null = null
let revocationLatched = false
let initialized = false
let detachShellListeners: (() => void) | null = null
let unsubscribeDbMutations: (() => void) | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null
let serializedLifecycleQueue: Promise<void> = Promise.resolve()
const trackingState: NimiStorageSyncTrackingState = createNimiStorageSyncTrackingState()

function syncActiveScope(scope: NimiAppScope | null): void {
  activeScope = scope
  setActiveNimiScopeState(scope)
}

function syncAttachedShell(shell: NimiShellElement | null): void {
  attachedShell = shell
  setAttachedNimiShellState(shell)
}

function enqueueLifecycleTask<T>(task: () => Promise<T>): Promise<T> {
  const result = serializedLifecycleQueue.then(task, task)
  serializedLifecycleQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export async function accountDatabaseNameForViewKey(viewKey: string): Promise<string> {
  const encoded = new TextEncoder().encode(viewKey)
  const digest = await crypto.subtle.digest('SHA-256', encoded)
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  return `storyforge-nimi-${hex.slice(0, 16)}`
}

function clearTrackingState(): void {
  trackingState.bookManifestSha256.clear()
  trackingState.globalsManifestSha256 = null
  trackingState.uploadedImmutablePaths.clear()
}

async function cleanupForeignAccountDatabases(keepDbName: string | null): Promise<void> {
  try {
    const existingNames = await Dexie.getDatabaseNames()
    for (const name of existingNames) {
      if (NIMI_ACCOUNT_DB_PATTERN.test(name) && name !== keepDbName) {
        await deleteStoryForgeDatabase(name)
      }
    }
  } catch {
    // Best-effort cleanup when IndexedDB database enumeration is unavailable.
  }
}

/**
 * Unified `@nimiplatform/app-shell@0.27.0` view key resolution:
 * - Always resolves `eventViewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null`.
 * - On Hosted Web, `webView.viewKey` (`web-*-*`) remains stable across transient disconnects
 *   and reconnects even as `scope.viewKey` rotates (`connection-1 -> connection-2`).
 * - On Desktop (`webView === null`), falls back consistently to `scope.viewKey` (`connection-*`)
 *   across both `nimi:scope-change` and same-tick `nimi:state-change`.
 * - NEVER compares `scope.viewKey` against `webView.viewKey` or `identity.viewKey` (`identity-*`).
 */
export function resolveStableViewKey(
  eventViewKey: string | null | undefined,
  snapshot: NimiAppSessionSnapshot | null | undefined,
  scope: NimiAppScope | null | undefined,
): string | null {
  const effectiveScope = scope ?? (snapshot?.runtime.status === 'connected' ? snapshot.runtime.scope : null)
  return eventViewKey ?? snapshot?.webView?.viewKey ?? effectiveScope?.viewKey ?? null
}

export function isRevocationReasonCode(reasonCode: string | null | undefined): boolean {
  return typeof reasonCode === 'string' && NIMI_REVOCATION_REASON_CODES.has(reasonCode as never)
}

function isRevokedSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false
  return Boolean(snapshot.pendingRevocation) || isRevocationReasonCode(snapshot.issue?.reasonCode)
}

function isExplicitSignedOutSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false
  return (snapshot.runtime.status === 'disconnected' || snapshot.runtime.status === 'unavailable')
    && snapshot.runtime.reason === 'signed-out'
}

function isPassiveSignedOutSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false
  return snapshot.identity.status === 'signed-out' && !isExplicitSignedOutSnapshot(snapshot)
}

function clearPendingSyncTimer(): void {
  if (syncTimer !== null) {
    clearTimeout(syncTimer)
    syncTimer = null
  }
}

function resetInMemoryAuthoringStores(): void {
  try {
    useProjectStore.setState({ projects: [], currentProjectId: null, loading: false })
  } catch { /* ignore */ }
  try {
    useChapterStore.setState({ chapters: [], currentChapter: null, loading: false, loadedScope: null })
  } catch { /* ignore */ }
  try {
    useCharacterStore.setState({ characters: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useOutlineStore.setState({ nodes: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useWorldviewStore.setState({ worldview: null, loading: false } as never)
  } catch { /* ignore */ }
  try {
    useForeshadowStore.setState({ foreshadows: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useNoteStore.setState({ notes: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useStoryArcStore.setState({ storyArcs: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useCodexStore.setState({ categories: [], entries: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useFactLedgerStore.setState({ facts: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useKnowledgeLedgerStore.setState({ entries: [], loading: false } as never)
  } catch { /* ignore */ }
  try {
    useReviewResultStore.setState({ results: [], latest: null } as never)
  } catch { /* ignore */ }
  try {
    useCompanionStore.setState({ messages: [] } as never)
  } catch { /* ignore */ }
  try {
    useAIGenerationSessionStore.setState({ active: null } as never)
  } catch { /* ignore */ }
}

async function reloadCoreAuthoringStores(): Promise<void> {
  try {
    await usePromptStore.getState().init()
  } catch (error) {
    console.warn('[nimi-session] prompt store reload failed:', error)
  }
  try {
    await useWorkflowStore.getState().init()
  } catch (error) {
    console.warn('[nimi-session] workflow store reload failed:', error)
  }
  try {
    await useProjectStore.getState().loadProjects()
  } catch (error) {
    console.warn('[nimi-session] project store reload failed:', error)
  }
}

function readSlotSnapshotFromShell(shell: NimiShellElement): Record<string, NimiShellSlotState> {
  const next: Record<string, NimiShellSlotState> = {}
  try {
    for (const slot of shell.listSlotStates?.() ?? []) {
      next[slot.slotId] = slot
    }
  } catch {
    // Ignore if shell does not expose listSlotStates in minimal test doubles.
  }
  return next
}

function readAccountDisplayName(
  shell: NimiShellElement | null,
  snapshotOverride?: NimiAppSessionSnapshot | null,
): string | null {
  const identity = (snapshotOverride ?? shell?.snapshot)?.identity
  if (identity && identity.status === 'signed-in') {
    return identity.user?.displayName || identity.user?.handle || null
  }
  return null
}

function scheduleDebouncedSync(): void {
  if (!activeScope || !activeAccountDbName) return
  clearPendingSyncTimer()
  syncTimer = setTimeout(() => {
    syncTimer = null
    void syncNowToNimiRuntime({ interactive: false })
  }, DEBOUNCED_SYNC_DELAY_MS)
}

function handleDatabaseMutation(tableName: string, _operation: 'create' | 'update' | 'delete', databaseName: string): void {
  if (!NIMI_NOVEL_TABLE_SET.has(tableName)) return
  if (!activeAccountDbName || databaseName !== activeAccountDbName) {
    return
  }
  const live = activeScope !== null
  useNimiSessionStore.setState({
    hasUncommittedLocalChanges: true,
    syncStatus: live ? 'dirty' : 'uncommitted-disconnected',
  })
  if (live) {
    scheduleDebouncedSync()
  }
}

async function activateAccountScope(
  scope: NimiAppScope,
  preferredViewKey?: string | null,
): Promise<void> {
  const snapshot = getAttachedNimiShell()?.snapshot
  const nextViewKey = resolveStableViewKey(preferredViewKey, snapshot, scope)
  if (!nextViewKey) return
  const nextDbName = await accountDatabaseNameForViewKey(nextViewKey)
  const displayName = readAccountDisplayName(attachedShell, snapshot)

  // Case 1: Reconnecting to the SAME retained account after a transient Web disconnect
  // (e.g. `scope.viewKey` rotated `connection-1 -> connection-2` while `webView.viewKey` stayed `web-1-1`).
  if (activeViewKey === nextViewKey && activeAccountDbName === nextDbName) {
    syncActiveScope(scope)
    retainedDisconnectViewKey = null
    revocationLatched = false
    const hadUncommitted = useNimiSessionStore.getState().hasUncommittedLocalChanges
    const nextSlots = attachedShell ? readSlotSnapshotFromShell(attachedShell) : useNimiSessionStore.getState().slots
    setCachedNimiSlotStates(nextSlots)
    useNimiSessionStore.setState({
      connectionStatus: 'connected',
      accountDisplayName: displayName,
      lastError: null,
      revocationLatched: false,
      slots: nextSlots,
    })
    if (hadUncommitted) {
      await performRuntimeCommit(scope)
    } else {
      await hydrateNovelDatabaseFromRuntime(scope, getActiveStoryForgeDb(), trackingState)
      await reloadCoreAuthoringStores()
      useNimiSessionStore.setState(prev => ({
        syncStatus: 'synced',
        hasUncommittedLocalChanges: false,
        lastSyncedAt: Date.now(),
        revocationLatched: false,
        workspaceEpoch: prev.workspaceEpoch + 1,
      }))
    }
    return
  }

  // Case 2: Switching from a different previous authenticated account -> purge previous account DB first!
  if (activeAccountDbName && activeAccountDbName !== nextDbName) {
    abortAllActiveNimiAIOperations('Switching Nimi account')
    resetObservedNimiEmbeddingSpace()
    clearPendingSyncTimer()
    clearTrackingState()
    const previousDbName = activeAccountDbName
    resetInMemoryAuthoringStores()
    await switchStoryForgeDatabase(nextDbName, { open: true })
    await deleteStoryForgeDatabase(previousDbName)
  } else {
    clearTrackingState()
    await switchStoryForgeDatabase(nextDbName, { open: true })
  }
  await cleanupForeignAccountDatabases(nextDbName)

  syncActiveScope(scope)
  activeViewKey = nextViewKey
  activeAccountDbName = nextDbName
  retainedDisconnectViewKey = null
  revocationLatched = false
  const initialSlots = attachedShell ? readSlotSnapshotFromShell(attachedShell) : {}
  setCachedNimiSlotStates(initialSlots)

  useNimiSessionStore.setState({
    connectionStatus: 'hydrating',
    syncStatus: 'syncing',
    activeDatabaseName: nextDbName,
    activeViewKey: nextViewKey,
    accountDisplayName: displayName,
    hasUncommittedLocalChanges: false,
    lastSyncedAt: null,
    lastError: null,
    conflict: null,
    pendingGuestImport: null,
    revocationLatched: false,
    slots: initialSlots,
  })

  try {
    resetInMemoryAuthoringStores()
    await hydrateNovelDatabaseFromRuntime(scope, getActiveStoryForgeDb(), trackingState)
    await reloadCoreAuthoringStores()

    // Inspect isolated guest DB (`storyforge-guest`) for unimported local drafts.
    // NEVER silently merge guest data into an authenticated Nimi account!
    const guestSummary = await inspectGuestDatabase(STORYFORGE_GUEST_DATABASE_NAME)
    const pendingGuestImport = guestSummary.projectCount > 0 ? guestSummary : null

    useNimiSessionStore.setState(prev => ({
      connectionStatus: 'connected',
      syncStatus: 'synced',
      activeDatabaseName: nextDbName,
      activeViewKey: nextViewKey,
      accountDisplayName: displayName,
      hasUncommittedLocalChanges: false,
      lastSyncedAt: Date.now(),
      lastError: null,
      conflict: null,
      pendingGuestImport,
      revocationLatched: false,
      workspaceEpoch: prev.workspaceEpoch + 1,
    }))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    useNimiSessionStore.setState({
      connectionStatus: 'disconnected-retained',
      syncStatus: 'error',
      lastError: message,
    })
  }
}

async function purgeAccountAndReturnToGuest(
  reason: string,
  options: { readonly keepRevocationLatch?: boolean } = {},
): Promise<void> {
  const nextRevocationLatched = Boolean(options.keepRevocationLatch)
  revocationLatched = nextRevocationLatched
  abortAllActiveNimiAIOperations(reason)
  resetObservedNimiEmbeddingSpace()
  clearPendingSyncTimer()

  const previousDbName = activeAccountDbName
  const hadPrivateWorkspace = Boolean(
    previousDbName
    || activeViewKey
    || retainedDisconnectViewKey
    || activeScope
    || getActiveStoryForgeDbName() !== STORYFORGE_GUEST_DATABASE_NAME,
  )
  syncActiveScope(null)
  activeViewKey = null
  activeAccountDbName = null
  retainedDisconnectViewKey = null
  clearTrackingState()

  const nextSlots = attachedShell ? readSlotSnapshotFromShell(attachedShell) : {}
  setCachedNimiSlotStates(nextSlots)

  if (!hadPrivateWorkspace) {
    await cleanupForeignAccountDatabases(null)
    useNimiSessionStore.setState({
      connectionStatus: 'guest-preview',
      syncStatus: 'local-guest',
      activeDatabaseName: getActiveStoryForgeDbName(),
      activeViewKey: null,
      accountDisplayName: null,
      hasUncommittedLocalChanges: false,
      lastSyncedAt: null,
      lastError: null,
      conflict: null,
      pendingGuestImport: null,
      guestImportBusy: false,
      revocationLatched: nextRevocationLatched,
      slots: nextSlots,
    })
    return
  }

  resetInMemoryAuthoringStores()
  await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
  if (previousDbName && previousDbName !== STORYFORGE_GUEST_DATABASE_NAME) {
    await deleteStoryForgeDatabase(previousDbName)
  }
  await cleanupForeignAccountDatabases(null)
  await reloadCoreAuthoringStores()

  useNimiSessionStore.setState(prev => ({
    ...INITIAL_SESSION_STATE,
    activeDatabaseName: getActiveStoryForgeDbName(),
    revocationLatched: nextRevocationLatched,
    slots: nextSlots,
    workspaceEpoch: prev.workspaceEpoch + 1,
  }))
}

async function performRuntimeCommit(scope: NimiAppScope): Promise<
  | { readonly ok: true; readonly committedBooks: number; readonly indexSizeBytes: number }
  | { readonly ok: false; readonly blocked?: false; readonly conflict?: boolean; readonly error: string }
> {
  if (!activeAccountDbName) {
    return { ok: false, error: 'No authenticated Nimi account workspace is active.' }
  }

  useNimiSessionStore.setState({ syncStatus: 'syncing', lastError: null })
  try {
    const result = await commitNovelDatabaseToRuntime(scope, getActiveStoryForgeDb(), trackingState)
    useNimiSessionStore.setState(prev => ({
      connectionStatus: activeScope === scope ? 'connected' : prev.connectionStatus,
      syncStatus: 'synced',
      hasUncommittedLocalChanges: false,
      lastSyncedAt: Date.now(),
      lastError: null,
      conflict: null,
    }))
    return { ok: true, committedBooks: result.committedBooks, indexSizeBytes: result.indexSizeBytes }
  } catch (error) {
    if (isNimiStorageConflictError(error)) {
      useNimiSessionStore.setState({
        syncStatus: 'conflict',
        hasUncommittedLocalChanges: true,
        lastError: error.message,
        conflict: {
          scopeKey: error.scopeKey,
          manifestPath: error.manifestPath,
          expectedSha256: error.expectedSha256,
          detectedAt: Date.now(),
        },
      })
      return { ok: false, conflict: true, error: error.message }
    }
    const message = error instanceof Error ? error.message : String(error)
    const disconnected = activeScope === null || scope.signal.aborted
    useNimiSessionStore.setState({
      syncStatus: disconnected ? 'uncommitted-disconnected' : 'error',
      hasUncommittedLocalChanges: true,
      lastError: message,
    })
    return { ok: false, error: message }
  }
}

export type NimiSyncTriggerResult =
  | { readonly ok: true; readonly committedBooks: number; readonly indexSizeBytes: number }
  | { readonly ok: false; readonly blocked: true; readonly gate: NimiRequireRuntimeBlockedResult }
  | { readonly ok: false; readonly blocked?: false; readonly conflict?: boolean; readonly error: string }

/**
 * Commits the active Nimi account database to Runtime `storage` + `storage.assets`.
 *
 * When `interactive: true` (user explicitly clicked "同步到 Nimi PC"), invokes
 * `requireNimiRuntime({ feature: 'library.sync', action: 'storage' })` so a guest user
 * is guided into Nimi Center without showing a red error toast.
 */
export async function syncNowToNimiRuntime(options?: {
  readonly interactive?: boolean
}): Promise<NimiSyncTriggerResult> {
  clearPendingSyncTimer()

  if (!activeScope) {
    if (!options?.interactive) {
      if (activeAccountDbName) {
        useNimiSessionStore.setState({
          hasUncommittedLocalChanges: true,
          syncStatus: 'uncommitted-disconnected',
        })
      }
      return { ok: false, error: 'Nimi Runtime is currently disconnected.' }
    }

    const gate = await requireNimiRuntime({
      feature: formatNimiFeatureLabel('library.sync'),
      action: 'storage',
    })
    if (isNimiConnectionRequiredResult(gate)) {
      return { ok: false, blocked: true, gate }
    }
    await enqueueLifecycleTask(() => activateAccountScope(gate.scope))
  }

  return enqueueLifecycleTask(async () => {
    if (!activeScope) {
      return { ok: false, error: 'Nimi Runtime disconnected before commit started.' }
    }
    return performRuntimeCommit(activeScope)
  })
}

/**
 * Resolves a remote storage conflict by discarding uncommitted local edits and
 * reloading the latest committed snapshot from Nimi Runtime.
 */
export async function reloadLibraryFromNimiRuntime(): Promise<{ readonly ok: boolean; readonly error?: string }> {
  return enqueueLifecycleTask(async () => {
    if (!activeScope) {
      return { ok: false, error: 'Nimi Runtime is disconnected.' }
    }
    try {
      await hydrateNovelDatabaseFromRuntime(activeScope, getActiveStoryForgeDb(), trackingState)
      await reloadCoreAuthoringStores()
      useNimiSessionStore.setState(prev => ({
        connectionStatus: activeScope ? 'connected' : prev.connectionStatus,
        syncStatus: 'synced',
        hasUncommittedLocalChanges: false,
        lastSyncedAt: Date.now(),
        lastError: null,
        conflict: null,
        workspaceEpoch: prev.workspaceEpoch + 1,
      }))
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      useNimiSessionStore.setState({ syncStatus: 'error', lastError: message })
      return { ok: false, error: message }
    }
  })
}

/**
 * Explicit user-confirmed one-time import of pre-login guest drafts (`storyforge-guest`)
 * into the currently connected Nimi account library.
 *
 * SAFETY: Never deletes `storyforge-guest` until the Runtime commit succeeds!
 */
export async function importGuestDraftsToCurrentAccount(): Promise<
  | { readonly ok: true; readonly importedProjects: number }
  | { readonly ok: false; readonly blocked?: boolean; readonly error?: string }
> {
  let scope = activeScope
  if (!scope) {
    const gate = await requireNimiRuntime({
      feature: formatNimiFeatureLabel('library.guest-import'),
      action: 'storage',
    })
    if (isNimiConnectionRequiredResult(gate)) {
      return { ok: false, blocked: true }
    }
    scope = gate.scope
    await enqueueLifecycleTask(() => activateAccountScope(gate.scope))
  }

  return enqueueLifecycleTask(async () => {
    const currentScope = activeScope
    const targetDbName = activeAccountDbName
    if (!currentScope || !targetDbName) {
      return { ok: false, error: 'Not connected to an authenticated Nimi account.' }
    }

    useNimiSessionStore.setState({ guestImportBusy: true, lastError: null })
    const preImportHadUncommitted = useNimiSessionStore.getState().hasUncommittedLocalChanges
    let existingAccountProjects = 0
    let preImportSnapshot: Map<string, unknown[]> | null = null
    let accountDbMutated = false

    const rollbackAccountDb = async () => {
      if (!accountDbMutated) return
      if (getActiveStoryForgeDbName() !== targetDbName) {
        await switchStoryForgeDatabase(targetDbName, { open: true })
      }
      const targetDb = getActiveStoryForgeDb()
      if (preImportSnapshot) {
        await restoreNovelTablesSnapshot(targetDb, preImportSnapshot)
      } else {
        await clearAllNovelTables(targetDb)
      }
      await reloadCoreAuthoringStores()
    }

    try {
      const guestSummary = await inspectGuestDatabase(STORYFORGE_GUEST_DATABASE_NAME)
      if (guestSummary.projectCount === 0) {
        useNimiSessionStore.setState({ pendingGuestImport: null, guestImportBusy: false })
        return { ok: true, importedProjects: 0 }
      }

      const accountDb = getActiveStoryForgeDb()
      existingAccountProjects = await accountDb.projects.count()
      if (existingAccountProjects > 0) {
        preImportSnapshot = await captureNovelTablesSnapshot(accountDb)
      }
      let importedProjects = 0

      if (existingAccountProjects === 0) {
        // Brand-new empty Nimi account: copy the frozen 80 novel tables verbatim
        // (preserving original local IDs and same-project checkpoints).
        const guestDb = new StoryForgeDB(STORYFORGE_GUEST_DATABASE_NAME)
        try {
          await guestDb.open()
          accountDbMutated = true
          importedProjects = await copyNovelTablesVerbatim(guestDb, accountDb)
        } finally {
          guestDb.close()
        }
      } else {
        // Account already has novels: export each guest project cleanly via StoryForge's
        // canonical JSON exporter and import into the account DB with fresh remapped IDs.
        const { exportProjectJSON, importProjectJSON } = await import('../export/json-export')
        const exportedSnapshots: unknown[] = []
        await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
        try {
          const guestProjects = await getActiveStoryForgeDb().projects.toArray()
          for (const project of guestProjects) {
            if (typeof project.id === 'number') {
              exportedSnapshots.push(await exportProjectJSON(project.id))
            }
          }
        } finally {
          await switchStoryForgeDatabase(targetDbName, { open: true })
        }

        accountDbMutated = true
        for (const payload of exportedSnapshots) {
          await importProjectJSON(payload)
          importedProjects += 1
        }
      }

      // CRITICAL: Commit to Nimi Runtime BEFORE deleting `storyforge-guest`!
      // If commit fails (disconnect/conflict), roll back `accountDb` so neither retry
      // duplicates novels nor Discard leaves half-imported debris in `accountDb`.
      const commitResult = await performRuntimeCommit(currentScope)
      if (!commitResult.ok) {
        await rollbackAccountDb()
        useNimiSessionStore.setState({
          guestImportBusy: false,
          hasUncommittedLocalChanges: preImportHadUncommitted,
        })
        return { ok: false, error: commitResult.error }
      }

      await deleteStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME)
      await reloadCoreAuthoringStores()
      useNimiSessionStore.setState(prev => ({
        pendingGuestImport: null,
        guestImportBusy: false,
        workspaceEpoch: prev.workspaceEpoch + 1,
      }))
      return { ok: true, importedProjects }
    } catch (error) {
      await rollbackAccountDb().catch((rollbackError) => {
        console.warn('[nimi-session] failed to roll back account DB after guest import error:', rollbackError)
      })
      const message = error instanceof Error ? error.message : String(error)
      useNimiSessionStore.setState({
        guestImportBusy: false,
        hasUncommittedLocalChanges: preImportHadUncommitted,
        syncStatus: activeScope ? 'error' : 'uncommitted-disconnected',
        lastError: message,
      })
      return { ok: false, error: message }
    }
  })
}

export async function discardGuestDrafts(): Promise<void> {
  await enqueueLifecycleTask(async () => {
    if (getActiveStoryForgeDbName() !== STORYFORGE_GUEST_DATABASE_NAME) {
      await deleteStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME)
    }
    useNimiSessionStore.setState({ pendingGuestImport: null })
  })
}

/**
 * Attaches passive event listeners to a `<nimi-shell>` element.
 * NEVER prompts sign-in or calls `requireNimiRuntime()` passively.
 */
export function attachToNimiShell(shell: NimiShellElement): () => void {
  if (detachShellListeners) {
    detachShellListeners()
    detachShellListeners = null
  }
  syncAttachedShell(shell)

  if (!unsubscribeDbMutations) {
    unsubscribeDbMutations = subscribeStoryForgeDbMutations(handleDatabaseMutation)
  }

  const snapSlots = readSlotSnapshotFromShell(shell)
  setCachedNimiSlotStates(snapSlots)
  useNimiSessionStore.setState({
    slots: snapSlots,
  })

  const onDisconnected = (event: NimiShellEvents['nimi:disconnected']) => {
    const detail = event.detail ?? { manual: false, retained: false }
    const snapshot = shell.snapshot
    const snapshotRevoked = isRevokedSnapshot(snapshot)
    const snapshotSignedOut = !snapshotRevoked && isExplicitSignedOutSnapshot(snapshot)
    const snapshotPassiveSignedOut = !snapshotRevoked && isPassiveSignedOutSnapshot(snapshot)
    const nextSlots = readSlotSnapshotFromShell(shell)
    setCachedNimiSlotStates(nextSlots)

    // Check revocation FIRST (`pendingRevocation` + all 6 `@nimiplatform/app-shell@0.27.0` reason codes).
    if (snapshotRevoked) {
      revocationLatched = true
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched: true,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi access revoked', { keepRevocationLatch: true }),
      )
      return
    }

    if (detail.retained && !detail.manual && !snapshotSignedOut && !snapshotPassiveSignedOut && (!snapshot || Boolean(snapshot.webView))) {
      // Transient Web disconnect (`web-app-connection-view`): retain active working DB
      // and preserve uncommitted drafts instead of purging or switching back to guest!
      retainedDisconnectViewKey = activeViewKey ?? resolveStableViewKey(null, snapshot, null)
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState(prev => ({
        connectionStatus: prev.activeViewKey ? 'disconnected-retained' : 'guest-preview',
        syncStatus: prev.hasUncommittedLocalChanges || prev.syncStatus === 'syncing'
          ? 'uncommitted-disconnected'
          : prev.syncStatus,
        slots: nextSlots,
      }))
      return
    }

    retainedDisconnectViewKey = null
    syncActiveScope(null)
    clearPendingSyncTimer()
    const keepRevocationLatch = !snapshotSignedOut && revocationLatched
    if (snapshotSignedOut) {
      revocationLatched = false
    }
    // Explicit sign-out, manual disconnect, or non-retained teardown: purge private working DB & stores immediately.
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest(
        snapshotSignedOut
          ? 'User signed out of Nimi'
          : detail.manual
            ? 'User disconnected Nimi'
            : 'Nimi session ended',
        { keepRevocationLatch },
      ),
    )
  }

  const onScopeChange = (event: NimiShellEvents['nimi:scope-change']) => {
    const detail = event.detail
    const snapshot = shell.snapshot
    const nextScope = detail?.scope ?? null
    const nextViewKey = resolveStableViewKey(detail?.viewKey, snapshot, nextScope)
    const reason = detail?.reason
    const explicitRetained = typeof detail?.retained === 'boolean' ? detail.retained : null

    if (nextScope) {
      if (isRevokedSnapshot(snapshot)) {
        revocationLatched = true
        retainedDisconnectViewKey = null
        syncActiveScope(null)
        clearPendingSyncTimer()
        useNimiSessionStore.setState({ revocationLatched: true, accountDisplayName: null })
        void enqueueLifecycleTask(() =>
          purgeAccountAndReturnToGuest('Nimi access revoked', { keepRevocationLatch: true }),
        )
        return
      }
      revocationLatched = false
      void enqueueLifecycleTask(() => activateAccountScope(nextScope, nextViewKey))
      return
    }

    const nextSlots = readSlotSnapshotFromShell(shell)
    setCachedNimiSlotStates(nextSlots)

    // 1. Check revocation FIRST (`reason === 'revoked'`, `snapshot.pendingRevocation`, or any
    //    of the 6 `@nimiplatform/app-shell@0.27.0` revocation reason codes) BEFORE `signed-out`.
    if (reason === 'revoked' || isRevokedSnapshot(snapshot)) {
      revocationLatched = true
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched: true,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi access revoked', { keepRevocationLatch: true }),
      )
      return
    }

    // 2. Clean explicit `signed-out`: clears revocation latch and purges all private state.
    if (reason === 'signed-out' || isExplicitSignedOutSnapshot(snapshot)) {
      revocationLatched = false
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched: false,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('User signed out of Nimi', { keepRevocationLatch: false }),
      )
      return
    }

    // 2b. Passive/unexpected `signed-out` (no `runtime.reason === 'signed-out'`): purge private
    //     state and disallow retention, while preserving any active `revocationLatched`.
    if (isPassiveSignedOutSnapshot(snapshot)) {
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi session ended', { keepRevocationLatch: revocationLatched }),
      )
      return
    }

    const viewKeyChanged = Boolean(activeViewKey && nextViewKey && nextViewKey !== activeViewKey)
    const snapshotUnavailable = snapshot?.identity.status === 'unavailable' || snapshot?.runtime.status === 'unavailable'

    // 3. Any explicit non-retaining reason (`manual-disconnect`, `session-changed`), explicit
    //    `retained: false`, cross-account `viewKey`, or unavailable snapshot MUST purge immediately.
    const explicitPurge =
      explicitRetained === false
      || reason === 'manual-disconnect'
      || reason === 'session-changed'
      || viewKeyChanged
      || snapshotUnavailable

    if (explicitPurge) {
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      const purgeReason =
        reason === 'manual-disconnect'
          ? 'User disconnected Nimi'
          : viewKeyChanged || reason === 'session-changed'
            ? 'Nimi account changed'
            : snapshotUnavailable
              ? 'Nimi session unavailable'
              : 'Nimi scope cleared'
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest(purgeReason, { keepRevocationLatch: revocationLatched }),
      )
      return
    }

    // 4. Transient Web disconnect (`retained: true`, `reason: 'transient-disconnect'`):
    //    preserve active account working DB and uncommitted drafts until reconnect.
    //    Desktop (`webView === null`) is NEVER treated as retained disconnect.
    const snapshotAllowsRetained = !snapshot || (
      !isRevokedSnapshot(snapshot)
      && !isExplicitSignedOutSnapshot(snapshot)
      && !isPassiveSignedOutSnapshot(snapshot)
      && Boolean(snapshot.webView)
    )
    const retainedViewKey = retainedDisconnectViewKey ?? resolveStableViewKey(null, snapshot, null)
    const isRetainedDisconnect = Boolean(
      activeViewKey
      && (nextViewKey === null || nextViewKey === activeViewKey)
      && snapshotAllowsRetained
      && (
        explicitRetained === true
        || reason === 'transient-disconnect'
        || (retainedViewKey === activeViewKey && (retainedDisconnectViewKey === activeViewKey || Boolean(snapshot?.webView)))
      ),
    )

    if (isRetainedDisconnect) {
      retainedDisconnectViewKey = activeViewKey
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState(prev => ({
        connectionStatus: 'disconnected-retained',
        syncStatus: prev.hasUncommittedLocalChanges || prev.syncStatus === 'syncing'
          ? 'uncommitted-disconnected'
          : prev.syncStatus,
        slots: nextSlots,
      }))
      return
    }

    retainedDisconnectViewKey = null
    syncActiveScope(null)
    clearPendingSyncTimer()
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest('Nimi scope cleared', { keepRevocationLatch: revocationLatched }),
    )
  }

  const onRevoked = () => {
    revocationLatched = true
    retainedDisconnectViewKey = null
    syncActiveScope(null)
    clearPendingSyncTimer()
    useNimiSessionStore.setState({
      revocationLatched: true,
      accountDisplayName: null,
    })
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest('Nimi access revoked', { keepRevocationLatch: true }),
    )
  }

  const onSlotChange = (event: NimiShellEvents['nimi:slot-change']) => {
    const detail = event.detail
    if (!detail?.slotId || !detail.slot) return
    if (detail.slotId === 'embedding') {
      resetObservedNimiEmbeddingSpace()
    }
    updateCachedNimiSlotState(detail.slotId, detail.slot)
    useNimiSessionStore.setState(prev => ({
      slots: { ...prev.slots, [detail.slotId]: detail.slot },
    }))
  }

  const onStateChange = (event: NimiShellEvents['nimi:state-change']) => {
    const snapshot = event?.detail?.snapshot ?? shell.snapshot
    const nextSlots = readSlotSnapshotFromShell(shell)
    setCachedNimiSlotStates(nextSlots)

    // 1. Check revocation FIRST (`pendingRevocation` + all 6 `@nimiplatform/app-shell@0.27.0`
    //    revocation reason codes) BEFORE explicit `signed-out`.
    if (isRevokedSnapshot(snapshot)) {
      revocationLatched = true
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched: true,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi access revoked', { keepRevocationLatch: true }),
      )
      return
    }

    // 2. Explicit `signed-out` (`runtime.reason === 'signed-out'`, including `nimi:state-change`-only
    //    transitions after `manual-disconnect` or `revoked`, where `nimi:scope-change` does not
    //    re-fire because `scope` and `viewKey` are already `null`):
    //    clears revocation latch and purges any remaining private state / foreign DBs.
    if (isExplicitSignedOutSnapshot(snapshot)) {
      revocationLatched = false
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched: false,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('User signed out of Nimi', { keepRevocationLatch: false }),
      )
      return
    }

    // 2b. Passive/unexpected `signed-out` (`identity.status === 'signed-out'` WITHOUT
    //     `runtime.reason === 'signed-out'`): e.g. same-tick `nimi:state-change` following
    //     `nimi:revoked` + `nimi:scope-change(reason: 'revoked')` on unexpected sign-out.
    //     MUST preserve `revocationLatched` while purging any active/retained private state.
    if (isPassiveSignedOutSnapshot(snapshot)) {
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      useNimiSessionStore.setState({
        revocationLatched,
        accountDisplayName: null,
        slots: nextSlots,
      })
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi session ended', { keepRevocationLatch: revocationLatched }),
      )
      return
    }

    // 3. Explicit manual disconnect or unavailable session -> purge private state immediately.
    const isManualDisconnect =
      snapshot?.runtime.status === 'disconnected' && snapshot.runtime.reason === 'manual-disconnect'
    const isUnavailable =
      snapshot?.identity.status === 'unavailable' || snapshot?.runtime.status === 'unavailable'
    if (isManualDisconnect || isUnavailable) {
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      const purgeReason = isManualDisconnect ? 'User disconnected Nimi' : 'Nimi session unavailable'
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest(purgeReason, { keepRevocationLatch: revocationLatched }),
      )
      return
    }

    // 4. Unified stable viewKey comparison (Desktop `webView === null` resolves `scope.viewKey`,
    //    Web resolves `webView.viewKey`, NEVER compared against `identity.viewKey`).
    const connectedScope = snapshot?.runtime.status === 'connected' ? snapshot.runtime.scope : null
    const snapshotViewKey = resolveStableViewKey(undefined, snapshot, connectedScope)
    if (
      activeViewKey
      && snapshotViewKey
      && snapshotViewKey !== activeViewKey
      && snapshot?.runtime.status !== 'connected'
    ) {
      retainedDisconnectViewKey = null
      syncActiveScope(null)
      clearPendingSyncTimer()
      void enqueueLifecycleTask(() =>
        purgeAccountAndReturnToGuest('Nimi account changed', { keepRevocationLatch: false }),
      )
      return
    }

    if (connectedScope) {
      revocationLatched = false
    }
    const displayName = readAccountDisplayName(shell, snapshot)
    useNimiSessionStore.setState(prev => ({
      revocationLatched,
      accountDisplayName: connectedScope || snapshot?.webView ? (displayName ?? prev.accountDisplayName) : null,
      slots: nextSlots,
    }))
  }

  shell.addEventListener('nimi:disconnected', onDisconnected as EventListener)
  shell.addEventListener('nimi:scope-change', onScopeChange as EventListener)
  shell.addEventListener('nimi:revoked', onRevoked as EventListener)
  shell.addEventListener('nimi:slot-change', onSlotChange as EventListener)
  shell.addEventListener('nimi:state-change', onStateChange as EventListener)

  // Passive initial check: if the shell is ALREADY connected (e.g. Desktop managed-web launch
  // or returning signed-in Hosted Web tab), hydrate without opening Nimi Center.
  // Check revocation FIRST before signed-out / connected states.
  const initialSnapshot = shell.snapshot
  if (isRevokedSnapshot(initialSnapshot)) {
    revocationLatched = true
    useNimiSessionStore.setState({ revocationLatched: true, accountDisplayName: null })
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest('Revoked at startup', { keepRevocationLatch: true }),
    )
  } else if (shell.scope) {
    const initialViewKey = resolveStableViewKey(undefined, initialSnapshot, shell.scope)
    void enqueueLifecycleTask(() => activateAccountScope(shell.scope!, initialViewKey))
  } else if (isExplicitSignedOutSnapshot(initialSnapshot) && !initialSnapshot?.webView) {
    revocationLatched = false
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest('Signed out at startup', { keepRevocationLatch: false }),
    )
  } else if (isPassiveSignedOutSnapshot(initialSnapshot) && !initialSnapshot?.webView) {
    void enqueueLifecycleTask(() =>
      purgeAccountAndReturnToGuest('Signed out at startup', { keepRevocationLatch: revocationLatched }),
    )
  }

  const detach = () => {
    shell.removeEventListener('nimi:disconnected', onDisconnected as EventListener)
    shell.removeEventListener('nimi:scope-change', onScopeChange as EventListener)
    shell.removeEventListener('nimi:revoked', onRevoked as EventListener)
    shell.removeEventListener('nimi:slot-change', onSlotChange as EventListener)
    shell.removeEventListener('nimi:state-change', onStateChange as EventListener)
    if (attachedShell === shell) {
      syncAttachedShell(null)
    }
  }
  detachShellListeners = detach
  return detach
}

/**
 * Starts passive Nimi shell session observation on startup.
 * Guaranteed to never open Nimi Center or trigger sign-in on cold guest visits.
 */
export async function initNimiRuntimeSession(): Promise<void> {
  if (initialized) return
  initialized = true
  try {
    const shell = await waitForNimiShell({ timeoutMs: 8000 })
    attachToNimiShell(shell)
  } catch (error) {
    console.warn('[nimi-session] <nimi-shell> not available at startup; staying in local guest mode:', error)
  }
}

export async function waitForIdleNimiSessionLifecycleForTesting(): Promise<void> {
  await serializedLifecycleQueue
}

export function resetNimiSessionForTesting(): void {
  abortAllActiveNimiAIOperations('Test reset')
  clearPendingSyncTimer()
  if (detachShellListeners) {
    detachShellListeners()
    detachShellListeners = null
  }
  if (unsubscribeDbMutations) {
    unsubscribeDbMutations()
    unsubscribeDbMutations = null
  }
  resetNimiBridgeState()
  attachedShell = null
  activeScope = null
  activeAccountDbName = null
  activeViewKey = null
  retainedDisconnectViewKey = null
  revocationLatched = false
  initialized = false
  serializedLifecycleQueue = Promise.resolve()
  trackingState.bookManifestSha256.clear()
  trackingState.globalsManifestSha256 = null
  trackingState.uploadedImmutablePaths.clear()
  useNimiSessionStore.setState({ ...INITIAL_SESSION_STATE })
}

export function getNimiStorageTrackingStateForTesting(): NimiStorageSyncTrackingState {
  return trackingState
}
