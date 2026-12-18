import assert from 'node:assert/strict'
import {test} from 'node:test'
import {taskCommand} from '../../outputs/orca-super-agent/task-commands.mjs'
import {fixture} from './fixture.mjs'

test('pairing binds the issued role and member cannot execute guarded operations', async t => {
  const f=await fixture(t,{pushIntervalMs:0})
  const owner=await f.pair()
  assert.equal((await f.api({op:'session'},owner)).body.role,'owner')
  const {body:{code}}=await f.api({op:'issue_pair',role:'member'},owner)
  const {cookie:member}=await f.api({op:'pair',code,role:'owner'})
  const {body:identity}=await f.api({op:'session'},member)
  assert.equal(identity.role,'member')
  for (const op of ['issue_pair','revoke','set_role','members','usage']) {
    assert.equal((await f.api({op,id:identity.id,role:'owner'},member)).status,403,op)
  }
  const {a}=f.seed()
  for (const type of ['merge','deploy','credential_change','destructive_write','network_publish']) {
    let id=a.id
    if (type!=='merge') {
      const task=f.store.create(type)
      id=task.id
      f.store.change(id,{state:'needs_input'})
      taskCommand(f.store,f.config,'prepareManual',{id,version:1,type,target:'fixture'})
    }
    const {body:{card}}=await f.api({op:'detail',id},member)
    assert.equal(card.kind,type)
    assert.equal((await f.api({op:type,id,role:'owner'},member)).status,403)
    const decision={op:'decide',id,version:1,cardId:card.id,fingerprint:card.fingerprint,decision:'approve',role:'owner'}
    assert.equal((await f.api(decision,member)).status,403)
    assert.equal(f.cards.get(card.id).status,'pending')
    assert.equal((await f.api(decision,owner)).status,200)
  }
  assert.equal((await f.api({op:'set_role',id:identity.id,role:'owner'},owner)).status,200)
  assert.equal((await f.api({op:'session'},member)).body.role,'owner')
  assert.equal((await f.api({op:'revoke',id:identity.id},owner)).status,200)
  assert.equal((await f.api({op:'session'},member)).status,401)
})

test('usage aggregates successful operations across devices without task content or tokens', async t => {
  const f=await fixture(t,{pushIntervalMs:0})
  const owner=await f.pair()
  const first=(await f.api({op:'pair',code:(await f.admin('issue',{role:'member'})).code})).cookie
  const {body:{id,memberId}}=await f.api({op:'session'},first)
  const {body:{code}}=await f.api({op:'issue_pair',role:'member',memberId},owner)
  const second=(await f.api({op:'pair',code},owner)).cookie
  const {body:{id:secondId}}=await f.api({op:'session'},second)
  const text='PRIVATE_TASK_BODY_FOR_USAGE_TEST'
  const result=await f.api({op:'submit',text,requestId:'mobile-'+'a'.repeat(32),deviceId:'spoof'},first)
  assert.equal(result.status,200)
  for (const token of [first,second]) {
    assert.equal((await f.api({op:'detail',id:result.body.id},token)).status,200)
  }
  const {status,body}=await f.api({op:'usage'},owner)
  assert.equal(status,200)
  assert.deepEqual(body.devices,[id,secondId].flatMap(deviceId=>[
    {deviceId,memberId,operation:'detail',count:1},
    ...(deviceId===id ? [{deviceId,memberId,operation:'submit',count:1}] : []),
  ]).sort((a,b)=>a.deviceId.localeCompare(b.deviceId)))
  assert.deepEqual(body.members,[
    {memberId,operation:'detail',count:2},
    {memberId,operation:'submit',count:1},
  ])
  for (const secret of [text,owner,first,second,'spoof']) assert.ok(!JSON.stringify(body).includes(secret))
  assert.deepEqual(await f.admin('usage'),body)
})
