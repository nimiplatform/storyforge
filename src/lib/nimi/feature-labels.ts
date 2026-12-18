import { getLang } from '../../i18n'
import type { NimiSlotId } from './ai-slots'

interface LocalizedFeatureLabel {
  readonly zh: string
  readonly en: string
}

const EXACT_FEATURE_LABELS: Readonly<Record<string, LocalizedFeatureLabel>> = {
  'library.sync': { zh: '同步书库到 Nimi PC', en: 'Sync Library to Nimi PC' },
  'library.guest-import': { zh: '导入本地草稿到 Nimi 书库', en: 'Import Local Drafts to Nimi Library' },
  'settings.models': { zh: 'Nimi 模型槽位配置', en: 'Nimi Model Slots' },
  'chapter.organize': { zh: '整理本章', en: 'Organize Chapter' },
  'chapter.memory': { zh: '章节记忆整理', en: 'Chapter Memory' },
  'chapter.deai': { zh: '去 AI 味润色', en: 'De-AI Polish' },
  'chapter.de-ai': { zh: '去 AI 味润色', en: 'De-AI Polish' },
  'chapter.content': { zh: 'AI 章节写作', en: 'AI Chapter Writing' },
  'chapter.continue': { zh: 'AI 章节续写', en: 'AI Chapter Continuation' },
  'chapter.expand': { zh: 'AI 扩写选区', en: 'AI Expand Selection' },
  'chapter.polish': { zh: 'AI 润色选区', en: 'AI Polish Selection' },
  'chapter.condense': { zh: 'AI 缩写选区', en: 'AI Condense Selection' },
  'chapter.shorten': { zh: 'AI 缩写选区', en: 'AI Condense Selection' },
  'chapter.rewrite': { zh: 'AI 改写选区', en: 'AI Rewrite Selection' },
  'chapter.check': { zh: 'AI 选区审校查漏', en: 'AI Selection Audit' },
  'chapter.toolbar': { zh: 'AI 划词编辑', en: 'AI Selection Edit' },
  'prose.selection.expand': { zh: 'AI 扩写选区', en: 'AI Expand Selection' },
  'prose.selection.polish': { zh: 'AI 润色选区', en: 'AI Polish Selection' },
  'prose.selection.condense': { zh: 'AI 缩写选区', en: 'AI Condense Selection' },
  'prose.selection.shorten': { zh: 'AI 缩写选区', en: 'AI Condense Selection' },
  'prose.selection.rewrite': { zh: 'AI 改写选区', en: 'AI Rewrite Selection' },
  'prose.selection.audit': { zh: 'AI 选区审校查漏', en: 'AI Selection Audit' },
  'prose.selection.check': { zh: 'AI 选区审校查漏', en: 'AI Selection Audit' },
  'prose.selection.deai': { zh: '去 AI 味润色', en: 'De-AI Polish' },
  'prose.selection.deai-full': { zh: '全文去 AI 味润色', en: 'Full De-AI Polish' },
  'prose.selection.execute': { zh: 'AI 划词编辑', en: 'AI Selection Edit' },
  'prose.preflight': { zh: 'AI 正文创作', en: 'AI Prose Writing' },
  'prose.dispatch': { zh: 'AI 正文创作', en: 'AI Prose Writing' },
  'prose.chapter.generate.v2': { zh: 'AI 章节写作', en: 'AI Chapter Writing' },
  'prose.chapter.continue.v2': { zh: 'AI 章节续写', en: 'AI Chapter Continuation' },
  'ai.stream': { zh: 'AI 文本生成', en: 'AI Text Generation' },
  'ai.chat': { zh: 'AI 写作助手', en: 'AI Writing Assistant' },
  'ai.restructure': { zh: 'AI 结构审校', en: 'AI Structure Review' },
}

