import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  type NimiAppScope,
  type NimiRequireRuntimeOptions,
} from '@nimiplatform/app-shell'
import type {
  NimiAIConfigEffectiveSelection,
  NimiAIConfigSnapshot,
  NimiAppAIConfigSelection,
  NimiJsonObject,
  NimiLocalAppFunctionTool,
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
  NimiLocalAppTextTurnSpecInput,
  NimiLocalAppToolCall,
  NimiResponseFormat,
  NimiUsage,
} from '@nimiplatform/sdk'
import type { ChatMessage } from '../types'
import type { ChatRequestOptions } from '../ai/client'
import type { TokenUsage } from '../ai/logger'
import {
  NimiConnectionRequiredError,
  NimiIncompleteResponseError,
  type NimiSlotId,
  type NimiTextCompletionState,
  type NimiTextSlotId,
} from './ai-slots'
import { formatNimiFeatureLabel } from './feature-labels'
import { getCachedNimiSlotState, registerActiveNimiAIAbortController } from './runtime-bridge-state'

const POSITIVE_REVISION_PATTERN = /^[1-9][0-9]*$/u
const MAX_NIMI_TEXT_MESSAGES = 128

export interface NimiFrozenSlotContextV1 {
  readonly transport: 'nimi-runtime-v1'
  readonly slotId: NimiTextSlotId
  readonly scopeViewKey: string
  readonly configRevision: string | null
  readonly localLoadoutRef: string | null
  readonly localLoadoutRevision: string | null
  readonly routeKind: 'local' | 'cloud' | 'external' | 'unknown'
  readonly modelName: string
  readonly contextTokens: number | null
  readonly maxOutputTokens: number | null
  readonly effectiveState: string
  readonly capturedAt: number
}

export interface NimiTextTurnRunObservation {
  text: string
  completion: NimiTextCompletionState
  finishReason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'unknown' | null
  usage?: TokenUsage
  toolCalls: NimiLocalAppToolCall[]
  configuration?: {
    readonly slotId: string
    readonly revision: string
    readonly localLoadoutRef?: string
    readonly localLoadoutRevision?: string
  }
  reasonCode?: string
  actionHint?: string
  traceId?: string
}

export function isPositiveNimiRevision(value: unknown): value is string {
  return typeof value === 'string' && POSITIVE_REVISION_PATTERN.test(value)
}

export async function requireNimiRuntimeForAI(
  slotId: NimiSlotId,
  feature: string,
  options?: Partial<Omit<NimiRequireRuntimeOptions, 'slotId' | 'feature'>>,
): Promise<NimiAppScope> {
  const result = await requireNimiRuntime({
    feature: formatNimiFeatureLabel(feature, slotId),
    action: 'ai',
    slotId,
    ...options,
  })
  if (isNimiConnectionRequiredResult(result)) {
    throw new NimiConnectionRequiredError(result)
  }
  return result.scope
}

