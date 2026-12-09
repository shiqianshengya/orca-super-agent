import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockHost, mount } from 'orca/testing';
import * as review from './src/review';

test('交接记录按需读取并绑定任务版本', async (t) => {
  const item = { id: 'A-004.1', version: 2, title: '数据核验', detail: '需要复查。' };
  const requests: unknown[] = [];
  const panel = await mount(review, { host: mockHost({ requests: {
    'approvals.list': () => ({ project: 'fixture', approvals: [], reviews: [], blocked: [item] }),
    'approvals.handoff': (input: unknown) => {
      requests.push(input);
      return { artifacts: [{ path: 'proof.csv', attempt: 1 }], reports: [],
        sourceHandoff: { from: 'site-a', taskId: 'A-001', version: 3 } };
    },
  } }) });
  t.after(() => panel.unmount());
  assert.deepEqual(requests, []);
  await panel.press({ type: 'Button', text: '看交接记录' });
  assert.deepEqual(requests, [{ id: item.id, version: item.version }]);
  assert.ok(panel.find({ type: 'Text', text: /proof\.csv/ }));
  assert.ok(panel.find({ type: 'Text', text: /来源现场 site-a/ }));
  item.version = 3;
  await panel.press({ type: 'Button', text: '刷新' });
  assert.equal(panel.find({ type: 'Text', text: /proof\.csv/ }), null);
  assert.deepEqual(panel.errors, []);
});

test('补充要求显示校验与提交结果，并保留失败时的输入', async (t) => {
  const item = { id: 'A-001.1', version: 3, title: '更新样例页面', detail: '需要确认要求。', recoverable: true };
  const expected = { id: item.id, version: item.version, text: '使用隔离环境核验。' };
  const requests: unknown[] = [];
  let submitted = false;
  const panel = await mount(review, {
    host: mockHost({
      requests: {
        'approvals.list': () => ({ project: 'fixture', approvals: [], reviews: [], blocked: submitted ? [] : [item] }),
        'approvals.resume': (input: unknown) => {
          requests.push(input);
          if (requests.length === 1) throw new Error('队列暂不可用。');
          submitted = true;
          return { id: item.id };
        },
      },
    }),
  });
  t.after(() => panel.unmount());
  const button = { type: 'Button', text: '提交并继续' };
  const field = { type: 'Textarea', label: '补充要求' };
  await panel.press({ type: 'Button', text: '补充要求' });
  assert.equal(panel.find(button)?.disabled, false);
  await panel.press(button);
  assert.ok(panel.find({ type: 'Text', text: '请先填写补充要求。' }));
  assert.deepEqual(requests, []);

  await panel.type(field, expected.text);
  await panel.press(button);
  assert.ok(panel.find({ type: 'Text', text: /队列暂不可用/ }));
  assert.equal(panel.find(field)?.props.value, expected.text);
  await panel.press(button);
  assert.deepEqual(requests, [expected, expected]);
  assert.ok(panel.find({ type: 'Text', text: 'A-001.1 已收到补充要求并重新排队。' }));
  assert.equal(panel.find(field), null);
  assert.deepEqual(panel.errors, []);
});

test('问题更新时旧答复保持草稿，提交绑定最新问题编号', async (t) => {
  const item = { id: 'A-002.3', version: 3, title: '复核审核', detail: '', recoverable: true,
    question: { id: 'v3-r5', text: '审核入口是什么？' } };
  const requests: unknown[] = [];
  const panel = await mount(review, { host: mockHost({ requests: {
    'approvals.list': () => ({ project: 'fixture', approvals: [], reviews: [], blocked: [item] }),
    'approvals.answer': (input: unknown) => { requests.push(input); return { id: item.id }; },
  } }) });
  t.after(() => panel.unmount());
  const press = (text: string) => panel.press({ type: 'Button', text });
  const field = { type: 'Textarea', label: '问题答复' };
  await press('回答问题');
  await panel.type(field, '使用隔离地址。');
  item.question = { id: 'v3-r6', text: '审核测试事件是什么？' };
  await press('刷新');
  await press('提交并继续');
  assert.equal(requests.length, 0);
  assert.equal(panel.find(field)?.props.value, '使用隔离地址。');
  assert.ok(panel.find({ type: 'Text', text: /待答问题已更新/ }));
  await press('收起');
  await press('回答问题');
  await panel.type(field, '使用隔离事件。');
  await press('提交并继续');
  assert.deepEqual(requests, [{ id: item.id, version: item.version, questionId: 'v3-r6', text: '使用隔离事件。' }]);
});

