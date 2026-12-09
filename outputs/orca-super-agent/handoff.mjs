import { hasVerification } from './router.mjs';
import { taskQuestion } from './worker-report.mjs';

export function projectNotes(store, limit = 8) {
  return store.history(null, limit, 'workspace_note').map(({ seq, at, payload }) => ({ seq, at, text: payload.text }));
}

function relativeFile(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
    !/^[\\/]|[:\u0000-\u001f]/.test(path) && !path.split(/[\\/]/).includes('..');
}

export function handoffFor(store, task, notes = projectNotes(store)) {
  const reports = store.history(task.id, 8, 'worker_report')
    .filter(({ payload }) => payload.version === task.version && payload.attempt <= task.attempt && !payload.quota)
    .slice(-3).reverse().map(({ seq, at, payload }) => ({
      seq, at, phase: payload.phase, attempt: payload.attempt, worker: payload.workerId,
      dispatchId: payload.dispatchId, outcome: payload.outcome,
      summary: payload.summary?.slice(0, 500), verificationPassed: hasVerification(payload, task),
      verifiedCommit: payload.verifiedCommit,
      checks: (payload.checks ?? []).slice(0, 8).map(({ criterionId, status, name, details }) => ({
        criterionId, status, name: name?.slice(0, 80), details: details?.slice(0, 240),
      })),
      files: (payload.files ?? []).filter(relativeFile).slice(0, 8),
    }));
  const artifacts = new Map();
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
    notes, reports, artifacts: [...artifacts.values()],
  };
}
