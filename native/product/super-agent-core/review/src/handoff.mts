import type {ApprovalStore, Task, Report} from './approval-types.mjs';
type CheckpointPayload={version:number;attempt:number;worktreeId?:string;dispatchId?:string;phase?:string|null;step:number;slot:number;
  checkpoint?:{tools:number;errors:number;output:number};reason:string};
type ReportEvent={seq:number;at:string;payload:string};
type HandoffReport={attempt:number};
type HandoffStore=Pick<ApprovalStore,'statement'|'history'>;
import { hasVerification } from './router.mjs';
import { taskQuestion } from './worker-report.mjs';

export function projectNotes(store:Pick<ApprovalStore,'history'>, limit = 8) {
  return store.history(null, limit, 'workspace_note').map(({ seq, at, payload }) => ({ seq, at, text: payload.text }));
}

function relativeFile(path:unknown):path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
    !/^[\\/]|[:\u0000-\u001f]/.test(path) && !path.split(/[\\/]/).includes('..');
}

// A checkpoint carries progress counters only. Reports remain the sole source
// of criterion evidence. A late report supersedes a checkpoint for that round.
function latestCheckpoint(store:HandoffStore, task:Task, reports:HandoffReport[]) {
  if (!task.worktreeId || !task.attempt) return;
  const row = store.statement(`SELECT kind, payload FROM events WHERE task_id = ?
    AND kind IN ('worker_continuation_pending', 'worker_continuation', 'worker_continuation_started', 'worker_output_limit')
    ORDER BY seq DESC LIMIT 1`).get(task.id);
  if (!row) return;
  const { version, attempt, worktreeId, dispatchId, phase, step, slot, checkpoint, reason }:CheckpointPayload = JSON.parse(row.payload as string);
  if (version !== task.version || worktreeId !== task.worktreeId || phase !== task.phase ||
      (attempt !== task.attempt && attempt !== task.attempt - 1) ||
      (attempt === task.attempt && task.run && dispatchId !== task.run.dispatchId) ||
      reports.some(report => report.attempt >= attempt)) return;
  const { tools, errors, output } = checkpoint ?? {} as Partial<NonNullable<CheckpointPayload["checkpoint"]>>;
  if (![attempt, step, slot, tools, errors].every(value => Number.isSafeInteger(value) && value! >= 0) ||
      !attempt || !step || slot < 1 || slot > 3 || errors! > tools!) return;
  return { attempt, step, slot, tools, errors, status: row.kind,
    ...(Number.isSafeInteger(output) && output! > 0 && { output }),
    ...(['exhausted', 'budget', 'cancelled', 'persistence'].includes(reason) && { reason }) };
}

export function handoffFor(store:HandoffStore, task:Task, notes = projectNotes(store)) {
  const reports = (store.statement(`SELECT seq, at, payload FROM events WHERE task_id = ? AND kind = 'worker_report'
    AND json_extract(payload, '$.version') = ? AND json_extract(payload, '$.attempt') <= ?
    AND json_extract(payload, '$.quota') IS NOT TRUE ORDER BY seq DESC LIMIT 3`)
    .all(task.id, task.version, task.attempt ?? 0) as ReportEvent[])
    .map(({ seq, at, payload }) => ({ seq, at, payload: JSON.parse(payload) as Report & {attempt:number} }))
    .map(({ seq, at, payload }) => ({
      seq, at, phase: payload.phase, attempt: payload.attempt, worker: payload.workerId,
      dispatchId: payload.dispatchId, outcome: payload.outcome,
      summary: payload.summary?.slice(0, 500), verificationPassed: hasVerification(payload, task),
      verifiedCommit: payload.verifiedCommit,
      checks: (payload.checks ?? []).slice(0, 8).map(({ criterionId, status, name, details }) => ({
        criterionId, status, name: name?.slice(0, 80), details: details?.slice(0, 240),
      })),
      files: (payload.files ?? []).filter(relativeFile).slice(0, 8),
    }));
  const checkpoint = latestCheckpoint(store, task, reports);
  const artifacts = new Map<string,{path:string;reportSeq:number;attempt:number}>();
  for (const { seq, attempt, files } of reports) {
    for (const path of files) {
      const key = path.replaceAll('\\', '/');
      if (!artifacts.has(key)) artifacts.set(key, { path, reportSeq: seq, attempt });
    }
  }
  return {
    id: task.id, version: task.version, state: task.state, phase: task.phase, worktree: task.worktreePath,
    preview: task.preview?.url,
    sourceHandoff: task.sourceHandoff,
    acceptance: task.acceptance ?? [], detail: task.detail, question: taskQuestion(task) ?? undefined,
    ...(checkpoint && { checkpoint }),
    notes, reports, artifacts: [...artifacts.values()],
  };
}
