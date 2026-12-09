import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { hasVerification } from './router.mjs';

const sitePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const taskPattern = /^A-\d{3,}(?:\.\d+)?$/;
const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fileText(path, max) {
  const info = statSync(path);
  if (!info.isFile() || info.size > max) throw new Error('交接文件类型或大小无效。');
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
}

function transferBytes({ from, to, taskId, version, acceptance, evidence }) {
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

function exportHandoff(store, site, taskId, to, keyFile) {
  const task = store.get(taskId);
  if (task.state !== 'completed' || !task.acceptance?.length || !hasVerification(task.result, task)) {
    throw new Error('只可交接当前版本已通过复核的任务。');
  }
  const envelope = { from: site.id, to, taskId: task.id, version: task.version, acceptance: task.acceptance,
    evidence: sha256(JSON.stringify(task.result)) };
  const bytes = transferBytes(envelope);
  const key = createPrivateKey(fileText(keyFile, 8192));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('交接签名需要 Ed25519 私钥。');
  return { ...envelope, signature: sign(null, bytes, key).toString('base64') };
}

function receiveHandoff(store, site, file) {
  const envelope = JSON.parse(fileText(file, 16384));
  if (!envelope || Object.keys(envelope).sort().join(',') !== 'acceptance,evidence,from,signature,taskId,to,version' ||
      envelope.to !== site.id || typeof envelope.from !== 'string' ||
      !Object.hasOwn(site.trustedHandoffKeys ?? {}, envelope.from)) throw new Error('交接来源或目标未获授权。');
  const bytes = transferBytes(envelope);
  const { from, to, taskId, version, acceptance, evidence, signature } = envelope;
  const key = createPublicKey(site.trustedHandoffKeys[from]);
  if (key.asymmetricKeyType !== 'ed25519' || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, bytes, key, Buffer.from(signature, 'base64'))) throw new Error('交接签名无效。');
  const dedupe = `site-handoff:${from}:${taskId}:${version}:${to}`;
  const digest = sha256(bytes);
  return store.transaction(() => {
    const previous = store.db.prepare('SELECT task_id, payload FROM events WHERE dedupe = ?').get(dedupe);
    if (previous) {
      if (JSON.parse(previous.payload).digest !== digest) throw new Error('同一来源版本已有不同交接内容。');
      return { id: previous.task_id, duplicate: true };
    }
    const sourceHandoff = { from, taskId, version, evidence, digest };
    const task = store.insertTask(`复核来自现场 ${from} 的 ${taskId} 第 ${version} 版，按本现场证据逐项核验。`,
      true, { group: { acceptance, sourceHandoff } });
    store.event(task.id, 'site_handoff_received', sourceHandoff, dedupe);
    return { id: task.id, duplicate: false };
  });
}

export function siteHandoff(store, config, [command, ...args]) {
  const site = config.siteObservations;
  if (typeof site?.id !== 'string' || !sitePattern.test(site.id)) throw new Error('需要配置本地现场身份。');
  if (command === 'capabilities' && !args.length) return { site: site.id, workers: config.workers
    .filter((worker) => worker.enabled !== false).map(({ id, roles }) => ({ id, roles })) };
  if (command === 'export' && args.length === 3) return exportHandoff(store, site, ...args);
  if (command === 'receive' && args.length === 1) return receiveHandoff(store, site, args[0]);
  throw new Error('用法：site capabilities | site export <任务> <目标现场> <私钥文件> | site receive <交接文件>');
}
