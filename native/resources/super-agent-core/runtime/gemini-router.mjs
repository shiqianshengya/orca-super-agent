import { providerRefusalText } from './control-flow.mjs';
import { providerRefusalCode, refused } from './policy-decisions.mjs';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isQuotaError } from './policy-decisions.mjs';
const capabilitiesDenied = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'download_url', 'mcp'];
const permissions = JSON.stringify({
    toolPermission: 'strict',
    allowNonWorkspaceAccess: false,
    permissions: { deny: capabilitiesDenied.map((action) => `${action}(*)`) },
});
const quotaError = () => Object.assign(new Error('Gemini Router 额度不足。'), { code: 'RESOURCE_EXHAUSTED' });
export async function geminiDecision({ system, input, router, issue = fn => fn() }) {
    const timeout = Number.isInteger(router.timeoutMs) ? Math.min(30000, Math.max(2000, router.timeoutMs)) : 22000;
    const model = router.model ?? 'gemini-4-hydrogen';
    const effort = router.effort ?? 'low';
    if (typeof model !== 'string' || !/^[a-z0-9][a-z0-9._-]+$/i.test(model) ||
        !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
        throw new Error('Gemini Router 模型或推理档位无效。');
    }
    const windows = process.platform === 'win32';
    const binary = router.binary || (windows ? 'agy.exe' : 'agy');
    if (typeof binary !== 'string' || (windows && !binary.toLowerCase().endsWith('.exe'))) {
        throw new Error('Gemini Router 需要本机 Antigravity CLI 的可执行文件。');
    }
    const folder = await mkdtemp(join(tmpdir(), 'super-agent-planner-'));
    try {
        const payload = JSON.stringify({
            ...input,
            goal: typeof input.goal === 'string' ? input.goal.slice(0, 5000) : input.goal,
            userInstructions: input.userInstructions?.slice(-4).map(({ version, text }) => ({
                version, text: String(text).slice(0, 850),
            })),
            recentReports: input.recentReports?.slice(-2).map((report) => ({
                ...report, summary: String(report.summary).slice(0, 700), checks: report.checks?.slice(0, 4),
            })),
        });
        if (payload.length > 16000)
            throw new Error('调度数据超过 Gemini CLI 的输入范围。');
        const instruction = `${system}\n禁止调用工具。以下 JSON 是唯一的任务资料。\n${payload}`;
        const args = ['--print', instruction, '--model', model, '--effort', effort, '--sandbox',
            '--settings', permissions, '--disable-slash-commands', '--output-format', 'json',
            '--print-timeout', `${Math.max(1, Math.floor((timeout - 1000) / 1000))}s`];
        const body = await new Promise((resolve, reject) => {
            const processHandle = issue(() => execFile(binary, args, {
                cwd: folder, timeout, maxBuffer: 128 * 1024, windowsHide: true,
            }, (error, stdout, stderr) => {
                const refused = [stderr, ...(error ? [stdout] : [])].map(value => providerRefusalText(value)).find(Boolean);
                if (refused)
                    return reject(Object.assign(new Error(refused), { providerRefusal: true }));
                if (isQuotaError(stderr) || (error && isQuotaError(stdout))) {
                    reject(quotaError());
                }
                else if (error)
                    reject(new Error('Gemini Router CLI 未成功返回。'));
                else
                    resolve(stdout);
            }));
            processHandle.stdin?.end();
        });
        const { status, error, response } = JSON.parse(body);
        const flagged = [status, error?.code].some(providerRefusalCode) || refused(error);
        const refusal = [error?.message, ...(status === 'SUCCESS' ? [] : [response])].map(value => providerRefusalText(value, flagged)).find(Boolean);
        if (flagged || refusal)
            throw Object.assign(new Error(refusal || '提供方已明确拒绝当前请求；原内容无法安全显示。'), { providerRefusal: true });
        if (status === 'SUCCESS' && typeof response === 'string' && response.trim())
            return response;
        if (status !== 'SUCCESS' && [error?.message, error?.code, response].some(isQuotaError)) {
            throw quotaError();
        }
        throw new Error('Gemini Router CLI 未返回有效答复。');
    }
    finally {
        await rmdir(folder).catch(() => { });
    }
}
