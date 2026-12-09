import { readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)));
const groups = [
  ['queue', 'outputs/orca-super-agent', (name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs')],
  ['panel', 'outputs/orca-approval-card/src', (name) => ['.mjs', '.tsx'].includes(extname(name))],
  ['installation', 'distribution', (name) => !name.startsWith('build-') && ['.ps1', '.cmd', '.cs'].includes(extname(name))],
];
const counts = Object.fromEntries(groups.map(([group, path, accepts]) => {
  const files = readdirSync(join(root, path), { withFileTypes: true })
    .filter((entry) => entry.isFile() && accepts(entry.name));
  return [group, files.reduce((lines, entry) => lines +
    readFileSync(join(root, path, entry.name), 'utf8').split(/\r?\n/).filter((line) => line.trim()).length, 0)];
}));
console.log(JSON.stringify({ baseline: 3983, target: 1991, ...counts, total: Object.values(counts).reduce((a, b) => a + b, 0) }, null, 2));
