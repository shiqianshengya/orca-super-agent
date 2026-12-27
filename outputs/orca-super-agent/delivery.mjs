import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only the operator's sidecar beside project.json can delegate. Never take grants from a prompt.
export function deliverySettings(config) {
  if (!config.configPath) return null;
  try {
    const path = join(dirname(config.configPath), 'delivery-policy.json');
    const p = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
    if (p.mode !== 'delivery' || p.schema !== 1 || p.project !== config.projectPath ||
        p.queue !== config.dataDir || !Number.isSafeInteger(p.afterEvent) || p.afterEvent < 0) return null;
    return p;
  } catch { return null; } // Missing or damaged settings never confer authority.
}

export function delegated(store, config, task, p = deliverySettings(config)) {
  if (!p || !task || task.pausedAt || task.cancelRequested || task.launchUncertain || task.lateReport ||
      task.healing || task.nodeLease || task.run || store.pausedBy(task)) return null;
  const root = task.parentId ?? task.id;
  const created = store.statement("SELECT min(seq) seq FROM events WHERE task_id=? AND kind='created'").get(root);
  return created?.seq > p.afterEvent ? p : null;
}

export function handoffRules(store, config, task) {
  const base = config.actionPolicy;
  if (base?.mode !== 'shadow' || base.rules.local_handoff !== 'allow' ||
      !config.approvalGuard?.enabled || delegated(store,config,task)?.localHandoff !== true) return base;
  return { ...base, mode:'enforce' };
}
