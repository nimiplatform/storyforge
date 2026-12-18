import { Sliders, Sparkles } from 'lucide-react'
import { getNimiShell, isNimiConnectionRequiredResult, requireNimiRuntime } from '@nimiplatform/app-shell'
import { useTranslation } from '../../i18n'
import { NIMI_DECLARED_SLOTS, type NimiSlotId } from '../../lib/nimi/ai-slots'
import { formatNimiFeatureLabel } from '../../lib/nimi/feature-labels'
import { useNimiSessionStore } from '../../lib/nimi/runtime-session'
import ThemeSelector from '../settings/ThemeSelector'

/**
 * Nimi Center AI slot management surface rendered in Settings in place of upstream
 * BYOK provider/API-key/endpoint forms.
 *
 * Renders explicit `<nimi-model-pill slot-id="...">` controls for all 4 declared slots
 * (`writing`, `planning`, `review`, and optional `embedding`) and opens Nimi Center's
 * Models section on demand.
 */
export default function NimiAISlotsPanel() {
  const { lang } = useTranslation()
  const isZh = lang.startsWith('zh')
  const { connectionStatus } = useNimiSessionStore()

  const handleOpenModelsCenter = async (slotId?: NimiSlotId) => {
    const shell = getNimiShell()
    if (shell && shell.scope) {
      shell.openCenter({ section: 'models', ...(slotId ? { slotId } : {}) })
      return
    }
    const gate = await requireNimiRuntime({
      feature: formatNimiFeatureLabel('settings.models', slotId, lang),
      action: 'models',
      ...(slotId ? { slotId } : {}),
    })
    if (!isNimiConnectionRequiredResult(gate)) {
      getNimiShell()?.openCenter({ section: 'models', ...(slotId ? { slotId } : {}) })
    }
  }

  return (
    <div className="space-y-6" data-testid="nimi-ai-slots-panel">
      <section className="bg-bg-surface border border-border rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-accent" aria-hidden="true" />
              {isZh ? 'Nimi 模型槽位配置' : 'Nimi AI Model Slots'}
            </h2>
            <p className="mt-1 text-xs text-text-muted leading-relaxed">
              {isZh
                ? '在 Nimi 模式下，模型路由、本地加载与凭据均由 Nimi Center 统一托管，无需在应用内填写任何第三方 API Key 或端点地址。'
                : 'In Nimi mode, model routing, local runtimes, and credentials are managed centrally by Nimi Center. No third-party API keys or endpoints are stored in this app.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => { void handleOpenModelsCenter() }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-accent text-white hover:bg-accent-hover transition-colors"
          >
            <Sliders className="w-3.5 h-3.5" aria-hidden="true" />
            {isZh ? '在 Nimi Center 中管理模型' : 'Manage Models in Nimi Center'}
          </button>
        </div>

        {connectionStatus === 'guest-preview' && (
          <p className="text-xs px-3 py-2 rounded-lg bg-bg-elevated border border-border text-text-secondary">
            {isZh
              ? '当前处于本地试用模式：你可以继续离线编辑、导入导出与检查结构；点击下方任意模型胶囊或触发 AI 写作功能时，将引导连接 Nimi PC。'
              : 'Currently in local guest preview: offline editing, import/export, and structural checks work immediately. Clicking any model pill or AI action will prompt you to connect Nimi PC.'}
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {NIMI_DECLARED_SLOTS.map(slot => (
            <div
              key={slot.slotId}
              className="flex flex-col justify-between gap-3 p-3.5 rounded-lg bg-bg-base border border-border"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-text-primary">
                    {isZh ? slot.labelZh : slot.labelEn}
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-bg-elevated text-text-muted border border-border">
                    {slot.required ? (isZh ? '核心槽位' : 'Required') : (isZh ? '可选' : 'Optional')}
                  </span>
                </div>
                <p className="mt-1 text-xs text-text-muted leading-relaxed">
                  {isZh ? slot.descriptionZh : slot.descriptionEn}
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                {slot.slotId === 'writing' && <nimi-model-pill slot-id="writing" />}
                {slot.slotId === 'planning' && <nimi-model-pill slot-id="planning" />}
                {slot.slotId === 'review' && <nimi-model-pill slot-id="review" />}
                {slot.slotId === 'embedding' && <nimi-model-pill slot-id="embedding" />}
                <button
                  type="button"
                  onClick={() => { void handleOpenModelsCenter(slot.slotId) }}
                  className="text-xs text-accent hover:underline shrink-0"
                >
                  {isZh ? '切换模型' : 'Configure'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <ThemeSelector />
    </div>
  )
}
