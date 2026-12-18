import type { NimiRequireRuntimeBlockedResult } from '@nimiplatform/app-shell'
import { classifyAITask, type AITaskKind } from '../ai/task-routing'

export type NimiTextSlotId = 'writing' | 'planning' | 'review'
export type NimiSlotId = NimiTextSlotId | 'embedding'

export interface NimiDeclaredSlotMeta {
  readonly slotId: NimiSlotId
  readonly capabilityContract: 'text.generate' | 'text.embed'
  readonly required: boolean
  readonly labelZh: string
  readonly labelEn: string
  readonly descriptionZh: string
  readonly descriptionEn: string
}

export const NIMI_DECLARED_SLOTS: readonly NimiDeclaredSlotMeta[] = Object.freeze([
  {
    slotId: 'writing',
    capabilityContract: 'text.generate',
    required: true,
    labelZh: '正文创作（writing）',
    labelEn: 'Prose Writing (writing)',
    descriptionZh: '章节正文生成、续写、划词润色/扩写/缩写/改写与持久化选区修改。',
    descriptionEn: 'Chapter drafting, continuation, quick polishing/expansion, and durable selection edits.',
  },
  {
    slotId: 'planning',
    capabilityContract: 'text.generate',
    required: true,
    labelZh: '策划与设定（planning）',
    labelEn: 'Planning & Worldbuilding (planning)',
    descriptionZh: '大纲、细纲、故事弧、角色设定、世界观、伏笔与章节规划。',
    descriptionEn: 'Outlines, story arcs, characters, worldbuilding, foreshadowing, and chapter plans.',
  },
  {
    slotId: 'review',
    capabilityContract: 'text.generate',
    required: true,
    labelZh: '审校与抽取（review）',
    labelEn: 'Review & Extraction (review)',
    descriptionZh: '章末整理、时间线/事实抽取、一致性与剧透边界检查、影响分析与去 AI 味审校。',
    descriptionEn: 'Chapter organization, fact extraction, consistency & spoiler checks, and de-AI review.',
  },
  {
    slotId: 'embedding',
    capabilityContract: 'text.embed',
    required: false,
    labelZh: '语义检索向量（embedding · 可选）',
    labelEn: 'Semantic Retrieval Embedding (embedding · Optional)',
    descriptionZh: '可选的章节检索块向量化；未配置时自动降级为本地关键词检索，不影响创作。',
    descriptionEn: 'Optional semantic chunk embeddings for chapter retrieval; falls back to keyword retrieval when unset.',
  },
])

const REVIEW_CATEGORY_PREFIXES = [
  'chapter.organize',
  'chapter.memory',
  'chapter.deai',
  'prose.selection.audit',
  'consistency.',
  'review.',
  'scene.verify',
  'history.consult',
  'state.extract',
  'fact.extract',
  'inventory.extract',
  'relation.extract',
  'codex.extract',
  'location.extract',
  'story.timeline',
  'character.structure',
  'foreshadow.structure',
  'ai.restructure',
  'import.',
  'reference.',
  'summary.',
  'style.learn',
  'prompt.examples',
  'retrieval.',
] as const

const PLANNING_CATEGORY_PREFIXES = [
  'outline.',
  'detail.',
  'worldview.',
  'world-group.',
  'character.',
  'story.',
  'story-arc.',
  'rules.',
  'foreshadow.',
  'geography.',
  'history.storm',
  'technology',
  'emotion.beat',
  'inspiration.',
  'codex.enrich',
  'agent.world-origin',
  'agent.character',
  'agent.inspiration',
  'agent.outline',
] as const

const WRITING_CATEGORY_PREFIXES = [
  'chapter.content',
  'chapter.continue',
  'chapter.toolbar',
  'chapter.',
  'prose.',
  'agent.prose',
  'style.calibrate',
] as const

/**
 * Deterministic mapping from StoryForge task category / `AITaskKind` to declared `nimi.app.yaml`
 * text `ai_slots` (`writing`, `planning`, `review`).
 */
export function resolveNimiSlotForTask(
  category?: string,
  taskKind?: AITaskKind | null,
  formalEntryId?: string | null,
): NimiTextSlotId {
  const normalizedEntryId = formalEntryId?.trim().toLowerCase() ?? ''
  if (normalizedEntryId) {
    if (REVIEW_CATEGORY_PREFIXES.some(prefix => normalizedEntryId === prefix || normalizedEntryId.startsWith(prefix))) {
      return 'review'
    }
  }

  const normalized = category?.trim().toLowerCase() ?? ''

  if (normalized) {
    if (REVIEW_CATEGORY_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(prefix))) {
      return 'review'
    }
    if (PLANNING_CATEGORY_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(prefix))) {
      return 'planning'
    }
    if (WRITING_CATEGORY_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(prefix))) {
      return 'writing'
    }
  }

  const effectiveTaskKind = taskKind ?? classifyAITask(category)
  switch (effectiveTaskKind) {
    case 'review':
    case 'extraction':
    case 'analysis':
    case 'agent-orchestrator':
      return 'review'
    case 'agent-world-origin':
    case 'agent-character':
    case 'agent-inspiration':
    case 'agent-outline':
      return 'planning'
    case 'agent-prose':
    case 'creation':
    default:
      return 'writing'
  }
}

export class NimiConnectionRequiredError extends Error {
  readonly code = 'NIMI_CONNECTION_REQUIRED' as const
  readonly blocked: NimiRequireRuntimeBlockedResult

  constructor(blocked: NimiRequireRuntimeBlockedResult) {
    super(`Nimi Runtime required (${blocked.reason}${blocked.slotId ? `, slot=${blocked.slotId}` : ''})`)
    this.name = 'NimiConnectionRequiredError'
    this.blocked = blocked
  }
}

export function isNimiConnectionRequiredError(error: unknown): error is NimiConnectionRequiredError {
  return (
    error instanceof NimiConnectionRequiredError
    || (typeof error === 'object'
      && error !== null
      && (error as { code?: unknown }).code === 'NIMI_CONNECTION_REQUIRED')
  )
}

export type NimiTextCompletionState = 'complete' | 'incomplete' | 'cancelled' | 'failed' | 'unknown'

export class NimiIncompleteResponseError extends Error {
  readonly code = 'NIMI_INCOMPLETE_RESPONSE' as const
  readonly completion: Exclude<NimiTextCompletionState, 'complete'>
  readonly finishReason: string | null
  readonly partialText: string
  readonly reasonCode: string | null

  constructor(input: {
    readonly message: string
    readonly completion: Exclude<NimiTextCompletionState, 'complete'>
    readonly finishReason: string | null
    readonly partialText: string
    readonly reasonCode?: string | null
  }) {
    super(input.message)
    this.name = 'NimiIncompleteResponseError'
    this.completion = input.completion
    this.finishReason = input.finishReason
    this.partialText = input.partialText
    this.reasonCode = input.reasonCode ?? null
  }
}

export function isNimiIncompleteResponseError(error: unknown): error is NimiIncompleteResponseError {
  return (
    error instanceof NimiIncompleteResponseError
    || (typeof error === 'object'
      && error !== null
      && (error as { code?: unknown }).code === 'NIMI_INCOMPLETE_RESPONSE')
  )
}
