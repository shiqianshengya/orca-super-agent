import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
const exec = promisify(execFile);

function readOptionalLocalBinding() {
    const configUrl = new URL('./local.json', import.meta.url);
    if (!existsSync(configUrl)) {
        return null;
    }
    return JSON.parse(readFileSync(configUrl, 'utf8').replace(/^\uFEFF/, ''));
}

function emptyDesktopBoard(section = 'approvals') {
    return {
        approvals: [],
        reviews: [],
        blocked: [],
        project: 'Orca Super-Agent',
        pagination: {
            section,
            page: 0,
            query: '',
            counts: { approvals: 0, reviews: 0, blocked: 0 },
            pages: { approvals: 1, reviews: 1, blocked: 1 },
        },
    };
}

export default function activate(orca) {
    const binding = readOptionalLocalBinding();
    const env = { ...process.env };
    if (binding?.git) {
        const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
        env[key] = [dirname(binding.git), env[key]].filter(Boolean).join(delimiter);
    }
    let localRead;
    for (const operation of ['list', 'handoff', 'decide', 'review', 'prepare', 'prepareMerge', 'resume', 'answer', 'rework', 'unpause']) {
        orca.panels.handle('approvals.' + operation, async (input, { signal }) => {
            const serialized = JSON.stringify(input ?? {});
            if (serialized.length > 4200)
                throw new Error('输入过长。');
            if (!binding?.bridge || !binding?.project) {
                if (operation === 'list') {
                    return emptyDesktopBoard(input?.section ?? 'approvals');
                }
                if (operation === 'handoff') {
                    return { artifacts: [], reports: [] };
                }
                throw new Error('当前工作区尚未绑定本地项目审批队列配置文件（local.json）。');
            }
            if (operation === 'list' || operation === 'handoff') {
                // The read path can share the plugin's worker when its Node supports SQLite.
                const read = await (localRead ??= import(pathToFileURL(binding.bridge).href)
                    .then(({ approvalRequest }) => approvalRequest).catch(() => null));
                signal?.throwIfAborted();
                if (read)
                    return JSON.parse(JSON.stringify(await read(binding.project, operation, input ?? {})));
            }
            const { stdout } = await exec(binding.node, [binding.bridge, binding.project, operation, serialized], {
                windowsHide: true, timeout: 35000, maxBuffer: 800000, signal, env,
            });
            const outcome = JSON.parse(stdout);
            if (!outcome.ok)
                throw new Error(outcome.error);
            return outcome.result;
        });
    }
}