const PREFIX_FEATURE_LABELS: ReadonlyArray<readonly [string, LocalizedFeatureLabel]> = [
  ['prose.selection.', { zh: 'AI 划词编辑', en: 'AI Selection Edit' }],
  ['prose.chapter.continue', { zh: 'AI 章节续写', en: 'AI Chapter Continuation' }],
  ['prose.chapter.', { zh: 'AI 章节写作', en: 'AI Chapter Writing' }],
  ['chapter.organize', { zh: '整理本章', en: 'Organize Chapter' }],
  ['chapter.memory', { zh: '章节记忆整理', en: 'Chapter Memory' }],
  ['chapter.deai', { zh: '去 AI 味润色', en: 'De-AI Polish' }],
  ['chapter.', { zh: 'AI 章节创作', en: 'AI Chapter Writing' }],
  ['prose.', { zh: 'AI 正文创作', en: 'AI Prose Writing' }],
  ['agent.prose', { zh: 'AI 正文创作', en: 'AI Prose Writing' }],
  ['style.calibrate', { zh: 'AI 文风校准', en: 'AI Style Calibration' }],
  ['style.learn', { zh: 'AI 文风学习', en: 'AI Style Learning' }],
  ['outline.', { zh: 'AI 大纲策划', en: 'AI Outline Planning' }],
  ['detail.', { zh: 'AI 细纲策划', en: 'AI Detailed Outline Planning' }],
  ['agent.outline', { zh: 'AI 大纲策划', en: 'AI Outline Planning' }],
  ['story-arc.', { zh: 'AI 故事弧策划', en: 'AI Story Arc Planning' }],
  ['story.timeline', { zh: 'AI 故事时间线抽取', en: 'AI Story Timeline Extraction' }],
  ['story.', { zh: 'AI 故事策划', en: 'AI Story Planning' }],
  ['worldview.', { zh: 'AI 世界观设定', en: 'AI Worldbuilding' }],
  ['world-group.', { zh: 'AI 世界观设定', en: 'AI Worldbuilding' }],
  ['world.', { zh: 'AI 世界观设定', en: 'AI Worldbuilding' }],
  ['agent.world-origin', { zh: 'AI 世界观设定', en: 'AI Worldbuilding' }],
  ['geography.', { zh: 'AI 地理设定', en: 'AI Geography Design' }],
  ['history.storm', { zh: 'AI 历史推演', en: 'AI History Brainstorming' }],
  ['history.consult', { zh: 'AI 历史设定核查', en: 'AI History Verification' }],
  ['technology', { zh: 'AI 科技/体系设定', en: 'AI System Design' }],
  ['character.structure', { zh: 'AI 角色结构抽取', en: 'AI Character Extraction' }],
  ['character.', { zh: 'AI 角色设定', en: 'AI Character Design' }],
  ['agent.character', { zh: 'AI 角色设定', en: 'AI Character Design' }],
  ['foreshadow.structure', { zh: 'AI 伏笔结构抽取', en: 'AI Foreshadow Extraction' }],
  ['foreshadow.', { zh: 'AI 伏笔策划', en: 'AI Foreshadow Planning' }],
  ['inspiration.', { zh: 'AI 灵感构思', en: 'AI Brainstorming' }],
  ['agent.inspiration', { zh: 'AI 灵感构思', en: 'AI Brainstorming' }],
  ['rules.', { zh: 'AI 创作规则', en: 'AI Creative Rules' }],
  ['emotion.beat', { zh: 'AI 情绪节拍', en: 'AI Emotion Beats' }],
  ['codex.extract', { zh: 'AI 设定词条抽取', en: 'AI Codex Extraction' }],
  ['codex.', { zh: 'AI 设定词条', en: 'AI Codex Entries' }],
  ['consistency.', { zh: 'AI 一致性审校', en: 'AI Consistency Review' }],
  ['review.', { zh: 'AI 稿件审校', en: 'AI Manuscript Review' }],
  ['scene.verify', { zh: 'AI 场景一致性核查', en: 'AI Scene Verification' }],
  ['state.extract', { zh: 'AI 状态卡片抽取', en: 'AI State Extraction' }],
  ['fact.extract', { zh: 'AI 事实抽取', en: 'AI Fact Extraction' }],
  ['inventory.extract', { zh: 'AI 物品账本抽取', en: 'AI Inventory Extraction' }],
  ['relation.extract', { zh: 'AI 人物关系抽取', en: 'AI Relation Extraction' }],
  ['location.extract', { zh: 'AI 地点抽取', en: 'AI Location Extraction' }],
  ['reference.', { zh: 'AI 拆书与参考分析', en: 'AI Reference Analysis' }],
  ['import.', { zh: 'AI 文档导入分析', en: 'AI Document Import Analysis' }],
  ['summary.', { zh: 'AI 摘要生成', en: 'AI Summary Generation' }],
  ['prompt.examples', { zh: 'AI 提示词示例整理', en: 'AI Prompt Examples' }],
  ['retrieval.', { zh: 'AI 语义检索', en: 'AI Semantic Retrieval' }],
  ['embedding', { zh: 'AI 语义检索向量化', en: 'AI Semantic Embedding' }],
]

