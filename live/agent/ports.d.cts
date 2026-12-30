import type { ChildProcessWithoutNullStreams } from 'node:child_process'
export function spawnProcess(spec:{program:string,args:string[],env:NodeJS.ProcessEnv}):ChildProcessWithoutNullStreams
import type { StatementSync } from 'node:sqlite'
export type Principal = { receiverId:string, runtimeId:string, queueScope:string }
export type Subject = { taskId:string, runVersion:number, attempt:number, launchToken:string,
  operationId:string, dispatchKey:string, grantSHA256:string, budgetSHA256:string }
export type Fingerprint = { argumentsSHA256:string, contentSHA256:string, contextSHA256:string }
export type Intent = Principal & Subject & Fingerprint & {
  protocol:'receiver-envelope/v2', kind:'message.send'|'model.route',
  targetSHA256:string, resourceSHA256:string, requestSHA256:string }
export type Applied = { state:'applied', requestId:string, revision:number, receiptId:string, resultSHA256:string }
export type Reply<T> = { proof:unknown, result?:T }
export type Receiver<T> = {
  readonly principal:Principal
  capability(request:Intent):Promise<unknown>
  mutate(request:Intent,requestId?:string):Promise<Reply<T>|null>
  status(request:Intent):Promise<Reply<T>|null>
}
export interface Journal {
  statement(sql:string):StatementSync
  transaction<T>(fn:()=>T):T
  event(id:string|null,kind:string,payload:unknown,dedupe:string):number|bigint
}
export function canonical(value:unknown):string
export function canonicalHash(value:unknown):string
export function bytesHash(value:Uint8Array|string):string
export function identifier(value:unknown):value is string
export function isHash(value:unknown):value is string
export function intent(principal:Principal,subject:Subject,kind:Intent['kind'],target:unknown,resource:unknown,
  fingerprint:Fingerprint):Intent
export function classify(i:Intent,proof:unknown):{state:string}
export function validIntent(input:unknown):input is Intent
export function rejection(input:unknown):string|undefined
export function operate<T>(db:Journal,input:Intent,port:Receiver<T>,policy:{
  current():boolean, observer():boolean, validate(result:T,proof:Applied):boolean,
  onAdmission?(original:Intent,retry:string|undefined):void,
  allowRetry?:boolean, beforeRetry?():Promise<boolean>
},onlyRead?:boolean):Promise<{state:'applied',result:T,proof:Applied}|
  {state:'unknown'|'read-only'|'refused'|'conflict'|'not-started',reason:string}>
export function originalOperation(db:Journal,kind:Intent['kind'],dispatchKey:string):Intent|null
export function operationRecord(db:Journal,i:Intent):{step:string,reason:string,requestId?:string,revision?:number}
export function provenOperation(db:Journal,i:Intent,result:unknown):boolean
export function pendingOperations(db:Journal):Array<{operationId:string,state:string}>
export function validateComputerProviderActionParams(method:'click'|'setValue',params:Record<string,unknown>,
  platform:NodeJS.Platform):Promise<string>
export class DesktopScriptRequestQueue {
  constructor(waitTimeoutMs:number,onDrained:()=>void)
  enqueue<T>(run:()=>Promise<T>):Promise<T>
}
export function bridgeTool(method:'click'|'setValue'):string
export function isReplayableTool(tool:string):boolean
export function actionCapabilityKey(method:'click'|'setValue'):string
export function desktopActionWindowTarget(id:number,index:undefined,snapshot:null):{windowId:number}
export function elementParam<T extends {index:number}>(snap:{elements:T[]},index:number):T
export function parseMessageTaskId(payload:string):string|undefined
export function withMessageTaskId(payload:string,taskId:string):string
