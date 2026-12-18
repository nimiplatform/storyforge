import { defineConfig, type Plugin } from 'vite'
import { existsSync, readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import { promptResourceChunksPlugin, promptResourceChunkName } from './scripts/i18n/prompt-resource-chunks.mjs'

/**
 * Exact allowlist of `public/` static assets required by the Nimi novel-only edition.
 * Upstream `public/` contains ~134 MiB of non-novel assets (`prototypes/`, `demo-assets/`,
 * `games/`, `workshop/`), which exceed Desktop `managed-web`'s 64 MiB package budget.
 */
export const STORYFORGE_NOVEL_PUBLIC_ASSETS = Object.freeze([
  'brand/xuanxiang-mark.svg',
  'brand/storyforge-icon.png',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'companion/moling-atlas.png',
] as const)

const MIME_BY_EXT: Record<string, string> = {
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

function resolveBuildSha(): string {
  const envSha = process.env.GITHUB_SHA || process.env.VERCEL_GIT_COMMIT_SHA
  if (envSha) return envSha.slice(0, 7)
  try {
    return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'local'
  }
}

function storyforgeNovelAssetsPlugin(rootDir: string): Plugin {
  const publicRoot = path.resolve(rootDir, 'public')
  const assetSet = new Set<string>(STORYFORGE_NOVEL_PUBLIC_ASSETS)

  return {
    name: 'storyforge-novel-public-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawPath = (req.url ?? '').split('?', 1)[0].replace(/^\/+/u, '')
        if (!assetSet.has(rawPath)) {
          next()
          return
        }
        const abs = path.join(publicRoot, rawPath)
        if (!existsSync(abs)) {
          next()
          return
        }
        const ext = path.extname(abs).toLowerCase()
        res.statusCode = 200
        res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream')
        res.end(readFileSync(abs))
      })
    },
    generateBundle() {
      for (const relPath of STORYFORGE_NOVEL_PUBLIC_ASSETS) {
        const abs = path.join(publicRoot, relPath)
        if (!existsSync(abs)) {
          throw new Error(`Missing required novel static asset: public/${relPath}`)
        }
        this.emitFile({
          type: 'asset',
          fileName: relPath,
          source: readFileSync(abs),
        })
      }
    },
  }
}

function storyforgeNimiHtmlPlugin(isWebRelease: boolean): Plugin {
  const assetPrefix = isWebRelease ? '/' : './'
  return {
    name: 'storyforge-nimi-novel-html',
    enforce: 'pre',
    transformIndexHtml: {
      order: 'pre',
      handler(html: string) {
        // Strip the upstream localhost Service Worker unregister block (no SW under Nimi shell)
        // while keeping the ES2023 Array.prototype.findLast/findLastIndex/at polyfill intact.
        let next = html.replace(
          /\s*<script>\s*\/\*\s*\n\s*\*\s*CF-1:[\s\S]*?<\/script>/u,
          '',
        )
        next = next
          .replace(/href="\/brand\/xuanxiang-mark\.svg"/gu, `href="${assetPrefix}brand/xuanxiang-mark.svg"`)
          .replace(/href="\/apple-touch-icon\.png"/gu, `href="${assetPrefix}apple-touch-icon.png"`)
          .replace('<div id="root"></div>', '<nimi-shell></nimi-shell>\n    <div id="root"></div>')
          .replace('/src/entry.ts', '/src/nimi-entry.ts')
        return next
      },
    },
  }
}

