import { randomUUID } from 'node:crypto';
import { copyFileSync, constants, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Narrow edit of the installed ACP profile. Unknown YAML layouts fail closed.
export function continuityProfile(source, plugin, projects) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(newline);
  const single = (from, end, pattern) => {
    const matches = [];
    for (let i = from; i < end; i++) if (pattern.test(lines[i])) matches.push(i);
    if (matches.length !== 1) throw new Error('Expected a unique DeepSeek ACP model and numeric limits.');
    return matches[0];
  };
  const section = single(0, lines.length, /^\uFEFF?- id: llm-deepseek\s*$/);
  const end = lines.findIndex((line, i) => i > section && /^- /.test(line));
  const model = single(section, end < 0 ? lines.length : end, /^      - id: deepseek-v4\.1-flash\s*$/);
  const next = lines.findIndex((line, i) => i > model && /^ {0,6}\S/.test(line));
  for (const [key, value] of [['maxTokens', 393216], ['contextWindow', 1048576]]) {
    const row = single(model, next < 0 ? lines.length : next, new RegExp(`^        ${key}: +[0-9]+ *(?:#.*)?$`));
    lines[row] = lines[row].replace(/\d+/, String(value));
  }
  const begin = '# Orca continuity begin';
  const finish = '# Orca continuity end';
  const first = lines.indexOf(begin);
  const last = lines.indexOf(finish);
  let quotaRoute;
  if (first !== -1 || last !== -1) {
    if (first >= 0 && last === first + 7 && lines[first + 6].startsWith('        quotaRoute: ')) {
      quotaRoute = lines[first + 6];
    }
    if (first < 0 || last !== first + (quotaRoute ? 7 : 6) || lines[first + 2] !== '    - id: orca-continuity') {
      throw new Error('Review the existing Orca continuity entry.');
    }
    lines.splice(first, last - first + 1);
  }
  if (lines.some(line => /id: orca-continuity/.test(line))) throw new Error('Duplicate Orca continuity entry.');
  if (lines.at(-1) === '') lines.pop();
  const projectFiles = [...new Set(projects.map(file => resolve(file)))];
  if (!projectFiles.length) throw new Error('At least one project is required.');
  return [...lines, begin, '- insert:', '    - id: orca-continuity',
    `      name: ${JSON.stringify(pathToFileURL(plugin).href)}`, '      config:',
    `        projects: ${JSON.stringify(projectFiles)}`, ...(quotaRoute ? [quotaRoute] : []), finish, ''].join(newline);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, plugin, ...projects] = process.argv.slice(2);
  if (!file || !plugin || !projects.length) throw new Error('Pass the ACP patch, installed plugin and project.json files.');
  readFileSync(plugin);
  for (const path of projects) JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  const source = readFileSync(file, 'utf8');
  const result = continuityProfile(source, plugin, projects);
  if (source !== result) {
    const tmp = join(dirname(file), `orca-${randomUUID()}`);
    copyFileSync(file, tmp + '.bak', constants.COPYFILE_EXCL);
    writeFileSync(tmp, result, { flag: 'wx', mode: 0o600 });
    if (readFileSync(file, 'utf8') !== source) throw new Error('ACP settings changed. Review before retrying.');
    renameSync(tmp, file);
    console.log('Updated ACP settings. Backup', tmp + '.bak');
  }
}
