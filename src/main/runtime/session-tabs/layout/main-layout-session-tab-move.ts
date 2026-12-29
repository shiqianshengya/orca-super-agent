// COMPAT(layout-owner): translates session.tabs moves into layout commands; remove once no supported client (phone or older desktop) speaks session.tabs.
// Move main-owned tabs through layout commands so every view follows main without a window relay.
import type { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type {
  RuntimeMobileSessionTabMove,
  RuntimeMobileSessionTabMoveResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { translateSessionTabMove } from '../../../../shared/workspace-layout/old-client/old-client-method-translation'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import { OrcaRuntimeWithMainLayoutRenames } from './main-layout-renames'
import { liveTerminalsOfTab } from '../../session-lifecycle/close/closed-tab-terminal'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { CommandOf } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { isPaneColumnSplitDropNoOp } from '../../../../shared/workspace-layout/tab-groups/pane-column-split-drop-no-op'
import { selectMobileSessionTab } from './mobile-session-tab-selection'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'

type MoveSelectionScope = Readonly<{ hostId: WorkspaceSessionPartitionId; instanceId: string }>

export abstract class OrcaRuntimeWithMainLayoutTabMoves extends OrcaRuntimeWithMainLayoutRenames {
  protected abstract toMobileSessionTabsResult(
    ...args: Parameters<
      OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']
    >
  ): ReturnType<OrcaRuntimeWithPruneMobileSessionTabGroupLayout['toMobileSessionTabsResult']>

  /** A closed tab's rows' live terminals, read before main's close drops their panes. */
  protected liveTerminalsOfClosedTab(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    tabId: string
  ): ReturnType<typeof liveTerminalsOfTab> {
    return liveTerminalsOfTab(snapshot, tabId, (row) =>
      this.findPtyForMobileTerminalTab(worktreeId, row)
    )
  }

  /** Main's layout of a workspace, from its routed partition; undefined when main holds none. */
  protected mainLayoutWorkspace(worktreeId: string): WorkspaceLayout | undefined {
    const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    return hostId
      ? this.workspaceLayoutReads.readPartition(hostId)?.layout.workspaces[worktreeId]
      : undefined
  }

  /** The tab main's layout lists a row under (a chat row's id is not its tab's), if it holds it. */
  protected mainLayoutTabOfRow(worktreeId: string, rowId: string | undefined): string | undefined {
    const workspace = rowId ? this.mainLayoutWorkspace(worktreeId) : undefined
    return workspace && rowId ? resolveSessionTabRow(workspace, rowId)?.tab.id : undefined
  }

  /** Validate moves against rows the client saw; retain refusal codes. Null leaves unowned workspaces on the legacy path. */
  protected async moveTabInMainLayout(
    worktreeId: string,
    shown: RuntimeMobileSessionTabsSnapshot,
    move: RuntimeMobileSessionTabMove
  ): Promise<RuntimeMobileSessionTabMoveResult | null> {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const surfaces = startedMainTerminalSurfaces(this)
    if (!surfaces?.ownsWorkspace(worktreeId)) {
      return null
    }
    const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    const workspace = hostId
      ? this.workspaceLayoutReads.readPartition(hostId)?.layout.workspaces[worktreeId]
      : undefined
    if (!workspace || !hostId) {
      throw new Error('tab_not_found')
    }
    const selectionScope = this.pinMoveSelectionScope(worktreeId, hostId, shown)
    const translation = translateSessionTabMove(
      worktreeId,
      workspace,
      this.toMobileSessionTabsResult(shown),
      move
    )
    if (!translation.ok) {
      throw new Error(translation.code)
    }
    for (const command of translation.commands) {
      if (command.type !== 'moveTab' && command.type !== 'splitGroup') {
        throw new Error('invalid_params')
      }
      if (command.type === 'splitGroup' && isSplitNoOp(workspace, command)) {
        continue
      }
      const reply = await this.applyLayoutCommand(command)
      if (!reply.ok) {
        throw new Error(reply.code === 'group_not_found' ? 'target_group_not_found' : reply.code)
      }
      const targetGroupId =
        command.type === 'splitGroup'
          ? reply.result.groupId
          : move.kind === 'move-to-group' &&
              !workspace.groups.find((group) => group.id === command.toGroupId)?.tabOrder.includes(command.tabId)
            ? command.toGroupId
            : undefined
      // Reorder and same-group moves do not select another tab. After the committed
      // cross-group move or split, revalidate the exact current owner before selecting.
      if (
        targetGroupId && selectionScope &&
        startedMainTerminalSurfaces(this) === surfaces &&
        surfaces.ownsWorkspace(worktreeId)
      ) {
        this.selectMovedTab(worktreeId, selectionScope, targetGroupId, command.tabId)
      }
    }
    return { moved: true }
  }

  /** Pin the already-held owner publication and read-only, host-scoped instance metadata.
   * Missing legacy instance evidence only suppresses the extra view selection, not the
   * original layout command or its reply. Never mint or migrate metadata to select. */
  private pinMoveSelectionScope(
    worktreeId: string,
    hostId: WorkspaceSessionPartitionId,
    shown: RuntimeMobileSessionTabsSnapshot
  ): MoveSelectionScope | null {
    const instanceId = this.store?.peekWorktreeMetaForHost?.(
      worktreeId, executionHostOfPartition(hostId)
    )?.instanceId
    const held = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!instanceId || shown.worktree !== worktreeId ||
        shown.worktreeInstanceId !== instanceId ||
        held?.worktree !== worktreeId || held.worktreeInstanceId !== instanceId ||
        this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId) !== hostId) {
      return null
    }
    return { hostId, instanceId }
  }

  /** As the window's cross-group drop: select the moved tab in its actual new group. */
  private selectMovedTab(
    worktreeId: string,
    scope: MoveSelectionScope,
    targetGroupId: string,
    tabId: string
  ): void {
    // A same-ID workspace on a replaced route/instance is not the committed owner.
    if (
      this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId) !== scope.hostId ||
      this.store?.peekWorktreeMetaForHost?.(
        worktreeId, executionHostOfPartition(scope.hostId)
      )?.instanceId !== scope.instanceId
    ) {
      return
    }
    const workspace = this.workspaceLayoutReads.readPartition(scope.hostId)?.layout.workspaces[worktreeId]
    const held = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (
      !workspace || !held || held.worktree !== worktreeId ||
      held.worktreeInstanceId !== scope.instanceId ||
      !workspace.groups.find((group) => group.id === targetGroupId)?.tabOrder.includes(tabId)
    ) {
      return
    }
    const rows = held.tabs.filter(
      (row) => resolveSessionTabRow(workspace, row.id)?.tab.id === tabId
    )
    const moved = rows.find((row) => row.isActive) ?? rows[0]
    if (!moved) {
      return
    }
    const next = selectMobileSessionTab({ ...held, snapshotVersion: held.snapshotVersion + 1 }, moved)
    // A racing, stale or incomplete held projection must not select the old group
    // or a different row. Only publish the already-committed group membership.
    if (next.activeGroupId !== targetGroupId || next.activeTabId !== moved.id) {
      return
    }
    const stored = this.storeMobileSessionSnapshot(worktreeId, next)
    this.emitMobileSessionTabsSnapshot(stored)
  }
}

export function projectLoadedSessionTabs(
  loaded: LoadedWorkspaceLayout,
  worktreeId: string
): ProjectedSessionTabs | null {
  const workspace = loaded.layout.workspaces[worktreeId]
  return workspace
    ? projectSessionTabs(worktreeId, workspace, loaded.desktopView, loaded.facts, false)
    : null
}

/** The window's no-op split (a group's last tab dropped on itself or its neighbour's facing edge). */
function isSplitNoOp(workspace: WorkspaceLayout, command: CommandOf<'splitGroup'>): boolean {
  const source = workspace.groups.find((group) => group.tabOrder.includes(command.tabId))
  return (
    !!source &&
    isPaneColumnSplitDropNoOp({
      sourceGroupId: source.id,
      targetGroupId: command.besideGroupId,
      splitDirection: command.direction,
      sourceTabCount: source.tabOrder.length,
      layout: workspace.groupLayout
    })
  )
}
