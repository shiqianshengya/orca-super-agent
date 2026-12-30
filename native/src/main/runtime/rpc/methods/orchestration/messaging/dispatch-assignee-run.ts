import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { isEquivalentPaneKey } from '../../../../orchestration/db/pane-key-match'
import type { OrchestrationCoordinatorKey } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'

// A saved pane alone cannot identify its occupant after reuse.
export function currentDispatchAssigneeRun(
  runtime: {
    getLiveTerminalPaneKey(handle: string): string | null
    getTerminalProcessIncarnation(handle: string): string | null
  },
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const key = dispatchAssigneeCoordinatorKey(
    dispatch,
    () => Boolean(db.getFederatedDispatch(dispatch.id)),
    (handle) => runtime.getLiveTerminalPaneKey(handle),
    (handle) => runtime.getTerminalProcessIncarnation(handle)
  )
  return !key
    ? undefined
    : key.orcaSessionId !== null
      ? db.getCurrentRunForCoordinator(key)
      : key.paneKey
        ? db.getCurrentRunForPane(key.paneKey)
        : undefined
}

export function dispatchAssigneeCoordinatorKey(
  dispatch: Pick<
    DispatchContextRow,
    | 'contract_version'
    | 'assignee_handle'
    | 'assignee_pane_key'
    | 'assignee_orca_session_id'
    | 'process_incarnation'
  >,
  federated: () => boolean,
  livePane: (handle: string) => string | null,
  process: (handle: string) => string | null
): OrchestrationCoordinatorKey | undefined {
  if (dispatch.contract_version !== CURRENT_CONTRACT_VERSION || federated()) {
    return undefined
  }
  if (dispatch.assignee_orca_session_id !== null) {
    return {
      terminalHandle: dispatch.assignee_handle,
      paneKey: null,
      orcaSessionId: dispatch.assignee_orca_session_id
    }
  }
  if (dispatch.assignee_handle === null) {
    return undefined
  }
  const paneKey = livePane(dispatch.assignee_handle)
  if (
    !paneKey ||
    (dispatch.assignee_pane_key && !isEquivalentPaneKey(dispatch.assignee_pane_key, paneKey)) ||
    (dispatch.process_incarnation !== null &&
      process(dispatch.assignee_handle) !== dispatch.process_incarnation)
  ) {
    return undefined
  }
  return { terminalHandle: dispatch.assignee_handle, paneKey, orcaSessionId: null }
}

