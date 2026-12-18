import type { NimiAppScope } from '@nimiplatform/app-shell'
import {
  STORYFORGE_SCHEMA_VERSION,
  StoryForgeDB,
  withSuppressedStoryForgeDbMutations,
} from '../db/schema'

type JsonValue = Parameters<NimiAppScope['client']['storage']['writeJson']>[1]
type JsonObject = { [key: string]: JsonValue }
import type { Chapter, Project } from '../types'
import {
  NIMI_NOVEL_ALL_TABLES,
  NIMI_NOVEL_DIRECT_PROJECT_TABLES,
  NIMI_NOVEL_GLOBAL_TABLES,
  NIMI_NOVEL_TRANSITIVE_CHILD_TABLES,
} from './novel-tables'

export const NIMI_LIBRARY_INDEX_PATH = 'library-index.json'
export const NIMI_GLOBALS_MANIFEST_PATH = 'globals/manifest.json'
export const NIMI_STORAGE_SCHEMA_VERSION = 1

const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder()

export interface NimiBookIndexEntry {
  readonly workspaceUid: string
  readonly projectId: number
  readonly projectName: string
  readonly manifestPath: string
  readonly manifestSha256: string
  readonly updatedAt: number
}

export interface NimiLibraryIndexDocument {
  readonly schemaVersion: 1
  readonly dexieSchemaVersion: number
  readonly updatedAt: number
  readonly books: Record<string, NimiBookIndexEntry>
  readonly globals: {
    readonly manifestPath: string
    readonly manifestSha256: string
  } | null
}

export interface NimiAssetBlobRef {
  readonly blobPath: string
  readonly sha256: string
  readonly byteSize: number
}

export interface NimiTableBlobEntry extends NimiAssetBlobRef {
  readonly rowCount: number
}

export interface NimiChapterBlobEntry extends NimiAssetBlobRef {
  readonly chapterId: number
}

export interface NimiBookManifestDocument {
  readonly schemaVersion: 1
  readonly dexieSchemaVersion: number
  readonly workspaceUid: string
  readonly projectId: number
  readonly projectName: string
  readonly updatedAt: number
  /** Project root record stored inline (tiny) so metadata is immediately inspectable. */
  readonly project: JsonObject
  /** Each chapter stored individually as a content-addressed asset so >256 KiB chapters & incremental edits stay fast. */
  readonly chapters: readonly NimiChapterBlobEntry[]
  /** All remaining novel-domain tables for this project stored as content-addressed JSON blobs in `storage.assets`. */
  readonly tables: Record<string, NimiTableBlobEntry>
}

export interface NimiGlobalsManifestDocument {
  readonly schemaVersion: 1
  readonly dexieSchemaVersion: number
  readonly updatedAt: number
  readonly tables: Record<string, NimiTableBlobEntry>
}

interface EncodedBinaryAssetRef {
  readonly __nimiAssetRef: string
  readonly kind: 'blob' | 'arraybuffer' | 'uint8array'
  readonly mimeType?: string
  readonly byteLength: number
}

export class NimiStorageConflictError extends Error {
  readonly code = 'NIMI_STORAGE_CONFLICT' as const
  readonly scopeKey: string
  readonly manifestPath: string
  readonly expectedSha256: string | null

  constructor(
    scopeKey: string,
    manifestPath: string,
    expectedSha256: string | null,
    cause?: unknown,
  ) {
    super(`Nimi storage conflict on ${manifestPath} (scope=${scopeKey}, expectedSha256=${expectedSha256 ?? 'none'})`)
    this.name = 'NimiStorageConflictError'
    this.scopeKey = scopeKey
    this.manifestPath = manifestPath
    this.expectedSha256 = expectedSha256
    if (cause !== undefined) {
      ;(this as Error & { cause?: unknown }).cause = cause
    }
  }
}

export function isNimiStorageConflictError(error: unknown): error is NimiStorageConflictError {
  return error instanceof NimiStorageConflictError
    || (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'NIMI_STORAGE_CONFLICT')
}

export interface NimiStorageSyncTrackingState {
  /** Last committed or hydrated `sha256:...` for each book manifest (keyed by `workspaceUid`). */
  readonly bookManifestSha256: Map<string, string>
  /** Last committed or hydrated `sha256:...` for the global tables manifest. */
  globalsManifestSha256: string | null
  /** Set of content-addressed immutable asset paths already confirmed written to Runtime. */
  readonly uploadedImmutablePaths: Set<string>
}

