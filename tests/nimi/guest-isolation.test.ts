import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
  accountDatabaseNameForViewKey,
  attachToNimiShell,
  classifyNimiSlotPosture,
  discardGuestDrafts,
  importGuestDraftsToCurrentAccount,
  isNimiSlotPassivelyReady,
  registerActiveNimiAIAbortController,
  resetNimiSessionForTesting,
  syncNowToNimiRuntime,
  useNimiSessionStore,
  waitForIdleNimiSessionLifecycleForTesting,
} from '../../src/lib/nimi/runtime-session'
import { useProjectStore } from '../../src/stores/project'
import { useChapterStore } from '../../src/stores/chapter'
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
    const acctADb = await accountDatabaseNameForViewKey('acct-alpha')
    const acctBDb = await accountDatabaseNameForViewKey('acct-beta')
    await Dexie.delete(acctADb).catch(() => {})
    await Dexie.delete(acctBDb).catch(() => {})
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
  }, 20_000)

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

  it('classifies NimiShellSlotState postures identically to @nimiplatform/app-shell', async () => {
    expect(classifyNimiSlotPosture(null)).toBe('unset')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: '', source: 'unset', posture: 'not-configured',
    })).toBe('unset')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-unavailable',
    })).toBe('blocked')
    expect(classifyNimiSlotPosture({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured',
    })).toBe('ready')
    expect(classifyNimiSlotPosture({
      slotId: 'writing', capabilityContract: 'text.generate', label: 'Writing',
      modelName: 'cloud-writer', source: 'cloud', posture: 'cloud-configured',
    })).toBe('ready')

    const shell = createFakeNimiShell([
      {
        slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
        modelName: 'bge-local', source: 'local', posture: 'local-unavailable',
      },
    ])
    attachToNimiShell(shell.element)
    const runtime = createFakeNimiRuntime({ viewKey: 'acct-alpha' })
    shell.setScope(runtime.scope)
    shell.emitScopeChange({ scope: runtime.scope, viewKey: 'acct-alpha' })
    await waitForIdleNimiSessionLifecycleForTesting()

    // `local-unavailable` must NOT be treated as passively ready!
    expect(isNimiSlotPassivelyReady('embedding')).toBe(false)

    // Switching posture to `local-configured` makes it ready.
    shell.setSlotState({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured',
    })
    expect(isNimiSlotPassivelyReady('embedding')).toBe(true)
  })
})
