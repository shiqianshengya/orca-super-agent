// Import this seam inside the native owner process. A separate process has no active team and fails closed.
import { assertTeamAllowsComputerUse } from '../../native/src/main/computer/computer-team-policy'
import { getActiveTeamCapabilities, getActiveTeamProfileScope, isActiveManagedAuthBlocked }
  from '../../native/src/main/orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../native/src/shared/orca-profiles/orca-cloud-team-policy'
import { SendParams } from '../../native/src/main/runtime/rpc/methods/orchestration/messaging/send-params'
import { parseMessageTaskId } from '../../native/src/main/runtime/rpc/methods/orchestration/messaging/message-payload'
import type { Binding } from './scope.mjs'
import type { Mail } from './delivery.mjs'

export function nativeTeamAllowsComputerUse(binding:Binding) {
  try {
    assertTeamAllowsComputerUse()
    const current=getActiveTeamProfileScope()
    return !!current && current.userId===binding.userId && !isActiveManagedAuthBlocked() &&
      getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.computerUse]===true
  } catch {return false}
}
export function nativeMessage(binding:Binding,mail:Mail) {
  const result=SendParams.parse(mail)
  const keys=['subject','body','type','priority','to','run','payload','interrupt']
  if(Object.keys(mail).length!==keys.length || !keys.every(k=>Object.hasOwn(mail,k)) ||
    result.interrupt!==false || result.run!==binding.runId || result.to!==binding.workerId ||
    parseMessageTaskId(result.payload)!==binding.taskId || !['question','status'].includes(result.type??''))
    throw Error('unbound worker mail')
  return Object.freeze(result)
}
