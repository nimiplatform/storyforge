import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { hostedWebViteConfig } from '@nimiplatform/app-tools/web/release'

const REPO_ROOT = path.resolve(__dirname, '../..')
const DESKTOP_DIST_DIR = path.join(REPO_ROOT, 'dist', 'renderer')
const WEB_DIST_DIR = path.join(REPO_ROOT, 'dist-web')

const MAX_MANAGED_WEB_BYTES = 64 * 1024 * 1024
const MAX_MANAGED_WEB_ENTRIES = 10_000
const MAX_HOSTED_WEB_BYTES = 256 * 1024 * 1024

function collectFiles(rootDir: string): Array<{ relPath: string; sizeBytes: number }> {
  const results: Array<{ relPath: string; sizeBytes: number }> = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
      } else if (entry.isFile()) {
        results.push({
          relPath: path.relative(rootDir, abs).replaceAll('\\', '/'),
          sizeBytes: statSync(abs).size,
        })
      }
    }
  }
  walk(rootDir)
  return results
}

function assertCleanNovelBuildOutput(distDir: string, maxBytes: number, maxEntries: number) {
  expect(existsSync(distDir)).toBe(true)
  const files = collectFiles(distDir)
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0)
  const relPaths = files.map(f => f.relPath)

  // 1. Strict unpacked size & entry count budgets
  expect(totalBytes).toBeGreaterThan(0)
  expect(totalBytes).toBeLessThan(maxBytes)
  expect(files.length).toBeLessThan(maxEntries)

  // 2. Zero non-novel public/ leakage (~134 MiB excluded)
  const forbiddenPrefixes = ['prototypes/', 'demo-assets/', 'games/', 'workshop/', 'licenses/']
  for (const prefix of forbiddenPrefixes) {
    expect(relPaths.filter(p => p.startsWith(prefix))).toEqual([])
  }

  // 3. Zero Service Worker / PWA artifacts under Nimi shell
  const swFiles = relPaths.filter(p => /(?:^|\/)(?:sw|registerSW|workbox-[^/]+)\.(?:js|mjs)$/iu.test(p))
  expect(swFiles).toEqual([])
  expect(relPaths.filter(p => p.endsWith('.webmanifest'))).toEqual([])

  // 4. Required novel static assets & sibling <nimi-shell> mount present
  expect(relPaths).toContain('index.html')
  expect(relPaths).toContain('brand/xuanxiang-mark.svg')
  expect(relPaths).toContain('icon-512.png')
  expect(relPaths).toContain('companion/moling-atlas.png')
  expect(relPaths.some(p => /pdf\.worker/iu.test(p))).toBe(true)

  const indexHtml = readFileSync(path.join(distDir, 'index.html'), 'utf8')
  expect(indexHtml).toContain('<nimi-shell></nimi-shell>')
  expect(indexHtml).not.toContain('serviceWorker.getRegistrations')

  // Hosted Web allows scripts only from the same origin. Keep them in the release's own cache.
  const page = new DOMParser().parseFromString(indexHtml, 'text/html')
  const scripts = Array.from(page.querySelectorAll('script'))
  const { version } = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  const prefix = relPaths.includes('nimi-web-bundle.json') ? `/_releases/${version}/assets/` : './assets/'
  expect(scripts.length).toBeGreaterThan(0)
  for (const script of scripts) {
    const src = script.getAttribute('src') ?? ''
    expect(src.startsWith(prefix)).toBe(true)
    expect(relPaths).toContain(src.replace(/^\.?\//u, ''))
  }

  // 5. Zero @nimiplatform/app-shell/runtime or customElements.define('nimi-shell') bundle leaks
  for (const file of files) {
    if (!/\.(?:js|mjs|cjs)$/iu.test(file.relPath)) continue
    const code = readFileSync(path.join(distDir, file.relPath), 'utf8')
    expect(code).not.toMatch(/customElements\.define\s*\(\s*['"`]nimi-shell['"`]/u)
    expect(code).not.toMatch(/\bNimiShellCustomElement\b/u)
    expect(code).not.toMatch(/@nimiplatform\/app-shell\/runtime(?:-loaded)?\b/u)
  }
}

describe('Nimi novel-only build budget, asset isolation, and Hosted Web release config', () => {
  it('supplies missing chapter editor array methods without replacing native methods', () => {
    const code = readFileSync(path.join(REPO_ROOT, 'src/array-methods.js'), 'utf8')
    const context = createContext({}, { codeGeneration: { strings: false, wasm: false } })
    const methods = '[Array.prototype.findLast, Array.prototype.findLastIndex, Array.prototype.at]'
    const native = runInContext(methods, context)
    runInContext(code, context)
    expect(runInContext(methods, context)).toEqual(native)
    runInContext('delete Array.prototype.findLast; delete Array.prototype.findLastIndex; delete Array.prototype.at', context)
    runInContext(code, context)
    expect(runInContext(`
      const transactions = ['focus', 'blur', 'edit']
      const selection = action => action !== 'edit';
      [transactions.findLast(selection), transactions.findLastIndex(selection), transactions.at(-1)]
    `, context)).toEqual(['blur', 1, 'edit'])
  })

  it('validates hostedWebViteConfig against nimi.app.yaml (guest-preview + 4 declared ai_slots)', () => {
    const manifestSource = readFileSync(path.join(REPO_ROOT, 'nimi.app.yaml'), 'utf8')
    const cfg = hostedWebViteConfig(manifestSource, {}, undefined, {
      root: REPO_ROOT,
      production: false,
    })

    expect(cfg.base).toBe('/')
    expect(cfg.build.assetsDir).toMatch(/^_releases\/\d+\.\d+\.\d+\/assets$/u)

    const bootstrap = JSON.parse(cfg.define.__NIMI_APP_SHELL_BOOTSTRAP__)
    expect(bootstrap.appId).toBe('storyforge.novel')
    expect(bootstrap.slug).toBe('storyforge')
    expect(bootstrap.accessMode).toBe('guest-preview')
    expect(bootstrap.clientId).toBe('storyforge.novel.web')
    expect(bootstrap.aiSlots.map((s: { slotId: string }) => s.slotId)).toEqual([
      'writing',
      'planning',
      'review',
      'embedding',
    ])
    expect(bootstrap.aiSlots.find((s: { slotId: string }) => s.slotId === 'embedding')?.required).toBe(false)
  })

  it('enforces <64 MiB unpacked budget, zero non-novel leakage, and zero runtime leaks on managed-web dist/renderer', () => {
    if (!existsSync(DESKTOP_DIST_DIR)) {
      throw new Error(`Expected managed-web build output at ${DESKTOP_DIST_DIR}; run pnpm exec nimi-app build --target desktop-universal first.`)
    }
    assertCleanNovelBuildOutput(DESKTOP_DIST_DIR, MAX_MANAGED_WEB_BYTES, MAX_MANAGED_WEB_ENTRIES)
  })

  it('enforces <256 MiB budget, zero non-novel leakage, and zero runtime leaks on web dist-web', () => {
    if (!existsSync(WEB_DIST_DIR)) {
      throw new Error(`Expected web build output at ${WEB_DIST_DIR}; run pnpm exec nimi-app build --target web first.`)
    }
    assertCleanNovelBuildOutput(WEB_DIST_DIR, MAX_HOSTED_WEB_BYTES, MAX_MANAGED_WEB_ENTRIES)
  })
})
