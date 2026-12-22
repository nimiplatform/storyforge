import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Blob as StreamableBlob } from 'node:buffer'
import Dexie from 'dexie'
import {
  STORYFORGE_GUEST_DATABASE_NAME,
  StoryForgeDB,
  db,
  deleteStoryForgeDatabase,
  getActiveStoryForgeDbName,
  switchStoryForgeDatabase,
} from '../../src/lib/db/schema'
import { setNimiModeForTesting } from '../../src/lib/nimi/mode'
import {
  NIMI_REVOCATION_REASON_CODES,
  accountDatabaseNameForViewKey,
  attachToNimiShell,
  classifyNimiSlotPosture,
  discardGuestDrafts,
  importGuestDraftsToCurrentAccount,
  isNimiSlotPassivelyReady,
  isRevocationReasonCode,
  registerActiveNimiAIAbortController,
  resetNimiSessionForTesting,
  resolveStableViewKey,
  syncNowToNimiRuntime,
  useNimiSessionStore,
  waitForIdleNimiSessionLifecycleForTesting,
} from '../../src/lib/nimi/runtime-session'
import { useProjectStore } from '../../src/stores/project'
import { useChapterStore } from '../../src/stores/chapter'
import { buildEditorEntityReferences, findEditorEntityMatches } from '../../src/lib/editor/entity-reference'
import { exportProjectJSON, importProjectJSON, type ProjectExportData } from '../../src/lib/export/json-export'
import { createProjectJSONBlob, readProjectJSONFile } from '../../src/lib/export/json-file'
import '../../src/lib/export/registry-import'
import { seedCurrentProject } from '../helpers/current-workspace'
import { finalizeCurrentFixtureV1 } from '../helpers/current-resource-identity'
import { createFakeNimiRuntime, createFakeNimiShell } from './helpers/fake-runtime'

async function seedMinimalNovel(title: string, chapterContent: string, workspaceUid: string) {
  const now = Date.now()
  const projectId = await db.projects.add({
    workspaceUid,
    workspacePurpose: 'novel-studio',
    name: title,
    activeWorldId: null,
    activeWorkId: null,
    createdAt: now,
    updatedAt: now,
  } as any)
  const worldId = await db.worlds.add({
    projectId,
    identityKind: 'owned',
    code: 'w-main',
    name: `${title} World`,
    description: '',
    createdAt: now,
    updatedAt: now,
  } as any)
  const workId = await db.works.add({
    projectId,
    worldId,
    code: 'work-main',
    title,
    kind: 'novel',
    novelProfile: 'long',
    description: 'Guest draft',
    genres: [],
    status: 'drafting',
    currentWordCount: chapterContent.length,
    targetWordCount: 50000,
    createdAt: now,
    updatedAt: now,
  } as any)
  await db.projects.update(projectId, { activeWorldId: worldId, activeWorkId: workId })
  const outlineNodeId = await db.outlineNodes.add({
    projectId,
    worldId,
    workId,
    parentId: null,
    title: 'Chapter 1',
    summary: 'Opening',
    type: 'chapter',
    order: 0,
    createdAt: now,
    updatedAt: now,
  } as any)
  const chapterId = await db.chapters.add({
    projectId,
    worldId,
    workId,
    outlineNodeId,
    title: 'Chapter 1',
    content: chapterContent,
    wordCount: chapterContent.length,
    order: 0,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  } as any)
  return { projectId, worldId, workId, outlineNodeId, chapterId }
}

