import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
/** Narrow consumed part of the Orca trusted-worker API 1 panel handler contract. */
type PanelWorker = {
  panels:{handle(name:string,handler:(input:unknown,context:{signal:AbortSignal})=>unknown):{dispose():void}};
};
type LocalBinding = {node:string;git?:string;bridge:string;project:string};
type LocalRead = (project:string,operation:'list'|'handoff',input:unknown)=>unknown|Promise<unknown>;
type BridgeExports = {approvalRequest?:LocalRead};
type BridgeOutcome = {ok?:unknown;error?:string;result?:unknown};
const exec = promisify(execFile);
export default function activate(orca:PanelWorker) {
  const binding:LocalBinding = JSON.parse(readFileSync(new URL('./local.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
  const env = { ...process.env };
  if (binding.git) {
    const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
    env[key] = [dirname(binding.git), env[key]].filter(Boolean).join(delimiter);
  }
  let localRead:Promise<LocalRead|null|undefined>|undefined;
  for (const operation of ['list', 'handoff', 'decide', 'review', 'prepare', 'prepareMerge', 'resume', 'answer', 'rework', 'unpause']) {
    orca.panels.handle('approvals.' + operation, async (input, { signal }) => {
      const serialized = JSON.stringify(input ?? {});
      if (serialized.length > 4200) throw new Error('输入过长。');
      if (operation === 'list' || operation === 'handoff') {
        // The read path can share the plugin's worker when its Node supports SQLite.
        const read = await (localRead ??= import(pathToFileURL(binding.bridge).href)
          .then(({ approvalRequest }:BridgeExports) => approvalRequest).catch(() => null));
        signal?.throwIfAborted();
        if (read) return JSON.parse(JSON.stringify(await read(binding.project, operation, input ?? {}))) as unknown;
      }
      const { stdout } = await exec(binding.node, [binding.bridge, binding.project, operation, serialized], {
        windowsHide: true, timeout: 35000, maxBuffer: 800000, signal, env,
      });
      const outcome:BridgeOutcome = JSON.parse(stdout);
      if (!outcome.ok) throw new Error(outcome.error);
      return outcome.result;
    });
  }
}
