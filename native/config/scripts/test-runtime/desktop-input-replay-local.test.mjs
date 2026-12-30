import assert from 'node:assert/strict'
import {test} from 'node:test'
const {isReplayableTool}=await import('../../../src/main/computer/desktop-script/actions/desktop-script-action.ts')
test('restoreWindow=true is an effectful get-app-state, never classified as unconfirmed read-only replay',()=>{
  assert.equal(isReplayableTool('get_app_state',true),false)
})
test('actual pure observation classification unchanged and original effectful tools remain non-replayable',()=>{
  for(const tool of ['handshake','list_apps','list_windows','get_app_state'])assert.equal(isReplayableTool(tool,false),true)
  assert.equal(isReplayableTool('get_app_state'),true)
  for(const tool of ['launch_app','click','perform_secondary_action','scroll','drag','type_text','press_key','hotkey','paste_text','set_value'])assert.equal(isReplayableTool(tool),false)
})
