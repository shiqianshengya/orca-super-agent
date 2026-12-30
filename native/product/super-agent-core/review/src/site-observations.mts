import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type {StatementSync} from 'node:sqlite';
type Stream={device:string;metric:string;kind:string};
type SiteSettings={id:string;collectorPublicKey:string;staleAfterMs:number;devices:{id:string;metrics:string[]}[]};
type Frame={site:string;device:string;metric:string;sequence:number;capturedAt:string;state:'reading'|'disconnected';value?:number|null;signature:string};
type Control={paused:boolean;changedAt:string};
type Observation=Pick<Frame,'device'|'metric'|'sequence'|'capturedAt'|'state'|'value'>&{digest:string;receivedAt:string};
export interface ObservationStore{
  db:{prepare(sql:string):StatementSync};
  transaction<T>(callback:()=>T):T;
  event(taskId:string|null,kind:string,payload:unknown):unknown;
}

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
const validId = (value:unknown):value is string => typeof value === 'string' && identifier.test(value);

export function readSiteFile(file:string, max:number, message:string) {
  const info = statSync(file);
  if (!info.isFile() || info.size > max) throw new Error(message);
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

export function validSiteSignature(bytes:Uint8Array, key:KeyObject, signature:unknown) {
  return key.asymmetricKeyType === 'ed25519' && typeof signature === 'string' &&
    /^[A-Za-z0-9+/]{86}==$/.test(signature) && verify(null, bytes, key, Buffer.from(signature, 'base64'));
}

export function observationBytes({ site, device, metric, sequence, capturedAt, state, value }:Omit<Frame,'signature'>) {
  return Buffer.from(JSON.stringify(['orca-observation-v1', site, device, metric, sequence, capturedAt, state, value ?? null]));
}

export function createSiteObservations(store:ObservationStore, settings:SiteSettings, clock = Date.now) {
  const { id, collectorPublicKey, staleAfterMs, devices } = settings ?? {};
  if (!validId(id) || typeof collectorPublicKey !== 'string' || !Number.isSafeInteger(staleAfterMs) ||
      staleAfterMs < 1000 || staleAfterMs > 86_400_000 || !Array.isArray(devices) || !devices.length) {
    throw new Error('现场配置需要合法标识、采集公钥、时效窗口和设备清单。');
  }
  const key = createPublicKey(collectorPublicKey);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('采集公钥需要使用 Ed25519。');
  const streams = new Map<string,Stream>();
  for (const { id: device, metrics } of devices) {
    if (!validId(device) || !Array.isArray(metrics) || !metrics.length) throw new Error('现场设备或指标清单无效。');
    for (const metric of metrics) {
      const stream = device + ':' + metric;
      if (!validId(metric) || streams.has(stream)) throw new Error('现场指标标识无效或重复。');
      streams.set(stream, { device, metric, kind: 'site_observation:' + id + ':' + stream });
    }
  }
  const controlKind = 'site_control:' + id;
  const latest = store.db.prepare('SELECT seq, payload FROM events WHERE kind = ? ORDER BY seq DESC LIMIT 1');
  const read = <T,>(kind:string):(T&{seq:number})|undefined => {
    const row = latest.get(kind);
    return row && { seq: row.seq as number, ...JSON.parse(row.payload as string) } as T&{seq:number};
  };

  return {
    import(frame:Frame) {
      const { site, device, metric, sequence, capturedAt, state, value, signature } = frame ?? {};
      const stream = validId(device) && validId(metric) && streams.get(device + ':' + metric);
      if (site !== id || !stream) throw new Error('现场、设备或观测指标未获授权。');
      if (Object.keys(frame).some((field) => !['site', 'device', 'metric', 'sequence', 'capturedAt', 'state', 'value', 'signature'].includes(field)) ||
          !Number.isSafeInteger(sequence) || sequence < 1 || !['reading', 'disconnected'].includes(state) ||
          (state === 'reading' ? !Number.isFinite(value) : value !== undefined && value !== null)) {
        throw new Error('现场观测格式无效。');
      }
      const bytes = observationBytes(frame);
      if (!validSiteSignature(bytes, key, signature)) throw new Error('采集签名无效。');
      const time = Date.parse(capturedAt);
      const received = clock();
      if (!Number.isFinite(time) || new Date(time).toISOString() !== capturedAt || time > received) {
        throw new Error('采集时间无效或在未来。');
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      return store.transaction(() => {
        const control = read<Control>(controlKind);
        if (control?.paused) throw new Error('人工已接管，观测导入暂停。');
        const previous = read<Observation>(stream.kind);
        if (previous?.sequence === sequence && previous.digest === digest) return { inserted: false, sequence };
        if (previous && (sequence <= previous.sequence || time < Date.parse(previous.capturedAt))) {
          throw new Error('观测序号或采集时间回退。');
        }
        if (received - time >= staleAfterMs || (control && time < Date.parse(control.changedAt))) {
          throw new Error('观测已过期，或早于最近的人工恢复。');
        }
        store.event(null, stream.kind, { device, metric, sequence, capturedAt, state, value, digest,
          receivedAt: new Date(received).toISOString() });
        return { inserted: true, sequence };
      });
    },
    setTakeover(paused:unknown) {
      if (typeof paused !== 'boolean') throw new Error('需要指定人工接管或恢复。');
      return store.transaction(() => {
        if (Boolean(read<Control>(controlKind)?.paused) === paused) return { changed: false, paused };
        store.event(null, controlKind, { paused, changedAt: new Date(clock()).toISOString() });
        return { changed: true, paused };
      });
    },
    status() {
      const control = read<Control>(controlKind);
      const now = clock();
      return { site: id, takeover: Boolean(control?.paused), streams: [...streams.values()].map(({ device, metric, kind }) => {
        const row = read<Observation>(kind);
        const ageMs = row ? now - Date.parse(row.capturedAt) : null;
        const status = control?.paused ? 'takeover' : !row || row.seq <= (control?.seq ?? 0) ? 'awaiting-observation' :
          ageMs! < 0 || ageMs! >= staleAfterMs ? 'stale' : row.state === 'disconnected' ? 'disconnected' : 'online';
        return { device, metric, status, ageMs, ...(row && { sequence: row.sequence, capturedAt: row.capturedAt,
          receivedAt: row.receivedAt, ...(status === 'online' && { value: row.value }) }) };
      }) };
    },
  };
}

export function siteCommand(store:ObservationStore, settings:SiteSettings, [command, file, ...extra]:string[]) {
  if (!['status', 'import', 'takeover', 'resume'].includes(command!) ||
      extra.length || Boolean(file) !== (command === 'import')) {
    throw new Error('用法：site <status|import|takeover|resume> [观测文件]');
  }
  const site = createSiteObservations(store, settings);
  if (command === 'status') return site.status();
  if (command !== 'import') return site.setTakeover(command === 'takeover');
  return site.import(JSON.parse(readSiteFile(file!, 8192, '观测文件需要是 8 KB 内的 JSON 文件。')));
}