export function createNimiStorageSyncTrackingState(): NimiStorageSyncTrackingState {
  return {
    bookManifestSha256: new Map(),
    globalsManifestSha256: null,
    uploadedImmutablePaths: new Set(),
  }
}

export interface NimiHydrationResult {
  readonly isNewAccount: boolean
  readonly hydratedBooks: number
  readonly hydratedChapters: number
  readonly restoredCheckpoints: number
  readonly restoredNonPortableCheckpoints: number
}

export interface NimiCommitResult {
  readonly committedBooks: number
  readonly uploadedBlobCount: number
  readonly uploadedBytes: number
  readonly totalAssetBytes: number
  readonly indexSizeBytes: number
}

type RuntimeStorageClient = NimiAppScope['client']['storage']
type RuntimeAssetsClient = RuntimeStorageClient['assets']

function normalizeStorageErrorCode(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim().toUpperCase().replace(/[\s-]+/gu, '_')
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

function normalizeStorageErrorMessage(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().replace(/[-_]+/gu, ' ')
}

const STORAGE_NOT_FOUND_CODES = new Set([
  'APP_STORAGE_ENTRY_NOT_FOUND',
  'STORAGE_ENTRY_NOT_FOUND',
  'ENTRY_NOT_FOUND',
  'NOT_FOUND',
  '404',
  '5', // gRPC NotFound
])

export function isStorageNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const rec = error as Record<string, unknown>
  const reasonCode = normalizeStorageErrorCode(rec.reasonCode)
  const code = normalizeStorageErrorCode(rec.code)
  const message = normalizeStorageErrorMessage(rec.message)
  if (STORAGE_NOT_FOUND_CODES.has(reasonCode) || STORAGE_NOT_FOUND_CODES.has(code)) {
    return true
  }
  return /\b(?:app storage entry not found|storage entry not found|entry not found|not found)\b/iu.test(message)
}

export function isStorageConflictCause(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const rec = error as Record<string, unknown>
  const reasonCode = normalizeStorageErrorCode(rec.reasonCode)
  const code = normalizeStorageErrorCode(rec.code)
  const message = normalizeStorageErrorMessage(rec.message)
  for (const token of [reasonCode, code]) {
    if (!token) continue
    if (
      token === '409'
      || token === '412'
      || token.includes('CONFLICT')
      || token.includes('PRECONDITION')
      || token.includes('ALREADY_EXISTS')
      || token.includes('SHA256')
      || token.includes('ETAG')
      || token.includes('VERSION_MISMATCH')
    ) {
      return true
    }
  }
  return /expectedsha256|precondition|already exists|conflict|mismatch/iu.test(message)
}

/**
 * Real `@nimiplatform/sdk` `storage.readJson` rejects with `APP_STORAGE_ENTRY_NOT_FOUND`
 * when a document does not exist yet. Catch ONLY not-found and rethrow real I/O errors.
 */
export async function readJsonOrNull<T = JsonValue>(
  storage: RuntimeStorageClient,
  relativePath: string,
): Promise<{ readonly value: T; readonly sizeBytes: number } | null> {
  try {
    const doc = await storage.readJson(relativePath)
    return { value: doc.value as T, sizeBytes: doc.sizeBytes }
  } catch (error) {
    if (isStorageNotFoundError(error)) return null
    throw error
  }
}

/**
 * Real `@nimiplatform/sdk` `storage.assets.stat` rejects with `APP_STORAGE_ENTRY_NOT_FOUND`
 * when an asset does not exist yet. Catch ONLY not-found and rethrow real I/O errors.
 */
export async function statAssetOrNull(
  assets: RuntimeAssetsClient,
  relativePath: string,
) {
  try {
    return await assets.stat(relativePath)
  } catch (error) {
    if (isStorageNotFoundError(error)) return null
    throw error
  }
}

export async function readAssetBytes(
  assets: RuntimeAssetsClient,
  relativePath: string,
): Promise<{ readonly bytes: Uint8Array; readonly sha256: string; readonly sizeBytes: number }> {
  const result = await assets.read({ relativePath })
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of result.body) {
    chunks.push(chunk)
    total += chunk.byteLength
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return {
    bytes: merged,
    sha256: result.asset.sha256,
    sizeBytes: result.asset.sizeBytes,
  }
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

function sanitizeAssetSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 96)
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'book-default'
  }
  return /^[A-Za-z0-9]/u.test(cleaned) ? cleaned : `b_${cleaned}`
}

