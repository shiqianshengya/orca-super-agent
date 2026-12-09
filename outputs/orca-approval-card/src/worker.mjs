import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export default function activate(orca) {
  const binding = JSON.parse(readFileSync(new URL('./local.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
  const env = { ...process.env };
  if (binding.git) {
    const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
    env[key] = [dirname(binding.git), env[key]].filter(Boolean).join(delimiter);
  }
  for (const operation of ['list', 'handoff', 'decide', 'review', 'prepare', 'prepareMerge', 'resume', 'answer', 'rework', 'unpause']) {
    orca.panels.handle('approvals.' + operation, async (input, { signal }) => {
      const serialized = JSON.stringify(input ?? {});
      if (serialized.length > 4200) throw new Error('输入过长。');
      const { stdout } = await exec(binding.node, [binding.bridge, binding.project, operation, serialized], {
        windowsHide: true, timeout: 35000, maxBuffer: 800000, signal, env,
      });
      const outcome = JSON.parse(stdout);
      if (!outcome.ok) throw new Error(outcome.error);
      return outcome.result;
    });
  }
}
