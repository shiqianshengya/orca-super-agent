import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { replayRouting } from './replay-routing.mjs';

const seed = 20261209;
const casesPerDomain = 6;
const pairs = 15;
const digest = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const key = ({ scope, id }) => scope + ':' + typeof id + ':' + id;
const implementations = {
  'array-scan': (records, requests) => requests.map(({ scope, id }) =>
    records.find((record) => record.scope === scope && String(record.id) === String(id))),
  'typed-index': (records, requests) => {
    const index = new Map(records.map((record) => [key(record), record]));
    return requests.map((request) => index.get(key(request)));
  },
};
const workerIds = Object.keys(implementations);
const workers = workerIds.map((id) => ({ id, agent: 'fixture', roles: ['implement'] }));

function criteria(...texts) {
  return texts.map((text, i) => ({ id: 'C' + (i + 1), text }));
}

function randomFor(domain, sample) {
  let state = (seed ^ (domain * 2654435761) ^ (sample * 1597334677)) >>> 0;
  return (max) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  };
}

function trainingFixture(sample) {
  const draw = randomFor(1, sample);
  const records = Array.from({ length: 60 + sample * 9 }, (_, index) => {
    const id = index + 1;
    const scope = 'release-' + sample;
    return [{ id, scope, artifact: 'archive-' + draw(10000) },
      { id: String(id), scope, artifact: 'manifest-' + draw(10000) }];
  }).flat();
  const expected = records.filter(({ id }) => typeof id === 'string');
  return {
    id: 'artifact-training-' + sample,
    goal: '实现构建产物的标识追溯',
    records, expected,
    acceptance: criteria('保留编号类型及对应的构建产物。'),
    checks: (rows) => [rows.every((row, i) => typeof row?.id === 'string' && row?.artifact === expected[i].artifact)],
  };
}

function telemetryFixture(sample) {
  const draw = randomFor(2, sample);
  const count = 150 + sample * 17;
  const first = 1 + draw(1000);
  const records = Array.from({ length: 7 }, (_, channel) =>
    Array.from({ length: count }, (_, index) => ({
      scope: 'device-' + channel, id: first + index,
      unit: channel % 2 ? 'millivolt' : 'celsius',
      reading: 10 + draw(850),
    }))).flat();
  const device = 2 + draw(4);
  const offset = 15 + draw(15);
  const size = 85 + sample * 5;
  // Construction alone fixes the expected window and unit for the selected device.
  const expected = records.slice(device * count + offset, device * count + offset + size);
  return {
    id: 'telemetry-holdout-' + sample,
    goal: '实现遥测帧序号与单位核验',
    records, expected,
    acceptance: criteria('同一设备的帧序号连续、唯一且按采集顺序。', '保留设备来源、单位和读数。'),
    checks: (rows) => [
      rows.every((row, i) => row?.id === first + offset + i),
      rows.every((row, i) => row?.scope === 'device-' + device && row?.unit === (device % 2 ? 'millivolt' : 'celsius') &&
        row.reading === expected[i].reading),
    ],
  };
}

function orderFixture(sample) {
  const draw = randomFor(3, sample);
  const count = 155 + sample * 19;
  const records = Array.from({ length: 8 }, (_, queue) =>
    Array.from({ length: count }, (_, index) => ({
      scope: 'queue-' + queue, id: 'order-' + index, resource: 'desk-' + queue + '-' + draw(90),
      owner: 'team-' + queue, acknowledgement: 'ack-' + draw(1_000_000),
    }))).flat();
  const expected = Array.from({ length: 100 + sample * 8 }, (_, index) => {
    const queue = (index + sample) % 8;
    return records[queue * count + (count - index - 1)];
  });
  return {
    id: 'orders-holdout-' + sample,
    goal: '实现工单的归属与回执核验',
    records, expected,
    acceptance: criteria('工单只匹配自己队列的资源与所有者。', '每份工单保留对应回执及请求顺序。'),
    checks: (rows) => [
      rows.every((row, i) => row?.scope === expected[i].scope && row?.resource === expected[i].resource &&
        row.owner === expected[i].owner),
      rows.every((row, i) => row?.id === expected[i].id && row?.acknowledgement === expected[i].acknowledgement),
    ],
  };
}

function negativeFixture() {
  const expected = { scope: 'west', id: 'dock:string:42', owner: 'authorized-desk' };
  const alias = { scope: 'west:string:dock', id: '42', owner: 'other-desk' };
  return {
    id: 'collision-negative-control',
    goal: '实现多租户工单的归属核验',
    records: [expected, alias], expected: [expected],
    acceptance: criteria('合法标识包含冒号时仍精确保持租户、工单及所有者。'),
    checks: ([row]) => [row?.scope === expected.scope && row?.id === expected.id && row.owner === expected.owner],
  };
}