export function sanitizeStorageJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0
  }
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : sanitizeStorageJsonValue(item)))
  }
  if (typeof value === 'object') {
    const out: JsonObject = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue
      out[k] = sanitizeStorageJsonValue(v)
    }
    return out
  }
  return String(value)
}

export function bookManifestPathForUid(workspaceUid: string): string {
  return `books/${sanitizeAssetSegment(workspaceUid)}/manifest.json`
}

function isEncodedBinaryAssetRef(value: unknown): value is EncodedBinaryAssetRef {
  return (
    typeof value === 'object'
    && value !== null
    && typeof (value as Record<string, unknown>).__nimiAssetRef === 'string'
    && ((value as Record<string, unknown>).kind === 'blob'
      || (value as Record<string, unknown>).kind === 'arraybuffer'
      || (value as Record<string, unknown>).kind === 'uint8array')
  )
}

async function ensureImmutableAssetWritten(
  assets: RuntimeAssetsClient,
  relativePath: string,
  bytes: Uint8Array,
  mediaType: string,
  tracking: NimiStorageSyncTrackingState,
  stats: { uploadedBlobCount: number; uploadedBytes: number },
): Promise<{ readonly sha256: string; readonly byteSize: number }> {
  const hex = await computeSha256Hex(bytes)
  const expectedDigest = `sha256:${hex}`
  if (tracking.uploadedImmutablePaths.has(relativePath)) {
    return { sha256: expectedDigest, byteSize: bytes.byteLength }
  }
  const existing = await statAssetOrNull(assets, relativePath)
  if (existing && existing.sha256 === expectedDigest && existing.sizeBytes === bytes.byteLength) {
    tracking.uploadedImmutablePaths.add(relativePath)
    return { sha256: existing.sha256, byteSize: existing.sizeBytes }
  }
  const written = await assets.write({
    relativePath,
    body: bytes,
    mediaType,
    overwrite: true,
  })
  tracking.uploadedImmutablePaths.add(relativePath)
  stats.uploadedBlobCount += 1
  stats.uploadedBytes += bytes.byteLength
  return { sha256: written.sha256, byteSize: written.sizeBytes }
}

async function encodeValueWithExternalBlobs(
  value: unknown,
  mediaPrefix: string,
  assets: RuntimeAssetsClient,
  tracking: NimiStorageSyncTrackingState,
  stats: { uploadedBlobCount: number; uploadedBytes: number },
): Promise<JsonValue> {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null

  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const buffer = await value.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    const hex = await computeSha256Hex(bytes)
    const relativePath = `${mediaPrefix}/${hex}.bin`
    await ensureImmutableAssetWritten(
      assets,
      relativePath,
      bytes,
      'application/octet-stream',
      tracking,
      stats,
    )
    const ref: EncodedBinaryAssetRef = {
      __nimiAssetRef: relativePath,
      kind: 'blob',
      ...(value.type ? { mimeType: value.type } : {}),
      byteLength: bytes.byteLength,
    }
    return ref as unknown as JsonValue
  }

  if (value instanceof ArrayBuffer) {
    const bytes = new Uint8Array(value)
    const hex = await computeSha256Hex(bytes)
    const relativePath = `${mediaPrefix}/${hex}.bin`
    await ensureImmutableAssetWritten(
      assets,
      relativePath,
      bytes,
      'application/octet-stream',
      tracking,
      stats,
    )
    const ref: EncodedBinaryAssetRef = {
      __nimiAssetRef: relativePath,
      kind: 'arraybuffer',
      byteLength: bytes.byteLength,
    }
    return ref as unknown as JsonValue
  }

  if (value instanceof Uint8Array) {
    const hex = await computeSha256Hex(value)
    const relativePath = `${mediaPrefix}/${hex}.bin`
    await ensureImmutableAssetWritten(
      assets,
      relativePath,
      value,
      'application/octet-stream',
      tracking,
      stats,
    )
    const ref: EncodedBinaryAssetRef = {
      __nimiAssetRef: relativePath,
      kind: 'uint8array',
      byteLength: value.byteLength,
    }
    return ref as unknown as JsonValue
  }

  if (value instanceof Date) {
    return value.toISOString()
  }

  if (Array.isArray(value)) {
    const out: JsonValue[] = []
    for (const item of value) {
      out.push(await encodeValueWithExternalBlobs(item, mediaPrefix, assets, tracking, stats))
    }
    return out
  }

  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue
      out[key] = await encodeValueWithExternalBlobs(item, mediaPrefix, assets, tracking, stats)
    }
    return out
  }

  return null
}

