import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './agent.mjs';
import { Store } from './controller.mjs';
import { taskCommand, type TaskInput } from './task-commands.mjs';
import type {ApprovalStore} from './approval-types.mjs';

export function approvalRequest(configuration:string, operation:string, input:TaskInput|null|undefined) {
  const config = loadConfig(configuration);
  return Store.using(config, (store:ApprovalStore) => {
    if (operation === 'list') {
      const board:ReturnType<import('./approvals.mjs').Approvals['snapshot']> & {dispatcherSetup?:string} = taskCommand(store, config, 'listApprovals', input ?? {});
      const root = dirname(config.configPath);
      const pending = join(root, 'dispatcher-name.txt');
      if (existsSync(pending) && !existsSync(join(root, 'dispatcher-connected.txt'))) {
        board.dispatcherSetup = readFileSync(pending, 'utf8').trim().slice(0, 120);
      }
      return board;
    }
    if (operation === 'handoff') return taskCommand(store, config, 'handoff', input!);
    if (!config.approvals) throw new Error('此项目尚未启用审批。');
    if (operation === 'unpause') {
      if (typeof input!.pausedAt !== 'string' || !input!.pausedAt) throw new Error('请刷新暂停卡。');
      return { id: taskCommand(store, config, 'unpause', { id: input!.id, expected: input }).id };
    }
    return taskCommand(store, config, operation === 'resume' ? 'continueBlocked' : operation, input!);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [configuration, operation, raw = '{}'] = process.argv.slice(2);
  try {
    const result = await approvalRequest(configuration!, operation!, JSON.parse(raw) as TaskInput);
    console.log(JSON.stringify({ ok: true, result }));
  } catch (error) { console.log(JSON.stringify({ ok: false, error: (error as Error).message })); }
}
