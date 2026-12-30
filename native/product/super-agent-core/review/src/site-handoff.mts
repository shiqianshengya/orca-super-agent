import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { hasVerification, type RoutingWorker } from './router.mjs';
import type {Task} from './controller-types.mjs';
import { readSiteFile, validSiteSignature } from './site-observations.mjs';
import type {StatementSync} from 'node:sqlite';
type Criterion={id:string;text:string};
type Site={id:string;trustedHandoffKeys?:Record<string,string>};
type Config={siteObservations?:Site;workers?:RoutingWorker[]};
type Envelope={from:string;to:string;taskId:string;version:number;acceptance:Criterion[];evidence:string};
type SignedEnvelope=Envelope&{signature:string};
type HandoffTask=Pick<Task,'id'|'version'|'state'|'acceptance'|'result'>;
type SourceHandoff=Pick<Envelope,'from'|'taskId'|'version'|'evidence'>&{digest:string};
interface HandoffStore {
  get(id:string):HandoffTask;
  db:{prepare(sql:string):StatementSync};
  transaction<T>(callback:()=>T):T;
  insertTask(text:string,readOnly:boolean,input:{group:{acceptance:Criterion[];sourceHandoff:SourceHandoff}}):{id:string};
  event(taskId:string,kind:string,payload:SourceHandoff,dedupe:string):unknown;
}

const sitePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const taskPattern = /^A-\d{3,}(?:\.\d+)?$/;
const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = (bytes:string|Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function transferBytes({ from, to, taskId, version, acceptance, evidence }:Envelope) {
  if (typeof from !== 'string' || !sitePattern.test(from) || typeof to !== 'string' || !sitePattern.test(to) || from === to ||
      typeof taskId !== 'string' || !taskPattern.test(taskId) || !Number.isSafeInteger(version) || version < 1 ||
      typeof evidence !== 'string' || !digestPattern.test(evidence) || !Array.isArray(acceptance) ||
      !acceptance.length || acceptance.length > 6 || new Set(acceptance.map((item) => item?.id)).size !== acceptance.length ||
      acceptance.some((item) => !item || Object.keys(item).sort().join(',') !== 'id,text' ||
        typeof item.id !== 'string' || !/^C[1-9]\d?$/.test(item.id) ||
        typeof item.text !== 'string' || !item.text.trim() || item.text.length > 450)) {
    throw new Error('交接身份、版本、证据或验收条件无效。');
  }
  return Buffer.from(JSON.stringify(['orca-site-handoff-v1', from, to, taskId, version, evidence,
    acceptance.map(({ id, text }) => [id, text])]));
}

function exportHandoff(store:HandoffStore, site:Site, taskId:string, to:string, keyFile:string) {
  const task = store.get(taskId);
  if (task.state !== 'completed' || !task.acceptance?.length || !hasVerification(task.result, task)) {
    throw new Error('只可交接当前版本已通过复核的任务。');
  }
  const envelope = { from: site.id, to, taskId: task.id, version: task.version, acceptance: task.acceptance,
    evidence: sha256(JSON.stringify(task.result)) };
  const bytes = transferBytes(envelope);
  const key = createPrivateKey(readSiteFile(keyFile, 8192, '交接文件类型或大小无效。'));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('交接签名需要 Ed25519 私钥。');
  return { ...envelope, signature: sign(null, bytes, key).toString('base64') };
}

function receiveHandoff(store:HandoffStore, site:Site, file:string) {
  const envelope:SignedEnvelope = JSON.parse(readSiteFile(file, 16384, '交接文件类型或大小无效。'));
  if (!envelope || Object.keys(envelope).sort().join(',') !== 'acceptance,evidence,from,signature,taskId,to,version' ||
      envelope.to !== site.id || typeof envelope.from !== 'string' ||
      !Object.hasOwn(site.trustedHandoffKeys ?? {}, envelope.from)) throw new Error('交接来源或目标未获授权。');
  const bytes = transferBytes(envelope);
  const { from, to, taskId, version, acceptance, evidence, signature } = envelope;
  const key = createPublicKey(site.trustedHandoffKeys![from]!);
  if (!validSiteSignature(bytes, key, signature)) throw new Error('交接签名无效。');
  const dedupe = `site-handoff:${from}:${taskId}:${version}:${to}`;
  const digest = sha256(bytes);
  return store.transaction(() => {
    const previous = store.db.prepare('SELECT task_id, payload FROM events WHERE dedupe = ?').get(dedupe);
    if (previous) {
      if (JSON.parse(previous.payload as string).digest !== digest) throw new Error('同一来源版本已有不同交接内容。');
      return { id: previous.task_id, duplicate: true };
    }
    const sourceHandoff = { from, taskId, version, evidence, digest };
    const task = store.insertTask(`复核来自现场 ${from} 的 ${taskId} 第 ${version} 版，按本现场证据逐项核验。`,
      true, { group: { acceptance, sourceHandoff } });
    store.event(task.id, 'site_handoff_received', sourceHandoff, dedupe);
    return { id: task.id, duplicate: false };
  });
}

export function siteHandoff(store:HandoffStore, config:Config, [command, ...args]:string[]) {
  const site = config.siteObservations;
  if (typeof site?.id !== 'string' || !sitePattern.test(site.id)) throw new Error('需要配置本地现场身份。');
  if (command === 'capabilities' && !args.length) return { site: site.id, workers: config.workers!
    .filter((worker) => worker.enabled !== false).map(({ id, roles }) => ({ id, roles })) };
  if (command === 'export' && args.length === 3) return exportHandoff(store, site, ...args as [string,string,string]);
  if (command === 'receive' && args.length === 1) return receiveHandoff(store, site, args[0]!);
  throw new Error('用法：site capabilities | site export <任务> <目标现场> <私钥文件> | site receive <交接文件>');
}