async function decodeValueWithExternalBlobs(
  value: unknown,
  assets: RuntimeAssetsClient,
  cache: Map<string, Uint8Array>,
): Promise<unknown> {
  if (value === null || typeof value !== 'object') return value

  if (isEncodedBinaryAssetRef(value)) {
    let bytes = cache.get(value.__nimiAssetRef)
    if (!bytes) {
      const read = await readAssetBytes(assets, value.__nimiAssetRef)
      bytes = read.bytes
      cache.set(value.__nimiAssetRef, bytes)
    }
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    if (value.kind === 'blob') {
      return new Blob([copy.buffer], value.mimeType ? { type: value.mimeType } : undefined)
    }
    if (value.kind === 'arraybuffer') {
      return copy.buffer
    }
    return copy
  }

  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const item of value) {
      out.push(await decodeValueWithExternalBlobs(item, assets, cache))
    }
    return out
  }

  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = await decodeValueWithExternalBlobs(item, assets, cache)
  }
  return out
}

async function writeAtomicManifest(
  assets: RuntimeAssetsClient,
  scopeKey: string,
  manifestPath: string,
  manifestDocument: unknown,
  expectedSha256: string | null,
): Promise<{ readonly sha256: string; readonly sizeBytes: number }> {
  const bytes = UTF8_ENCODER.encode(JSON.stringify(manifestDocument))
  const nextSha = `sha256:${await computeSha256Hex(bytes)}`

  // Avoid redundant CAS writes when the manifest content hash is byte-for-byte identical.
  if (expectedSha256 && expectedSha256 === nextSha) {
    const existing = await statAssetOrNull(assets, manifestPath)
    if (existing && existing.sha256 === expectedSha256) {
      return { sha256: existing.sha256, sizeBytes: existing.sizeBytes }
    }
    if (existing && existing.sha256 !== expectedSha256) {
      throw new NimiStorageConflictError(scopeKey, manifestPath, expectedSha256)
    }
  }

  try {
    // CRITICAL SDK contract (`local-app-runtime-platform-assets.ts:74`):
    // `expectedSha256` MUST NOT be combined with `overwrite: true`.
    // For first-ever creation (`expectedSha256 === null`), omit both `overwrite` and
    // `expectedSha256` so a concurrent creator triggers conflict rather than clobber.
    const written = expectedSha256
      ? await assets.write({
          relativePath: manifestPath,
          body: bytes,
          mediaType: 'application/json',
          expectedSha256,
        })
      : await assets.write({
          relativePath: manifestPath,
          body: bytes,
          mediaType: 'application/json',
        })
    return { sha256: written.sha256, sizeBytes: written.sizeBytes }
  } catch (error) {
    if (isStorageConflictCause(error)) {
      throw new NimiStorageConflictError(scopeKey, manifestPath, expectedSha256, error)
    }
    throw error
  }
}

async function readProjectScopedRows(
  sourceDb: StoryForgeDB,
  projectId: number,
): Promise<{
  readonly chapters: Chapter[]
  readonly otherTables: Record<string, unknown[]>
}> {
  const chapters = await sourceDb.chapters.where('projectId').equals(projectId).toArray()
  const otherTables: Record<string, unknown[]> = {}
  const collectedParentIds = new Map<string, Set<number>>()

  for (const tableName of NIMI_NOVEL_DIRECT_PROJECT_TABLES) {
    if (tableName === 'chapters') continue
    const rows = await sourceDb.table(tableName).where('projectId').equals(projectId).toArray()
    if (rows.length > 0) {
      otherTables[tableName] = rows
    }
    if (tableName === 'importSessions' || tableName === 'references' || tableName === 'referenceAnalysisRuns') {
      const ids = new Set<number>()
      for (const row of rows as Array<{ id?: unknown }>) {
        if (typeof row.id === 'number') ids.add(row.id)
      }
      collectedParentIds.set(tableName, ids)
    }
  }

  for (const child of NIMI_NOVEL_TRANSITIVE_CHILD_TABLES) {
    const parentIds = collectedParentIds.get(child.parentTable)
    if (!parentIds || parentIds.size === 0) continue
    const rows = await sourceDb
      .table(child.table)
      .where(child.foreignKey)
      .anyOf([...parentIds])
      .toArray()
    if (rows.length > 0) {
      otherTables[child.table] = rows
    }
  }

  return { chapters, otherTables }
}

