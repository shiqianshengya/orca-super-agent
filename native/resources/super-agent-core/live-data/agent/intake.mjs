import { fileURLToPath } from 'node:url';
import { LiveAgent } from './agent.mjs';
import { serve } from './presentation.mjs';
// The unsigned intake build has no authority source, receiver, desktop provider or model endpoint.
if (process.argv.length !== 2 || process.platform !== 'win32')
    throw Error('owned Windows intake only');
const db = fileURLToPath(new URL('./local-queue.sqlite', import.meta.url));
const agent = new LiveAgent(db, { current: () => null, teamAllowsComputerUse: () => false, verifyEvent: () => false });
serve(agent, () => null, '隔离收件箱');
