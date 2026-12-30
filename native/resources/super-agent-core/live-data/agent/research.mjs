import { lstat, open, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize } from 'node:path';
import { get } from 'node:https';
import { performance } from 'node:perf_hooks';
import ports from './ports.cjs';
import { bytesHash, canonicalHash, isHash, plain, redact, requireThat, safeId } from './scope.mjs';
const maxBytes = 1_048_576;
const roots = new Map([
    ['raw.githubusercontent.com', '/stablyai/orca/'],
    ['learn.microsoft.com', '/en-us/windows/'],
    ['nodejs.org', '/docs/']
]);
export function approvedUrl(url) {
    const parsed = new URL(url), prefix = roots.get(parsed.hostname);
    requireThat(parsed.protocol === 'https:' && prefix && parsed.pathname.startsWith(prefix) &&
        parsed.href === url && !parsed.port && !parsed.search && !parsed.hash &&
        !parsed.username && !parsed.password && /^[/a-zA-Z0-9_.-]+$/.test(parsed.pathname), 'unapproved site');
    return parsed;
}
async function webSource(url, signal) {
    const target = approvedUrl(url);
    return new Promise((resolve, reject) => {
        const req = get(target, { signal, agent: false, timeout: 6000, headers: {
                accept: 'text/plain,text/markdown,text/html', 'accept-encoding': 'identity'
            } }, res => {
            if (res.statusCode !== 200 || !/^text\/(plain|markdown|html)(?:;|$)/i.test(res.headers['content-type'] ?? '')) {
                res.destroy();
                reject(Error('unavailable source'));
                return;
            }
            const chunks = [];
            let total = 0;
            res.on('data', (b) => {
                total += b.length;
                if (total > maxBytes)
                    res.destroy(Error('source limit'));
                else
                    chunks.push(b);
            });
            res.once('end', () => resolve(Buffer.concat(chunks)));
            res.once('error', reject);
        });
        req.once('timeout', () => req.destroy(Error('source timeout')));
        req.once('error', reject);
    });
}
async function fileSource(root, relative, signal) {
    requireThat(isAbsolute(root) && normalize(root) === root && await realpath(root) === root &&
        !isAbsolute(relative) && !/[:\0]/.test(relative) && /\.(?:log|txt|md|mdx|ts|mts|cs|mjs|tap)$/i.test(relative), 'outside project');
    const parts = relative.split(/[\\/]/);
    requireThat(parts.length <= 16 && parts.every(p => /^[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,100}$/u.test(p) &&
        !/[ .]$/.test(p) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|(?:credential|secret|password|private|cookie|chat|token)/i.test(p)), 'unsafe source');
    let path = root;
    for (const part of parts) {
        path = join(path, part);
        const st = await lstat(path);
        requireThat(!st.isSymbolicLink() && await realpath(path) === path, 'untrusted reference');
    }
    signal.throwIfAborted();
    const f = await open(path, 'r');
    try {
        const before = await f.stat();
        requireThat(before.isFile() && before.nlink === 1 && before.size <= maxBytes, 'invalid project file');
        const buffer = Buffer.alloc(before.size);
        let offset = 0;
        while (offset < buffer.length) {
            signal.throwIfAborted();
            const { bytesRead } = await f.read(buffer, offset, buffer.length - offset, offset);
            requireThat(bytesRead > 0, 'file changed');
            offset += bytesRead;
        }
        const after = await f.stat();
        requireThat(before.size === after.size && before.mtimeMs === after.mtimeMs && after.nlink === 1 &&
            await realpath(path) === path, 'unstable source');
        return buffer;
    }
    finally {
        await f.close();
    }
}
export function terms(goal) {
    const numeric = goal.match(/\b[45]\d{2}\b/g) ?? [];
    if (numeric.length)
        return [numeric[0]];
    const identifiers = goal.match(/[A-Za-z_][\w-]{2,39}/g) ?? [];
    const chinese = goal.match(/超时|重试|回执|授权|失败|拒绝|取消|排队|任务|焦点|日志|暂停|进度|窗口|错误/g) ?? [];
    return [...new Set([...identifiers, ...chinese])].slice(0, 4);
}
const queryProgram = [
    '$ErrorActionPreference="Stop"',
    '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)',
    '$needle=[Console]::In.ReadLine()',
    '$row=0',
    'while ($null -ne ($line=[Console]::In.ReadLine())) { $row++; if ($line.IndexOf($needle,[StringComparison]::OrdinalIgnoreCase) -ge 0) { [Console]::Out.WriteLine($row) } }'
].join(';');
async function logRows(bytes, needle, signal) {
    requireThat(process.platform === 'win32' && /^[45]\d\d$/.test(needle), 'invalid log search');
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const child = ports.spawnProcess({ program: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
            args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', queryProgram],
            env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', ORCA_BACKGROUND_LAUNCH: '1' } });
        const stop = () => { child.kill(); };
        let output = '', failed = false;
        const timer = setTimeout(stop, 6000);
        const clear = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); };
        signal.addEventListener('abort', stop, { once: true });
        child.stdout.on('data', (b) => {
            output += b.toString('ascii');
            if (output.length > 65536) {
                failed = true;
                stop();
            }
        });
        child.stderr.resume();
        child.stdin.on('error', () => { failed = true; });
        child.once('error', () => { clear(); reject(Error('PowerShell unavailable')); });
        child.once('close', code => {
            clear();
            if (code !== 0 || failed || signal.aborted || !/^[\d\r\n]*$/.test(output))
                return reject(Error('PowerShell interrupted'));
            resolve(output.split(/\r?\n/).filter(Boolean).map(Number));
        });
        child.stdin.write(needle + '\n');
        child.stdin.end(bytes);
    });
}
export function sourceLabel(doc) {
    return doc.kind === 'web' ? approvedUrl(doc.url).hostname + '/' + basename(doc.url) : redact(basename(doc.relative), 75);
}
export function toolFor(doc, goal) {
    return doc.kind === 'log' && /^[45]\d\d$/.test(terms(goal)[0] ?? '') ? 'PowerShell' :
        doc.kind === 'web' ? 'HTTPS' : '项目文件';
}
export function researchPlan(row, link, experience) {
    const request = terms(row.goal);
    const ranked = link.grant.documents
        .filter(d => link.grant.actions.includes(d.kind === 'web' ? 'web' : 'read'))
        .filter(d => !row.target || d.id === row.target)
        .map(doc => ({ doc, score: (doc.kind === 'log' && request.some(x => /^[45]\d\d$/.test(x)) ? 8 : 0) +
            (experience.some(m => m.summary.includes('[' + doc.id + ']')) ? 3 : 0) +
            request.filter(t => sourceLabel(doc).toLowerCase().includes(t.toLowerCase())).length }))
        .sort((a, b) => b.score - a.score);
    return ranked.slice(0, link.grant.maxSteps).map(({ doc }) => ({ id: doc.id, state: 'next', evidence: '', proof: '' }));
}
export async function inspectSource(doc, goal, link, signal) {
    const allowed = () => link.validity() && link.grant.actions.includes(doc.kind === 'web' ? 'web' : 'read') &&
        link.grant.documents.some(d => canonicalHash(doc) === canonicalHash(d));
    requireThat(allowed() && safeId(doc.id) && isHash(doc.sha256), 'source not granted');
    signal.throwIfAborted();
    const start = performance.now();
    const raw = doc.kind === 'web' ? await webSource(doc.url, signal) : await fileSource(doc.root, doc.relative, signal);
    requireThat(allowed() && bytesHash(raw) === doc.sha256, 'source not pinned');
    const decoded = new TextDecoder('utf8', { fatal: true }).decode(raw);
    requireThat(!decoded.includes('\0'), 'binary data');
    const lines = decoded.split(/\r\n|\n|\r/);
    const needles = terms(plain(goal)).map(x => x.toLowerCase());
    const matches = [];
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index].toLowerCase();
        if (needles.length === 0 || needles.some(t => line.includes(t)))
            matches.push(index + 1);
    }
    if (toolFor(doc, goal) === 'PowerShell') {
        const ps = await logRows(raw, needles[0], signal);
        requireThat(ps.length === matches.length && ps.every((n, i) => n === matches[i]), 'independent line check failed');
    }
    signal.throwIfAborted();
    requireThat(allowed(), 'authority revoked');
    const selection = matches.slice(0, 3);
    const snippet = selection.length ? redact(lines[selection[0] - 1], 95) : '';
    const label = sourceLabel(doc);
    const description = selection.length ? label + ' 第 ' + selection.join('、') + ' 行，共 ' + matches.length + ' 处。' + snippet : label + ' 未命中目标';
    const proof = canonicalHash({ id: doc.id, sha256: doc.sha256, selection, count: matches.length });
    return { id: doc.id, state: selection.length ? 'verified' : 'miss',
        evidence: redact(description, 190) + ' · ' + Math.round(performance.now() - start) + ' ms · ' + proof.slice(0, 12), proof };
}