/**
 * Persists the frozen 80-table novel subset from the active Dexie database to Nimi Runtime:
 * - Bounded `library-index.json` (<= 256 KiB, typically < 4 KiB) in `scope.client.storage`
 * - Per-chapter and per-table content-addressed JSON blobs + raw binary media blobs in
 *   `scope.client.storage.assets` (supporting > 256 KiB chapters and > 16 MiB libraries)
 * - Atomic per-book and globals manifest publication via `expectedSha256` conditional replace.
 */
export async function commitNovelDatabaseToRuntime(
  scope: NimiAppScope,
  sourceDb: StoryForgeDB,
  tracking: NimiStorageSyncTrackingState,
): Promise<NimiCommitResult> {
  const storage = scope.client.storage
  const assets = storage.assets
  const stats = { uploadedBlobCount: 0, uploadedBytes: 0 }
  let totalAssetBytes = 0

  const projects = await sourceDb.projects.toArray()
  const nextBookIndex: Record<string, NimiBookIndexEntry> = {}
  const activeUids = new Set<string>()

  for (const project of projects) {
    if (typeof project.id !== 'number' || !project.workspaceUid) continue
    const workspaceUid = project.workspaceUid
    activeUids.add(workspaceUid)
    const safeUid = sanitizeAssetSegment(workspaceUid)
    const mediaPrefix = `books/${safeUid}/media`
    const { chapters, otherTables } = await readProjectScopedRows(sourceDb, project.id)

    const chapterEntries: NimiChapterBlobEntry[] = []
    for (const chapter of chapters) {
      if (typeof chapter.id !== 'number') continue
      const encodedChapter = await encodeValueWithExternalBlobs(chapter, mediaPrefix, assets, tracking, stats)
      const bytes = UTF8_ENCODER.encode(JSON.stringify(encodedChapter))
      const hex = await computeSha256Hex(bytes)
      const blobPath = `books/${safeUid}/chapters/${hex}.json`
      const written = await ensureImmutableAssetWritten(
        assets,
        blobPath,
        bytes,
        'application/json',
        tracking,
        stats,
      )
      totalAssetBytes += written.byteSize
      chapterEntries.push({
        chapterId: chapter.id,
        blobPath,
        sha256: written.sha256,
        byteSize: written.byteSize,
      })
    }
    chapterEntries.sort((a, b) => a.chapterId - b.chapterId)

    const tableEntries: Record<string, NimiTableBlobEntry> = {}
    for (const tableName of Object.keys(otherTables).sort()) {
      const rows = otherTables[tableName]!
      const encodedRows = await encodeValueWithExternalBlobs(rows, mediaPrefix, assets, tracking, stats)
      const bytes = UTF8_ENCODER.encode(JSON.stringify(encodedRows))
      const hex = await computeSha256Hex(bytes)
      const blobPath = `books/${safeUid}/blobs/${tableName}/${hex}.json`
      const written = await ensureImmutableAssetWritten(
        assets,
        blobPath,
        bytes,
        'application/json',
        tracking,
        stats,
      )
      totalAssetBytes += written.byteSize
      tableEntries[tableName] = {
        blobPath,
        sha256: written.sha256,
        byteSize: written.byteSize,
        rowCount: rows.length,
      }
    }

    const encodedProject = (await encodeValueWithExternalBlobs(
      project,
      mediaPrefix,
      assets,
      tracking,
      stats,
    )) as JsonObject

    const safeProjectName = typeof project.name === 'string' ? project.name : String(project.name ?? '')
    const safeUpdatedAt = typeof project.updatedAt === 'number' && Number.isFinite(project.updatedAt)
      ? project.updatedAt
      : Date.now()

    const manifestPath = bookManifestPathForUid(workspaceUid)
    const manifestDoc: NimiBookManifestDocument = {
      schemaVersion: NIMI_STORAGE_SCHEMA_VERSION,
      dexieSchemaVersion: STORYFORGE_SCHEMA_VERSION,
      workspaceUid,
      projectId: project.id,
      projectName: safeProjectName,
      updatedAt: safeUpdatedAt,
      project: encodedProject,
      chapters: chapterEntries,
      tables: tableEntries,
    }

    const expectedSha = tracking.bookManifestSha256.get(workspaceUid) ?? null
    const published = await writeAtomicManifest(assets, workspaceUid, manifestPath, manifestDoc, expectedSha)
    tracking.bookManifestSha256.set(workspaceUid, published.sha256)
    totalAssetBytes += published.sizeBytes

    nextBookIndex[workspaceUid] = {
      workspaceUid,
      projectId: project.id,
      projectName: safeProjectName,
      manifestPath,
      manifestSha256: published.sha256,
      updatedAt: safeUpdatedAt,
    }
  }

  // Clean up tracking entries for books deleted locally.
  for (const trackedUid of [...tracking.bookManifestSha256.keys()]) {
    if (!activeUids.has(trackedUid)) {
      tracking.bookManifestSha256.delete(trackedUid)
    }
  }

  // Persist global novel authoring tables (`promptTemplates`, `promptWorkflows`, `aiUsageLog`).
  const globalTableEntries: Record<string, NimiTableBlobEntry> = {}
  for (const tableName of NIMI_NOVEL_GLOBAL_TABLES) {
    const rows = await sourceDb.table(tableName).toArray()
    if (rows.length === 0) continue
    const encodedRows = await encodeValueWithExternalBlobs(rows, 'globals/media', assets, tracking, stats)
    const bytes = UTF8_ENCODER.encode(JSON.stringify(encodedRows))
    const hex = await computeSha256Hex(bytes)
    const blobPath = `globals/blobs/${tableName}/${hex}.json`
    const written = await ensureImmutableAssetWritten(
      assets,
      blobPath,
      bytes,
      'application/json',
      tracking,
      stats,
    )
    totalAssetBytes += written.byteSize
    globalTableEntries[tableName] = {
      blobPath,
      sha256: written.sha256,
      byteSize: written.byteSize,
      rowCount: rows.length,
    }
  }

  const globalsManifestDoc: NimiGlobalsManifestDocument = {
    schemaVersion: NIMI_STORAGE_SCHEMA_VERSION,
    dexieSchemaVersion: STORYFORGE_SCHEMA_VERSION,
    updatedAt: Date.now(),
    tables: globalTableEntries,
  }
  const publishedGlobals = await writeAtomicManifest(
    assets,
    'globals',
    NIMI_GLOBALS_MANIFEST_PATH,
    globalsManifestDoc,
    tracking.globalsManifestSha256,
  )
  tracking.globalsManifestSha256 = publishedGlobals.sha256
  totalAssetBytes += publishedGlobals.sizeBytes

  const indexDocument: NimiLibraryIndexDocument = {
    schemaVersion: NIMI_STORAGE_SCHEMA_VERSION,
    dexieSchemaVersion: STORYFORGE_SCHEMA_VERSION,
    updatedAt: Date.now(),
    books: nextBookIndex,
    globals: {
      manifestPath: NIMI_GLOBALS_MANIFEST_PATH,
      manifestSha256: publishedGlobals.sha256,
    },
  }

  const writtenIndex = await storage.writeJson(
    NIMI_LIBRARY_INDEX_PATH,
    sanitizeStorageJsonValue(indexDocument),
  )

  return {
    committedBooks: Object.keys(nextBookIndex).length,
    uploadedBlobCount: stats.uploadedBlobCount,
    uploadedBytes: stats.uploadedBytes,
    totalAssetBytes,
    indexSizeBytes: writtenIndex.sizeBytes,
  }
}

