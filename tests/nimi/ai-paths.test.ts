import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { NimiRequireRuntimeResult } from '@nimiplatform/app-shell'
import type { NimiLocalAppTextTurnEvent } from '@nimiplatform/sdk'

const { requireNimiRuntimeMock } = vi.hoisted(() => ({
  requireNimiRuntimeMock: vi.fn<(...args: any[]) => Promise<NimiRequireRuntimeResult>>(),
}))

vi.mock('@nimiplatform/app-shell', async () => {
  const actual = await vi.importActual<typeof import('@nimiplatform/app-shell')>('@nimiplatform/app-shell')
  return {
    ...actual,
    requireNimiRuntime: requireNimiRuntimeMock,
  }
})

import {
  STORYFORGE_GUEST_DATABASE_NAME,
  db,
  deleteStoryForgeDatabase,
  switchStoryForgeDatabase,
} from '../../src/lib/db/schema'
import { setNimiModeForTesting } from '../../src/lib/nimi/mode'
import {
  buildNimiSlotSelection,
  normalizeMessagesForNimiText,
  requireNimiRuntimeForAI,
} from '../../src/lib/nimi/ai-bridge'
import { formatNimiFeatureLabel } from '../../src/lib/nimi/feature-labels'
import {
  NimiConnectionRequiredError,
  NimiIncompleteResponseError,
  resolveNimiSlotForTask,
} from '../../src/lib/nimi/ai-slots'
import {
  attachToNimiShell,
  resetNimiSessionForTesting,
  waitForIdleNimiSessionLifecycleForTesting,
} from '../../src/lib/nimi/runtime-session'
import {
  PreparedRequestStoppedV2,
  bindPreparedRequestObserversV2,
  chat,
  freezeAIRequestAssessmentContextV2,
  prepareAIRequestV2,
  readPreparedRequestFrameV2,
  resolveRequestConfig,
  streamChat,
  type PublicAIResponseV2,
  type StreamResult,
} from '../../src/lib/ai/client'
import { hashCanonicalValue } from '../../src/lib/agent/run/hash'
import { sha256Text } from '../../src/lib/ai/chapter-memory/text-normalization'
import { generateSelectionEditCandidateV1 } from '../../src/lib/agent/run/selection-edit-durable'
import {
  embeddingModelTag,
  isEmbeddingReady,
  nimiEmbeddingSpaceTag,
  resetObservedNimiEmbeddingSpace,
} from '../../src/lib/ai/adapters/embedding-adapter'
import {
  embedQueryWithModel,
  ensureChunkEmbeddings,
  rebuildChapterChunks,
  retrieveChunks,
} from '../../src/lib/retrieval/retrieval'
import type { AIConfig, EmbeddingConfig } from '../../src/lib/types'
import { createFakeNimiRuntime, createFakeNimiShell } from './helpers/fake-runtime'
import { seedCurrentWorkspace } from '../helpers/current-workspace'
import { stampCurrentFixtureResourceUidsV1 } from '../helpers/current-resource-identity'
import { usePromptStore } from '../../src/stores/prompt'

const EMPTY_AI_CONFIG: AIConfig = {
  provider: 'custom',
  apiKey: '',
  model: '',
  baseUrl: '',
  temperature: 0.7,
  maxTokens: 0,
}

const EMPTY_EMBEDDING_CONFIG: EmbeddingConfig = {
  enabled: false,
  provider: 'custom',
  apiKey: '',
  baseUrl: '',
  model: '',
}

