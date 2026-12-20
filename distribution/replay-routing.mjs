import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { replayRouting } from '../outputs/orca-super-agent/study.mjs';
export { replayRouting };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('用法：node distribution/replay-routing.mjs <隔离观察记录.json>');
  console.log(JSON.stringify(await replayRouting(JSON.parse(readFileSync(process.argv[2], 'utf8'))), null, 2));
}
