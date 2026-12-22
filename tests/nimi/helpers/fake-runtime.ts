import { createHash } from 'node:crypto'
import type {
  NimiAppScope,
  NimiAppSessionIssue,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellElement,
  NimiShellSlotState,
} from '@nimiplatform/app-shell'
import type {
  NimiAIConfigSnapshot,
  NimiLocalAppAssetRecord,
  NimiLocalAppScenarioExecuteOptions,
  NimiLocalAppScenarioExecuteResult,
  NimiLocalAppScenarioExecuteSpec,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk'

const MAX_STORAGE_DOC_BYTES = 256 * 1024
const MAX_STORAGE_PARTITION_BYTES = 16 * 1024 * 1024

function sha256Formatted(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function notFoundError(path: string): Error & { reasonCode: string } {
  const err = new Error(`Storage entry not found: ${path}`) as Error & { reasonCode: string }
  err.reasonCode = 'APP_STORAGE_ENTRY_NOT_FOUND'
  return err
}

function conflictError(reasonCode: string, message: string): Error & { reasonCode: string } {
  const err = new Error(message) as Error & { reasonCode: string }
  err.reasonCode = reasonCode
  return err
}

function assertStrictStorageJsonValue(value: unknown, path = '$'): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: non-finite number at ${path}`)
    }
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === undefined) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: undefined at ${path}[${i}]`)
      }
      assertStrictStorageJsonValue(value[i], `${path}[${i}]`)
    }
    return
  }
  if (typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) {
        throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: undefined property ${path}.${key}`)
      }
      assertStrictStorageJsonValue(entry, `${path}.${key}`)
    }
    return
  }
  throw new Error(`SDK_LOCAL_APP_STORAGE_VALUE_INVALID: unsupported value at ${path}`)
}

function assertStrictSelection(selection: unknown): void {
  if (!selection || typeof selection !== 'object') return
  const sel = selection as {
    expectedLocalLoadoutRef?: unknown
    expectedLocalLoadoutRevision?: unknown
  }
  const hasRef = sel.expectedLocalLoadoutRef !== undefined
  const hasRev = sel.expectedLocalLoadoutRevision !== undefined
  if (hasRef !== hasRev) {
    throw new Error('SDK_LOCAL_APP_INPUT_INVALID: expectedLocalLoadoutRef and expectedLocalLoadoutRevision must be paired')
  }
  if (hasRef && (typeof sel.expectedLocalLoadoutRef !== 'string' || !sel.expectedLocalLoadoutRef.trim())) {
    throw new Error('SDK_LOCAL_APP_INPUT_INVALID: expectedLocalLoadoutRef must be a non-empty string')
  }
  if (hasRev && (typeof sel.expectedLocalLoadoutRevision !== 'string' || !sel.expectedLocalLoadoutRevision.trim())) {
    throw new Error('SDK_LOCAL_APP_INPUT_INVALID: expectedLocalLoadoutRevision must be a non-empty string')
  }
}

function assertStrictTextMessages(messages: unknown): void {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('SDK_LOCAL_APP_INPUT_INVALID: messages must be non-empty')
  }
  for (const msg of messages) {
    const text = (msg as { text?: unknown } | null)?.text
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('SDK_LOCAL_APP_INPUT_INVALID: empty message')
    }
  }
}

async function bodyToBytes(body: Uint8Array | Blob | AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return new Uint8Array(body)
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer())
  }
  const parts: Uint8Array[] = []
  let total = 0
  for await (const chunk of body) {
    parts.push(chunk)
    total += chunk.byteLength
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

export interface FakeStoredAsset {
  bytes: Uint8Array
  record: NimiLocalAppAssetRecord
}

export interface FakeRuntimeOptions {
  readonly viewKey?: string
  readonly aiConfigSnapshot?: (slotId?: string) => Promise<NimiAIConfigSnapshot> | NimiAIConfigSnapshot
  readonly onStreamTurn?: (input: NimiLocalAppTextTurnInput) => AsyncIterable<NimiLocalAppTextTurnEvent> | Promise<AsyncIterable<NimiLocalAppTextTurnEvent>>
  readonly onScenarioExecute?: (
    spec: NimiLocalAppScenarioExecuteSpec,
    options?: NimiLocalAppScenarioExecuteOptions,
  ) => Promise<NimiLocalAppScenarioExecuteResult> | NimiLocalAppScenarioExecuteResult
  readonly onStorageReadError?: (relativePath: string) => Error | null
  readonly onAssetWriteHook?: (relativePath: string, input: { overwrite?: boolean; expectedSha256?: string }) => Error | null
}

export interface FakeRuntimeHandle {
  readonly scope: NimiAppScope
  readonly abortController: AbortController
  readonly jsonDocs: Map<string, { raw: string; value: unknown; sizeBytes: number }>
  readonly assets: Map<string, FakeStoredAsset>
  readonly streamTurnCalls: NimiLocalAppTextTurnInput[]
  readonly scenarioExecuteCalls: Array<{
    spec: NimiLocalAppScenarioExecuteSpec
    options?: NimiLocalAppScenarioExecuteOptions
  }>
  readonly aiConfigCalls: Array<{ slotId?: string }>
  createNextConnectionScope: (viewKey: string) => {
    readonly scope: NimiAppScope
    readonly abortController: AbortController
  }
  setAssetWriteHook: (hook: ((relativePath: string, input: { overwrite?: boolean; expectedSha256?: string }) => Error | null) | null) => void
  setStorageReadError: (hook: ((relativePath: string) => Error | null) | null) => void
  totalJsonStorageBytes: () => number
  totalAssetBytes: () => number
}

/**
 * Faithful SDK-compliant in-memory Runtime fake for StoryForge Nimi tests:
 * - `storage.readJson` and `storage.assets.stat` THROW `APP_STORAGE_ENTRY_NOT_FOUND` when missing.
 * - `storage.writeJson` enforces 256 KiB single-doc and 16 MiB partition limits.
 * - `storage.assets.write` rejects `expectedSha256` combined with `overwrite: true`,
 *   checks conditional SHA-256 replacement, and rejects existing writes without overwrite/CAS.
 */
export function createFakeNimiRuntime(options: FakeRuntimeOptions = {}): FakeRuntimeHandle {
  const abortController = new AbortController()
  const jsonDocs = new Map<string, { raw: string; value: unknown; sizeBytes: number }>()
  const assets = new Map<string, FakeStoredAsset>()
  const streamTurnCalls: NimiLocalAppTextTurnInput[] = []
  const scenarioExecuteCalls: Array<{
    spec: NimiLocalAppScenarioExecuteSpec
    options?: NimiLocalAppScenarioExecuteOptions
  }> = []
  const aiConfigCalls: Array<{ slotId?: string }> = []

  let assetWriteHook = options.onAssetWriteHook ?? null
  let storageReadError = options.onStorageReadError ?? null

  const totalJsonStorageBytes = () => {
    let total = 0
    for (const doc of jsonDocs.values()) total += doc.sizeBytes
    return total
  }

  const totalAssetBytes = () => {
    let total = 0
    for (const item of assets.values()) total += item.bytes.byteLength
    return total
  }

  const scope = {
    viewKey: options.viewKey ?? 'view-user-a',
    signal: abortController.signal,
    features: {},
    client: {
      storage: {
        async readJson(relativePath: string) {
          const injected = storageReadError?.(relativePath)
          if (injected) throw injected
          const doc = jsonDocs.get(relativePath)
          if (!doc) throw notFoundError(relativePath)
          return { value: structuredClone(doc.value), sizeBytes: doc.sizeBytes }
        },
        async writeJson(relativePath: string, value: unknown) {
          if (!relativePath.endsWith('.json')) {
            throw new Error(`Invalid storage JSON path: ${relativePath}`)
          }
          assertStrictStorageJsonValue(value)
          const raw = JSON.stringify(value)
          const sizeBytes = Buffer.byteLength(raw, 'utf8')
          if (sizeBytes > MAX_STORAGE_DOC_BYTES) {
            throw new Error(`Storage JSON document exceeds 256 KiB limit: ${sizeBytes}`)
          }
          const prevSize = jsonDocs.get(relativePath)?.sizeBytes ?? 0
          if (totalJsonStorageBytes() - prevSize + sizeBytes > MAX_STORAGE_PARTITION_BYTES) {
            throw new Error('Storage JSON partition exceeds 16 MiB limit')
          }
          jsonDocs.set(relativePath, { raw, value: JSON.parse(raw), sizeBytes })
          return { value: JSON.parse(raw), sizeBytes }
        },
        async removeJson(relativePath: string) {
          const removed = jsonDocs.delete(relativePath)
          return { removed }
        },
        assets: {
          async stat(relativePath: string) {
            const injected = storageReadError?.(relativePath)
            if (injected) throw injected
            const found = assets.get(relativePath)
            if (!found) throw notFoundError(relativePath)
            return { ...found.record }
          },
          async list(input: { prefix: string; cursor?: string; pageSize?: number }) {
            const matched = [...assets.values()]
              .map(item => ({ ...item.record }))
              .filter(rec => rec.relativePath.startsWith(input.prefix))
              .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
            return { assets: matched, nextCursor: '' }
          },
          async write(input: {
            relativePath: string
            body: Uint8Array | Blob | AsyncIterable<Uint8Array>
            mediaType?: string
            overwrite?: boolean
            expectedSha256?: string
          }) {
            if (input.expectedSha256 !== undefined) {
              if (!/^sha256:[0-9a-f]{64}$/u.test(input.expectedSha256) || input.overwrite) {
                throw new Error('SDK_LOCAL_APP_INPUT_INVALID: expectedSha256 cannot be combined with overwrite:true')
              }
            }
            const hookError = assetWriteHook?.(input.relativePath, {
              overwrite: input.overwrite,
              expectedSha256: input.expectedSha256,
            })
            if (hookError) throw hookError

            const existing = assets.get(input.relativePath)
            if (input.expectedSha256 !== undefined) {
              if (!existing || existing.record.sha256 !== input.expectedSha256) {
                throw conflictError(
                  'APP_STORAGE_PRECONDITION_FAILED',
                  `expectedSha256 mismatch on ${input.relativePath}: expected=${input.expectedSha256}, actual=${existing?.record.sha256 ?? 'missing'}`,
                )
              }
            } else if (existing && !input.overwrite) {
              throw conflictError(
                'APP_STORAGE_ENTRY_ALREADY_EXISTS',
                `Asset already exists without overwrite: ${input.relativePath}`,
              )
            }

            const bytes = await bodyToBytes(input.body)
            const now = new Date().toISOString()
            const record: NimiLocalAppAssetRecord = {
              relativePath: input.relativePath,
              ...(input.mediaType ? { mediaType: input.mediaType } : {}),
              sizeBytes: bytes.byteLength,
              sha256: sha256Formatted(bytes),
              createdAt: existing?.record.createdAt ?? now,
              updatedAt: now,
            }
            assets.set(input.relativePath, { bytes, record })
            return { ...record }
          },
          async read(input: { relativePath: string; offset?: number; length?: number }) {
            const found = assets.get(input.relativePath)
            if (!found) throw notFoundError(input.relativePath)
            const start = input.offset ?? 0
            const end = input.length !== undefined ? Math.min(found.bytes.byteLength, start + input.length) : found.bytes.byteLength
            const slice = found.bytes.subarray(start, end)
            const body: AsyncIterable<Uint8Array> = {
              async *[Symbol.asyncIterator]() {
                yield new Uint8Array(slice)
              },
            }
            return {
              asset: { ...found.record },
              range: { offset: start, length: slice.byteLength, totalSize: found.bytes.byteLength },
              body,
            }
          },
          async remove(relativePath: string) {
            return { removed: assets.delete(relativePath) }
          },
        },
      },
      aiConfig: {
        async get(query?: { slotId?: string }) {
          aiConfigCalls.push({ slotId: query?.slotId })
          if (options.aiConfigSnapshot) {
            return await options.aiConfigSnapshot(query?.slotId)
          }
          return {
            record: { slotId: query?.slotId ?? 'writing', revision: '7' },
            revision: '7',
            config: null,
            effectiveSelections: [
              {
                capabilityContract: 'text.generate',
                state: 'ready',
                localLoadoutRevision: 'local-rev-42',
                resource: {
                  oneofKind: 'local',
                  local: {
                    loadoutRef: 'local-novel-writer-v1',
                    displayName: 'Local Novel Writer',
                  },
                },
                reasons: [],
                capabilityProfile: {
                  maxContextTokens: 32768,
                  maxOutputTokens: 8192,
                },
              },
            ],
          } as unknown as NimiAIConfigSnapshot
        },
      },
      ai: {
        text: {
          async streamTurn(input: NimiLocalAppTextTurnInput) {
            assertStrictSelection(input.selection)
            assertStrictTextMessages(input.messages)
            streamTurnCalls.push(structuredClone(input))
            const source = options.onStreamTurn
              ? await options.onStreamTurn(input)
              : (async function* () {
                  yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Generated prose.' } as NimiLocalAppTextTurnEvent
                  yield { type: 'completed', sequence: '2', traceId: 't1', finishReason: 'stop', usage: { promptTokens: 12, completionTokens: 6, totalTokens: 18 } } as NimiLocalAppTextTurnEvent
                })()
            let cancelled = false
            return {
              async cancel() {
                cancelled = true
              },
              async *[Symbol.asyncIterator]() {
                for await (const ev of source) {
                  if (cancelled) break
                  yield ev
                }
              },
            }
          },
        },
        scenario: {
          async execute(spec: NimiLocalAppScenarioExecuteSpec, opts?: NimiLocalAppScenarioExecuteOptions) {
            assertStrictSelection(opts?.selection)
            if (spec.type === 'text-generate') {
              assertStrictTextMessages((spec as { messages?: unknown }).messages)
            }
            scenarioExecuteCalls.push({ spec: structuredClone(spec), options: opts ? { ...opts, signal: undefined } : undefined })
            if (options.onScenarioExecute) {
              return await options.onScenarioExecute(spec, opts)
            }
            if (spec.type === 'text-generate') {
              return {
                output: {
                  type: 'text-generate',
                  items: [{ type: 'text', text: 'Refined selection output.' }],
                  finishReason: 'stop',
                  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
                },
                traceId: 'trace-gen-1',
              } as NimiLocalAppScenarioExecuteResult
            }
            if (spec.type === 'text-embed') {
              return {
                output: {
                  type: 'text-embed',
                  vectors: (spec.inputs ?? []).map(() => [0.6, 0.8, 0]),
                  spaceId: 'space-default',
                  usage: { promptTokens: 8, completionTokens: 0, totalTokens: 8 },
                },
                traceId: 'trace-embed-1',
              } as NimiLocalAppScenarioExecuteResult
            }
            throw new Error(`Unsupported fake scenario type: ${spec.type}`)
          },
        },
      },
    },
  } as unknown as NimiAppScope

  const createNextConnectionScope = (viewKey: string) => {
    const nextAbort = new AbortController()
    const nextScope = {
      ...scope,
      viewKey,
      signal: nextAbort.signal,
    } as unknown as NimiAppScope
    return { scope: nextScope, abortController: nextAbort }
  }

  return {
    scope,
    abortController,
    jsonDocs,
    assets,
    streamTurnCalls,
    scenarioExecuteCalls,
    aiConfigCalls,
    createNextConnectionScope,
    setAssetWriteHook(hook) {
      assetWriteHook = hook
    },
    setStorageReadError(hook) {
      storageReadError = hook
    },
    totalJsonStorageBytes,
    totalAssetBytes,
  }
}

export interface FakeNimiShellSetScopeOptions {
  readonly retainWebView?: boolean
  readonly displayName?: string | null
  readonly pendingRevocation?: boolean
  readonly runtimeStatus?: 'disconnected' | 'unavailable' | 'recovering'
  readonly runtimeReason?: 'manual-disconnect' | 'signed-out'
  readonly identityStatus?: 'signed-out' | 'unavailable' | 'checking'
  readonly identityViewKey?: string | null
  readonly webViewKey?: string | null
  readonly keepSignedIn?: boolean
  readonly issue?: NimiAppSessionIssue | null
  readonly clearSlots?: boolean
}

export interface FakeNimiShellHandle {
  readonly element: NimiShellElement
  readonly openCenterCalls: unknown[]
  setScope: (
    scope: NimiAppScope | null,
    opts?: FakeNimiShellSetScopeOptions,
  ) => void
  setSlotState: (slot: NimiShellSlotState) => void
  emitDisconnected: (detail: { manual: boolean; retained: boolean }) => void
  emitScopeChange: (detail: {
    scope: NimiAppScope | null
    viewKey: string | null
    retained?: boolean
    reason?: NimiScopeChangeReason
  }) => void
  emitStateChange: (snapshotOverride?: NimiAppSessionSnapshot) => void
  emitRevoked: (reasonCode?: string, opts?: { keepSignedIn?: boolean; pendingRevocation?: boolean }) => void
}

export function createFakeNimiShell(initialSlots: NimiShellSlotState[] = []): FakeNimiShellHandle {
  const target = new EventTarget()
  const slots = new Map<string, NimiShellSlotState>(initialSlots.map(s => [s.slotId, s]))
  const openCenterCalls: unknown[] = []
  let currentScope: NimiAppScope | null = null
  let currentWebView: { viewKey: string; scope: NimiAppScope | null } | null = null
  let currentIdentityViewKey: string | null = null
  let currentIdentityStatus: 'signed-in' | 'signed-out' | 'unavailable' | 'checking' = 'signed-out'
  let displayName: string | null = null
  let pendingRevocation = false
  let currentIssue: NimiAppSessionIssue | null = null
  let runtimeStatus: 'disconnected' | 'unavailable' | 'recovering' = 'disconnected'
  let runtimeReason: 'manual-disconnect' | 'signed-out' | undefined

  const buildSnapshot = (): NimiAppSessionSnapshot => ({
    identity: currentIdentityStatus === 'signed-in'
      ? {
          status: 'signed-in',
          user: displayName ? { displayName } : null,
          viewKey: currentIdentityViewKey ?? 'identity-1',
          signal: new AbortController().signal,
        }
      : { status: currentIdentityStatus },
    runtime: currentScope
      ? { status: 'connected', scope: currentScope }
      : runtimeStatus === 'recovering'
        ? { status: 'recovering' }
        : {
            status: runtimeStatus,
            ...(runtimeReason ? { reason: runtimeReason } : {}),
          },
    busy: 'none',
    issue: currentIssue,
    pendingRevocation,
    webView: currentWebView,
  })

  const element = {
    get ready() { return true },
    get scope() { return currentScope },
    get snapshot() { return buildSnapshot() },
    getSlotState(slotId: string) { return slots.get(slotId) ?? null },
    listSlotStates() { return [...slots.values()] },
    openCenter(arg?: unknown) { openCenterCalls.push(arg) },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as NimiShellElement

  return {
    element,
    openCenterCalls,
    setScope(scope, opts) {
      currentScope = scope
      runtimeStatus = opts?.runtimeStatus ?? 'disconnected'
      runtimeReason = scope ? undefined : opts?.runtimeReason
      if (opts?.issue !== undefined) {
        currentIssue = opts.issue
      } else if (scope || opts?.runtimeReason === 'signed-out') {
        currentIssue = null
      }
      if (opts?.pendingRevocation !== undefined) {
        pendingRevocation = opts.pendingRevocation
      } else if (scope || opts?.runtimeReason === 'signed-out') {
        pendingRevocation = false
      }
      if (scope) {
        currentIdentityStatus = 'signed-in'
        currentIdentityViewKey = opts?.identityViewKey ?? currentIdentityViewKey ?? 'identity-1'
        displayName = opts?.displayName ?? displayName ?? 'Test Author'
        if (opts?.webViewKey === null) {
          // Desktop host: `webView` is strictly `null` while connected.
          currentWebView = null
        } else {
          const nextWebViewKey = opts?.webViewKey ?? scope.viewKey
          currentWebView = { viewKey: nextWebViewKey, scope }
        }
      } else if (opts?.retainWebView && currentWebView) {
        currentIdentityStatus = 'signed-in'
        if (opts?.identityViewKey !== undefined) {
          currentIdentityViewKey = opts.identityViewKey
        }
        currentWebView = { viewKey: opts?.webViewKey ?? currentWebView.viewKey, scope: null }
        // Mirror `@nimiplatform/app-shell` 0.27+: retain slot config display, clear `ready`.
        for (const [id, slot] of slots) {
          if (slot.ready) slots.set(id, Object.freeze({ ...slot, ready: false }))
        }
      } else {
        currentWebView = null
        if (opts?.keepSignedIn) {
          currentIdentityStatus = 'signed-in'
          if (opts.identityViewKey !== undefined) {
            currentIdentityViewKey = opts.identityViewKey
          }
          if (opts.displayName !== undefined) {
            displayName = opts.displayName
          }
        } else {
          currentIdentityStatus = opts?.identityStatus ?? 'signed-out'
          currentIdentityViewKey = null
          displayName = null
        }
        if (opts?.clearSlots || opts?.runtimeReason === 'signed-out') {
          slots.clear()
        }
      }
    },
    setSlotState(slot) {
      slots.set(slot.slotId, slot)
      target.dispatchEvent(new CustomEvent('nimi:slot-change', { detail: { slotId: slot.slotId, slot } }))
    },
    emitDisconnected(detail) {
      target.dispatchEvent(new CustomEvent('nimi:disconnected', { detail }))
    },
    emitScopeChange(detail) {
      const retained = detail.retained ?? Boolean(detail.scope === null && currentWebView && !pendingRevocation)
      const reason: NimiScopeChangeReason =
        detail.reason
        ?? (detail.scope
          ? 'connected'
          : pendingRevocation
            ? 'revoked'
            : runtimeReason === 'signed-out'
              ? 'signed-out'
              : runtimeReason === 'manual-disconnect'
                ? 'manual-disconnect'
                : retained
                  ? 'transient-disconnect'
                  : 'session-changed')
      target.dispatchEvent(new CustomEvent('nimi:scope-change', {
        detail: {
          scope: detail.scope,
          viewKey: detail.viewKey,
          retained,
          reason,
        },
      }))
    },
    emitStateChange(snapshotOverride) {
      target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot: snapshotOverride ?? buildSnapshot() } }))
    },
    emitRevoked(reasonCode = 'RUNTIME_CLIENT_SOURCE_PAUSED', opts) {
      currentScope = null
      currentWebView = null
      pendingRevocation = opts?.pendingRevocation ?? true
      currentIssue = {
        area: 'runtime',
        message: `Revoked (${reasonCode})`,
        reasonCode,
      }
      runtimeStatus = 'unavailable'
      runtimeReason = undefined
      if (!opts?.keepSignedIn) {
        currentIdentityStatus = 'signed-out'
        currentIdentityViewKey = null
        displayName = null
      }
      slots.clear()
      target.dispatchEvent(new CustomEvent('nimi:revoked', { detail: { reasonCode } }))
    },
  }
}