describe('Nimi guest-preview lifecycle & account isolation', () => {
  beforeEach(async () => {
    setNimiModeForTesting(true)
    resetNimiSessionForTesting()
    await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
    await db.delete()
    await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
  })

  afterEach(async () => {
    resetNimiSessionForTesting()
    setNimiModeForTesting(null)
    await deleteStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME).catch(() => {})
    for (const key of ['acct-alpha', 'acct-beta', 'web-1-1', 'web-2-1', 'connection-1', 'connection-2']) {
      const dbName = await accountDatabaseNameForViewKey(key)
      await Dexie.delete(dbName).catch(() => {})
    }
  })

  it('starts passively in isolated storyforge-guest without opening Nimi Center', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(shell.openCenterCalls).toHaveLength(0)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useNimiSessionStore.getState().syncStatus).toBe('local-guest')

    await seedMinimalNovel('Guest Novel', '<p>Offline guest prose</p>', 'uid-guest-1')
    const projects = await db.projects.toArray()
    expect(projects).toHaveLength(1)
    expect(projects[0]!.name).toBe('Guest Novel')
  })

  it('never silently merges guest drafts on sign-in; requires explicit one-time confirmation and preserves guest DB if commit fails', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    await seedMinimalNovel('Pre-Login Novel', '<p>Written while logged out</p>', 'uid-guest-prelogin')

    // Connect brand-new authenticated account A (empty remote storage -> throws APP_STORAGE_ENTRY_NOT_FOUND).
    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    const acctADbName = await accountDatabaseNameForViewKey('acct-alpha')
    expect(getActiveStoryForgeDbName()).toBe(acctADbName)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')

    // Account A must start EMPTY (guest drafts were NOT silently merged!).
    expect(await db.projects.count()).toBe(0)
    expect(useNimiSessionStore.getState().pendingGuestImport).toEqual({
      projectCount: 1,
      workCount: 1,
      chapterCount: 1,
      projectNames: ['Pre-Login Novel'],
    })

    // Simulate a commit failure during explicit import -> guest DB MUST NOT be deleted
    // AND account DB MUST be rolled back cleanly so neither retry duplicates nor Discard leaves debris!
    runtimeA.setAssetWriteHook(() => new Error('Simulated Runtime disconnect mid-import'))
    const failedImport = await importGuestDraftsToCurrentAccount()
    expect(failedImport.ok).toBe(false)
    expect(await Dexie.exists(STORYFORGE_GUEST_DATABASE_NAME)).toBe(true)
    expect(await db.projects.count()).toBe(0)
    expect(await db.chapters.count()).toBe(0)

    // Clear the injected error and retry directly (ZERO manual clear needed!) -> exact 1 project, no duplicates.
    runtimeA.setAssetWriteHook(null)
    const okImport = await importGuestDraftsToCurrentAccount()
    expect(okImport.ok).toBe(true)
    if (okImport.ok) {
      expect(okImport.importedProjects).toBe(1)
    }
    expect(useNimiSessionStore.getState().pendingGuestImport).toBeNull()
    expect(await db.projects.count()).toBe(1)
    expect(runtimeA.jsonDocs.has('library-index.json')).toBe(true)
    expect(await Dexie.exists(STORYFORGE_GUEST_DATABASE_NAME)).toBe(false)
  })

  it('rolls back non-empty account DB cleanly on failed guest import so Discard leaves zero debris and retry does not duplicate', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // 1. Seed a real canonical novel workspace on Account A and commit to Runtime.
    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()
    await useProjectStore.getState().createWorkspace({
      name: 'Account Existing Book',
      genres: ['fantasy'],
      description: 'Already committed',
      targetWordCount: 50000,
    })
    expect(await syncNowToNimiRuntime({ interactive: false })).toMatchObject({ ok: true })

    // 2. Sign out to guest and author a real guest novel workspace.
    shell.setScope(null)
    shell.emitDisconnected({ manual: true, retained: false })
    await waitForIdleNimiSessionLifecycleForTesting()
    await useProjectStore.getState().createWorkspace({
      name: 'Guest Extra Book',
      genres: ['scifi'],
      description: 'Drafted offline as guest',
      targetWordCount: 30000,
    })

    // 3. Reconnect Account A -> Account A hydrates with its 1 existing book and prompts for guest import.
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(await db.projects.count()).toBe(1)
    expect(useNimiSessionStore.getState().pendingGuestImport?.projectCount).toBe(1)

    // 4. Fail Runtime commit during guest import -> accountDb rolls back to ONLY 'Account Existing Book'!
    runtimeA.setAssetWriteHook(() => new Error('Simulated commit failure on non-empty account'))
    const failed = await importGuestDraftsToCurrentAccount()
    expect(failed.ok).toBe(false)
    expect(await Dexie.exists(STORYFORGE_GUEST_DATABASE_NAME)).toBe(true)
    const afterRollback = await db.projects.toArray()
    expect(afterRollback.map(p => p.name)).toEqual(['Account Existing Book'])

    // 5. Retry after clearing hook -> succeeds with exact 2 distinct novels (ZERO duplicates)!
    runtimeA.setAssetWriteHook(null)
    const retried = await importGuestDraftsToCurrentAccount()
    expect(retried).toEqual({ ok: true, importedProjects: 1 })
    const afterRetry = await db.projects.toArray()
    expect(afterRetry).toHaveLength(2)
    expect(afterRetry.some(p => p.name === 'Account Existing Book')).toBe(true)
    expect(afterRetry.some(p => p.name.startsWith('Guest Extra Book'))).toBe(true)
    expect(await Dexie.exists(STORYFORGE_GUEST_DATABASE_NAME)).toBe(false)
  }, 30_000)

  it('supports explicit discard of guest drafts without polluting authenticated account', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await seedMinimalNovel('Disposable Trial', '<p>Discard me</p>', 'uid-guest-discard')

    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope)
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(useNimiSessionStore.getState().pendingGuestImport?.projectCount).toBe(1)
    await discardGuestDrafts()
    expect(useNimiSessionStore.getState().pendingGuestImport).toBeNull()
    expect(await db.projects.count()).toBe(0)
    expect(await Dexie.exists(STORYFORGE_GUEST_DATABASE_NAME)).toBe(false)
  })

  it('preserves uncommitted edits on transient Web disconnect (nimi:disconnected retained:true -> nimi:scope-change scope:null)', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)

    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    const { chapterId } = await seedMinimalNovel('Retained Novel', '<p>Committed v1</p>', 'uid-retained')
    const initialCommit = await syncNowToNimiRuntime({ interactive: false })
    expect(initialCommit.ok).toBe(true)

    // Edit chapter locally so we have uncommitted changes
    await db.chapters.update(chapterId, { content: '<p>Uncommitted offline edit v2</p>' })
    expect(useNimiSessionStore.getState().hasUncommittedLocalChanges).toBe(true)

    // Real `<nimi-shell>` transient disconnect sequence:
    // 1. snapshot.webView retained with scope: null
    // 2. nimi:disconnected({ manual: false, retained: true })
    // 3. IMMEDIATELY nimi:scope-change({ scope: null, viewKey: 'acct-alpha' })
    shell.setScope(null, { retainWebView: true })
    shell.emitDisconnected({ manual: false, retained: true })
    shell.emitScopeChange({ scope: null, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    const acctADbName = await accountDatabaseNameForViewKey('acct-alpha')
    expect(getActiveStoryForgeDbName()).toBe(acctADbName)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('disconnected-retained')
    expect(useNimiSessionStore.getState().syncStatus).toBe('uncommitted-disconnected')
    expect(useNimiSessionStore.getState().hasUncommittedLocalChanges).toBe(true)

    // Uncommitted local edit MUST still be intact!
    const retainedChapter = await db.chapters.get(chapterId)
    expect(retainedChapter?.content).toBe('<p>Uncommitted offline edit v2</p>')

    // Reconnect same account -> automatically commits preserved local edit to Runtime!
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')
    expect(useNimiSessionStore.getState().syncStatus).toBe('synced')
    expect(useNimiSessionStore.getState().hasUncommittedLocalChanges).toBe(false)

    // If a transient hydration error ever left `connectionStatus: 'disconnected-retained'` while scope is active,
    // a subsequent successful sync MUST clear both `connectionStatus` and `lastError` cleanly.
    useNimiSessionStore.setState({
      connectionStatus: 'disconnected-retained',
      syncStatus: 'error',
      lastError: 'transient-hydration-error',
    })
    const recoveredSync = await syncNowToNimiRuntime({ interactive: false })
    expect(recoveredSync.ok).toBe(true)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')
    expect(useNimiSessionStore.getState().syncStatus).toBe('synced')
    expect(useNimiSessionStore.getState().lastError).toBeNull()

    // If a later disconnect occurs with `pendingRevocation: true` or cleared `webView`,
    // `scope-change({ scope: null })` MUST purge instead of misclassifying as retained!
    shell.setScope(null, { retainWebView: true })
    shell.emitDisconnected({ manual: false, retained: true })
    shell.setScope(null, { retainWebView: true, pendingRevocation: true })
    shell.emitScopeChange({ scope: null, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(await Dexie.exists(acctADbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
  })

  it('purges private working DB, resets Zustand stores, and aborts active AI on sign-out, revocation, and account switch', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)

    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    await seedMinimalNovel('Alice Secret Book', '<p>Top secret draft</p>', 'uid-alice-secret')
    await useProjectStore.getState().loadProjects()
    expect(useProjectStore.getState().projects).toHaveLength(1)
    expect(await syncNowToNimiRuntime({ interactive: false })).toMatchObject({ ok: true })

    const aiController = new AbortController()
    registerActiveNimiAIAbortController(aiController)

    // Switch directly to Account B -> Account A's DB must be purged and AI aborted!
    const acctADbName = await accountDatabaseNameForViewKey('acct-alpha')
    const runtimeB = createFakeNimiRuntime({ viewKey: 'acct-beta' })
    shell.setScope(runtimeB.scope, { displayName: 'Bob' })
    shell.emitScopeChange({ scope: runtimeB.scope, viewKey: 'acct-beta' })
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(aiController.signal.aborted).toBe(true)
    expect(await Dexie.exists(acctADbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(await accountDatabaseNameForViewKey('acct-beta'))
    expect(await db.projects.count()).toBe(0)
    expect(useProjectStore.getState().projects).toHaveLength(0)

    // Add Bob's novel and trigger nimi:revoked -> Bob's DB must be purged and return to guest!
    await seedMinimalNovel('Bob Book', '<p>Bob prose</p>', 'uid-bob-book')
    const bobAiController = new AbortController()
    registerActiveNimiAIAbortController(bobAiController)
    const acctBDbName = await accountDatabaseNameForViewKey('acct-beta')

    shell.emitRevoked('SESSION_REVOKED')
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(bobAiController.signal.aborted).toBe(true)
    expect(await Dexie.exists(acctBDbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useProjectStore.getState().projects).toHaveLength(0)
    expect(useChapterStore.getState().chapters).toHaveLength(0)
  })

  it('classifies NimiShellSlotState postures identically to @nimiplatform/app-shell (using isNimiSlotReady)', async () => {
    expect(classifyNimiSlotPosture(null)).toBe('unset')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: '', source: 'unset', posture: 'not-configured', ready: false,
    })).toBe('unset')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-unavailable', ready: false,
    })).toBe('blocked')
    // Retained transient-disconnect slot keeps configured posture but sets `ready: false` -> MUST be blocked!
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured', ready: false,
    })).toBe('blocked')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured', ready: true,
    })).toBe('ready')
    expect(classifyNimiSlotPosture({
      slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing',
      modelName: 'cloud-writer', source: 'cloud', posture: 'cloud-configured', ready: true,
    })).toBe('ready')

    const shell = createFakeNimiShell([
      {
        slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
        modelName: 'bge-local', source: 'local', posture: 'local-unavailable', ready: false,
      },
    ])
    attachToNimiShell(shell.element)
    const runtime = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtime.scope)
    shell.emitScopeChange({ scope: runtime.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    // `local-unavailable` must NOT be treated as passively ready!
    expect(isNimiSlotPassivelyReady('embedding')).toBe(false)

    // Switching posture to `local-configured` with `ready: true` makes it ready.
    shell.setSlotState({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured', ready: true,
    })
    expect(isNimiSlotPassivelyReady('embedding')).toBe(true)

    // Stale `ready: false` even with `local-configured` MUST immediately mark slot not ready!
    shell.setSlotState({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured', ready: false,
    })
    expect(isNimiSlotPassivelyReady('embedding')).toBe(false)
  })

  it('handles 0.27 scope-change retained/reason, explicit signed-out clearing revocation, and cross-account viewKey cleanup', async () => {
    const shell = createFakeNimiShell([
      {
        slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing',
        modelName: 'local-writer', source: 'local', posture: 'local-configured', ready: true,
      },
    ])
    attachToNimiShell(shell.element)

    // 1. Seed a stale orphaned foreign account DB (e.g., from an earlier unclean tab close)
    const staleForeignDbName = await accountDatabaseNameForViewKey('acct-stale-orphan')
    const orphanDb = new StoryForgeDB(staleForeignDbName)
    await orphanDb.open()
    orphanDb.close()
    expect(await Dexie.exists(staleForeignDbName)).toBe(true)

    // 2. Connect Account A -> orphaned foreign DB must be cleaned up automatically!
    const runtimeA = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha', retained: false, reason: 'connected' })
    await waitForIdleNimiSessionLifecycleForTesting()

    const acctADbName = await accountDatabaseNameForViewKey('acct-alpha')
    expect(await Dexie.exists(staleForeignDbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(acctADbName)
    await seedMinimalNovel('Alice Retained Draft', '<p>Uncommitted draft</p>', 'uid-alice-027')

    // 3. Transient disconnect (`retained: true, reason: 'transient-disconnect'`) preserves Account A DB
    //    while clearing live slot readiness.
    shell.setScope(null, { retainWebView: true })
    shell.emitDisconnected({ manual: false, retained: true })
    shell.emitScopeChange({ scope: null, viewKey: 'acct-alpha', retained: true, reason: 'transient-disconnect' })
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(getActiveStoryForgeDbName()).toBe(acctADbName)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('disconnected-retained')
    expect(useNimiSessionStore.getState().slots.writing?.ready).toBe(false)

    // 4. Explicit `signed-out` while disconnected (`retained: false, reason: 'signed-out'`)
    //    MUST purge Account A DB and clear `accountDisplayName` even without `nimi:disconnected`.
    shell.setScope(null, { runtimeReason: 'signed-out' })
    shell.emitScopeChange({ scope: null, viewKey: null, retained: false, reason: 'signed-out' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(await Dexie.exists(acctADbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()

    // 5. Revocation followed by explicit `signed-out` clearing revocation keeps guest state clean
    const runtimeB = createFakeNimiRuntime({ viewKey: 'acct-beta' })
    shell.setScope(runtimeB.scope, { displayName: 'Bob' })
    shell.emitScopeChange({ scope: runtimeB.scope, viewKey: 'acct-beta', retained: false, reason: 'connected' })
    await waitForIdleNimiSessionLifecycleForTesting()

    const acctBDbName = await accountDatabaseNameForViewKey('acct-beta')
    shell.emitRevoked('SESSION_REVOKED')
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(await Dexie.exists(acctBDbName)).toBe(false)

    // User clicks explicit Sign Out in Nimi Center to clear revocation lock:
    shell.setScope(null, { pendingRevocation: false, runtimeReason: 'signed-out' })
    shell.emitScopeChange({ scope: null, viewKey: null, retained: false, reason: 'signed-out' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()

    // 6. Cross-account `viewKey` change while disconnected (`session-changed`) immediately purges old account DB!
    shell.setScope(runtimeA.scope, { displayName: 'Alice' })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'acct-alpha', retained: false, reason: 'connected' })
    await waitForIdleNimiSessionLifecycleForTesting()
    shell.setScope(null, { retainWebView: true })
    shell.emitScopeChange({ scope: null, viewKey: 'acct-alpha', retained: true, reason: 'transient-disconnect' })
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(getActiveStoryForgeDbName()).toBe(acctADbName)

    shell.emitScopeChange({ scope: null, viewKey: 'acct-beta', retained: false, reason: 'session-changed' })
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(await Dexie.exists(acctADbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
  })

  it('preserves Hosted Web working DB and commits edits across distinct 0.27.0 keys (identity-1, web-1-1, connection-1 -> connection-2)', async () => {
    const shell = createFakeNimiShell([
      {
        slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing',
        modelName: 'local-writer', source: 'local', posture: 'local-configured', ready: true,
      },
    ])
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // 1. Initial Hosted Web connect with 3 DISTINCT 0.27.0 keys:
    //    identity.viewKey='identity-1', webView.viewKey='web-1-1', scope.viewKey='connection-1'.
    const runtimeA = createFakeNimiRuntime({ viewKey: 'connection-1' })
    shell.setScope(runtimeA.scope, {
      displayName: 'Alice',
      identityViewKey: 'identity-1',
      webViewKey: 'web-1-1',
    })
    expect(resolveStableViewKey('web-1-1', shell.element.snapshot, runtimeA.scope)).toBe('web-1-1')
    expect(resolveStableViewKey(undefined, shell.element.snapshot, runtimeA.scope)).toBe('web-1-1')
    // Emit both `nimi:scope-change` and same-tick `nimi:state-change` (exact real `<nimi-shell>` order).
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'web-1-1', retained: false, reason: 'connected' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    const webDbName = await accountDatabaseNameForViewKey('web-1-1')
    const conn1DbName = await accountDatabaseNameForViewKey('connection-1')
    expect(getActiveStoryForgeDbName()).toBe(webDbName)
    expect(await Dexie.exists(conn1DbName)).toBe(false)
    expect(useNimiSessionStore.getState().activeViewKey).toBe('web-1-1')
    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')

    const { chapterId } = await seedMinimalNovel('Web Reconnect Novel', '<p>Committed v1</p>', 'uid-web-reconnect')
    expect(await syncNowToNimiRuntime({ interactive: false })).toMatchObject({ ok: true })
    await db.chapters.update(chapterId, { content: '<p>Uncommitted draft across connection-1 -> connection-2</p>' })
    expect(useNimiSessionStore.getState().hasUncommittedLocalChanges).toBe(true)

    // 2. Transient Web disconnect: `scope: null`, `webView.viewKey` remains `'web-1-1'`, `identity.viewKey` remains `'identity-1'`.
    shell.setScope(null, {
      retainWebView: true,
      runtimeStatus: 'recovering',
      identityViewKey: 'identity-1',
      webViewKey: 'web-1-1',
    })
    shell.emitDisconnected({ manual: false, retained: true })
    shell.emitScopeChange({ scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(getActiveStoryForgeDbName()).toBe(webDbName)
    expect(useNimiSessionStore.getState().activeViewKey).toBe('web-1-1')
    expect(useNimiSessionStore.getState().connectionStatus).toBe('disconnected-retained')
    expect(useNimiSessionStore.getState().syncStatus).toBe('uncommitted-disconnected')
    expect(useNimiSessionStore.getState().slots.writing?.ready).toBe(false)
    expect((await db.chapters.get(chapterId))?.content).toBe('<p>Uncommitted draft across connection-1 -> connection-2</p>')

    // 3. Reconnect with rotated `scope.viewKey = 'connection-2'` while `webView.viewKey` stays `'web-1-1'`!
    const epochBeforeReconnect = useNimiSessionStore.getState().workspaceEpoch
    const nextConn = runtimeA.createNextConnectionScope('connection-2')
    shell.setScope(nextConn.scope, {
      displayName: 'Alice',
      identityViewKey: 'identity-1',
      webViewKey: 'web-1-1',
    })
    shell.setSlotState({
      slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing',
      modelName: 'local-writer', source: 'local', posture: 'local-configured', ready: true,
    })
    shell.emitScopeChange({ scope: nextConn.scope, viewKey: 'web-1-1', retained: false, reason: 'connected' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(getActiveStoryForgeDbName()).toBe(webDbName)
    expect(useNimiSessionStore.getState().activeViewKey).toBe('web-1-1')
    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')
    expect(useNimiSessionStore.getState().syncStatus).toBe('synced')
    expect(useNimiSessionStore.getState().hasUncommittedLocalChanges).toBe(false)
    // Same-account uncommitted reconnect MUST NOT purge DB or remount workspace!
    expect(useNimiSessionStore.getState().workspaceEpoch).toBe(epochBeforeReconnect)
    expect((await db.chapters.get(chapterId))?.content).toBe('<p>Uncommitted draft across connection-1 -> connection-2</p>')
  })

  it('keeps Desktop (webView: null) consistent across nimi:scope-change + same-tick nimi:state-change and purges on unavailable', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // Desktop session: `identity.viewKey = 'identity-1'`, `webView = null`, `scope.viewKey = 'connection-1'`.
    const desktopRuntime = createFakeNimiRuntime({ viewKey: 'connection-1' })
    shell.setScope(desktopRuntime.scope, {
      displayName: 'Desktop Alice',
      identityViewKey: 'identity-1',
      webViewKey: null,
    })
    expect(shell.element.snapshot.webView).toBeNull()
    expect(resolveStableViewKey('connection-1', shell.element.snapshot, desktopRuntime.scope)).toBe('connection-1')
    expect(resolveStableViewKey(undefined, shell.element.snapshot, desktopRuntime.scope)).toBe('connection-1')

    // Emit `nimi:scope-change` + same-tick `nimi:state-change` with `webView: null`.
    shell.emitScopeChange({ scope: desktopRuntime.scope, viewKey: 'connection-1', retained: false, reason: 'connected' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    const desktopDbName = await accountDatabaseNameForViewKey('connection-1')
    expect(getActiveStoryForgeDbName()).toBe(desktopDbName)
    expect(useNimiSessionStore.getState().activeViewKey).toBe('connection-1')
    expect(useNimiSessionStore.getState().connectionStatus).toBe('connected')
    expect(useNimiSessionStore.getState().accountDisplayName).toBe('Desktop Alice')

    // Desktop focus recheck emits `nimi:state-change` with `webView: null` and same `scope` -> zero churn!
    const epochBeforeFocus = useNimiSessionStore.getState().workspaceEpoch
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(getActiveStoryForgeDbName()).toBe(desktopDbName)
    expect(useNimiSessionStore.getState().workspaceEpoch).toBe(epochBeforeFocus)

    // Desktop session becomes unavailable (`webView: null`) -> immediately purges private DB (never retains).
    shell.setScope(null, {
      identityStatus: 'unavailable',
      runtimeStatus: 'unavailable',
    })
    shell.emitScopeChange({ scope: null, viewKey: null, retained: false, reason: 'session-changed' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(await Dexie.exists(desktopDbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()
  })

  it('handles nimi:state-change-only explicit signed-out after manual-disconnect and checks pendingRevocation + all 6 revocation reason codes FIRST', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // Part A: `manual-disconnect` (identity still signed-in, webView=null) -> then `nimi:state-change`-only explicit `signed-out`.
    const runtimeA = createFakeNimiRuntime({ viewKey: 'connection-1' })
    shell.setScope(runtimeA.scope, {
      displayName: 'Alice',
      identityViewKey: 'identity-1',
      webViewKey: 'web-1-1',
    })
    shell.emitScopeChange({ scope: runtimeA.scope, viewKey: 'web-1-1', retained: false, reason: 'connected' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()
    const webDbName = await accountDatabaseNameForViewKey('web-1-1')
    expect(getActiveStoryForgeDbName()).toBe(webDbName)

    shell.setScope(null, {
      keepSignedIn: true,
      displayName: 'Alice',
      identityViewKey: 'identity-1',
      runtimeStatus: 'disconnected',
      runtimeReason: 'manual-disconnect',
    })
    shell.emitScopeChange({ scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' })
    shell.emitDisconnected({ manual: true, retained: false })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(await Dexie.exists(webDbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')

    // Author a guest draft while disconnected, then click Sign Out in Nimi Center:
    // Because `_lastScope` & `_lastViewKey` are already null, `<nimi-shell>` emits ONLY `nimi:state-change`!
    await seedMinimalNovel('Guest After Manual Disconnect', '<p>Keep me on sign-out</p>', 'uid-guest-after-manual')
    const guestEpochBeforeSignOut = useNimiSessionStore.getState().workspaceEpoch
    shell.setScope(null, {
      identityStatus: 'signed-out',
      runtimeStatus: 'disconnected',
      runtimeReason: 'signed-out',
      pendingRevocation: false,
      issue: null,
    })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()
    expect(useNimiSessionStore.getState().revocationLatched).toBe(false)
    expect(useNimiSessionStore.getState().workspaceEpoch).toBe(guestEpochBeforeSignOut)
    expect(await db.projects.count()).toBe(1)

    // Part B: Verify ALL 6 `@nimiplatform/app-shell@0.27.0` revocation reason codes + `pendingRevocation` are checked FIRST,
    // latch revocation even if `identity.status === 'signed-out'`, and clear ONLY on clean explicit `signed-out` via `nimi:state-change`!
    const allSixReasonCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED',
    ] as const
    expect([...NIMI_REVOCATION_REASON_CODES].sort()).toEqual([...allSixReasonCodes].sort())

    for (const reasonCode of allSixReasonCodes) {
      expect(isRevocationReasonCode(reasonCode)).toBe(true)

      const rt = createFakeNimiRuntime({ viewKey: 'connection-1' })
      shell.setScope(rt.scope, {
        displayName: 'Bob',
        identityViewKey: 'identity-2',
        webViewKey: 'web-2-1',
      })
      shell.emitScopeChange({ scope: rt.scope, viewKey: 'web-2-1', retained: false, reason: 'connected' })
      shell.emitStateChange()
      await waitForIdleNimiSessionLifecycleForTesting()
      const web2DbName = await accountDatabaseNameForViewKey('web-2-1')
      expect(getActiveStoryForgeDbName()).toBe(web2DbName)
      expect(useNimiSessionStore.getState().revocationLatched).toBe(false)

      // Emit `nimi:state-change` carrying revocation `reasonCode` alongside `signed-out` -> revocation MUST win FIRST!
      shell.setScope(null, {
        identityStatus: 'signed-out',
        runtimeStatus: 'unavailable',
        runtimeReason: 'signed-out',
        pendingRevocation: false,
        issue: {
          area: 'runtime',
          message: `Revoked by ${reasonCode}`,
          reasonCode,
        },
      })
      shell.emitStateChange()
      await waitForIdleNimiSessionLifecycleForTesting()

      expect(await Dexie.exists(web2DbName)).toBe(false)
      expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
      expect(useNimiSessionStore.getState().revocationLatched).toBe(true)
      expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()

      // Failed server sign-out (`pendingRevocation: true` + `signed-out`) via `nimi:state-change`-only MUST keep latch!
      shell.setScope(null, {
        identityStatus: 'signed-out',
        runtimeStatus: 'disconnected',
        runtimeReason: 'signed-out',
        pendingRevocation: true,
        issue: null,
      })
      shell.emitStateChange()
      await waitForIdleNimiSessionLifecycleForTesting()
      expect(useNimiSessionStore.getState().revocationLatched).toBe(true)

      // Clean explicit `signed-out` (`pendingRevocation: false`, `issue: null`) via `nimi:state-change`-only clears latch & private state!
      shell.setScope(null, {
        identityStatus: 'signed-out',
        runtimeStatus: 'disconnected',
        runtimeReason: 'signed-out',
        pendingRevocation: false,
        issue: null,
      })
      shell.emitStateChange()
      await waitForIdleNimiSessionLifecycleForTesting()
      expect(useNimiSessionStore.getState().revocationLatched).toBe(false)
      expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()
      expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
    }
  })

  it('preserves revocation latch across same-tick unexpected sign-out until explicit runtime.reason="signed-out"', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    const rt = createFakeNimiRuntime({ viewKey: 'connection-1' })
    shell.setScope(rt.scope, {
      displayName: 'Charlie',
      identityViewKey: 'identity-3',
      webViewKey: 'web-3-1',
    })
    shell.emitScopeChange({ scope: rt.scope, viewKey: 'web-3-1', retained: false, reason: 'connected' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    const web3DbName = await accountDatabaseNameForViewKey('web-3-1')
    expect(getActiveStoryForgeDbName()).toBe(web3DbName)
    expect(useNimiSessionStore.getState().revocationLatched).toBe(false)

    // Exact @nimiplatform/app-shell@0.27.0 unexpected sign-out sequence in one synchronous tick:
    // 1) nimi:revoked  2) nimi:scope-change(reason: 'revoked')  3) nimi:state-change(identity: signed-out, runtime: disconnected, NO reason)
    shell.setScope(null, {
      identityStatus: 'signed-out',
      runtimeStatus: 'disconnected',
      runtimeReason: undefined,
      pendingRevocation: false,
      issue: null,
    })
    shell.emitRevoked({ reason: 'unexpected-sign-out' })
    shell.emitScopeChange({ scope: null, viewKey: null, retained: false, reason: 'revoked' })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()

    expect(await Dexie.exists(web3DbName)).toBe(false)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().revocationLatched).toBe(true)
    expect(useNimiSessionStore.getState().accountDisplayName).toBeNull()

    // Subsequent passive signed-out snapshot (still no runtime.reason === 'signed-out') MUST NOT clear latch.
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(useNimiSessionStore.getState().revocationLatched).toBe(true)

    // Only explicit `runtime.reason === 'signed-out'` clears the revocation latch.
    shell.setScope(null, {
      identityStatus: 'signed-out',
      runtimeStatus: 'disconnected',
      runtimeReason: 'signed-out',
      pendingRevocation: false,
      issue: null,
    })
    shell.emitStateChange()
    await waitForIdleNimiSessionLifecycleForTesting()
    expect(useNimiSessionStore.getState().revocationLatched).toBe(false)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')
  })

  it('preserves multi-paragraph prose, character references, and remapped character links across guest export -> re-import without sign-in', async () => {
    const shell = createFakeNimiShell()
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // Confirm pure guest mode with zero Nimi Center prompts.
    expect(shell.openCenterCalls).toHaveLength(0)
    expect(getActiveStoryForgeDbName()).toBe(STORYFORGE_GUEST_DATABASE_NAME)
    expect(useNimiSessionStore.getState().connectionStatus).toBe('guest-preview')

    const now = Date.now()
    const projectId = await seedCurrentProject({
      name: '青石古镇手稿',
      genres: ['mystery'],
      description: '访客模式下撰写并导出验证人物关联',
      targetWordCount: 50000,
      enableMultiWorld: false,
      createdAt: now,
      updatedAt: now,
    } as any) as number

    const worldGroupId = await db.worldGroups.add({
      projectId,
      name: '主世界',
      description: '青石古镇',
      type: 'primary',
      order: 0,
      createdAt: now,
      updatedAt: now,
    } as any) as number

    const charLinId = await db.characters.add({
      projectId,
      name: '林砚',
      roleWeight: 'main',
      moralAxis: 'good',
      orderAxis: 'neutral',
      homeWorldGroupId: worldGroupId,
      isCrossWorld: false,
      shortDescription: '古籍修复师',
      personality: '沉静敏锐',
      background: '出身青石古镇书斋',
      createdAt: now,
      updatedAt: now,
    } as any) as number

    const charSuId = await db.characters.add({
      projectId,
      name: '苏晴',
      roleWeight: 'secondary',
      moralAxis: 'good',
      orderAxis: 'lawful',
      homeWorldGroupId: worldGroupId,
      isCrossWorld: false,
      shortDescription: '旧档馆员',
      personality: '果断细致',
      background: '掌管镇志秘档',
      createdAt: now,
      updatedAt: now,
    } as any) as number

    await db.characterRelations.add({
      projectId,
      fromCharacterId: charLinId,
      toCharacterId: charSuId,
      relationType: 'ally',
      label: '搭档',
      description: '共同追查失落印信',
      isBidirectional: true,
      createdAt: now,
      updatedAt: now,
    } as any)

    const outlineNodeId = await db.outlineNodes.add({
      projectId,
      worldGroupId,
      parentId: null,
      type: 'chapter',
      title: '第一章 雨夜借卷',
      summary: '林砚与苏晴在书斋核对残页',
      order: 0,
      createdAt: now,
      updatedAt: now,
    } as any) as number

    await db.detailedOutlines.add({
      projectId,
      outlineNodeId,
      openingHook: '青铜印信重现',
      endingCliffhanger: '密档缺了最后一页',
      scenes: [
        {
          sceneId: 'scene-1',
          title: '书斋对证',
          summary: '林砚向苏晴展示残页',
          characterIds: [charLinId, charSuId],
          location: '青石书斋',
          conflict: '残页真伪难辨',
          pace: 'medium',
          estimatedWords: 1200,
          notes: '',
        },
      ],
      createdAt: now,
      updatedAt: now,
    } as any)

    const proseHtml = [
      '<p>雨点敲打青石屋檐，林砚将半卷泛黄残页摊在油灯下。</p>',
      '<p>苏晴推门而入，指尖停在残页末尾的印记上，低声提醒林砚不可外传。</p>',
    ].join('')
    await db.chapters.add({
      projectId,
      outlineNodeId,
      title: '第一章 雨夜借卷',
      content: proseHtml,
      wordCount: 54,
      status: 'draft',
      order: 0,
      notes: '',
      createdAt: now,
      updatedAt: now,
    } as any)

    await db.itemLedger.add({
      projectId,
      itemName: '青铜古印',
      heldByName: '林砚',
      characterId: charLinId,
      action: 'gain',
      quantity: 1,
      chapterId: null,
      chapterTitle: '第一章 雨夜借卷',
      createdAt: now,
      updatedAt: now,
    } as any)

    await finalizeCurrentFixtureV1(projectId)

    // Export project JSON Blob (guest download path) and re-import into a fresh workspace!
    const exported = await exportProjectJSON(projectId)
    const blob = createProjectJSONBlob(exported)
    const readable = new StreamableBlob([await blob.arrayBuffer()])
    const parsed = await readProjectJSONFile(readable as unknown as Blob) as ProjectExportData
    const importedProjectId = await importProjectJSON(parsed)

    expect(importedProjectId).not.toBe(projectId)
    expect(shell.openCenterCalls).toHaveLength(0)

    // 1. Verify multi-paragraph prose is preserved verbatim.
    const importedChapters = await db.chapters.where('projectId').equals(importedProjectId).toArray()
    expect(importedChapters).toHaveLength(1)
    expect(importedChapters[0]!.content).toBe(proseHtml)

    // 2. Verify characters exist with fresh remapped IDs in the imported project.
    const importedWorldGroups = await db.worldGroups.where('projectId').equals(importedProjectId).toArray()
    const importedCharacters = await db.characters.where('projectId').equals(importedProjectId).toArray()
    const importedLin = importedCharacters.find(c => c.name === '林砚')
    const importedSu = importedCharacters.find(c => c.name === '苏晴')
    expect(importedLin?.id).toBeDefined()
    expect(importedSu?.id).toBeDefined()
    expect(importedLin!.id).not.toBe(charLinId)
    expect(importedSu!.id).not.toBe(charSuId)
    expect(importedLin!.homeWorldGroupId).toBe(importedWorldGroups[0]!.id)
    expect(importedSu!.homeWorldGroupId).toBe(importedWorldGroups[0]!.id)

    // 3. Verify character relationship, detailed outline scene `characterIds`, and item `characterId`
    //    all point to the NEW remapped character IDs (zero stale source IDs!).
    const importedRelations = await db.characterRelations.where('projectId').equals(importedProjectId).toArray()
    expect(importedRelations).toHaveLength(1)
    expect(importedRelations[0]!.fromCharacterId).toBe(importedLin!.id)
    expect(importedRelations[0]!.toCharacterId).toBe(importedSu!.id)

    const importedDetailedOutlines = await db.detailedOutlines.where('projectId').equals(importedProjectId).toArray()
    expect(importedDetailedOutlines).toHaveLength(1)
    expect(importedDetailedOutlines[0]!.scenes[0]!.characterIds).toEqual([importedLin!.id, importedSu!.id])

    const importedItems = await db.itemLedger.where('projectId').equals(importedProjectId).toArray()
    expect(importedItems).toHaveLength(1)
    expect(importedItems[0]!.characterId).toBe(importedLin!.id)

    // 4. Verify TipTap inline entity references resolve BOTH characters in the re-imported prose paragraphs!
    const refs = buildEditorEntityReferences({
      characters: importedCharacters,
      itemEntries: importedItems,
      locations: [],
      codexCategories: [],
      codexEntries: [],
      worldGroupId: importedWorldGroups[0]!.id,
    })
    const plainProse = importedChapters[0]!.content.replace(/<[^>]+>/gu, '\n')
    const matches = findEditorEntityMatches(plainProse, refs)
    const matchedCharacterIds = matches
      .filter(m => m.reference.kind === 'character')
      .map(m => m.reference.id)
    expect(matchedCharacterIds).toEqual([
      `character:${importedLin!.id}`,
      `character:${importedSu!.id}`,
      `character:${importedLin!.id}`,
    ])
  })
})