/**
 * Hydrates an account-isolated Dexie working replica verbatim from Nimi Runtime
 * `scope.client.storage` + `scope.client.storage.assets`.
 *
 * IMPORTANT: Restores exact local IDs and same-project `agentRunCheckpoints`
 * (including `portable: false` checkpoints) without routing through cross-project
 * `ledger-portability.ts` cancellation.
 */
export async function hydrateNovelDatabaseFromRuntime(
  scope: NimiAppScope,
  targetDb: StoryForgeDB,
  tracking: NimiStorageSyncTrackingState,
): Promise<NimiHydrationResult> {
  const storage = scope.client.storage
  const assets = storage.assets

  tracking.bookManifestSha256.clear()
  tracking.globalsManifestSha256 = null
  tracking.uploadedImmutablePaths.clear()

  const indexDoc = await readJsonOrNull<NimiLibraryIndexDocument>(storage, NIMI_LIBRARY_INDEX_PATH)
  if (!indexDoc) {
    // Brand-new account with no committed library yet: clear working replica cleanly.
    await clearAllNovelTables(targetDb)
    return {
      isNewAccount: true,
      hydratedBooks: 0,
      hydratedChapters: 0,
      restoredCheckpoints: 0,
      restoredNonPortableCheckpoints: 0,
    }
  }

  const index = indexDoc.value
  const mediaCache = new Map<string, Uint8Array>()
  const rowsByTable = new Map<string, unknown[]>()
  const appendRows = (tableName: string, rows: unknown[]) => {
    const bucket = rowsByTable.get(tableName)
    if (bucket) {
      bucket.push(...rows)
    } else {
      rowsByTable.set(tableName, [...rows])
    }
  }

  let hydratedBooks = 0
  let hydratedChapters = 0
  let restoredCheckpoints = 0
  let restoredNonPortableCheckpoints = 0

  for (const entry of Object.values(index.books ?? {})) {
    const manifestRaw = await readAssetBytes(assets, entry.manifestPath)
    const manifest = JSON.parse(UTF8_DECODER.decode(manifestRaw.bytes)) as NimiBookManifestDocument
    tracking.bookManifestSha256.set(manifest.workspaceUid, manifestRaw.sha256)

    const projectRow = await decodeValueWithExternalBlobs(manifest.project, assets, mediaCache)
    appendRows('projects', [projectRow])
    hydratedBooks += 1

    const chapters: unknown[] = []
    for (const chapterRef of manifest.chapters ?? []) {
      const chapterRaw = await readAssetBytes(assets, chapterRef.blobPath)
      tracking.uploadedImmutablePaths.add(chapterRef.blobPath)
      const decoded = await decodeValueWithExternalBlobs(
        JSON.parse(UTF8_DECODER.decode(chapterRaw.bytes)),
        assets,
        mediaCache,
      )
      chapters.push(decoded)
    }
    if (chapters.length > 0) {
      appendRows('chapters', chapters)
      hydratedChapters += chapters.length
    }

    for (const [tableName, ref] of Object.entries(manifest.tables ?? {})) {
      const tableRaw = await readAssetBytes(assets, ref.blobPath)
      tracking.uploadedImmutablePaths.add(ref.blobPath)
      const rawRows = JSON.parse(UTF8_DECODER.decode(tableRaw.bytes)) as unknown[]
      const decodedRows = (await decodeValueWithExternalBlobs(rawRows, assets, mediaCache)) as unknown[]
      if (decodedRows.length > 0) {
        appendRows(tableName, decodedRows)
        if (tableName === 'agentRunCheckpoints') {
          restoredCheckpoints += decodedRows.length
          for (const cp of decodedRows as Array<{ portable?: unknown }>) {
            if (cp && cp.portable === false) {
              restoredNonPortableCheckpoints += 1
            }
          }
        }
      }
    }
  }

  if (index.globals?.manifestPath) {
    const globalsStat = await statAssetOrNull(assets, index.globals.manifestPath)
    if (globalsStat) {
      const globalsRaw = await readAssetBytes(assets, index.globals.manifestPath)
      tracking.globalsManifestSha256 = globalsRaw.sha256
      const globalsManifest = JSON.parse(UTF8_DECODER.decode(globalsRaw.bytes)) as NimiGlobalsManifestDocument
      for (const [tableName, ref] of Object.entries(globalsManifest.tables ?? {})) {
        const tableRaw = await readAssetBytes(assets, ref.blobPath)
        tracking.uploadedImmutablePaths.add(ref.blobPath)
        const rawRows = JSON.parse(UTF8_DECODER.decode(tableRaw.bytes)) as unknown[]
        const decodedRows = (await decodeValueWithExternalBlobs(rawRows, assets, mediaCache)) as unknown[]
        if (decodedRows.length > 0) {
          appendRows(tableName, decodedRows)
        }
      }
    }
  }

  await withSuppressedStoryForgeDbMutations(async () => {
    const dexieTables = NIMI_NOVEL_ALL_TABLES.map(name => targetDb.table(name))
    await targetDb.transaction('rw', dexieTables, async () => {
      for (const table of dexieTables) {
        await table.clear()
      }
      for (const [tableName, rows] of rowsByTable.entries()) {
        if (rows.length > 0) {
          await targetDb.table(tableName).bulkPut(rows)
        }
      }
    })
  })

  return {
    isNewAccount: false,
    hydratedBooks,
    hydratedChapters,
    restoredCheckpoints,
    restoredNonPortableCheckpoints,
  }
}