function extractSelectionResourceInfo(selection: NimiAIConfigEffectiveSelection | undefined): {
  readonly routeKind: NimiFrozenSlotContextV1['routeKind']
  readonly localLoadoutRef: string | null
  readonly localLoadoutRevision: string | null
  readonly modelName: string | null
  readonly contextTokens: number | null
  readonly maxOutputTokens: number | null
} {
  if (!selection) {
    return {
      routeKind: 'unknown',
      localLoadoutRef: null,
      localLoadoutRevision: null,
      modelName: null,
      contextTokens: null,
      maxOutputTokens: null,
    }
  }

  let routeKind: NimiFrozenSlotContextV1['routeKind'] = 'unknown'
  let localLoadoutRef: string | null = null
  let modelName: string | null = null
  let contextTokens: number | null = null
  let maxOutputTokens: number | null = null

  const resource = selection.resource as Record<string, unknown> | null | undefined
  if (resource && typeof resource === 'object') {
    if (resource.oneofKind === 'local' && resource.local && typeof resource.local === 'object') {
      routeKind = 'local'
      const local = resource.local as Record<string, unknown>
      if (typeof local.loadoutRef === 'string' && local.loadoutRef.trim()) {
        localLoadoutRef = local.loadoutRef.trim()
      }
      if (typeof local.displayName === 'string' && local.displayName.trim()) {
        modelName = local.displayName.trim()
      } else if (typeof local.modelId === 'string' && local.modelId.trim()) {
        modelName = local.modelId.trim()
      } else if (localLoadoutRef) {
        modelName = localLoadoutRef
      }
    } else if (resource.oneofKind === 'cloud' && resource.cloud && typeof resource.cloud === 'object') {
      routeKind = 'cloud'
      const cloud = resource.cloud as Record<string, unknown>
      const target = cloud.target as Record<string, unknown> | undefined
      const innerTarget = target?.target as Record<string, unknown> | undefined
      const candidateName = innerTarget?.modelId ?? target?.modelId ?? cloud.displayName ?? cloud.modelId
      if (typeof candidateName === 'string' && candidateName.trim()) {
        modelName = candidateName.trim()
      }
    } else if (resource.oneofKind === 'external' && resource.external && typeof resource.external === 'object') {
      routeKind = 'external'
      const ext = resource.external as Record<string, unknown>
      const target = ext.target as Record<string, unknown> | undefined
      const candidateName = target?.modelId ?? ext.displayName ?? ext.modelId
      if (typeof candidateName === 'string' && candidateName.trim()) {
        modelName = candidateName.trim()
      }
      if (typeof target?.contextLength === 'number' && Number.isSafeInteger(target.contextLength) && target.contextLength > 0) {
        contextTokens = target.contextLength
      }
    }
  }

  const profile = selection.capabilityProfile as Record<string, unknown> | undefined
  if (profile && typeof profile === 'object') {
    const profileContext = profile.maxContextTokens ?? profile.contextLength ?? profile.contextWindow
    if (contextTokens === null && typeof profileContext === 'number' && Number.isSafeInteger(profileContext) && profileContext > 0) {
      contextTokens = profileContext
    }
    const profileOutput = profile.maxOutputTokens
    if (typeof profileOutput === 'number' && Number.isSafeInteger(profileOutput) && profileOutput > 0) {
      maxOutputTokens = profileOutput
    }
  }

  return {
    routeKind,
    localLoadoutRef,
    localLoadoutRevision:
      typeof selection.localLoadoutRevision === 'string' && selection.localLoadoutRevision.trim()
        ? selection.localLoadoutRevision.trim()
        : null,
    modelName,
    contextTokens,
    maxOutputTokens,
  }
}

/**
 * Reads the live Nimi Runtime AI slot configuration snapshot via `scope.client.aiConfig.get({ slotId })`
 * so Prose V2 preflight can freeze the real slot config revision and local model loadout version.
 */
export async function readNimiFrozenSlotContext(
  scope: NimiAppScope,
  slotId: NimiTextSlotId,
): Promise<NimiFrozenSlotContextV1> {
  const capturedAt = Date.now()
  let snapshot: NimiAIConfigSnapshot | null = null
  if (scope.client.aiConfig && typeof scope.client.aiConfig.get === 'function') {
    try {
      snapshot = await scope.client.aiConfig.get({ slotId })
    } catch {
      snapshot = null
    }
  }

  const effective = snapshot?.effectiveSelections?.find(
    sel => sel.capabilityContract === 'text.generate',
  ) ?? snapshot?.effectiveSelections?.[0]

  const resourceInfo = extractSelectionResourceInfo(effective)
  const cachedPill = getCachedNimiSlotState(slotId)
  const rawRevision = snapshot?.record?.revision ?? snapshot?.revision
  const configRevision = isPositiveNimiRevision(rawRevision) ? rawRevision : null
  const modelName = resourceInfo.modelName || cachedPill?.modelName || `nimi-slot:${slotId}`

  return Object.freeze({
    transport: 'nimi-runtime-v1',
    slotId,
    scopeViewKey: scope.viewKey,
    configRevision,
    localLoadoutRef: resourceInfo.localLoadoutRef,
    localLoadoutRevision: resourceInfo.localLoadoutRevision,
    routeKind: resourceInfo.routeKind,
    modelName,
    contextTokens: resourceInfo.contextTokens,
    maxOutputTokens: resourceInfo.maxOutputTokens,
    effectiveState: effective?.state ?? (cachedPill && cachedPill.source !== 'unset' ? 'ready' : 'unknown'),
    capturedAt,
  })
}

