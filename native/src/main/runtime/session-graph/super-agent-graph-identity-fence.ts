import type { RuntimeGraphStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export type NativeGraphAuthorityState = Readonly<{
  graphStatus: RuntimeGraphStatus
  authoritativeWindowId: number | null
  rendererGraphEpoch: number
  graphSequence: number
  rendererGeneration: string | null
}>
export type NativeGraphIdentityStamp = Readonly<{
  windowId: number
  rendererGraphEpoch: number
  graphSequence: number
  rendererGeneration: string
}>
function readyStamp(state: NativeGraphAuthorityState): NativeGraphIdentityStamp | null {
  const {authoritativeWindowId:windowId,rendererGraphEpoch,graphSequence,rendererGeneration} = state
  return state.graphStatus === 'ready' && windowId !== null && windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
    Number.isSafeInteger(windowId) && windowId > 0 && Number.isSafeInteger(rendererGraphEpoch) &&
    rendererGraphEpoch >= 0 && Number.isSafeInteger(graphSequence) && graphSequence > 0 &&
    typeof rendererGeneration === 'string' && rendererGeneration.length > 0
    ? Object.freeze({windowId,rendererGraphEpoch,graphSequence,rendererGeneration}) : null
}
/** Tracks only an actually completed authoritative renderer graph install. No
 * graph construction/read, publication, authority promotion or lifecycle action.
 * Nested/failed install permanently invalidates the prior stamp until a fresh
 * successful outer install. Synchronous no-await actual installer is required. */
export class NativeGraphIdentityFence {
  private depth = 0
  private installRevision = 0
  private installed: NativeGraphIdentityStamp | null = null

  duringInstall<T>(windowId: number, install: () => T, state: () => NativeGraphAuthorityState): T {
    const revision = ++this.installRevision
    this.installed = null
    this.depth++
    try {
      const result = install()
      if (this.depth === 1 && revision === this.installRevision) {
        const stamp = readyStamp(state())
        if (stamp?.windowId === windowId) this.installed = stamp
      }
      return result
    } finally { this.depth-- }
  }

  current(state: NativeGraphAuthorityState): NativeGraphIdentityStamp | null {
    const stamp = this.installed
    if (this.depth !== 0 || !stamp || state.graphStatus !== 'ready' ||
        state.authoritativeWindowId !== stamp.windowId || state.rendererGraphEpoch !== stamp.rendererGraphEpoch ||
        state.graphSequence !== stamp.graphSequence || state.rendererGeneration !== stamp.rendererGeneration) return null
    return stamp
  }
}