const SLOT_FALLBACK_LABELS: Readonly<Record<NimiSlotId, LocalizedFeatureLabel>> = {
  writing: { zh: 'AI 正文创作', en: 'AI Prose Writing' },
  planning: { zh: 'AI 策划与设定', en: 'AI Story Planning' },
  review: { zh: 'AI 审校与整理', en: 'AI Review & Organization' },
  embedding: { zh: 'AI 语义检索向量化', en: 'AI Semantic Embedding' },
}

const DEFAULT_FALLBACK_LABEL: LocalizedFeatureLabel = {
  zh: 'AI 写作助手',
  en: 'AI Writing Assistant',
}

// Matches internal dotted/underscored code identifiers such as `library.sync`,
// `chapter.organize`, `prose.selection.expand`, `ai_chat`, etc.
const INTERNAL_CODE_ID_PATTERN = /^[a-z0-9-]+(?:[._:/][a-z0-9_-]+)+$/iu

function pickLocalized(entry: LocalizedFeatureLabel, isZh: boolean): string {
  return isZh ? entry.zh : entry.en
}

/**
 * Formats an internal StoryForge task/feature key into a human-readable localized label
 * for Nimi Center contextual prompt banners (`requireNimiRuntime({ feature })`).
 *
 * Guarantees that raw dotted/underscored code IDs never leak into user-facing prompts.
 */
export function formatNimiFeatureLabel(
  feature?: string | null,
  slotId?: NimiSlotId | null,
  locale?: string,
): string {
  let effectiveLocale = locale
  if (!effectiveLocale) {
    try {
      effectiveLocale = getLang()
    } catch {
      effectiveLocale = 'zh-CN'
    }
  }
  const isZh = effectiveLocale.toLowerCase().startsWith('zh')
  const raw = typeof feature === 'string' ? feature.trim() : ''
  const normalized = raw.toLowerCase()

  if (normalized) {
    const exact = EXACT_FEATURE_LABELS[normalized]
    if (exact) return pickLocalized(exact, isZh)

    for (const [prefix, label] of PREFIX_FEATURE_LABELS) {
      if (normalized.startsWith(prefix)) {
        return pickLocalized(label, isZh)
      }
    }

    // Preserve already human-readable localized strings (e.g. contains CJK or spaces
    // and is not a dotted internal identifier).
    if (!INTERNAL_CODE_ID_PATTERN.test(raw) && !/^[a-z0-9_-]+$/iu.test(raw)) {
      return raw
    }
  }

  if (slotId && SLOT_FALLBACK_LABELS[slotId]) {
    return pickLocalized(SLOT_FALLBACK_LABELS[slotId], isZh)
  }
  return pickLocalized(DEFAULT_FALLBACK_LABEL, isZh)
}