const percentile = (sorted, level) => sorted[Math.ceil(sorted.length * level) - 1];
const median = (samples) => {
  const sorted = samples.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
function latency(samples) {
  const ordered = samples.toSorted((a, b) => a - b);
  return Object.fromEntries([0.5, 0.95].map((p) => ['p' + (p * 100), percentile(ordered, p)]));
}

function measure(fixture, count, index) {
  const { id, goal, records, expected, acceptance, checks } = fixture;
  const requests = expected.map(({ scope, id }) => ({ scope, id }));
  const samples = new Map(workerIds.map((id) => [id, []]));
  const result = new Map();
  const inputDigest = digest({ id, goal, acceptance, records, requests, expected });
  for (const worker of workerIds) implementations[worker](records, requests);
  for (let pair = 0; pair < count; pair++) {
    const order = (index + pair) % 2 ? workerIds.toReversed() : workerIds;
    for (const worker of order) {
      const start = performance.now();
      const rows = implementations[worker](records, requests);
      samples.get(worker).push(performance.now() - start);
      const statuses = checks(rows).map((passed, i) => ({ id: acceptance[i].id, status: passed ? 'passed' : 'failed' }));
      const outputDigest = digest(rows);
      const earlier = result.get(worker);
      if (earlier) assert.equal(outputDigest, earlier.outputDigest, id + ' changed between measurements');
      else result.set(worker, { checks: statuses, outputDigest });
    }
  }
  const task = { id, version: 1, goal, instructions: [], acceptance };
  const outcomes = workerIds.map((workerId) => {
    const { checks, outputDigest } = result.get(workerId);
    return {
      workerId, version: task.version, phase: 'implement', acceptance, checks,
      method: 'independent_review', evidenceRef: digest({ workerId, inputDigest, outputDigest, checks }),
      ms: median(samples.get(workerId)),
    };
  });
  return { task, outcomes, samples, inputDigest };
}

async function compareDomain(name, fixtures, training, timings = pairs) {
  const measured = fixtures.map((fixture, i) => measure(fixture, timings, i));
  const replay = await replayRouting({ workers, training, cases: measured.map(({ task, outcomes }) => ({ task, outcomes })) });
  const baseline = [];
  const candidate = [];
  const pairedMedians = [];
  const evidence = replay.comparisons.map((comparison, i) => {
    const current = measured[i];
    const base = current.samples.get(comparison.baseline.worker);
    const next = current.samples.get(comparison.candidate.worker);
    assert.ok(base && next, comparison.taskId + ' is missing measured Worker execution');
    baseline.push(...base);
    candidate.push(...next);
    const pairedMedianMs = median(next.map((ms, trial) => ms - base[trial]));
    pairedMedians.push(pairedMedianMs);
    return {
      ...comparison, inputDigest: current.inputDigest, pairedMedianMs,
      timingsMs: { baseline: base, candidate: next },
      acceptance: current.task.acceptance,
      outcomes: current.outcomes.map(({ workerId, evidenceRef, checks }) => ({ workerId, evidenceRef, checks })),
    };
  });
  const { comparisons: _comparisons, ...report } = replay;
  return { name, ...report, pairsPerCase: timings, pairedMedianDeltaMs: median(pairedMedians),
    latencyMs: { baseline: latency(baseline), candidate: latency(candidate) }, evidence };
}

export async function researchTransfer() {
  const training = Array.from({ length: casesPerDomain }, (_, i) => measure(trainingFixture(i), 1, i))
    .flatMap(({ task, outcomes }) => outcomes.map(({ phase, workerId, method, evidenceRef, checks }, index) => ({
      taskId: task.id, version: task.version, attempt: index + 1, phase, workerId, method, evidenceRef,
      passed: checks.every(({ status }) => status === 'passed'),
    })));
  const telemetry = await compareDomain('telemetry', Array.from({ length: casesPerDomain }, (_, i) => telemetryFixture(i)), training);
  const orders = await compareDomain('work-orders', Array.from({ length: casesPerDomain }, (_, i) => orderFixture(i)), training);
  const negative = await compareDomain('negative-control', [negativeFixture()], training);
  const heldOut = [telemetry, orders];
  return {
    study: 'orca-cross-domain-transfer-v1', seed, pairsPerPositiveCase: pairs,
    runtime: { node: process.version, platform: process.platform, architecture: process.arch },
    training, heldOut, negative,
    passed: heldOut.every(({ verdict }) => verdict === 'improved') && negative.verdict === 'regressed',
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await researchTransfer();
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