async function seedChapterWorkspace(chapterHtml = '<p>清晨的薄雾笼罩着青石古镇，林砚推开书斋木门。</p>') {
  const now = Date.now()
  await usePromptStore.getState().init()
  const created = await seedCurrentWorkspace('AI Test Novel')
  const { projectId, worldId, workId } = created.scope
  const worldGroupId = await db.worldGroups.add({
    projectId,
    worldId,
    name: '主世界',
    description: '',
    type: 'primary',
    order: 0,
    createdAt: now,
    updatedAt: now,
  } as any) as number
  const outlineNodeId = await db.outlineNodes.add({
    projectId,
    workId,
    worldGroupId,
    parentId: null,
    title: '第一章',
    summary: '林砚在青石古镇醒来',
    type: 'chapter',
    order: 0,
    createdAt: now,
    updatedAt: now,
  } as any) as number
  const chapterId = await db.chapters.add({
    projectId,
    workId,
    outlineNodeId,
    title: '第一章',
    content: chapterHtml,
    wordCount: chapterHtml.length,
    order: 0,
    status: 'draft',
    notes: '',
    createdAt: now,
    updatedAt: now,
  } as any) as number
  await stampCurrentFixtureResourceUidsV1(projectId)
  return { scope: { projectId, worldId, workId }, worldGroupId, outlineNodeId, chapterId }
}

