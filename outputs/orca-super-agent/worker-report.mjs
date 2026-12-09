const marker = /(?:^|\r?\n)SUPER_AGENT_REPORT[ \t]*(?:\r?\n|(?=\{))/g;

export function taskQuestion(task) {
  const report = task.evidence;
  if (task.state !== 'needs_input' || task.run || task.launchUncertain || task.lateReport ||
      !report || report.taskId !== task.id || report.version !== task.version || report.attempt !== task.attempt ||
      typeof report.question !== 'string' || !report.question.trim() ||
      !['investigate', 'implement', 'verify'].includes(report.phase)) return null;
  return { id: `v${report.version}-r${report.attempt}`, text: report.question, phase: report.phase };
}

export function matchesWorkerReport(report, { taskId, version, attempt }, legacy = false) {
  if (!report || report.taskId !== taskId || report.version !== version || typeof report.summary !== 'string') return false;
  return legacy ? String(report.attempt) === String(attempt) :
    report.attempt === attempt && ['success', 'blocked', 'failed'].includes(report.outcome) && Boolean(report.summary.trim());
}

export function parseWorkerReport(text, run, { legacy = false, limit = 20_000 } = {}) {
  const match = Array.from(text.matchAll(marker)).at(-1);
  if (!match) return undefined;
  const json = text.slice(match.index + match[0].length).trim();
  if (json.length > limit) return undefined;
  try {
    const report = JSON.parse(json);
    if (matchesWorkerReport(report, run, legacy)) return report;
  } catch {}
  return undefined;
}
