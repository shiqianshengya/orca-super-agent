// Trusted in-process integration entry: never load native owners from config,
// task JSON, prompts, environment variables or command-line module names.
import { main } from './agent.mjs';
import { ReceiverAdmission } from './receiver-admission.mjs';
export async function runEmbeddedAgent(args, nativeOwner) {
    const receiver = new ReceiverAdmission(nativeOwner);
    try {
        return await main(args, { nativeReceiver: receiver });
    }
    finally {
        receiver.close();
    }
}
