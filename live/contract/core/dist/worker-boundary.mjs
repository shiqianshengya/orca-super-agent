import { parseWorkerReport, taskQuestion, matchesWorkerReport } from './worker-report.mjs';
import { assertRunReceipt, cancellationConflicts, replayBlocked } from './policy-decisions.mjs';
const obj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function exactIdentity(r, b) { return r.taskId === b.taskId && r.version === b.version && r.attempt === b.attempt && r.workerId === b.workerId && r.worktreeId === b.worktreeId && r.launchToken === b.launchToken && r.dispatchId === b.dispatchId; }
export class WorkerBoundary {
    #port;
    #s6;
    constructor(port, s6 = null) { if (port && s6)
        throw Error("dual worker binding"); this.#s6 = s6; this.#port = port ? Object.freeze({ binding: Object.freeze({ ...port.binding }), readOriginal: port.readOriginal }) : null; }
    get installed() { return this.#port !== null || this.#s6 !== null; }
    static connectS8(port) { return new WorkerBoundary(null, Object.freeze({ ...port })); }
    static connectS6(port) { return new WorkerBoundary(null, Object.freeze({ ...port })); }
    s6Evidence() { if (!this.#s6)
        throw Error("S6 receiver unbound"); const r = this.#s6.readBoundOriginal(); if ((r.operation !== "s6-read-original" && r.operation !== "s8-read-original") || r.actionAuthorized !== false || r.physicalReceipt !== false || [r.taskId, r.dispatchId, r.originalRequestId, r.receiverReceiptId].some(v => typeof v !== "string" || !v.trim()) || [r.intentSHA256, r.receiverProofSHA256, r.rawReportSHA256, r.observationSHA256].some(v => typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) || [r.version, r.attempt, r.reportEventSeq].some(v => !Number.isSafeInteger(v) || v < 1) || !matchesWorkerReport(r.report, { taskId: r.taskId, version: r.version, attempt: r.attempt }) || r.settlement !== r.report.outcome || (r.question !== null && (r.question.id !== "v" + r.version + "-r" + r.attempt || r.question.text !== r.report.question || !["investigate", "implement", "verify"].includes(r.question.phase))))
        throw Error("invalid S6 observation"); return r; }
    answerS8Question(input) { return this.answerS6Question(input); }
    answerS6Question(input) { if (!this.#s6 || input.explicitlyConfirmed !== true || typeof input.text !== "string" || !input.text.trim() || input.text.length > 1200)
        throw Error("independent explicit question answer required"); const bound = this.s6Evidence(); if (!bound.question || bound.question.id !== input.questionId)
        throw Error("stale S6 question"); return this.#s6.answerBoundQuestion(bound.question.id, input.text); }
    async readOriginal() {
        if (this.#s6)
            return this.s6Evidence();
        const port = this.#port;
        if (!port)
            throw Error("trusted Orca worker adapter unbound");
        const b = port.binding;
        const { receipt, transcript, task } = await port.readOriginal(); // strictly original read, no retry or discovery
        if (!obj(receipt) || !obj(task) || !exactIdentity(receipt, b) || task.id !== b.taskId || task.runVersion !== b.version || task.attempt !== b.attempt || task.workerId !== b.workerId || task.worktreeId !== b.worktreeId || task.launchToken !== b.launchToken)
            throw Error("unverified original receiver");
        assertRunReceipt(task, receipt, true);
        if (cancellationConflicts(b, receipt))
            throw Error("wrong cancel target");
        const run = { taskId: b.taskId, version: b.version, attempt: b.attempt };
        const report = parseWorkerReport(transcript, run);
        if (!report || !matchesWorkerReport(report, run))
            throw Error("no verified original worker report");
        const answers = task.answers;
        if (answers !== undefined && (!Array.isArray(answers) || answers.some(a => !obj(a) || typeof a.questionId !== "string")))
            throw Error("invalid original answer history");
        if (typeof task.state !== "string")
            throw Error("invalid original task state");
        const question = taskQuestion({ ...(answers === undefined ? {} : { answers: answers }), id: b.taskId, state: task.state, version: b.version, attempt: b.attempt, run: task.run, launchUncertain: task.launchUncertain === true, lateReport: task.lateReport, evidence: obj(task.evidence) ? task.evidence : null });
        // A verified worker report is evidence of the worker round, not physical action completion or approval.
        return Object.freeze({ operation: "read-only-original", run, report, question, blocksReplay: Boolean(replayBlocked(task)), actionAuthorized: false, physicalReceipt: false });
    }
    // Production action receiver/approval signer NOT installed. No grant from a worker transcript, receipt, or read-screen token.
    admitAction(_proposal, _approval) { throw Error("independent action authority and target receiver not installed"); }
}