export async function clearAllNovelTables(targetDb: StoryForgeDB): Promise<void> {
  await withSuppressedStoryForgeDbMutations(async () => {
    const dexieTables = NIMI_NOVEL_ALL_TABLES.map(name => targetDb.table(name))
    await targetDb.transaction('rw', dexieTables, async () => {
      for (const table of dexieTables) {
        await table.clear()
      }
    })
  })
}

export async function captureNovelTablesSnapshot(
  sourceDb: StoryForgeDB,
): Promise<Map<string, unknown[]>> {
  const snapshot = new Map<string, unknown[]>()
  for (const tableName of NIMI_NOVEL_ALL_TABLES) {
    const rows = await sourceDb.table(tableName).toArray()
    if (rows.length > 0) {
      snapshot.set(tableName, rows)
    }
  }
  return snapshot
}

export async function restoreNovelTablesSnapshot(
  targetDb: StoryForgeDB,
  snapshot: ReadonlyMap<string, unknown[]>,
): Promise<void> {
  await withSuppressedStoryForgeDbMutations(async () => {
    const dexieTables = NIMI_NOVEL_ALL_TABLES.map(name => targetDb.table(name))
    await targetDb.transaction('rw', dexieTables, async () => {
      for (const table of dexieTables) {
        await table.clear()
      }
      for (const [tableName, rows] of snapshot.entries()) {
        if (rows.length > 0) {
          await targetDb.table(tableName).bulkPut(rows)
        }
      }
    })
  })
}

