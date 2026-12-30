export function policy(){
 const cap=(vision=false,stream=false,realtime=false)=>({text:true,vision,stream,realtime});
 return {
  schema:1,sessionId:'fixture-session-provider',scope:'synthetic-fixture-only',approvedSynthetic:true,
  approvedEndpoints:['https://fixture-official.invalid/v1','https://fixture-gateway.invalid/v1','https://fixture-vendor.invalid/v1'],
  maxMicros:60,maxCalls:20,
  profiles:[
   {id:'official',kind:'official-api',baseUrl:'https://fixture-official.invalid/v1',modelId:'fixture-official-text',keySlot:'fixture-slot:official',capabilities:cap(true,true,true),realtimeConfirmed:true,budgetMicros:40,maxPerCallMicros:10,callLimit:12,outbound:'synthetic-fixture-only',retention:'synthetic-fixtures-only'},
   {id:'gateway',kind:'trusted-gateway',baseUrl:'https://fixture-gateway.invalid/v1',modelId:'fixture-gateway-text',keySlot:'fixture-slot:gateway',capabilities:cap(true,true,false),realtimeConfirmed:false,budgetMicros:20,maxPerCallMicros:10,callLimit:6,outbound:'synthetic-fixture-only',retention:'synthetic-fixtures-only'},
   {id:'vendor',kind:'other-vendor',baseUrl:'https://fixture-vendor.invalid/v1',modelId:'fixture-vendor-text',keySlot:'fixture-slot:vendor',capabilities:cap(false,true,false),realtimeConfirmed:false,budgetMicros:20,maxPerCallMicros:10,callLimit:6,outbound:'synthetic-fixture-only',retention:'synthetic-fixtures-only'},
   {id:'local',kind:'local-model',baseUrl:null,modelId:'fixture-local-text',keySlot:null,capabilities:cap(false,false,false),realtimeConfirmed:false,budgetMicros:20,maxPerCallMicros:10,callLimit:6,outbound:'none',retention:'synthetic-fixtures-only'}
  ],
  alternatives:[{from:'official',to:'gateway'},{from:'official',to:'local'}]
 };
}
export const request=(suffix='one',fixture='ok',providerId='official',capability='text',maxMicros=5)=>({operationId:'fixture-op-'+suffix,providerId,capability,fixture,maxMicros,scope:'synthetic-fixture-only'});
