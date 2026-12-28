// Fixed-source, independent gates. A failing gate keeps its exit code and artifacts.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, closeSync, openSync, existsSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const [mode, expected] = process.argv.slice(2);
assert(['baseline','target','full','original','history','lab','s4'].includes(mode));
assert.match(expected, /^[a-f0-9]{40}$/);
assert(['22.13.1','26.14.0'].includes(process.versions.node));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function checkSource() {
  assert.equal(git('rev-parse', 'HEAD'), expected);
  assert.equal(git('remote'), '');
  git('diff', '--quiet', 'HEAD');
  if (!['baseline','target'].includes(mode)) assert.equal(git('status','--porcelain'), '');
}
checkSource();
const ev = mkdtempSync(join(root, 'work', 's4-' + mode + '-' + process.versions.node + '-'));
const tmp = join(ev, 'tmp');
mkdirSync(tmp);
const env = {};
for (const key of ['SystemRoot','WINDIR','ComSpec','PATHEXT','OS','PROCESSOR_ARCHITECTURE',
                   'NUMBER_OF_PROCESSORS','ProgramFiles','ProgramFiles(x86)','ProgramW6432']) {
  if (process.env[key]) env[key] = process.env[key];
}
const win = process.env.SystemRoot;
const gitExe = execFileSync(join(win, 'System32', 'where.exe'), ['git.exe'], { encoding: 'utf8' }).split(/\r?\n/)[0];
Object.assign(env, {
  Path: [dirname(process.execPath), dirname(gitExe), join(win, 'System32'), win,
         join(win, 'System32/WindowsPowerShell/v1.0'), join(win, 'System32/OpenSSH')].join(';'),
  TEMP: tmp, TMP: tmp, USERPROFILE: tmp, HOME: tmp, APPDATA: tmp, LOCALAPPDATA: tmp, ProgramData:tmp,
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_NO_REPLACE_OBJECTS: '1',
  ORCA_BACKGROUND_LAUNCH: '1', NPM_CONFIG_OFFLINE: 'true', CI: 'true',
  NODE_OPTIONS: '--require="' + join(import.meta.dirname, 'local-only.cjs').replaceAll('\\','/') + '"',
  S4_BLOCK_LOG: join(ev, 'network-blocks.txt'), S3_HISTORY_EVIDENCE: join(ev,'history')
});
mkdirSync(env.S3_HISTORY_EVIDENCE);
const common = ['--no-warnings','--test','--test-concurrency=4','--test-timeout=60000','--test-reporter=tap'];
const files = ['outputs/orca-super-agent/*.test.mjs','mobile/test/*.test.mjs','distribution/*.test.mjs',
               'review/*.test.mjs','review/s2/*.test.mjs'];
const original = ['original', ...common, ...files];
const focus = ['focus', ...common,
  '--test-name-pattern=^(foreground reads cannot|installer recovers|launch replays|quota stop and delayed|cancel recovery after process death|cancel recovery with (throw|unconfirmed) |cancel recovery cannot|supervised cancellation retries)',
  'outputs/orca-super-agent/worker-failure.test.mjs','outputs/orca-super-agent/orca-recovery.test.mjs',
  'mobile/test/poll-properties.test.mjs'];
const history = ['history','--no-warnings','review/s3/history-lanes.mjs','--s2'];
const extra = ['strict', ...common, 'review/s4/*.test.mjs'];
const labs = [
  ['typecheck', 'review/node_modules/typescript/bin/tsc', '--noEmit', '-p', 'review/tsconfig.json'],
  ['compiled','review/s3/package-bytes.mjs'],
  ['proof', 'review/s2/verify.cjs'], ['previous-proof', 'review/verify.cjs'],
  ['r23','review/s3/repeat-r23.mjs'],
  ['process','--no-warnings','review/s3/raw-lab.mjs',expected],
  ['process-proof','--no-warnings','review/s4/process-proof.mjs',expected],
  ['crash','--no-warnings','review/s3/crash-boundaries.mjs'],
  ['sqlite','--no-warnings','review/s3/queue-parity.mjs'],
  ['gaps','--no-warnings','review/s3/gap-probes.mjs']
];
const jobs = { baseline: [focus,history], target: [extra], full: [original,extra,history,...labs],
               original: [original], history: [history], lab: labs, s4: [extra] }[mode];
console.log('EVIDENCE', relative(root,ev), process.version, expected);
const result = { sha: expected, mode, node: process.version, sqlite: process.versions.sqlite, nodeSHA256: digest(process.execPath),
  git: git('--version'), runnerSHA256: digest(import.meta.filename), networkGuardSHA256: digest(join(import.meta.dirname,'local-only.cjs')), jobs: [] };
for (const [label, ...args] of jobs) {
  checkSource();
  const prefix = join(ev, label);
  const out = openSync(prefix+'.stdout.raw','wx'), err = openSync(prefix+'.stderr.raw','wx');
  const start = new Date().toISOString();
  let run;
  try {
    run = spawnSync(process.execPath, args, { cwd:root, env, stdio:['ignore',out,err], windowsHide:true, timeout:600000 });
  } finally { closeSync(out); closeSync(err); }
  const lines = new TextDecoder('utf8',{fatal:true}).decode(readFileSync(prefix+'.stdout.raw')).split(/\r?\n/);
  const event = { label, args, start, end:new Date().toISOString(), exit:run.status, signal:run.signal,
    error:run.error?.message ?? null, stdoutSHA256:digest(prefix+'.stdout.raw'), stderrSHA256:digest(prefix+'.stderr.raw'),
    failed:lines.filter(l=>/^not ok /.test(l)), summary:lines.filter(l=>/^# (tests|pass|fail|skipped|cancelled|todo) /.test(l)),
    paths:lines.filter(l=>l.includes(root) && !l.startsWith('{') && l.length < 600) };
  result.jobs.push(event);
  result.blockedNetwork = existsSync(env.S4_BLOCK_LOG);
  writeFileSync(join(ev,'commands.json'), JSON.stringify(result,null,2)+'\n');
  console.log(label,run.status, event.summary.join(' '), event.failed.length, 'TAP failures');
  checkSource();
  assert(!result.blockedNetwork, 'Unexpected attempt to leave the synthetic test environment');
}
process.exitCode = result.jobs.some(j => j.exit !== 0 || j.error || j.signal) ? 1 : 0;
