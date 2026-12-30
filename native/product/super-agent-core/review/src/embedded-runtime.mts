// Trusted in-process integration entry: never load native owners from config,
// task JSON, prompts, environment variables or command-line module names.
import { main } from './agent.mjs';
import { ReceiverAdmission,type NativeOwner } from './receiver-admission.mjs';

export async function runEmbeddedAgent(args:string[], nativeOwner:NativeOwner) {
  const receiver = new ReceiverAdmission(nativeOwner);
  try { return await main(args, { nativeReceiver: receiver }); }
  finally { receiver.close(); }
}