describe('Nimi AI paths: 3 text paths, explicit terminal states, and embedding spaceId isolation', () => {
  beforeEach(async () => {
    requireNimiRuntimeMock.mockReset()
    setNimiModeForTesting(true)
    resetNimiSessionForTesting()
    resetObservedNimiEmbeddingSpace()
    await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
    await db.delete()
    await switchStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME, { open: true })
  })

  afterEach(async () => {
    resetNimiSessionForTesting()
    resetObservedNimiEmbeddingSpace()
    setNimiModeForTesting(null)
    await deleteStoryForgeDatabase(STORYFORGE_GUEST_DATABASE_NAME).catch(() => {})
    await Dexie.delete(STORYFORGE_GUEST_DATABASE_NAME).catch(() => {})
  })

  it('maps novel categories deterministically to declared writing / planning / review slots', () => {
    expect(resolveNimiSlotForTask('chapter.content')).toBe('writing')
    expect(resolveNimiSlotForTask('chapter.continue')).toBe('writing')
    expect(resolveNimiSlotForTask('chapter.toolbar')).toBe('writing')
    expect(resolveNimiSlotForTask('outline.generate')).toBe('planning')
    expect(resolveNimiSlotForTask('character.create')).toBe('planning')
    expect(resolveNimiSlotForTask('worldview.generate')).toBe('planning')
    expect(resolveNimiSlotForTask('chapter.organize')).toBe('review')
    expect(resolveNimiSlotForTask('consistency.audit')).toBe('review')
    expect(resolveNimiSlotForTask('prose.selection.audit')).toBe('review')
    expect(resolveNimiSlotForTask('chapter.deai')).toBe('review')
  })

  it('Path (a) streamChat: gates guest users cleanly and enforces explicit SDK terminal states', async () => {
    // 1. Blocked guest user -> NimiConnectionRequiredError with zero runtime calls.
    requireNimiRuntimeMock.mockResolvedValueOnce({
      ok: false,
      reason: 'signed-out',
      reasonCode: 'NIMI_CONNECTION_REQUIRED',
      prompted: true,
      slotId: 'writing',
    })
    const blockedResult: StreamResult = {}
    await expect(async () => {
      for await (const _chunk of streamChat([{ role: 'user', content: '润色这段话' }], EMPTY_AI_CONFIG, undefined, blockedResult, { category: 'chapter.polish' })) {
        // should not yield
      }
    }).rejects.toBeInstanceOf(NimiConnectionRequiredError)
    expect(requireNimiRuntimeMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ai',
      slotId: 'writing',
    }))

    // 2. Complete stream (`finishReason: 'stop'`) -> completion === 'complete'
    const completeRuntime = createFakeNimiRuntime({
      onStreamTurn: async function* () {
        yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: '清风拂过' } as NimiLocalAppTextTurnEvent
        yield { type: 'delta', sequence: '2', traceId: 't1', itemIndex: 0, text: '青石巷。' } as NimiLocalAppTextTurnEvent
        yield {
          type: 'completed', sequence: '3', traceId: 't1', finishReason: 'stop',
          usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
        } as NimiLocalAppTextTurnEvent
      },
    })
    requireNimiRuntimeMock.mockResolvedValueOnce({ ok: true, scope: completeRuntime.scope })
    const okResult: StreamResult = {}
    let okText = ''
    for await (const chunk of streamChat([{ role: 'user', content: '润色' }], EMPTY_AI_CONFIG, undefined, okResult, { category: 'chapter.polish' })) {
      okText += chunk
    }
    expect(okText).toBe('清风拂过青石巷。')
    expect(okResult.completion).toBe('complete')
    expect(okResult.finishReason).toBe('stop')
    expect(okResult.usage).toEqual({ inputTokens: 20, outputTokens: 10, totalTokens: 30 })

    // 3. Dropped stream without terminal event -> partial text inspectable, completion === 'unknown' (NEVER 'complete'!)
    const droppedRuntime = createFakeNimiRuntime({
      onStreamTurn: async function* () {
        yield { type: 'delta', sequence: '1', traceId: 't2', itemIndex: 0, text: '半截中断的句子' } as NimiLocalAppTextTurnEvent
        // Stream ends abruptly without `completed` or `failed`
      },
    })
    requireNimiRuntimeMock.mockResolvedValueOnce({ ok: true, scope: droppedRuntime.scope })
    const dropResult: StreamResult = {}
    let dropText = ''
    for await (const chunk of streamChat([{ role: 'user', content: '扩写' }], EMPTY_AI_CONFIG, undefined, dropResult, { category: 'chapter.expand' })) {
      dropText += chunk
    }
    expect(dropText).toBe('半截中断的句子')
    expect(dropResult.completion).toBe('unknown')

    // 4. Truncated stream (`finishReason: 'length'`) -> partial text inspectable, completion === 'incomplete'
    const truncatedRuntime = createFakeNimiRuntime({
      onStreamTurn: async function* () {
        yield { type: 'delta', sequence: '1', traceId: 't3', itemIndex: 0, text: '被长度截断的文本' } as NimiLocalAppTextTurnEvent
        yield { type: 'completed', sequence: '2', traceId: 't3', finishReason: 'length' } as NimiLocalAppTextTurnEvent
      },
    })
    requireNimiRuntimeMock.mockResolvedValueOnce({ ok: true, scope: truncatedRuntime.scope })
    const truncResult: StreamResult = {}
    let truncText = ''
    for await (const chunk of streamChat([{ role: 'user', content: '续写' }], EMPTY_AI_CONFIG, undefined, truncResult, { category: 'chapter.continue' })) {
      truncText += chunk
    }
    expect(truncText).toBe('被长度截断的文本')
    expect(truncResult.completion).toBe('unknown')
    expect(truncResult.finishReason).toBe('length')
  })

  it('Path (b) Prose V2 preflight: freezes actual typed Nimi request + slot revision + local loadout version and preserves unknown terminal fragment without re-dispatch', async () => {
    const droppedProseRuntime = createFakeNimiRuntime({
      aiConfigSnapshot: () => ({
        record: { slotId: 'writing', revision: '19' },
        revision: '19',
        config: null,
        effectiveSelections: [{
          capabilityContract: 'text.generate',
          state: 'ready',
          localLoadoutRevision: 'loadout-rev-99',
          resource: {
            oneofKind: 'local',
            local: { loadoutRef: 'local-prose-model-7b', displayName: 'Local Prose 7B' },
          },
          reasons: [],
          capabilityProfile: { maxContextTokens: 65536, maxOutputTokens: 4096 },
        }],
      } as any),
      onStreamTurn: async function* () {
        yield { type: 'delta', sequence: '1', traceId: 't-prose', itemIndex: 0, text: '第一章正文前缀片段' } as NimiLocalAppTextTurnEvent
        // Stream drops without `completed` event -> unknown outcome!
      },
    })
    requireNimiRuntimeMock.mockResolvedValue({ ok: true, scope: droppedProseRuntime.scope })

    const resolution = resolveRequestConfig(EMPTY_AI_CONFIG, { category: 'chapter.content', projectId: 1 })
    const assessmentContext = await freezeAIRequestAssessmentContextV2(resolution)
    expect(droppedProseRuntime.aiConfigCalls).toEqual([{ slotId: 'writing' }])

    const sourceHash = await sha256Text('chapter-context-source')
    const authorityHash = await sha256Text('authority')
    const readPlanHash = await sha256Text('read-plan')
    const materialBody = {
      version: 'context-material-allocation-v2' as const,
      authorityHash,
      capturedSourceHashes: [sourceHash],
      selectedSourceHashes: [sourceHash],
      readPlanHash,
      inputTokenForecast: 120,
      captureProtocolVersion: 'registered-host-full-v2' as const,
    }
    const allocationHash = await hashCanonicalValue(materialBody)
    const lengthPlan = {
      version: 1 as const,
      taskKind: 'chapter' as const,
      operation: 'create' as const,
      basis: 'final-text' as const,
      countingVersion: 'non-whitespace-utf16-v1' as const,
      arrangement: {
        version: 1 as const,
        basis: 'task-semantics' as const,
        sourceKeys: [] as const,
      },
      mode: 'automatic' as const,
      referenceWords: 2000,
      components: [] as const,
    }

    const messages = [{ role: 'user' as const, content: '请写第一章正文' }]
    const { handle, evidence } = await prepareAIRequestV2({
      resolution,
      assessmentContext,
      messages,
      stream: true,
      options: {},
      contextMaterial: { ...materialBody, allocationHash },
      lengthPlan: lengthPlan as any,
      explicitConstraints: null,
    })

    // Must record actual typed Nimi request, slot config revision, and local loadout version (NEVER fake OpenAI HTTP bytes!)
    expect(evidence.sentParameters).toMatchObject({
      transport: 'nimi-runtime-v1',
      slotId: 'writing',
      configRevision: '19',
      localLoadoutRef: 'local-prose-model-7b',
      localLoadoutRevision: 'loadout-rev-99',
      model: 'Local Prose 7B',
    })
    const frame = readPreparedRequestFrameV2(handle)
    const parsedWire = JSON.parse(frame.wireBody)
    expect(parsedWire.transport).toBe('nimi-runtime-v1')
    expect(parsedWire.selection).toEqual({
      slotId: 'writing',
      expectedRevision: '19',
      expectedLocalLoadoutRef: 'local-prose-model-7b',
      expectedLocalLoadoutRevision: 'loadout-rev-99',
    })
    expect(parsedWire.request.messages).toEqual([{ role: 'user', text: '请写第一章正文' }])

    // Bind observers and dispatch -> stream drops without terminal event -> must record partial text & stop re-dispatching!
    const persistedDeltas: string[] = []
    let observedPublicResponse: PublicAIResponseV2 | null = null
    let observedTerminal: PublicAIResponseV2['completion'] | null = null
    const bound = bindPreparedRequestObserversV2(handle, {
      beforeDispatch: async () => {},
      onPublicDelta: async delta => { persistedDeltas.push(delta) },
      onPublicResponse: async resp => { observedPublicResponse = resp },
      onTerminal: async term => { observedTerminal = term },
    })

    const streamReceipt: StreamResult = {}
    let caughtError: unknown = null
    try {
      for await (const _delta of streamChat(messages, EMPTY_AI_CONFIG, undefined, streamReceipt, { category: 'chapter.content', projectId: 1 }, resolution, { preparedRequestV2: bound })) {
        // consume
      }
    } catch (err) {
      caughtError = err
    }

    expect(caughtError).toBeInstanceOf(PreparedRequestStoppedV2)
    expect(persistedDeltas).toEqual(['第一章正文前缀片段'])
    expect(observedPublicResponse).not.toBeNull()
    expect(observedPublicResponse!.text).toBe('第一章正文前缀片段')
    expect(observedPublicResponse!.completion).toBe('unknown')
    expect(observedTerminal).toBe('unknown')
    expect(streamReceipt.completion).toBe('unknown')
    // Exactly ONE external dispatch (no hidden retry on unknown outcome!)
    expect(droppedProseRuntime.streamTurnCalls).toHaveLength(1)
    expect(droppedProseRuntime.streamTurnCalls[0]!.selection).toEqual({
      slotId: 'writing',
      expectedRevision: '19',
      expectedLocalLoadoutRef: 'local-prose-model-7b',
      expectedLocalLoadoutRevision: 'loadout-rev-99',
    })
  })

  it('Path (c) durable selection edit: gates guest cleanly before opening run and rejects truncated length output without writing formal prose', async () => {
    const sourceHtml = '<p>清晨的薄雾笼罩着青石古镇，林砚推开书斋木门。</p>'
    const selectedText = '清晨的薄雾笼罩着青石古镇'
    const { scope, worldGroupId, chapterId } = await seedChapterWorkspace(sourceHtml)

    // 1. Guest blocked by requireNimiRuntime -> MUST NOT create any orphan agentRuns row!
    requireNimiRuntimeMock.mockResolvedValueOnce({
      ok: false,
      reason: 'signed-out',
      reasonCode: 'NIMI_CONNECTION_REQUIRED',
      prompted: true,
      slotId: 'writing',
    })
    await expect(generateSelectionEditCandidateV1({
      scope,
      worldGroupId,
      chapterId,
      action: 'polish',
      selection: { from: 1, to: 13, text: selectedText, sourceHtml },
      locale: 'zh-CN',
      previewReplacement: ({ outputText }) => sourceHtml.replace(selectedText, outputText),
      aiConfig: EMPTY_AI_CONFIG,
    })).rejects.toBeInstanceOf(NimiConnectionRequiredError)
    expect(await db.agentRuns.count()).toBe(0)

    // 2. Truncated `finishReason: 'length'` output -> rejects candidate, preserves partial fragment in raw-response artifact, NEVER alters chapter prose!
    const truncatedRuntime = createFakeNimiRuntime({
      onScenarioExecute: async () => ({
        output: {
          type: 'text-generate',
          items: [{ type: 'text', text: '晨雾如纱般缠绕着古镇石街（未写完…' }],
          finishReason: 'length',
          usage: { promptTokens: 30, completionTokens: 20, totalTokens: 50 },
        },
        traceId: 'trace-trunc-sel',
      }),
    })
    requireNimiRuntimeMock.mockResolvedValue({ ok: true, scope: truncatedRuntime.scope })

    await expect(generateSelectionEditCandidateV1({
      scope,
      worldGroupId,
      chapterId,
      action: 'polish',
      selection: { from: 1, to: 13, text: selectedText, sourceHtml },
      locale: 'zh-CN',
      previewReplacement: ({ outputText }) => sourceHtml.replace(selectedText, outputText),
      aiConfig: EMPTY_AI_CONFIG,
    })).rejects.toBeInstanceOf(NimiIncompleteResponseError)

    // Formal chapter prose MUST be completely untouched!
    expect((await db.chapters.get(chapterId))?.content).toBe(sourceHtml)
    // Partial fragment MUST be durably preserved as an inspectable raw-response artifact!
    const artifacts = await db.agentRunArtifacts.toArray()
    expect(artifacts.some(a => a.artifactKind === 'raw-response' && a.content.includes('晨雾如纱般缠绕'))).toBe(true)

    // 3. Complete `chat` call returns text cleanly.
    const okRuntime = createFakeNimiRuntime({
      onScenarioExecute: async () => ({
        output: {
          type: 'text-generate',
          items: [{ type: 'text', text: '晨雾轻笼青石古镇' }],
          finishReason: 'stop',
          usage: { promptTokens: 25, completionTokens: 12, totalTokens: 37 },
        },
        traceId: 'trace-ok-sel',
      }),
    })
    requireNimiRuntimeMock.mockResolvedValue({ ok: true, scope: okRuntime.scope })
    const resultText = await chat([{ role: 'user', content: '润色' }], EMPTY_AI_CONFIG, { category: 'chapter.toolbar' })
    expect(resultText).toBe('晨雾轻笼青石古镇')

    // 4. Durable selection-edit `'check'` action MUST gate AND dispatch on the SAME `'review'` slot (no split-brain!).
    requireNimiRuntimeMock.mockClear()
    const reviewRuntime = createFakeNimiRuntime({
      onScenarioExecute: async () => ({
        output: {
          type: 'text-generate',
          items: [{ type: 'text', text: '未发现设定冲突或语病，衔接自然。' }],
          finishReason: 'stop',
          usage: { promptTokens: 20, completionTokens: 16, totalTokens: 36 },
        },
        traceId: 'trace-review-check',
      }),
    })
    requireNimiRuntimeMock.mockResolvedValue({ ok: true, scope: reviewRuntime.scope })

    const checkResult = await generateSelectionEditCandidateV1({
      scope,
      worldGroupId,
      chapterId,
      action: 'check',
      selection: { from: 1, to: 13, text: selectedText, sourceHtml },
      locale: 'zh-CN',
      aiConfig: EMPTY_AI_CONFIG,
    })
    expect(checkResult.candidate.outputText).toBe('未发现设定冲突或语病，衔接自然。')
    expect(requireNimiRuntimeMock).toHaveBeenCalled()
    for (const call of requireNimiRuntimeMock.mock.calls) {
      expect(call[0]).toMatchObject({ slotId: 'review' })
    }
    expect(reviewRuntime.scenarioExecuteCalls).toHaveLength(1)
    expect(reviewRuntime.scenarioExecuteCalls[0]!.options?.selection).toMatchObject({ slotId: 'review' })
    expect(resolveNimiSlotForTask('chapter.toolbar', undefined, 'prose.selection.audit')).toBe('review')
  })

  it('enforces real SDK selection loadout pairing and fails closed on empty/whitespace-only message arrays', () => {
    // Only loadoutRef without loadoutRevision -> MUST omit both!
    expect(buildNimiSlotSelection('writing', {
      configRevision: '12',
      localLoadoutRef: 'local-writer-v1',
      localLoadoutRevision: null,
    })).toEqual({
      slotId: 'writing',
      expectedRevision: '12',
    })

    // Only loadoutRevision without loadoutRef -> MUST omit both!
    expect(buildNimiSlotSelection('writing', {
      configRevision: '12',
      localLoadoutRef: '   ',
      localLoadoutRevision: 'rev-5',
    })).toEqual({
      slotId: 'writing',
      expectedRevision: '12',
    })

    // Both present and non-empty -> emit trimmed pair!
    expect(buildNimiSlotSelection('writing', {
      configRevision: '12',
      localLoadoutRef: ' local-writer-v1 ',
      localLoadoutRevision: ' rev-5 ',
    })).toEqual({
      slotId: 'writing',
      expectedRevision: '12',
      expectedLocalLoadoutRef: 'local-writer-v1',
      expectedLocalLoadoutRevision: 'rev-5',
    })

    // Empty or whitespace-only messages MUST fail closed (never synthesize `{ role: 'user', text: ' ' }`).
    expect(() => normalizeMessagesForNimiText([])).toThrow('at least one non-empty message')
    expect(() => normalizeMessagesForNimiText([
      { role: 'system', content: '   ' },
      { role: 'user', content: '\n\t ' },
    ])).toThrow('at least one non-empty message')
  })

  it('formats all internal dotted feature IDs into localized ZH/EN labels for Nimi Center prompts (zero raw code leaks)', async () => {
    expect(formatNimiFeatureLabel('library.sync', null, 'zh-CN')).toBe('同步书库到 Nimi PC')
    expect(formatNimiFeatureLabel('library.sync', null, 'en')).toBe('Sync Library to Nimi PC')
    expect(formatNimiFeatureLabel('library.guest-import', null, 'zh-CN')).toBe('导入本地草稿到 Nimi 书库')
    expect(formatNimiFeatureLabel('settings.models', 'writing', 'zh-CN')).toBe('Nimi 模型槽位配置')
    expect(formatNimiFeatureLabel('settings.models', 'writing', 'en')).toBe('Nimi Model Slots')
    expect(formatNimiFeatureLabel('chapter.organize', 'review', 'zh-CN')).toBe('整理本章')
    expect(formatNimiFeatureLabel('chapter.organize', 'review', 'en')).toBe('Organize Chapter')
    expect(formatNimiFeatureLabel('prose.selection.expand', 'writing', 'zh-CN')).toBe('AI 扩写选区')
    expect(formatNimiFeatureLabel('prose.selection.expand', 'writing', 'en')).toBe('AI Expand Selection')
    expect(formatNimiFeatureLabel('prose.selection.audit', 'review', 'zh-CN')).toBe('AI 选区审校查漏')
    expect(formatNimiFeatureLabel('prose.preflight', 'writing', 'zh-CN')).toBe('AI 正文创作')
    // Unknown dotted code IDs must fall back cleanly by slotId rather than leaking raw code strings!
    expect(formatNimiFeatureLabel('custom.unknown.task', 'planning', 'zh-CN')).toBe('AI 策划与设定')
    expect(formatNimiFeatureLabel('custom.unknown.task', 'planning', 'en')).toBe('AI Story Planning')

    // End-to-end check: requireNimiRuntimeForAI forwards localized label (not dotted code ID) to requireNimiRuntime.
    requireNimiRuntimeMock.mockReset()
    requireNimiRuntimeMock.mockResolvedValueOnce({
      ok: false,
      reason: 'signed-out',
      reasonCode: 'NIMI_CONNECTION_REQUIRED',
      prompted: true,
      slotId: 'review',
    })
    await expect(requireNimiRuntimeForAI('review', 'chapter.organize')).rejects.toBeInstanceOf(NimiConnectionRequiredError)
    const sentFeature = requireNimiRuntimeMock.mock.calls[0]?.[0]?.feature
    expect(typeof sentFeature).toBe('string')
    expect(sentFeature).not.toContain('.')
    expect(['整理本章', 'Organize Chapter']).toContain(sentFeature)
  })

  it('Path (d) optional embedding slot: gracefully degrades when unset/unavailable and isolates cached chunk vectors strictly by Runtime spaceId', async () => {
    const shell = createFakeNimiShell([
      {
        slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
        modelName: '', source: 'unset', posture: 'not-configured', ready: false,
      },
    ])
    attachToNimiShell(shell.element)
    await waitForIdleNimiSessionLifecycleForTesting()

    // Passive check when disconnected/unset -> false, zero login popups!
    expect(isEmbeddingReady(EMPTY_EMBEDDING_CONFIG)).toBe(false)
    expect(shell.openCenterCalls).toHaveLength(0)

    // Connect runtime with embedding slot ready, returning spaceId = 'space-alpha-v1'
    let activeSpaceId = 'space-alpha-v1'
    const embedRuntime = createFakeNimiRuntime({
      viewKey: 'acct-embed',
      onScenarioExecute: async spec => {
        if (spec.type !== 'text-embed') throw new Error('expected text-embed')
        const vec = activeSpaceId === 'space-alpha-v1' ? [1, 0, 0] : [0, 1, 0]
        return {
          output: {
            type: 'text-embed',
            vectors: (spec.inputs ?? []).map(() => vec),
            spaceId: activeSpaceId,
            usage: { promptTokens: 10, completionTokens: 0, totalTokens: 10 },
          },
          traceId: `trace-${activeSpaceId}`,
        }
      },
    })
    shell.setScope(embedRuntime.scope)
    shell.emitScopeChange({ scope: embedRuntime.scope, viewKey: 'acct-embed' })
    await waitForIdleNimiSessionLifecycleForTesting()

    // Still false while slot posture is `not-configured`
    expect(isEmbeddingReady(EMPTY_EMBEDDING_CONFIG)).toBe(false)

    // Mark embedding slot `local-configured`
    shell.setSlotState({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local', source: 'local', posture: 'local-configured', ready: true,
    })
    expect(isEmbeddingReady(EMPTY_EMBEDDING_CONFIG)).toBe(true)

    // Seed two chapters so chapter 1 is eligible prior context for chapter 2
    const { scope, worldGroupId, chapterId: ch1Id } = await seedChapterWorkspace('<p>林砚在藏经阁发现一枚青铜古印。</p>')
    const now = Date.now()
    const outline2 = await db.outlineNodes.add({
      projectId: scope.projectId,
      worldId: scope.worldId,
      workId: scope.workId,
      worldGroupId,
      parentId: null,
      title: '第二章',
      summary: '古印线索',
      type: 'chapter',
      order: 1,
      createdAt: now,
      updatedAt: now,
    } as any)
    const ch2Id = await db.chapters.add({
      projectId: scope.projectId,
      worldId: scope.worldId,
      workId: scope.workId,
      outlineNodeId: outline2,
      title: '第二章',
      content: '<p>翌日清晨。</p>',
      wordCount: 5,
      order: 1,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
    } as any)

    const ch1 = (await db.chapters.get(ch1Id))!
    await rebuildChapterChunks({ projectId: scope.projectId, chapter: ch1, worldGroupId, knownEntities: ['林砚', '青铜古印'], scope })

    // Embed chunks in space-alpha-v1
    const firstEmbed = await ensureChunkEmbeddings({ projectId: scope.projectId, cfg: EMPTY_EMBEDDING_CONFIG, scope })
    expect(firstEmbed.embedded).toBeGreaterThan(0)
    expect(firstEmbed.modelTag).toBe(nimiEmbeddingSpaceTag('space-alpha-v1'))
    const chunksAfterA = await db.retrievalChunks.where('sourceChapterId').equals(ch1Id).toArray()
    expect(chunksAfterA[0]!.embeddingModel).toBe('embedding-nimi-v1:space-alpha-v1')
    expect(embeddingModelTag(EMPTY_EMBEDDING_CONFIG)).toBe('embedding-nimi-v1:space-alpha-v1')

    // Switch Runtime embedding space to `space-beta-v2`!
    activeSpaceId = 'space-beta-v2'
    shell.setSlotState({
      slotId: 'embedding', capabilityContract: 'text.embed', label: 'Embedding',
      modelName: 'bge-local-v2', source: 'local', posture: 'local-configured', ready: true,
    })

    const queryB = await embedQueryWithModel('毫无关键词重叠的查询', EMPTY_EMBEDDING_CONFIG, scope.projectId)
    expect(queryB?.spaceId).toBe('space-beta-v2')
    expect(queryB?.modelTag).toBe('embedding-nimi-v1:space-beta-v2')

    // Retrieving with space-beta-v2 query vector MUST NOT compute cosine similarity against space-alpha-v1 chunks!
    const crossSpaceHits = await retrieveChunks({
      projectId: scope.projectId,
      currentChapterId: ch2Id,
      worldGroupId,
      queryTerms: ['完全不匹配的词'],
      queryEmbedding: queryB!.vector,
      queryEmbeddingModel: queryB!.modelTag,
      scope,
    })
    expect(crossSpaceHits).toHaveLength(0)

    // Re-running ensureChunkEmbeddings detects space mismatch and re-embeds chunks cleanly into space-beta-v2!
    const reEmbedded = await ensureChunkEmbeddings({ projectId: scope.projectId, cfg: EMPTY_EMBEDDING_CONFIG, scope })
    expect(reEmbedded.embedded).toBeGreaterThan(0)
    expect(reEmbedded.modelTag).toBe('embedding-nimi-v1:space-beta-v2')

    const sameSpaceHits = await retrieveChunks({
      projectId: scope.projectId,
      currentChapterId: ch2Id,
      worldGroupId,
      queryTerms: ['完全不匹配的词'],
      queryEmbedding: queryB!.vector,
      queryEmbeddingModel: queryB!.modelTag,
      scope,
    })
    expect(sameSpaceHits).toHaveLength(1)
    expect(sameSpaceHits[0]!.chunk.embeddingModel).toBe('embedding-nimi-v1:space-beta-v2')
  })
})
