import assert from 'node:assert/strict'
import { test } from 'node:test'
import { taskCommand } from '../../outputs/orca-super-agent/task-commands.mjs'
import { fixture } from './fixture.mjs'

for (const [type, decision] of [['deploy', 'approve'], ['destructive_write', 'reject'], ['credential_change', 'approve']]) {
  test(`enforce: ${type} requires a paired mobile decision`, async t => {
    const f = await fixture(t)
    f.config.actionPolicy = { mode: 'enforce', version: 'test', rules: {} }
    const task = f.store.create(`Prepare ${type}`)
    f.store.change(task.id, {state:'needs_input'})
    const scope = {id:task.id,version:task.version}
    const pending = taskCommand(f.store,f.config,'prepareManual',{...scope,type,target:'test target'})
    assert.equal(pending.status,'pending')
    assert.equal(f.cards.snapshot().approvals[0].card.id,pending.id)
    await f.cards.execute()
    assert.equal(f.cards.get(pending.id).status,'pending')
    const token = await f.pair()
    const {body} = await f.api({op:'detail',id:task.id},token)
    const card = body.card
    assert.equal(card.kind,type)
    const request = {op:'decide',...scope,cardId:card.id,fingerprint:card.fingerprint,decision}
    assert.notEqual((await f.api(request)).status,200)
    assert.equal((await f.api(request,token)).status,200)
    await f.cards.execute()
    assert.equal(f.cards.get(card.id).status,decision === 'approve' ? 'approved' : 'rejected')
    assert.equal(f.store.get(task.id).state,'needs_input')
    assert.notEqual((await f.api(request,token)).status,200)
  })
}
