// Independently issued by the OwnerAuthority and frozen with the Live grant.
// A model context or its gateway cannot self-mint these terms. No credential.
export type ModelAuthorization=Readonly<{
 accountId:string;authorizationId:string;authorizationExpiresAt:number;provider:string;model:string;modelVersion:string;
 endpointSHA256:string;retention:string;maxCalls:number;maxCostMicros:number;receiverId:string;runtimeId:string;
 queueScope:string;budgetSHA256:string;quoteSHA256:string;contentSHA256:string;
}>
const fields=['accountId','authorizationId','authorizationExpiresAt','provider','model','modelVersion','endpointSHA256','retention',
 'maxCalls','maxCostMicros','receiverId','runtimeId','queueScope','budgetSHA256','quoteSHA256','contentSHA256'] as const;
const ident=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:@/-]{0,255}$/.test(x);
const hash=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
export function validModelAuthorization(value:unknown,scope:{modelId?:string;expires:number;binding:{queueScope:string;budgetSHA256:string}}):value is ModelAuthorization{
 if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype||
  Reflect.ownKeys(value).length!==fields.length||!fields.every(k=>{const d=Object.getOwnPropertyDescriptor(value,k);return d?.enumerable&&'value'in d}))return false;
 const a=value as Record<string,unknown>;
 return ['accountId','authorizationId','provider','model','modelVersion','retention','receiverId','runtimeId','queueScope'].every(k=>ident(a[k]))&&
 ['endpointSHA256','budgetSHA256','quoteSHA256','contentSHA256'].every(k=>hash(a[k]))&&pos(a.authorizationExpiresAt)&&
 a.authorizationExpiresAt<=scope.expires&&pos(a.maxCalls)&&pos(a.maxCostMicros)&&a.model===scope.modelId&&
 a.queueScope===scope.binding.queueScope&&a.budgetSHA256===scope.binding.budgetSHA256;
}
