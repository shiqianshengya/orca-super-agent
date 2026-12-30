// Generated runtime. Edit review/src/worker-report.mts, then run npm --prefix review run build.
const marker = /(?:^|\r?\n)SUPER_AGENT_REPORT[ \t]*(?:\r?\n|(?=\{))/g;
export function hasReportMarker(text) {
    return typeof text === 'string' && text.search(marker) !== -1;
}
export function taskQuestion(task) {
    const r = task.evidence;
    if (task.state !== 'needs_input' || task.run || task.launchUncertain || task.lateReport ||
        !r || r.taskId !== task.id || r.version !== task.version || r.attempt !== task.attempt ||
        typeof r.question !== 'string' || !r.question.trim() || !r.phase ||
        !['investigate', 'implement', 'verify'].includes(r.phase))
        return null;
    const id = 'v' + r.version + '-r' + r.attempt;
    return task.answers?.some(answer => answer.questionId === id) ? null : { id, text: r.question, phase: r.phase };
}
function record(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function matchesWorkerReport(r, run, legacy = false) {
    return record(r) && r.taskId === run.taskId && r.version === run.version &&
        typeof r.summary === 'string' && !!r.summary.trim() &&
        (r.outcome === 'success' || r.outcome === 'blocked' || r.outcome === 'failed') &&
        (r.question == null || typeof r.question === 'string') &&
        (r.attempt === run.attempt || (legacy && r.attempt === String(run.attempt)));
}
export function parseWorkerReport(text, run, { legacy = false, limit = 20_000 } = {}) {
    let last;
    for (const match of text.matchAll(marker))
        last = match;
    if (!last)
        return;
    const json = text.slice(last.index + last[0].length).trim();
    if (json.length > limit)
        return;
    try {
        const r = JSON.parse(json);
        if (record(r) && r.outcome === 'succeeded')
            r.outcome = 'success';
        if (matchesWorkerReport(r, run, legacy))
            return r;
    }
    catch { /* A malformed final envelope cannot fall back to an older success. */ }
}