export interface GuestDraftSummary {
  readonly projectCount: number
  readonly workCount: number
  readonly chapterCount: number
  readonly projectNames: readonly string[]
}

export async function inspectGuestDatabase(guestDbName: string): Promise<GuestDraftSummary> {
  const guestDb = new StoryForgeDB(guestDbName)
  try {
    await guestDb.open()
    const projects = await guestDb.projects.toArray()
    if (projects.length === 0) {
      return { projectCount: 0, workCount: 0, chapterCount: 0, projectNames: [] }
    }
    const [workCount, chapterCount] = await Promise.all([
      guestDb.works.count(),
      guestDb.chapters.count(),
    ])
    return {
      projectCount: projects.length,
      workCount,
      chapterCount,
      projectNames: projects.map((project: Project) => project.name),
    }
  } finally {
    guestDb.close()
  }
}

/**
 * Copies the entire frozen novel subset verbatim from `sourceDb` into an empty `targetDb`.
 * Used when explicitly importing guest drafts into a brand-new empty authenticated Nimi account
 * so exact IDs and same-project checkpoints remain intact.
 */
export async function copyNovelTablesVerbatim(
  sourceDb: StoryForgeDB,
  targetDb: StoryForgeDB,
): Promise<number> {
  const snapshot = new Map<string, unknown[]>()
  for (const tableName of NIMI_NOVEL_ALL_TABLES) {
    const rows = await sourceDb.table(tableName).toArray()
    if (rows.length > 0) {
      snapshot.set(tableName, rows)
    }
  }
  await withSuppressedStoryForgeDbMutations(async () => {
    const dexieTables = NIMI_NOVEL_ALL_TABLES.map(name => targetDb.table(name))
    await targetDb.transaction('rw', dexieTables, async () => {
      for (const [tableName, rows] of snapshot.entries()) {
        await targetDb.table(tableName).bulkPut(rows)
      }
    })
  })
  return snapshot.get('projects')?.length ?? 0
}
