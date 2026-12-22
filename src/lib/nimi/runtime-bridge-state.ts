import {
  getNimiShell,
  isNimiSlotReady,
  type NimiAppScope,
  type NimiShellElement,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell'

export type NimiSlotAvailability = 'ready' | 'unset' | 'blocked'

let activeScopeRef: NimiAppScope | null = null
let attachedShellRef: NimiShellElement | null = null
let cachedSlots: Record<string, NimiShellSlotState> = {}
const activeAIAbortControllers = new Set<AbortController>()

/**
 * Exact `NimiShellSlotState` tri-state classification matching `@nimiplatform/app-shell` 0.27+:
 * - missing / `source === 'unset'` / `posture === 'not-configured'` -> `'unset'`
 * - `isNimiSlotReady(slot)` (`slot.ready === true`) -> `'ready'`
 * - otherwise (including retained transient-disconnect slots where `ready: false`
 *   and `*-unavailable` postures) -> `'blocked'`
 */
export function classifyNimiSlotPosture(slot: NimiShellSlotState | null | undefined): NimiSlotAvailability {
  if (!slot || slot.source === 'unset' || slot.posture === 'not-configured') {
    return 'unset'
  }
  return isNimiSlotReady(slot) ? 'ready' : 'blocked'
}

export function setActiveNimiScopeState(scope: NimiAppScope | null): void {
  activeScopeRef = scope
}

export function getActiveNimiScope(): NimiAppScope | null {
  return activeScopeRef
}

export function setAttachedNimiShellState(shell: NimiShellElement | null): void {
  attachedShellRef = shell
}

export function getAttachedNimiShell(): NimiShellElement | null {
  return attachedShellRef ?? getNimiShell()
}

export function setCachedNimiSlotStates(slots: Record<string, NimiShellSlotState>): void {
  cachedSlots = { ...slots }
}

export function updateCachedNimiSlotState(slotId: string, slot: NimiShellSlotState): void {
  cachedSlots = { ...cachedSlots, [slotId]: slot }
}

export function getCachedNimiSlotState(slotId: string): NimiShellSlotState | null {
  const shell = getAttachedNimiShell()
  const live = shell?.getSlotState?.(slotId)
  if (live) return live
  return cachedSlots[slotId] ?? null
}

/**
 * Passive check (NEVER opens Nimi Center or triggers sign-in) for whether an optional
 * slot (such as `embedding`) is currently live and ready on the connected shell.
 */
export function isNimiSlotPassivelyReady(slotId: string): boolean {
  if (!activeScopeRef) return false
  return isNimiSlotReady(getCachedNimiSlotState(slotId))
}

export function registerActiveNimiAIAbortController(controller: AbortController): () => void {
  activeAIAbortControllers.add(controller)
  return () => {
    activeAIAbortControllers.delete(controller)
  }
}

export function abortAllActiveNimiAIOperations(reason = 'Nimi session ended'): void {
  for (const controller of [...activeAIAbortControllers]) {
    try {
      controller.abort(new Error(reason))
    } catch {
      // Ignore abort errors on already-settled controllers.
    }
  }
  activeAIAbortControllers.clear()
}

export function resetNimiBridgeState(): void {
  abortAllActiveNimiAIOperations('Bridge reset')
  activeScopeRef = null
  attachedShellRef = null
  cachedSlots = {}
}
