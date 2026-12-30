import type {DatabaseSync,StatementSync} from 'node:sqlite'
import type {Intent} from './ports.cjs'
export function readNativeMutationReceipt(db:DatabaseSync,callerFingerprint:string,requestId:string):unknown
export function canonical(value:unknown):string
export function canonicalHash(value:unknown):string
export function bytesHash(value:string|Uint8Array):string
export function validIntent(value:unknown):value is Intent
export type Wire=Record<string,unknown>
export type ClientPrincipal=Readonly<{receiverId:string;runtimeId:string;queueScope:string}>
export type ClientPeer=Readonly<{
  principal:ClientPrincipal;registeredKinds?:readonly string[];
  read(q:unknown):Promise<unknown>;
  capability(i:Intent):Promise<unknown>;
  mutate(i:Intent,retry:string|undefined,packet:unknown):Promise<unknown>;
  status(i:Intent):Promise<unknown>;
}>
export type ClientGateway=Readonly<{peer:ClientPeer;pin:ClientPrincipal}>
// The actual client context comes from the registered client owner, not Live's Store.
export type ClientTask=Wire&{id:string;version:number;attempt:number}
export interface ClientDb {
  queueIdentity():string;
  controller():{owner:string}|undefined;
  statement(sql:string):StatementSync;
  transaction<T>(fn:()=>T):T;
  event(id:string|null,kind:string,payload:unknown,dedupe:string):number|bigint;
  change(id:string,fn:(row:ClientTask)=>boolean|void):ClientTask|null;
  get(id:string):ClientTask;
  pausedBy(task:ClientTask):unknown;
}
export type ClientContext=Readonly<{
  db:ClientDb;owner:string;gateway:ClientGateway;task:ClientTask;router:Wire;
  quote():Wire|null;policyHash():string;system:string;input:unknown;
}>
export function routeModel(c:ClientContext):Promise<unknown>
export function reconcileModel(db:ClientContext['db'],owner:string,gateway:ClientGateway,task:ClientTask):Promise<boolean>
