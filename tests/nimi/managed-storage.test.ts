import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { STORYFORGE_STORES, StoryForgeDB } from '../../src/lib/db/schema'
import {
  NIMI_EXCLUDED_NON_NOVEL_TABLES,
  NIMI_NOVEL_ALL_TABLES,
  assertFrozenNovelTablePartition,
} from '../../src/lib/nimi/novel-tables'
import {
  NIMI_LIBRARY_INDEX_PATH,
  NimiStorageConflictError,
  bookManifestPathForUid,
  commitNovelDatabaseToRuntime,
  createNimiStorageSyncTrackingState,
  hydrateNovelDatabaseFromRuntime,
  isStorageConflictCause,
  isStorageNotFoundError,
} from '../../src/lib/nimi/managed-storage'
import { createFakeNimiRuntime } from './helpers/fake-runtime'

const TEST_DB_A = 'storyforge-test-managed-a'
const TEST_DB_B = 'storyforge-test-managed-b'

describe('Nimi Runtime managed storage (Dexie v22 novel subset)', () => {
  let dbA: StoryForgeDB
  let dbB: StoryForgeDB

  beforeEach(async () => {
    await Dexie.delete(TEST_DB_A).catch(() => {})
    await Dexie.delete(TEST_DB_B).catch(() => {})
    dbA = new StoryForgeDB(TEST_DB_A)
    dbB = new StoryForgeDB(TEST_DB_B)
    await dbA.open()
    await dbB.open()
  })

  afterEach(async () => {
    dbA.close()
    dbB.close()
    await Dexie.delete(TEST_DB_A).catch(() => {})
    await Dexie.delete(TEST_DB_B).catch(() => {})
  })

  it('freezes an exact disjoint partition of all 141 Dexie v22 tables (80 novel + 61 excluded)', () => {
    expect(() => assertFrozenNovelTablePartition()).not.toThrow()
    expect(NIMI_NOVEL_ALL_TABLES.length).toBe(80)
    expect(NIMI_EXCLUDED_NON_NOVEL_TABLES.length).toBe(61)
    expect(NIMI_NOVEL_ALL_TABLES.length + NIMI_EXCLUDED_NON_NOVEL_TABLES.length).toBe(
      Object.keys(STORYFORGE_STORES).length,
    )
    expect(NIMI_EXCLUDED_NON_NOVEL_TABLES).toContain('screenplayScenes')
    expect(NIMI_EXCLUDED_NON_NOVEL_TABLES).toContain('comicPages')
    expect(NIMI_EXCLUDED_NON_NOVEL_TABLES).toContain('ttrpgRulePacks')
    expect(NIMI_EXCLUDED_NON_NOVEL_TABLES).toContain('workspaceDeletionReceipts')
    expect(NIMI_NOVEL_ALL_TABLES).toContain('chapters')
    expect(NIMI_NOVEL_ALL_TABLES).toContain('agentRunCheckpoints')
    expect(NIMI_NOVEL_ALL_TABLES).toContain('knowledgeLedger')
  })

  it('handles brand-new user APP_STORAGE_ENTRY_NOT_FOUND cleanly and fails closed on non-404 errors', async () => {
    const runtime = createFakeNimiRuntime()
    const tracking = createNimiStorageSyncTrackingState()

    const fresh = await hydrateNovelDatabaseFromRuntime(runtime.scope, dbA, tracking)
    expect(fresh.isNewAccount).toBe(true)
    expect(fresh.hydratedBooks).toBe(0)

    runtime.setStorageReadError(() => Object.assign(new Error('Disk I/O fault'), { reasonCode: 'STORAGE_IO_ERROR' }))
    await expect(hydrateNovelDatabaseFromRuntime(runtime.scope, dbA, tracking)).rejects.toThrow('Disk I/O fault')
  })

  it('persists >256 KiB chapter and >16 MiB total novel assets while keeping library-index.json <4 KiB, excluding non-novel tables', async () => {
    const runtime = createFakeNimiRuntime()
    const trackingA = createNimiStorageSyncTrackingState()
    const now = Date.now()

    const projectId = await dbA.projects.add({
      workspaceUid: 'ws-scale-epic',
      workspacePurpose: 'novel-studio',
      name: 'Million Word Epic',
      activeWorldId: 1,
      activeWorkId: 1,
      createdAt: now,
      updatedAt: now,
    } as any)

    // 1. Add a >300 KiB single chapter (exceeds 256 KiB JSON storage cap!).
    const largeChapterText = `<p>${'玄象山河星辰大海'.repeat(15_000)}</p>` // ~360 KiB UTF-8
    expect(Buffer.byteLength(largeChapterText, 'utf8')).toBeGreaterThan(256 * 1024)
    const ch1Id = await dbA.chapters.add({
      projectId,
      worldId: 1,
      workId: 1,
      outlineNodeId: 1,
      title: 'Chapter 1 (Oversized)',
      content: largeChapterText,
      wordCount: 120_000,
      order: 0,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    } as any)

    // 2. Add 17 MiB across distinct chapters + binary media blob to exceed the 16 MiB JSON storage partition limit!
    for (let i = 0; i < 17; i += 1) {
      const uniqueChunk = `<p>ch-${i}-${String(i).padStart(4, '0')}-${'A'.repeat(1_050_000)}</p>`
      await dbA.chapters.add({
        projectId,
        worldId: 1,
        workId: 1,
        outlineNodeId: i + 2,
        title: `Chapter ${i + 2}`,
        content: uniqueChunk,
        wordCount: 1_050_000,
        order: i + 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      } as any)
    }

    // Add a binary media blob object (ArrayBuffer)
    const binaryBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])
    await dbA.mediaBlobObjects.add({
      projectId,
      worldId: 1,
      workId: 1,
      contentHash: 'abc123',
      mimeType: 'image/png',
      byteSize: binaryBytes.byteLength,
      backend: 'indexeddb',
      storageState: 'ready',
      data: binaryBytes.buffer.slice(0),
      opfsPath: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    } as any)

    // Add a non-novel table row (screenplayScenes) -> MUST NEVER be persisted to Runtime!
    await dbA.screenplayScenes.add({
      projectId,
      workId: 1,
      adaptationProjectId: 99,
      stableKey: 'scene-1',
      episodeNumber: 1,
      sceneNumber: 1,
      order: 0,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    } as any)

    const committed = await commitNovelDatabaseToRuntime(runtime.scope, dbA, trackingA)
    expect(committed.committedBooks).toBe(1)
    expect(committed.indexSizeBytes).toBeLessThan(4 * 1024)
    expect(runtime.totalJsonStorageBytes()).toBeLessThan(4 * 1024)
    expect(runtime.totalAssetBytes()).toBeGreaterThan(16 * 1024 * 1024)
    expect(runtime.jsonDocs.has(NIMI_LIBRARY_INDEX_PATH)).toBe(true)

    // Hydrate into a fresh empty DB (`dbB`) and verify byte-for-byte integrity + zero non-novel leakage.
    const trackingB = createNimiStorageSyncTrackingState()
    const hydrated = await hydrateNovelDatabaseFromRuntime(runtime.scope, dbB, trackingB)
    expect(hydrated.isNewAccount).toBe(false)
    expect(hydrated.hydratedBooks).toBe(1)
    expect(hydrated.hydratedChapters).toBe(18)

    const restoredCh1 = await dbB.chapters.get(ch1Id)
    expect(restoredCh1?.content).toBe(largeChapterText)

    const restoredBlobs = await dbB.mediaBlobObjects.toArray()
    expect(restoredBlobs).toHaveLength(1)
    expect(new Uint8Array(restoredBlobs[0]!.data!)).toEqual(binaryBytes)

    expect(await dbB.screenplayScenes.count()).toBe(0)
  })

  it('preserves same-project non-portable agentRunCheckpoints verbatim across reload (without ledger-portability cancellation)', async () => {
    const runtime = createFakeNimiRuntime()
    const trackingA = createNimiStorageSyncTrackingState()
    const now = Date.now()

    const projectId = await dbA.projects.add({
      workspaceUid: 'ws-checkpoints',
      workspacePurpose: 'novel-studio',
      name: 'Checkpoint Novel',
      activeWorldId: 1,
      activeWorkId: 1,
      createdAt: now,
      updatedAt: now,
    } as any)

    const runId = await dbA.agentRuns.add({
      projectId,
      workId: 1,
      worldGroupId: null,
      status: 'awaiting_confirmation',
      createdAt: now,
      updatedAt: now,
    } as any)

    const checkpointId = await dbA.agentRunCheckpoints.add({
      projectId,
      worldGroupId: null,
      runId,
      throughSequence: 4,
      portable: false,
      statePayload: {
        kind: 'selection-edit-candidate',
        portable: false,
        chapterId: 7,
        outputText: 'Pending candidate text preserved verbatim',
      },
      createdAt: now,
    } as any)

    await commitNovelDatabaseToRuntime(runtime.scope, dbA, trackingA)

    const trackingB = createNimiStorageSyncTrackingState()
    const hydrated = await hydrateNovelDatabaseFromRuntime(runtime.scope, dbB, trackingB)
    expect(hydrated.restoredCheckpoints).toBe(1)
    expect(hydrated.restoredNonPortableCheckpoints).toBe(1)

    const restoredRun = await dbB.agentRuns.get(runId)
    expect(restoredRun?.id).toBe(runId)
    expect(restoredRun?.status).toBe('awaiting_confirmation')

    const restoredCp = await dbB.agentRunCheckpoints.get(checkpointId)
    expect(restoredCp?.id).toBe(checkpointId)
    expect(restoredCp?.runId).toBe(runId)
    expect((restoredCp as any)?.portable).toBe(false)
    expect((restoredCp as any)?.statePayload?.outputText).toBe('Pending candidate text preserved verbatim')
  })

  it('detects atomic expectedSha256 manifest conflicts and supports same-second retry after transient manifest failure', async () => {
    const runtime = createFakeNimiRuntime()
    const tracking = createNimiStorageSyncTrackingState()
    const now = Date.now()

    const projectId = await dbA.projects.add({
      workspaceUid: 'ws-cas-book',
      workspacePurpose: 'novel-studio',
      name: 'CAS Book',
      activeWorldId: 1,
      activeWorkId: 1,
      createdAt: now,
      updatedAt: now,
    } as any)
    const chId = await dbA.chapters.add({
      projectId,
      worldId: 1,
      workId: 1,
      outlineNodeId: 1,
      title: 'Ch 1',
      content: '<p>Initial text</p>',
      wordCount: 12,
      order: 0,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    } as any)

    // 1. Transient manifest write failure after chapter blob upload -> same-second retry must succeed!
    const manifestPath = bookManifestPathForUid('ws-cas-book')
    let failOnce = true
    runtime.setAssetWriteHook(relPath => {
      if (relPath === manifestPath && failOnce) {
        failOnce = false
        return new Error('Transient network drop on manifest write')
      }
      return null
    })
    await expect(commitNovelDatabaseToRuntime(runtime.scope, dbA, tracking)).rejects.toThrow('Transient network drop')
    runtime.setAssetWriteHook(null)
    const retried = await commitNovelDatabaseToRuntime(runtime.scope, dbA, tracking)
    expect(retried.committedBooks).toBe(1)

    // 2. Simulate another device updating the remote manifest concurrently -> local commit MUST fail with NimiStorageConflictError!
    const remoteBytes = new TextEncoder().encode(JSON.stringify({ remoteVersion: 'from-other-device' }))
    await runtime.scope.client.storage.assets.write({
      relativePath: manifestPath,
      body: remoteBytes,
      mediaType: 'application/json',
      overwrite: true,
    })

    await dbA.chapters.update(chId, { content: '<p>Divergent local edit</p>' })
    await expect(commitNovelDatabaseToRuntime(runtime.scope, dbA, tracking)).rejects.toBeInstanceOf(
      NimiStorageConflictError,
    )

    // Both local edit AND remote manifest must remain untouched (no clobber!).
    expect((await dbA.chapters.get(chId))?.content).toBe('<p>Divergent local edit</p>')
    const remoteStored = runtime.assets.get(manifestPath)
    expect(new TextDecoder().decode(remoteStored!.bytes)).toContain('from-other-device')
  })

  it('sanitizes missing or non-finite project metadata before calling storage.writeJson (strict SDK JSON contract)', async () => {
    const runtime = createFakeNimiRuntime()
    const tracking = createNimiStorageSyncTrackingState()

    await dbA.projects.add({
      workspaceUid: 'ws-sparse-meta',
      workspacePurpose: 'novel-studio',
      name: undefined,
      activeWorldId: 1,
      activeWorkId: 1,
      createdAt: Date.now(),
      updatedAt: Number.NaN,
    } as any)

    const result = await commitNovelDatabaseToRuntime(runtime.scope, dbA, tracking)
    expect(result.committedBooks).toBe(1)
    const storedIndex = runtime.jsonDocs.get('library-index.json')?.value as {
      books: Record<string, { projectName: string; updatedAt: number }>
    }
    expect(storedIndex.books['ws-sparse-meta']?.projectName).toBe('')
    expect(Number.isFinite(storedIndex.books['ws-sparse-meta']?.updatedAt)).toBe(true)
  })

  it('handles real Electron Runtime hyphenated BridgeError codes (not-found, already-exists, precondition-failed, sha256-mismatch) cleanly', async () => {
    const makeBridgeError = (code: string) =>
      Object.assign(new Error(code), { name: 'BridgeError', code, reasonCode: code })

    // Direct classifier checks (must match hyphenated Electron codes while failing closed on real errors).
    expect(isStorageNotFoundError(makeBridgeError('not-found'))).toBe(true)
    expect(isStorageNotFoundError(makeBridgeError('entry-not-found'))).toBe(true)
    expect(isStorageNotFoundError(makeBridgeError('app-storage-entry-not-found'))).toBe(true)
    expect(isStorageNotFoundError(makeBridgeError('permission-denied'))).toBe(false)
    expect(isStorageNotFoundError(makeBridgeError('quota-exceeded'))).toBe(false)

    expect(isStorageConflictCause(makeBridgeError('already-exists'))).toBe(true)
    expect(isStorageConflictCause(makeBridgeError('precondition-failed'))).toBe(true)
    expect(isStorageConflictCause(makeBridgeError('sha256-mismatch'))).toBe(true)
    expect(isStorageConflictCause(makeBridgeError('conflict'))).toBe(true)
    expect(isStorageConflictCause(makeBridgeError('not-found'))).toBe(false)
    expect(isStorageConflictCause(makeBridgeError('permission-denied'))).toBe(false)

    // End-to-end cold-boot hydrate -> first-book commit -> reload read-back using hyphenated `not-found` BridgeError!
    const runtime = createFakeNimiRuntime()
    const rawReadJson = runtime.scope.client.storage.readJson.bind(runtime.scope.client.storage)
    const rawStat = runtime.scope.client.storage.assets.stat.bind(runtime.scope.client.storage.assets)
    const rawWrite = runtime.scope.client.storage.assets.write.bind(runtime.scope.client.storage.assets)

    ;(runtime.scope.client.storage as any).readJson = async (relPath: string) => {
      try {
        return await rawReadJson(relPath)
      } catch {
        throw makeBridgeError('not-found')
      }
    }
    ;(runtime.scope.client.storage.assets as any).stat = async (relPath: string) => {
      try {
        return await rawStat(relPath)
      } catch {
        throw makeBridgeError('not-found')
      }
    }

    const trackingA = createNimiStorageSyncTrackingState()
    const coldHydrate = await hydrateNovelDatabaseFromRuntime(runtime.scope, dbA, trackingA)
    expect(coldHydrate.isNewAccount).toBe(true)
    expect(coldHydrate.hydratedBooks).toBe(0)

    const now = Date.now()
    const projectId = await dbA.projects.add({
      workspaceUid: 'ws-electron-bridge-book',
      workspacePurpose: 'novel-studio',
      name: '雨停之前（体验副本）',
      activeWorldId: 1,
      activeWorkId: 1,
      createdAt: now,
      updatedAt: now,
    } as any)
    await dbA.chapters.add({
      projectId,
      worldId: 1,
      workId: 1,
      outlineNodeId: 1,
      title: '第一章 雨停之前',
      content: '<p>青石巷里的雨刚停。</p>',
      wordCount: 9,
      order: 0,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    } as any)

    const committed = await commitNovelDatabaseToRuntime(runtime.scope, dbA, trackingA)
    expect(committed.committedBooks).toBe(1)

    // Reload into a fresh Dexie working replica -> book & chapter MUST survive intact!
    const trackingB = createNimiStorageSyncTrackingState()
    const reloaded = await hydrateNovelDatabaseFromRuntime(runtime.scope, dbB, trackingB)
    expect(reloaded.isNewAccount).toBe(false)
    expect(reloaded.hydratedBooks).toBe(1)
    expect(reloaded.hydratedChapters).toBe(1)
    expect((await dbB.projects.toArray())[0]?.name).toBe('雨停之前（体验副本）')
    expect((await dbB.chapters.toArray())[0]?.content).toBe('<p>青石巷里的雨刚停。</p>')

    // Hyphenated `precondition-failed` and `already-exists` on manifest write must surface as NimiStorageConflictError!
    ;(runtime.scope.client.storage.assets as any).write = async (input: any) => {
      if (input.relativePath === bookManifestPathForUid('ws-electron-bridge-book')) {
        throw makeBridgeError('precondition-failed')
      }
      return await rawWrite(input)
    }
    await dbA.chapters.where('projectId').equals(projectId).modify({ content: '<p>新修改</p>' })
    await expect(commitNovelDatabaseToRuntime(runtime.scope, dbA, trackingA)).rejects.toBeInstanceOf(
      NimiStorageConflictError,
    )
  })
})
