// Build only from separately fixed, verified product/client source. No transport enrollment.
import { getMutationReceipt } from '@formal-native/mutation-receipt-store'
export { routeModel, reconcileModel } from '@formal-client/model-v2'
export {canonical,canonicalHash,bytesHash,validIntent,intent} from '@formal-client/contract-v2'
import type { DatabaseSync } from 'node:sqlite'
// Native method's real read-only SQL; its this-object only needs db for this method.
export function readNativeMutationReceipt(db:DatabaseSync,callerFingerprint:string,requestId:string):unknown {
  return Reflect.apply(getMutationReceipt,{db},[callerFingerprint,requestId])
}