export function buildNimiSlotSelection(
  slotId: NimiSlotId,
  frozen?: Pick<NimiFrozenSlotContextV1, 'configRevision' | 'localLoadoutRef' | 'localLoadoutRevision'> | null,
): NimiAppAIConfigSelection {
  const localLoadoutRef = typeof frozen?.localLoadoutRef === 'string' ? frozen.localLoadoutRef.trim() : ''
  const localLoadoutRevision = typeof frozen?.localLoadoutRevision === 'string'
    ? frozen.localLoadoutRevision.trim()
    : ''
  // Real SDK `validateAppAIConfigSelection` rejects selections where only one of
  // `expectedLocalLoadoutRef` / `expectedLocalLoadoutRevision` is present.
  const hasCompleteLocalLoadoutPair = localLoadoutRef.length > 0 && localLoadoutRevision.length > 0

  return Object.freeze({
    slotId,
    ...(frozen && isPositiveNimiRevision(frozen.configRevision)
      ? { expectedRevision: frozen.configRevision }
      : {}),
    ...(hasCompleteLocalLoadoutPair
      ? {
          expectedLocalLoadoutRef: localLoadoutRef,
          expectedLocalLoadoutRevision: localLoadoutRevision,
        }
      : {}),
  })
}

/**
 * Normalizes StoryForge `ChatMessage[]` to meet `@nimiplatform/sdk` `validateLocalAppTextSpecBody`:
 * - 1..128 messages
 * - every message has non-empty `text.trim()`
 * - roles restricted to `'system' | 'user' | 'assistant'`
 */
export function normalizeMessagesForNimiText(messages: readonly ChatMessage[]): NimiLocalAppTextMessage[] {
  const nonEmpty: Array<{ role: 'system' | 'user' | 'assistant'; text: string }> = []
  for (const msg of messages) {
    const text = typeof msg.content === 'string' ? msg.content : String(msg.content ?? '')
    if (!text.trim()) continue
    const role: 'system' | 'user' | 'assistant' =
      msg.role === 'system' || msg.role === 'assistant' ? msg.role : 'user'
    nonEmpty.push({ role, text })
  }

  if (nonEmpty.length === 0) {
    throw new Error('Nimi AI text request requires at least one non-empty message.')
  }

  // Merge adjacent same-role messages if count exceeds SDK's 128-message hard cap.
  let normalized = nonEmpty
  if (normalized.length > MAX_NIMI_TEXT_MESSAGES) {
    const merged: typeof nonEmpty = []
    for (const msg of normalized) {
      const prev = merged[merged.length - 1]
      if (prev && prev.role === msg.role) {
        prev.text = `${prev.text}\n\n${msg.text}`
      } else {
        merged.push({ ...msg })
      }
    }
    normalized = merged
  }

  if (normalized.length > MAX_NIMI_TEXT_MESSAGES) {
    const head = normalized.slice(0, 1)
    const tail = normalized.slice(-(MAX_NIMI_TEXT_MESSAGES - 2))
    const middle = normalized.slice(1, normalized.length - (MAX_NIMI_TEXT_MESSAGES - 2))
    const middleText = middle.map(m => `[${m.role}]\n${m.text}`).join('\n\n')
    normalized = [...head, { role: 'user', text: middleText }, ...tail]
  }

  return normalized.map(msg => ({ role: msg.role, text: msg.text }))
}

export function buildNimiTextTurnSpec(
  messages: readonly ChatMessage[],
  options?: ChatRequestOptions,
  parameters?: { readonly temperature?: number; readonly maxTokens?: number | null },
): NimiLocalAppTextTurnSpecInput {
  let responseFormat: NimiResponseFormat | undefined
  if (options?.jsonSchema) {
    responseFormat = {
      type: 'json-schema',
      name: options.jsonSchema.name,
      schema: options.jsonSchema.schema as NimiJsonObject,
      ...(options.jsonSchema.strict !== undefined ? { strict: options.jsonSchema.strict } : {}),
    }
  } else if (options?.responseFormat === 'json_object') {
    responseFormat = { type: 'json-object' }
  }

  let tools: NimiLocalAppFunctionTool[] | undefined
  if (options?.tools && options.tools.length > 0) {
    tools = options.tools.map(tool => ({
      type: 'function',
      name: tool.function.name,
      description: tool.function.description,
      inputSchema: (tool.function.parameters ?? { type: 'object', properties: {} }) as NimiJsonObject,
    }))
  }

  const maxTokens = parameters?.maxTokens
  const temperature = parameters?.temperature

  return {
    messages: normalizeMessagesForNimiText(messages),
    ...(tools ? { tools, toolChoice: options?.toolChoice ?? 'auto' } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    ...(typeof temperature === 'number' && Number.isFinite(temperature) ? { temperature } : {}),
    ...(typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
  }
}

export function mapNimiFinishReason(
  finishReason: string | null | undefined,
): NimiTextTurnRunObservation['finishReason'] {
  switch (finishReason) {
    case 'stop':
      return 'stop'
    case 'length':
      return 'length'
    case 'content-filter':
    case 'content_filter':
      return 'content_filter'
    case 'tool-calls':
    case 'tool_calls':
      return 'tool_calls'
    case undefined:
    case null:
      return null
    default:
      return 'unknown'
  }
}

export function mapNimiUsage(usage: NimiUsage | undefined): TokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const inputTokens = typeof usage.promptTokens === 'number' && Number.isSafeInteger(usage.promptTokens) && usage.promptTokens >= 0
    ? usage.promptTokens
    : undefined
  const outputTokens = typeof usage.completionTokens === 'number' && Number.isSafeInteger(usage.completionTokens) && usage.completionTokens >= 0
    ? usage.completionTokens
    : undefined
  const totalTokens = typeof usage.totalTokens === 'number' && Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= 0
    ? usage.totalTokens
    : (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined)

  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined) {
    return undefined
  }
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    totalTokens: totalTokens ?? ((inputTokens ?? 0) + (outputTokens ?? 0)),
  }
}

