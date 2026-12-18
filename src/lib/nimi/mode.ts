/**
 * Build-time and test-overridable Nimi mode switch for StoryForge (novel-only edition).
 *
 * In Nimi builds (`vite.config.ts`), `__STORYFORGE_NIMI_MODE__` is statically defined as `true`
 * so Rollup/Vite can tree-shake non-novel modules and disable upstream PWA/BYOK/account flows.
 * In Vitest runs, tests may explicitly toggle mode via `setNimiModeForTesting`.
 */
let testOverride: boolean | null = null

export const IS_NIMI_BUILD: boolean =
  typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ === true

export function isNimiMode(): boolean {
  return testOverride !== null ? testOverride : IS_NIMI_BUILD
}

export function setNimiModeForTesting(enabled: boolean | null): void {
  testOverride = enabled
}