test('返工保留子任务选择和错误，刷新后阻止提交旧版本', async (t) => {
  const item = { id: 'A-001', version: 3, title: '核验样例', detail: '', reworkChoices: [
    { id: 'A-001.1', title: '复核' },
    { id: 'A-001.2', title: '打包' },
  ] };
  const requests: unknown[] = [];
  const panel = await mount(review, {
    host: mockHost({ requests: {
      'approvals.list': () => ({ project: 'fixture', approvals: [], reviews: [item], blocked: [] }),
      'approvals.rework': (input: unknown) => {
        requests.push(input);
        if (requests.length === 1) throw new Error('测试：暂时失败。');
        return { id: item.id, reopened: item.reworkChoices };
      },
    } }),
  });
  t.after(() => panel.unmount());
  const press = (text: string) => panel.press({ type: 'Button', text });
  const select = { type: 'Select', label: '返工子任务' };
  const field = { type: 'Textarea', label: '返工要求' };
  await press('要求返工');
  await press('提交返工');
  assert.ok(panel.find({ type: 'Text', text: '请先选择一个子任务。' }));
  await panel.select(select, 'A-001.2');
  await panel.type(field, '重新校验打包。');
  await press('提交返工');
  assert.deepEqual(requests, [{ id: item.id, version: 3, childId: 'A-001.2', text: '重新校验打包。' }]);
  assert.equal(panel.find(select)?.props.value, 'A-001.2');
  assert.equal(panel.find(field)?.props.value, '重新校验打包。');
  assert.ok(panel.find({ type: 'Text', text: '测试：暂时失败。' }));
  item.version = 4;
  await press('刷新');
  await press('提交返工');
  assert.equal(requests.length, 1);
  assert.ok(panel.find({ type: 'Text', text: /任务版本已更新/ }));
  await press('全部返工');
  await panel.type({ type: 'Textarea', label: '全部返工原因' }, '重新核验全部。');
  await press('提交全部返工');
  assert.deepEqual(requests.at(-1), { id: item.id, version: 4, all: true, text: '重新核验全部。' });
  assert.ok(panel.find({ type: 'Text', text: 'A-001 的全部 2 个子任务已重新排队，按原依赖执行。' }));
  assert.deepEqual(panel.errors, []);
});

test('可换页并查找末尾任务，答复沿用该任务的版本和问题编号', async (t) => {
  const items = Array.from({ length: 25 }, (_, index) => ({
    id: `A-${index + 101}`, version: 3, title: `隔离任务 ${index + 1}`, detail: '', recoverable: true,
    question: { id: 'v3-r2', text: '本轮用哪个隔离环境？' },
  }));
  const requests: unknown[] = [];
  const panel = await mount(review, { host: mockHost({ requests: {
    'approvals.list': ({ page, query }: { page: number; query: string }) => {
      const matches = items.filter(({ id }) => id.toLowerCase().includes(query));
      return {
        project: 'fixture', approvals: [], reviews: [], blocked: matches.slice(page * 24, (page + 1) * 24),
        pagination: { section: 'blocked', page, query, counts: { approvals: 0, reviews: 0, blocked: items.length },
          pages: { approvals: 1, reviews: 1, blocked: Math.ceil(matches.length / 24) } },
      };
    },
    'approvals.answer': (input: unknown) => { requests.push(input); return { id: items.at(-1)?.id }; },
  } }) });
  t.after(() => panel.unmount());
  const press = (text: string) => panel.press({ type: 'Button', text });
  const lastBadge = { type: 'Badge', text: 'A-125' };
  assert.equal(panel.findAll({ type: 'Card' }).length, 24);
  assert.equal(panel.find(lastBadge), null);
  await press('下一页');
  assert.ok(panel.find(lastBadge));
  await press('上一页');
  await panel.type({ type: 'Input', label: '任务编号或标题' }, 'a-125');
  await press('查找');
  assert.equal(panel.findAll({ type: 'Card' }).length, 1);
  assert.ok(panel.find(lastBadge));
  await press('回答问题');
  await panel.type({ type: 'Textarea', label: '问题答复' }, '沿用隔离环境。');
  await press('提交并继续');
  assert.deepEqual(requests, [{ id: 'A-125', version: 3, questionId: 'v3-r2', text: '沿用隔离环境。' }]);
  assert.deepEqual(panel.errors, []);
});