/**
 * Streams a Nimi Runtime text turn (`scope.client.ai.text.streamTurn`) with strict
 * explicit SDK terminal state tracking:
 * - Only `completed` with `finishReason: 'stop'` (or `'tool-calls'` when tools were declared)
 *   and non-empty output marks `observation.completion = 'complete'`.
 * - `length` -> `'incomplete'`.
 * - `content-filter` or `failed` -> `'failed'`.
 * - Stream closing without a `completed`/`failed` event -> `'unknown'` (never treated as finished!).
 * - Abort -> `'cancelled'` (calling `subscription.cancel()`).
 */
export async function* streamNimiTextTurn(input: {
  readonly scope: NimiAppScope
  readonly slotId: NimiTextSlotId
  readonly spec: NimiLocalAppTextTurnSpecInput
  readonly selection?: NimiAppAIConfigSelection
  readonly signal?: AbortSignal
  readonly observation: NimiTextTurnRunObservation
  readonly allowToolCallsOnly?: boolean
}): AsyncGenerator<string> {
  const controller = new AbortController()
  const unregister = registerActiveNimiAIAbortController(controller)
  const onCallerAbort = () => controller.abort(input.signal?.reason)
  const onScopeAbort = () => controller.abort(input.scope.signal?.reason)

  if (input.signal?.aborted) controller.abort(input.signal.reason)
  else input.signal?.addEventListener('abort', onCallerAbort, { once: true })

  if (input.scope.signal?.aborted) controller.abort(input.scope.signal.reason)
  else input.scope.signal?.addEventListener('abort', onScopeAbort, { once: true })

  const turnInput: NimiLocalAppTextTurnInput = {
    ...input.spec,
    selection: input.selection ?? buildNimiSlotSelection(input.slotId),
  }

  let subscription: { cancel: () => Promise<void> } | null = null
  let sawTerminalEvent = false
  let sawPublicText = false

  const cancelSubscription = () => {
    if (subscription) {
      void subscription.cancel().catch(() => {})
    }
  }
  controller.signal.addEventListener('abort', cancelSubscription, { once: true })

  try {
    controller.signal.throwIfAborted()
    const stream = await input.scope.client.ai.text.streamTurn(turnInput)
    subscription = stream

    if (controller.signal.aborted) {
      cancelSubscription()
      input.observation.completion = 'cancelled'
      return
    }

    for await (const rawEvent of stream) {
      const event = rawEvent as NimiLocalAppTextTurnEvent
      if (controller.signal.aborted) {
        input.observation.completion = 'cancelled'
        break
      }

      if (event.type === 'delta') {
        if (event.traceId) input.observation.traceId = event.traceId
        if (typeof event.text === 'string' && event.text.length > 0) {
          sawPublicText = true
          input.observation.text += event.text
          yield event.text
        }
      } else if (event.type === 'tool-call') {
        if (event.traceId) input.observation.traceId = event.traceId
        input.observation.toolCalls.push(event.toolCall)
      } else if (event.type === 'completed') {
        sawTerminalEvent = true
        if (event.traceId) input.observation.traceId = event.traceId
        if (event.configuration) input.observation.configuration = event.configuration
        const mappedUsage = mapNimiUsage(event.usage)
        if (mappedUsage) input.observation.usage = mappedUsage
        const mappedFinish = mapNimiFinishReason(event.finishReason)
        input.observation.finishReason = mappedFinish

        if (mappedFinish === 'length') {
          input.observation.completion = 'incomplete'
        } else if (mappedFinish === 'content_filter') {
          input.observation.completion = 'failed'
        } else if (mappedFinish === 'stop') {
          input.observation.completion = sawPublicText ? 'complete' : 'incomplete'
        } else if (mappedFinish === 'tool_calls') {
          input.observation.completion =
            (input.allowToolCallsOnly && input.observation.toolCalls.length > 0) || sawPublicText
              ? 'complete'
              : 'incomplete'
        } else {
          input.observation.completion = 'unknown'
        }
        break
      } else if (event.type === 'failed') {
        sawTerminalEvent = true
        if (event.traceId) input.observation.traceId = event.traceId
        input.observation.reasonCode = event.reasonCode
        input.observation.actionHint = event.actionHint
        input.observation.completion = 'failed'
        throw new NimiIncompleteResponseError({
          message: `Nimi AI stream failed (${event.reasonCode || 'unknown'}${event.actionHint ? `: ${event.actionHint}` : ''})`,
          completion: 'failed',
          finishReason: input.observation.finishReason,
          partialText: input.observation.text,
          reasonCode: event.reasonCode,
        })
      }
    }

    if (!sawTerminalEvent) {
      input.observation.completion = controller.signal.aborted ? 'cancelled' : 'unknown'
    }
  } catch (error) {
    if (error instanceof NimiIncompleteResponseError) {
      throw error
    }
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      input.observation.completion = 'cancelled'
      throw error
    }
    input.observation.completion = sawPublicText ? 'unknown' : 'failed'
    throw error
  } finally {
    unregister()
    input.signal?.removeEventListener('abort', onCallerAbort)
    input.scope.signal?.removeEventListener('abort', onScopeAbort)
    controller.signal.removeEventListener('abort', cancelSubscription)
    if (!sawTerminalEvent) {
      cancelSubscription()
    }
  }
}