function manualChunkFor(moduleId: string): string | undefined {
  const id = moduleId.replaceAll('\\', '/')
  const promptResourceChunk = promptResourceChunkName(id)
  if (promptResourceChunk) return promptResourceChunk

  const authoringLocale = /\/src\/i18n\/domains\/(editor-ui|short-novel)\/([^/]+)\.json$/.exec(id)
  if (authoringLocale) return `i18n-${authoringLocale[1]}-${authoringLocale[2]}`

  const packagePath = id.split('/node_modules/').at(-1)
  if (packagePath) {
    if (packagePath.startsWith('@nimiplatform/')) return 'vendor-nimi'
    if (/^(?:react|react-dom|scheduler|react-router)(?:\/|$)/.test(packagePath)) return 'vendor-react'
    if (packagePath.startsWith('@tiptap/')) return 'vendor-editor'
    if (packagePath.startsWith('dexie/')) return 'vendor-db'
    if (packagePath.startsWith('d3-hierarchy/')) return 'vendor-d3'
    if (packagePath.startsWith('lucide-react/')) return 'vendor-icons'
    if (packagePath.startsWith('zustand/')) return 'vendor-zustand'
    if (packagePath.startsWith('zod/')) return 'vendor-schema'
    if (packagePath.startsWith('@noble/hashes/') || packagePath.startsWith('hash-wasm/')) return 'narrative-json-codec'
  }

  if (/\/src\/i18n\/domains\/(?:community-sharing|work-info)\/[^/]+\.json$/.test(id)) return 'i18n-work-and-sharing'
  if (/\/src\/lib\/(?:narrative-domain\/(?:json|sha256|codec)|context-gateway\/resource-uid|types\/(?:narrative-domain|narrative-ir))\.ts$/.test(id)) return 'narrative-json-codec'
  if (/\/src\/i18n\/(?:catalog-source-contract|content-signature|catalog-sha256\.browser)\.mjs$/.test(id)) return 'narrative-json-codec'
  if (/\/src\/i18n\/project-copy(?:-host|-player-host)?\.ts$/.test(id)
    || id.endsWith('/src/i18n/project-copy-core.mjs')
    || /\/src\/i18n\/project-copy(?:-player)?\/catalog\.json$/.test(id)) return 'i18n-project-copy'
  if (/\/src\/lib\/types\/(?:codex|world-rules|history)\.ts$/.test(id)) return 'world-input-contracts'
  if (id.endsWith('/src/lib/types/ai.ts')) return 'ai-provider-contracts'
  if (id.endsWith('/src/lib/types/prompt.ts')) return 'prompt-module-contracts'
  if (/\/src\/lib\/types\/(?:product-runtime|product-identity)\.ts$/.test(id)) return 'product-runtime-contracts'
  if (id.endsWith('/src/lib/ai/context-builder.ts')) return 'ai-context'
  if (id.endsWith('/src/lib/consistency/acquisition-text.ts')) return 'consistency-text'
  if (id.endsWith('/src/lib/world-engine/narrative-context-text.ts')) return 'narrative-context-text'
  if (/\/src\/lib\/(?:fact-ledger\/facts-context-text|memory\/consistency-dossier-text)\.ts$/.test(id)) return 'facts-context-text'
  if (/\/src\/lib\/(?:narrative\/context-text|retrieval\/(?:summary-context-text|index-errors)|foreshadow\/context|storyline\/progress-context-text|types\/story-arc)\.ts$/.test(id)) return 'narrative-source-text'
  if (id.endsWith('/src/lib/context-gateway/context-text.ts')) return 'context-gateway-text'
  if (id.endsWith('/src/lib/ai/world-foundation-context-text.ts')) return 'world-foundation-context-text'
  if (/\/src\/lib\/ai\/world-(?:rules|group)-context-text\.ts$/.test(id)) return 'world-rules-context-text'
  if (id.endsWith('/src/lib/ai/world-generation-request-text.ts')) return 'world-generation-request-text'
  if (/\/src\/i18n\/world-generation(?:-source)?\.ts$/.test(id)
    || /\/src\/i18n\/domains\/world-generation\/[^/]+\.json$/.test(id)) return 'world-generation-domain'
  if (id.endsWith('/src/i18n/world-group.ts')
    || /\/src\/i18n\/domains\/world-group\/[^/]+\.json$/.test(id)) return 'world-group-ui'
  if (id.endsWith('/src/i18n/world-group-safety.ts')
    || /\/src\/i18n\/domains\/world-group-safety\/[^/]+\.json$/.test(id)) return 'world-group-safety'
  if (id.endsWith('/src/i18n/world-engine.ts')
    || /\/src\/i18n\/domains\/world-engine\/[^/]+\.json$/.test(id)) return 'world-engine-ui'
  if (id.endsWith('/src/i18n/workspace-safety.ts')
    || /\/src\/i18n\/domains\/workspace-safety\/[^/]+\.json$/.test(id)) return 'workspace-safety'
  if (id.endsWith('/src/i18n/work-kind.ts')
    || /\/src\/i18n\/domains\/work-kind\/[^/]+\.json$/.test(id)) return 'work-kind-text'
  if (id.endsWith('/src/i18n/local-save.ts')
    || /\/src\/i18n\/domains\/local-save\/[^/]+\.json$/.test(id)) return 'local-save-text'
  if (/\/src\/i18n\/inspiration-(?:ui|errors|presentation)\.ts$/.test(id)
    || /\/src\/i18n\/domains\/inspiration-ui\/[^/]+\.json$/.test(id)) return 'inspiration-ui-domain'
  if (id.endsWith('/src/i18n/stream-ui.ts')
    || /\/src\/i18n\/domains\/stream-ui\/[^/]+\.json$/.test(id)) return 'stream-ui-domain'
  if (/\/src\/i18n\/(?:master-ui|master-ui-errors|master-candidate-fields|master-message-presentation|master-evidence|longform-next-request)\.ts$/.test(id)
    || id.endsWith('/src/lib/agent/harness-evidence.ts')
    || id.endsWith('/src/lib/agent/longform-next-request.ts')
    || /\/src\/i18n\/domains\/master-ui\/[^/]+\.json$/.test(id)) return 'master-ui-domain'
  if (/\/src\/i18n\/prompt-library(?:-labels)?\.ts$/.test(id)
    || /\/src\/i18n\/domains\/prompt-library\/[^/]+\.json$/.test(id)) return 'prompt-library-text'
  if (id.endsWith('/src/i18n/prompt-evidence.ts')) return 'prompt-evidence-text'
  if (/\/src\/i18n\/history-analysis-(?:errors|catalogs)\.ts$/.test(id)
    || id.endsWith('/src/lib/history/analysis-errors.ts')
    || /\/src\/i18n\/domains\/history-analysis\/[^/]+\.json$/.test(id)) return 'history-analysis-text'
  if (id.endsWith('/src/lib/history/guard-errors.ts')
    || id.endsWith('/src/i18n/history-errors.ts')
    || /\/src\/i18n\/domains\/history-errors\/[^/]+\.json$/.test(id)) return 'history-guard-domain'
  if (id.endsWith('/src/lib/context-gateway/canon-aggregate-text.ts')) return 'canon-context-text'
  if (id.endsWith('/src/i18n/canon-context.ts') || id.endsWith('/src/i18n/domains/canon-context/zh-CN.json')) return 'i18n-canon-context'
  if (id.endsWith('/src/lib/types/project.ts') || /\/src\/lib\/ai\/(?:genre-metadata|writing-styles)\.ts$/.test(id)
    || id.endsWith('/src/i18n/work-intent.ts')
    || id.endsWith('/src/i18n/domains/work-intent/zh-CN.json')) return 'work-intent-source'
  if (id.endsWith('/src/lib/types/state-card.ts')
    || /\/src\/i18n\/state-card(?:-source)?\.ts$/.test(id)
    || /\/src\/i18n\/domains\/state-card\/[^/]+\.json$/.test(id)) return 'state-card-domain'
  if (/\/src\/lib\/(?:outline\/planning-context-text|ai\/chapter-memory\/(?:continuity-text|handoff-format)|types\/detailed-outline)\.ts$/.test(id)) return 'planning-context-text'
  if (id.endsWith('/src/lib/showcase/policy.ts')) return 'build-policy'
  if (id.endsWith('/src/i18n/catalog-source-hashes.json') || id.endsWith('/src/i18n/message-domain.ts')) return 'i18n-message-domain'
  if (id.endsWith('/src/i18n/codex-fields.ts') || id.endsWith('/src/i18n/codex-ui.ts')) return 'i18n-codex-fields'
  if (id.endsWith('/src/i18n/project-copy-value.ts') || id.endsWith('/src/i18n/browser-locale.ts')) return 'i18n-core'
  if (/\/src\/i18n\/(?:catalog|emergency|locales\/[^/]+)\.json$/.test(id)
    || /\/src\/i18n\/(?:catalog|core|resources|format|state|message-error|domain-error|content-signature)\.ts$/.test(id)
    || id.endsWith('/src/i18n/message-contract.mjs')) return 'i18n-core'
  if (/\/src\/i18n\/registered-context-(?:service|source)\.ts$/.test(id)
    || id.endsWith('/src/i18n/domains/registered-context/zh-CN.json')) return 'i18n-registered-context'
  if (id.endsWith('/src/i18n/world-field-generation.ts')
    || id.endsWith('/src/i18n/domains/world-field-generation/zh-CN.json')) return 'i18n-world-field-generation'
  if (/\/src\/i18n\/domains\/codex-generation\/[^/]+\.json$/.test(id)) return 'i18n-codex-generation'
  if (/\/src\/i18n\/domains\/power-authoring\/[^/]+\.json$/.test(id)) return 'i18n-power-authoring'
  if (/\/src\/i18n\/domains\/character-authoring\/[^/]+\.json$/.test(id)) return 'i18n-character-authoring'
  if (/\/src\/i18n\/domains\/character-ui\/[^/]+\.json$/.test(id)) return 'i18n-character-ui'
  if (/\/src\/i18n\/domains\/outline-rules-generation\/[^/]+\.json$/.test(id)) return 'i18n-outline-rules-generation'
  if (/\/src\/i18n\/domains\/outline-rules-ui\/[^/]+\.json$/.test(id)) return 'i18n-outline-rules-ui'
  if (/\/src\/i18n\/domains\/outline-rules-errors\/[^/]+\.json$/.test(id)) return 'i18n-outline-rules-errors'
  if (/\/src\/i18n\/domains\/outline-rules-copilot-errors\/[^/]+\.json$/.test(id)) return 'i18n-outline-rules-copilot-errors'
  if (/\/src\/i18n\/domains\/outline-rules-content\/[^/]+\.json$/.test(id)) return 'i18n-outline-rules-content'
  if (/\/src\/i18n\/domains\/structured-output-repair\/[^/]+\.json$/.test(id)) return 'i18n-structured-output-repair'
  if (/\/src\/i18n\/domains\/chapter-memory\/[^/]+\.json$/.test(id)) return 'i18n-chapter-memory'
  if (/\/src\/i18n\/domains\/outline-request\/[^/]+\.json$/.test(id)) return 'i18n-outline-request'
  if (/\/src\/i18n\/domains\/narrative-brief\/[^/]+\.json$/.test(id)) return 'i18n-narrative-brief'
  if (/\/src\/i18n\/domains\/detail-generation\/[^/]+\.json$/.test(id)) return 'i18n-detail-generation'
  if (/\/src\/i18n\/domains\/node-catalog\/[^/]+\.json$/.test(id)) return 'i18n-node-catalog'
  if (/\/src\/i18n\/domains\/node-workspace\/[^/]+\.json$/.test(id)) return 'i18n-node-workspace'
  if (/\/src\/i18n\/domains\/node-defaults\/[^/]+\.json$/.test(id)) return 'i18n-node-defaults'
  if (/\/src\/i18n\/domains\/node-execution\/[^/]+\.json$/.test(id)) return 'i18n-node-execution'
  if (/\/src\/i18n\/domains\/node-context\/[^/]+\.json$/.test(id)) return 'i18n-node-context'
  if (/\/src\/i18n\/domains\/prose-authoring\/[^/]+\.json$/.test(id)) return 'i18n-prose-authoring'
  if (/\/src\/i18n\/domains\/story-arc-generation\/[^/]+\.json$/.test(id)) return 'i18n-story-arc-generation'
  if (/\/src\/i18n\/domains\/theme-ui\/[^/]+\.json$/.test(id)) return 'i18n-theme-ui'
  if (/\/src\/i18n\/domains\/detail-ui\/[^/]+\.json$/.test(id)) return 'i18n-detail-ui'
  if (/\/src\/i18n\/domains\/outline-workshop\/[^/]+\.json$/.test(id)) return 'i18n-outline-workshop'
  if (/\/src\/i18n\/domains\/outline-workshop-ui\/[^/]+\.json$/.test(id)) return 'i18n-outline-workshop-ui'
  if (/\/src\/i18n\/domains\/outline-copilot\/[^/]+\.json$/.test(id)) return 'i18n-outline-copilot'
  if (/\/src\/i18n\/domains\/world-rules-ui\/[^/]+\.json$/.test(id)) return 'i18n-world-rules-ui'
  if (/\/src\/i18n\/domains\/registered-context\/(?!zh-CN\.json$)[^/]+\.json$/.test(id)) return 'i18n-registered-context-translations'
  if (id.endsWith('/src/i18n/builtin-prompts.ts')
    || id.endsWith('/src/i18n/prompt-contract.mjs')
    || id.endsWith('/src/i18n/prompts/catalog.json')
    || id.endsWith('/src/lib/ai/builtin-prompt-signature.ts')) return 'i18n-prompts'
  if (id.endsWith('/src/i18n/builtin-workflows.ts')
    || id.endsWith('/src/i18n/workflow-contract.mjs')
    || id.endsWith('/src/i18n/workflows/catalog.json')
    || id.endsWith('/src/lib/ai/builtin-workflow-signature.ts')
    || id.endsWith('/src/lib/ai/builtin-workflow-identity.ts')
    || id.endsWith('/src/lib/ai/builtin-workflow-identities.json')
    || id.endsWith('/src/lib/workflow/graph.ts')) return 'i18n-workflows'
  if (id.endsWith('/src/lib/context-gateway/selector.ts')) return 'context-selector'
  if (id.endsWith('/src/lib/world-engine/semantic-registry-v4.json')) return 'world-semantic-registry-v4'
  if (id.endsWith('/src/lib/world-engine/narrative-index.ts')) return 'world-narrative-index'
  if (/\/src\/lib\/world-engine\/(?:narrative-release-v4|release-codec)\.ts$/.test(id)) return 'world-release-codecs'
  if (/\/src\/lib\/ai\/prompt-seeds-(?:core|tools|genre-packs|genre-packs-extended)\.ts$/.test(id)) {
    return 'prompt-seeds-system'
  }
  return undefined
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release'
  const isWebTarget = isWebRelease || process.env.NIMI_APP_CARRIER === 'web'
  const rootDir = process.cwd()

  return {
    base: isWebRelease ? '/' : './',
    publicDir: false,
    cacheDir: '.vite',
    resolve: {
      alias: {
        '#project-copy-host': path.resolve(rootDir, 'src/i18n/project-copy-host-nimi.ts'),
      },
    },
    optimizeDeps: {
      entries: ['index.html'],
    },
    define: {
      __STORYFORGE_BUILD_SHA__: JSON.stringify(resolveBuildSha()),
      __STORYFORGE_NIMI_MODE__: 'true',
    },
    plugins: [
      nimiAppVitePlugin(),
      storyforgeNimiHtmlPlugin(isWebRelease),
      storyforgeNovelAssetsPlugin(rootDir),
      promptResourceChunksPlugin(),
      react(),
    ],
    server: {
      strictPort: true,
      watch: {
        ignored: [
          '**/.nimi/local/**',
          '**/dist/**',
          '**/dist-web/**',
          '**/dist-electron/**',
          '**/dist-electron-package/**',
          '**/dist-mobile/**',
          '**/dist-adventure-player/**',
          '**/dist-showcase/**',
        ],
      },
    },
    build: {
      outDir: isWebTarget ? 'dist-web' : 'dist/renderer',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        input: { main: 'index.html' },
        output: {
          manualChunks: manualChunkFor,
        },
      },
    },
  }
})
