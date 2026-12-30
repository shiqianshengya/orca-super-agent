import type { PinnedTerminalIdentity } from '../../rpc/super-agent-native-host-rpc'
import type { TerminalIdentitySource } from './terminal-identity-source'
import type { MainTerminalSurfaces } from '../surface/terminal-surface-index'
import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidHostTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { parsePtySessionId, isServeMintedPtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { isPersonWorkspaceKey, physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { bindingOf } from '../surface/pane-live-facts'

/** Internal exact identity binding only. Never a physical liveness/death verdict.
 * Inputs are the already-published main graph and existing native identity maps;
 * no generic runtime getter, fallback, allocation, adoption, mint or mailbox activity.
 */
type NativeIdentity = Pick<TerminalIdentitySource,
  'handles'|'reverse'|'incarnations'|'ptys'|'leaves'|'leafHandles'|'rendererGraphEpoch'|'revision'>
export type PinnedIdentityObservation = Readonly<{
  runtimeId: string
  identity: NativeIdentity
  /** Absent unless the actual watched main graph is installed and not invalidated. */
  surfaces: MainTerminalSurfaces | null
  /** Pure peek only; any start/sleep/resume/failure status is a refusal, including an unknown/stale one. */
  hasStartFact: (paneKey: string) => boolean
}>
const MAX_GRAPH_LEAVES = 8192
export function readPinnedTerminalIdentityFromExistingGraph(input: PinnedIdentityObservation, handle: string): PinnedTerminalIdentity | null {
  const {runtimeId,identity,surfaces} = input
  if (!surfaces || !runtimeId || !handle || identity.leaves.size > MAX_GRAPH_LEAVES ||
      surfaces.leaves.length > MAX_GRAPH_LEAVES) return null
  const revision = identity.revision, graphEpoch = identity.rendererGraphEpoch
  const record = identity.handles.get(handle)
  if (!record || record.handle !== handle || record.runtimeId !== runtimeId ||
      record.rendererGraphEpoch !== graphEpoch || !record.ptyId ||
      !isValidHostTerminalTabId(record.tabId) || !isTerminalLeafId(record.leafId) ||
      !Number.isSafeInteger(record.ptyGeneration) || record.ptyGeneration < 0) return null
  const ptyId = record.ptyId, separator = ptyId.lastIndexOf('@@')
  // Attribution parser alone permits an empty suffix; never treat that as a minted host identity.
  if (separator <= 0 || separator + 2 >= ptyId.length || !ptyId.slice(separator + 2).trim()) return null
  const pty = identity.ptys.get(ptyId), retained = identity.incarnations.get(ptyId)
  const leafKey = `${record.tabId}::${record.leafId}`, paneKey = makePaneKey(record.tabId, record.leafId)
  // Reject all foreign/malformed SSH/paired, unminted, retained-only, disconnected,
  // teammate, inferred-workspace, WSL, or ambiguous process identities.
  if (!pty || pty.ptyId !== ptyId || !pty.incarnationId || pty.connected !== true ||
      pty.disconnectedAt !== null || pty.lastExitCode !== null || pty.lastExitCause !== null ||
      pty.connectionId !== null || pty.isWsl !== false || pty.runtimeSessionOwned !== true ||
      pty.worktreeInferredFromCwd === true || !pty.worktreeId || isPersonWorkspaceKey(pty.worktreeId) ||
      pty.worktreeId !== record.worktreeId || parsePtySessionId(ptyId).worktreeId !== pty.worktreeId ||
      getPtyExecutionHost(ptyId) !== null || isServeMintedPtySessionId(ptyId) ||
      identity.reverse.get(ptyId) !== handle || retained?.handle !== handle ||
      retained.incarnationId !== pty.incarnationId || retained.leafKey !== leafKey ||
      identity.leafHandles.get(leafKey) !== handle ||
      (record.issuedForPaneKey !== undefined && record.issuedForPaneKey !== paneKey)) return null
  // Require exact single leaf in both the currently-installed runtime graph and
  // the already-installed authoritative main graph. No stale/synthetic alias.
  const leaf = identity.leaves.get(leafKey)
  if (!leaf || leaf.tabId !== record.tabId || leaf.leafId !== record.leafId ||
      leaf.ptyId !== ptyId || leaf.worktreeId !== pty.worktreeId || leaf.parked ||
      leaf.connected !== true || leaf.writable !== true || !Number.isSafeInteger(leaf.paneRuntimeId) || leaf.paneRuntimeId < 0 || leaf.ptyGeneration !== record.ptyGeneration) return null
  let runtimeMatches = 0, mainMatches = 0
  for (const candidate of identity.leaves.values()) if (candidate.ptyId === ptyId) runtimeMatches++
  for (const candidate of surfaces.leaves) {
    if (candidate.ptyId !== ptyId) continue
    mainMatches++
    if (candidate.tabId !== record.tabId || candidate.leafId !== record.leafId ||
        candidate.worktreeId !== pty.worktreeId || candidate.parked) return null
  }
  if (runtimeMatches !== 1 || mainMatches !== 1 || !surfaces.worktreeIds.has(pty.worktreeId)) return null
  const facts = surfaces.paneFacts.get(leafKey)
  // Legacy unstamped binding is not authority; require exact incarnation AND generation.
  if (!facts || facts.sleeping || facts.incarnationId !== pty.incarnationId ||
      facts.binding !== bindingOf({ptyId,ptyGeneration:record.ptyGeneration}) ||
      input.hasStartFact(paneKey)) return null
  if (identity.revision !== revision || identity.rendererGraphEpoch !== graphEpoch) return null
  return Object.freeze({runtimeId,handle,paneKey,processIncarnation:`${ptyId}:${pty.incarnationId}`,
    workspaceId:physicalWorkspaceOf(pty.worktreeId)})
}