/**
 * Executes a non-streaming Nimi Runtime text generation (`scope.client.ai.scenario.execute`
 * with `{ type: 'text-generate', ... }`) and enforces explicit SDK terminal states.
 * Never returns incomplete (`length`) or refused (`content-filter`) output as complete prose.
 */
export async function executeNimiTextGenerate(input: {
  readonly scope: NimiAppScope
  readonly slotId: NimiTextSlotId
  readonly spec: NimiLocalAppTextTurnSpecInput
  readonly selection?: NimiAppAIConfigSelection
  readonly signal?: AbortSignal
  readonly allowToolCallsOnly?: boolean
}): Promise<NimiTextTurnRunObservation> {
  const controller = new AbortController()
  const unregister = registerActiveNimiAIAbortController(controller)
  const onCallerAbort = () => controller.abort(input.signal?.reason)
  const onScopeAbort = () => controller.abort(input.scope.signal?.reason)

  if (input.signal?.aborted) controller.abort(input.signal.reason)
  else input.signal?.addEventListener('abort', onCallerAbort, { once: true })

  if (input.scope.signal?.aborted) controller.abort(input.scope.signal.reason)
  else input.scope.signal?.addEventListener('abort', onScopeAbort, { once: true })

  try {
    controller.signal.throwIfAborted()
    const result = await input.scope.client.ai.scenario.execute(
      { type: 'text-generate', ...input.spec },
      {
        signal: controller.signal,
        selection: input.selection ?? buildNimiSlotSelection(input.slotId),
      },
    )

    if (result.output.type !== 'text-generate') {
      throw new NimiIncompleteResponseError({
        message: `Unexpected Nimi scenario output type: ${result.output.type}`,
        completion: 'failed',
        finishReason: 'unknown',
        partialText: '',
      })
    }

    let text = ''
    const toolCalls: NimiLocalAppToolCall[] = []
    for (const item of result.output.items) {
      if (item.type === 'text') {
        text += item.text
      } else if (item.type === 'tool-call') {
        toolCalls.push(item.toolCall)
      }
    }

    const mappedFinish = mapNimiFinishReason(result.output.finishReason)
    const mappedUsage = mapNimiUsage(result.output.usage)

    if (mappedFinish === 'length') {
      throw new NimiIncompleteResponseError({
        message: 'Nimi AI response was truncated by output length limit (finishReason=length). Partial output preserved without adopting as finished prose.',
        completion: 'incomplete',
        finishReason: 'length',
        partialText: text,
      })
    }

    if (mappedFinish === 'content_filter') {
      throw new NimiIncompleteResponseError({
        message: 'Nimi AI response was stopped by content filter (finishReason=content-filter).',
        completion: 'failed',
        finishReason: 'content_filter',
        partialText: text,
      })
    }

    if (mappedFinish === 'tool_calls') {
      if (!input.allowToolCallsOnly && !text.trim()) {
        throw new NimiIncompleteResponseError({
          message: 'Nimi AI returned tool calls without text output.',
          completion: 'incomplete',
          finishReason: 'tool_calls',
          partialText: text,
        })
      }
      return {
        text,
        completion: 'complete',
        finishReason: 'tool_calls',
        usage: mappedUsage,
        toolCalls,
        traceId: result.traceId,
      }
    }

    if (mappedFinish !== 'stop') {
      throw new NimiIncompleteResponseError({
        message: `Nimi AI response ended with non-terminal finishReason (${String(result.output.finishReason)}).`,
        completion: 'unknown',
        finishReason: mappedFinish,
        partialText: text,
      })
    }

    if (!text.trim() && !(input.allowToolCallsOnly && toolCalls.length > 0)) {
      throw new NimiIncompleteResponseError({
        message: 'Nimi AI returned an empty text response.',
        completion: 'incomplete',
        finishReason: 'stop',
        partialText: text,
      })
    }

    return {
      text,
      completion: 'complete',
      finishReason: 'stop',
      usage: mappedUsage,
      toolCalls,
      traceId: result.traceId,
    }
  } finally {
    unregister()
    input.signal?.removeEventListener('abort', onCallerAbort)
    input.scope.signal?.removeEventListener('abort', onScopeAbort)
  }
}

