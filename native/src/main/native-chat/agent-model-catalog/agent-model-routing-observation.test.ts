import { expect, it } from 'vitest'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'

const fingerprint = 'a'.repeat(64)
const models: AgentModelCatalogSuccess['models'] = [{id:'gpt-named-only',label:'fixture',isDefault:true,efforts:[{value:'high',label:'High'}]}]
const complete: AgentModelCatalogSuccess = {origin:'probe',models,complete:true,accountKnown:true}

it('counts only fresh actual completed account catalogue observations, not declared roles, seed models, or stale listings', async () => {
  let now = 10_000
  const make = () => new AgentModelCatalogStore({now:()=>now,persistenceTtlMs:1000})
  const noStamp = make()
  noStamp.recordSuccess(fingerprint,'codex',complete,'discovery')
  expect(noStamp.routingObservations()).toEqual([])
  const store = make()
  store.observeInputs(fingerprint,'fixture-inputs')
  await store.refresh(fingerprint,'codex',async()=>({...complete,complete:false}))
  expect(store.routingObservations()).toEqual([])
  await store.refresh(fingerprint,'codex',async()=>({...complete,accountKnown:false}))
  expect(store.routingObservations()).toEqual([])
  await store.refresh(fingerprint,'codex',async()=>complete)
  const observed = store.routingObservations()
  expect(observed).toEqual([{launcher:'codex',accountFingerprint:fingerprint,model:'gpt-named-only',efforts:['high'],verifiedAt:now}])
  expect(observed[0]).not.toHaveProperty('provider')
  expect(observed[0]).not.toHaveProperty('capability')
  expect(observed[0]).not.toHaveProperty('contextTokens')
  expect(observed[0]).not.toHaveProperty('endpointFingerprint')
  now += 1001
  expect(store.routingObservations()).toEqual([])
  store.relistScope(fingerprint)
  await store.refresh(fingerprint,'codex',async()=>complete)
  expect(store.routingObservations()).toHaveLength(1)
  store.observeInputs(fingerprint,'changed-inputs')
  expect(store.routingObservations()).toEqual([])
})