export interface NimiTextEmbedResult {
  readonly vectors: number[][]
  readonly spaceId: string
  readonly usage?: TokenUsage
  readonly traceId: string
}

/**
 * Executes text embedding via Nimi Runtime (`scope.client.ai.scenario.execute` with
 * `{ type: 'text-embed', inputs, purpose }`) on the optional `embedding` slot, returning
 * the actual Runtime `spaceId` so cached chunk vectors are strictly space-isolated.
 */
export async function executeNimiTextEmbed(input: {
  readonly scope: NimiAppScope
  readonly texts: readonly string[]
  readonly purpose?: 'retrieval-document' | 'retrieval-query'
  readonly signal?: AbortSignal
}): Promise<NimiTextEmbedResult> {
  const controller = new AbortController()
  const unregister = registerActiveNimiAIAbortController(controller)
  const onCallerAbort = () => controller.abort(input.signal?.reason)
  const onScopeAbort = () => controller.abort(input.scope.signal?.reason)

  if (input.signal?.aborted) controller.abort(input.signal.reason)
  else input.signal?.addEventListener('abort', onCallerAbort, { once: true })

  if (input.scope.signal?.aborted) controller.abort(input.scope.signal.reason)
  else input.scope.signal?.addEventListener('abort', onScopeAbort, { once: true })

  try {
    controller.signal.throwIfAborted()
    const result = await input.scope.client.ai.scenario.execute(
      {
        type: 'text-embed',
        inputs: [...input.texts],
        ...(input.purpose ? { purpose: input.purpose } : {}),
      },
      {
        signal: controller.signal,
        selection: buildNimiSlotSelection('embedding'),
      },
    )

    if (result.output.type !== 'text-embed') {
      throw new Error(`Unexpected Nimi embedding output type: ${result.output.type}`)
    }

    const { vectors, spaceId, usage } = result.output
    if (!spaceId || typeof spaceId !== 'string' || !spaceId.trim()) {
      throw new Error('Nimi embedding response is missing required spaceId')
    }
    if (!Array.isArray(vectors) || vectors.length !== input.texts.length) {
      throw new Error(`Nimi embedding vector count mismatch: expected ${input.texts.length}, got ${vectors?.length ?? 0}`)
    }

    const copiedVectors = vectors.map(vec => {
      if (!Array.isArray(vec) || vec.length === 0 || vec.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
        throw new Error('Nimi embedding returned invalid vector values')
      }
      return [...vec]
    })

    return {
      vectors: copiedVectors,
      spaceId: spaceId.trim(),
      usage: mapNimiUsage(usage),
      traceId: result.traceId,
    }
  } finally {
    unregister()
    input.signal?.removeEventListener('abort', onCallerAbort)
    input.scope.signal?.removeEventListener('abort', onScopeAbort)
  }
}
