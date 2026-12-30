import { atom, Badge, Button, Card, EmptyState, Heading, Input, plugin, read, Row, Select, set, Stack, Text, Textarea, type PanelContext } from 'orca';

type Item = {
  id: string; version: number; title: string; detail: string; worktree?: string; summary?: string;
  checks?: { name: string; status: string; details?: string }[]; files?: string[];
  children?: { id: string; summary: string }[];
  reworkChoices?: { id: string; title: string }[];
  recoverable?: boolean; canMerge?: boolean; mergeRetry?: string; pausedAt?: string;
  question?: { id: string; text: string };
  workerReceipt?: { reportPath?: string; summary?: string };
  card?: { id: string; status: string; kind: string; target: string; source?: string;
    authorityStatus?: string; executionStatus?: string; canApprove?: boolean; canExecute?: boolean; reason?: string;
    expected?: string; method?: string; description?: string; confirmTarget?: boolean; backup?: string; expiresAt?: number };
};
type Tab = 'approvals' | 'reviews' | 'blocked';
type Selection = { section?: Tab; page: number; query: string };
type Board = Record<Tab, Item[]> & {
  project: string; accepted?: Item[]; dispatcherSetup?: string;
  pagination?: Selection & { counts: Record<Tab, number>; pages: Record<Tab, number> };
};
type DraftMode = 'resume' | 'single' | 'all';
type Draft = { id: string; version: number; mode: DraftMode; text: string; childId: string; error: string; questionId?: string };
type Handoff = { artifacts: { path: string; attempt: number }[];
  reports: { seq: number; attempt: number; summary?: string; verificationPassed: boolean }[];
  sourceHandoff?: { from: string; taskId: string; version: number } };
type ActionResult = { status?: string; id?: string; waiting?: string[]; reopened?: string[]; duplicate?: boolean };
const board = atom<Board | null>(null);
const selection = atom<Selection>({ page: 0, query: '' });
const filter = atom('');
const message = atom('');
const busy = atom(false);
const opened = atom('');
const handoff = atom<{ key: string; data?: Handoff; error?: string } | null>(null);
const draft = atom<Draft | null>(null);
const confirmation = atom({id:'',text:''});
const targetBranch = atom('');
const showAccepted = atom(false);
let pendingRefresh: Promise<void> | undefined;
const tabs: { id: Tab; title: string; empty: string }[] = [
  { id: 'approvals', title: '待批准', empty: '没有待批准的操作' },
  { id: 'reviews', title: '待验收', empty: '没有待验收的成果' },
  { id: 'blocked', title: '需处理', empty: '没有需要你处理的阻塞' },
];
const checkNames: Record<string, string> = { passed: '通过', failed: '失败', skipped: '跳过' };
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error);
const actionMessages: Record<string, string> = {
  'prepare:denied': '项目规则拒绝创建本地交接分支。',
  'prepare:approved': '项目规则已批准交接，后台将核验并创建本地分支。',
  'prepareMerge:applied': '目标分支已包含该提交。',
};

function resetSelection() {
  set(opened, '');
  set(handoff, null);
  set(draft, null);
  set(targetBranch, '');
}

async function toggleHandoff(item: Item) {
  const key = `${item.id}:${item.version}`;
  if (read(handoff)?.key === key) { set(handoff, null); return; }
  const request = { key };
  set(handoff, request);
  try {
    const data = await plugin.request('approvals.handoff', { id: item.id, version: item.version }) as Handoff;
    if (read(handoff) === request) set(handoff, { key, data });
  } catch (error) {
    if (read(handoff) === request) set(handoff, { key, error: errorText(error) });
  }
}

function toggleDraft(item: Item, mode: DraftMode) {
  const current = read(draft);
  set(draft, current?.id === item.id && current.mode === mode ? null
    : { id: item.id, version: item.version, mode, text: '', childId: '', error: '', questionId: item.question?.id });
}

function actionMessage(operation: string, result: ActionResult, done: string) {
  if (operation === 'answer') return result.duplicate ? `${result.id} 已登记过这条答复。` : `${result.id} 已收到答复，沿用原版本继续。`;
  if (operation === 'resume') return `${result.id} 已收到补充要求并重新排队。`;
  if (operation !== 'rework') return actionMessages[`${operation}:${result.status}`] ?? done;
  const waiting = result.waiting?.join('、');
  return result.reopened
    ? `${result.id} 的全部 ${result.reopened.length} 个子任务已重新排队，按原依赖执行。`
    : `${result.id} 已重新排队${waiting ? `，${waiting} 等待新版成果` : ''}。`;
}

async function loadBoard() {
  try {
    for (;;) {
      const requested = read(selection);
      const value = await plugin.request('approvals.list', requested) as Board;
      if (requested !== read(selection)) continue;
      const section = value.pagination?.section ?? requested.section ??
        (value.approvals.length ? 'approvals' : value.reviews.length ? 'reviews' : 'blocked');
      const page = value.pagination?.page ?? requested.page;
      if (section !== requested.section || page !== requested.page) set(selection, { ...requested, section, page });
      set(board, value);
      return;
    }
  } catch (error) { set(message, errorText(error)); }
}

function refresh() {
  return pendingRefresh ??= loadBoard().finally(() => { pendingRefresh = undefined; });
}

function shows(data: Board | null, { section, page, query }: Selection) {
  const paging = data?.pagination;
  return data && (!paging || (paging.query === query && page === (paging.section === section ? paging.page : 0)));
}

function navigate(change: Partial<Selection>) {
  const next = { ...read(selection), ...change };
  set(selection, next);
  if (!shows(read(board), next)) return refresh();
}

async function act(operation: string, data: Record<string, unknown>, done = '') {
  if (read(busy)) return;
  set(busy, true);
  try {
    const result = await plugin.request('approvals.' + operation, data) as ActionResult;
    set(opened, '');
    set(handoff, null);
    if (['resume', 'answer', 'rework'].includes(operation)) set(draft, null);
    set(message, actionMessage(operation, result, done));
    // An in-flight refresh may have read the queue before this action committed.
    await pendingRefresh;
    await refresh();
  } catch (error) {
    const current = read(draft);
    if (current && current.id === data.id && current.version === data.version &&
        ['resume', 'answer', 'rework'].includes(operation)) {
      set(draft, { ...current, error: errorText(error) });
    } else set(message, errorText(error));
  } finally { set(busy, false); }
}

function DraftForm({ item, value }: { item: Item; value: Draft }) {
  const { id, version, mode, text, childId, error, questionId } = value;
  const resume = mode === 'resume';
  const all = mode === 'all';
  const choices = mode === 'single' ? item.reworkChoices : undefined;
  const label = resume ? (questionId ? '问题答复' : '补充要求') : all ? '全部返工原因' : '返工要求';
  const update = (patch: Partial<Draft>) => set(draft, { ...value, error: '', ...patch });
  const submit = () => {
    if (choices?.length && !childId) return update({ error: '请先选择一个子任务。' });
    if (!text.trim()) return update({ error: `请先填写${label}。` });
    if (version !== item.version) return update({ error: '任务版本已更新，请核对当前要求后重新展开表单。' });
    if (resume && questionId !== item.question?.id) return update({ error: '待答问题已更新，请核对后重新展开表单。' });
    update({});
    if (resume) set(message, '');
    if (resume && questionId) return act('answer', { id, version, questionId, text: text.trim() });
    return act(resume ? 'resume' : 'rework', { id, version, text: text.trim(), ...(all ? { all: true } : childId ? { childId } : {}) });
  };
  return <Stack gap="xs">
    {all ? <Text size="sm">将重新排队此总任务的全部 {item.reworkChoices?.length} 个子任务。</Text> : null}
    {choices?.length ? <Select label="返工子任务" placeholder="请选择" value={childId}
      onChange={(childId) => update({ childId })} options={choices.map(({ id, title }) => ({ value: id, label: `${id} ${title}` }))} /> : null}
    <Textarea label={label} placeholder={resume ? undefined : all ? '说明要一起调整的问题和期望结果' : '说明页面、操作步骤和希望看到的结果'}
      value={text} maxLength={1200} onChange={(text) => update({ text })} />
    {error ? <Text tone="danger" size="sm">{error}</Text> : null}
    <Button variant="solid" disabled={read(busy)} onPress={submit}>
      {read(busy) ? '正在提交…' : resume ? '提交并继续' : all ? '提交全部返工' : '提交返工'}
    </Button>
  </Stack>;
}

export function setup(ctx: PanelContext) {
  void refresh();
  const timer = setInterval(() => {
    if (read(ctx.visible) && !read(busy)) void refresh();
  }, 5000);
  return () => clearInterval(timer);
}

function Details({ item }: { item: Item }) {
  return (
    <Stack gap="xs">
      {item.summary ? <Text>{item.summary}</Text> : null}
      {item.checks?.map((check, i) => <Stack key={i} gap="xs">
        <Text size="sm">{checkNames[check.status] ?? check.status}　{check.name}</Text>
        {check.details ? <Text size="xs" muted>{check.details}</Text> : null}
      </Stack>)}
      {item.files?.map((file, i) => <Text size="xs" key={i}>{file}</Text>)}
      {item.children?.map((child) => <Text size="sm" key={child.id}>{child.id}　{child.summary}</Text>)}
      {item.worktree ? <Text size="xs" muted>{item.worktree}</Text> : null}
    </Stack>
  );
}

function TaskCard({ item, section, accepted = false }: { item: Item; section: Tab; accepted?: boolean }) {
  const isOpen = read(opened) === item.id;
  const waiting = read(busy);
  const id = { id: item.id, version: item.version };
  const card = item.card;
  const merging = card?.kind === 'merge';
  const manual = card && !merging && card.kind !== 'handoff';
  const current = read(draft);
  const form = current?.id === item.id ? current : null;
  const loaded = read(handoff);
  const record = loaded?.key === `${item.id}:${item.version}` ? loaded : null;
  const toggleDetails = () => set(opened, isOpen ? '' : item.id);
  const action = (label: string, variant: 'solid' | 'outline' | 'ghost', onPress: () => void | Promise<void>, disabled = waiting) =>
    <Button variant={variant} disabled={disabled} onPress={onPress}>{label}</Button>;
  return (
    <Card title={item.title}>
      <Stack gap="sm">
        <Row gap="sm" wrap><Badge>{item.id}</Badge><Text size="xs" muted>版本 {item.version}</Text></Row>
        {section === 'approvals' && card ? (
          <Stack gap="xs">
            <Text weight="semibold">{manual ? `负责人执行 · ${card.kind}` : merging ? '合入指定本地分支' : '创建本地交接分支'}</Text>
            <Text size="sm">{card.target.replace('refs/heads/', '')}</Text>
            {!manual ? <Text size="xs" muted>来源提交 {card.source}</Text> : null}
            {merging ? <Text size="xs" muted>目标当前提交 {card.expected}。{card.method === 'merge-commit' ? '将生成合并提交。' : card.method === 'already' ? '目标已包含来源提交。' : '将快进目标分支。'}</Text> : null}
            {card.description ? <Button variant="ghost" onPress={toggleDetails}>{isOpen ? '收起改动' : '看改动摘要'}</Button> : null}
            {card.description && isOpen ? card.description.split('\n').map((line, i) => <Text key={i} size="xs">{line}</Text>) : null}
            {card.expiresAt ? <Text size="xs">有效至 {new Date(card.expiresAt).toLocaleString()}</Text> : null}
            {card.confirmTarget ? <Stack gap="xs">
              <Text size="xs">备份 SHA-256 {card.backup}</Text>
              <Input label="再次输入完整操作目标" value={read(confirmation).id === card.id ? read(confirmation).text : ''}
                onChange={(text) => set(confirmation,{id:card.id,text})} />
            </Stack> : null}
            {card.reason ? <Text size="sm">{card.reason}</Text> : null}
            {card.status === 'pending' ? <Row gap="sm" wrap>
              {card.canApprove === false ? null : action(manual ? '批准操作' : merging ? '批准合并' : '批准创建', 'solid', () => act('decide', { id: card.id, decision: 'approve', confirmation:read(confirmation).id === card.id ? read(confirmation).text : '' }, manual ? '已记录批准，请负责人执行。' : '已批准，后台将执行一次。'))}
              {action('拒绝', 'ghost', () => act('decide', { id: card.id, decision: 'reject' }, '已拒绝该操作。'))}
            </Row> : <Badge tone="accent">{card.canExecute === false ? '已登记原决定，执行受限' : '批准已登记，等待执行'}</Badge>}
          </Stack>
        ) : null}
        {section === 'reviews' ? <Row wrap gap="sm">
          {accepted ? <Badge tone="success">已验收</Badge>
            : action('确认验收', 'solid', () => act('review', id, '已记录验收。'))}
          <Button variant="ghost" onPress={() => { set(targetBranch, ''); toggleDetails(); }}>{isOpen ? '收起证据' : '看证据'}</Button>
          {!accepted ? action(form?.mode === 'single' ? '取消返工' : '要求返工', 'outline', () => toggleDraft(item, 'single')) : null}
          {!accepted && item.reworkChoices?.length ? action(form?.mode === 'all' ? '取消全部返工' : '全部返工',
            'outline', () => toggleDraft(item, 'all')) : null}
          {isOpen && item.worktree ? action('申请交接分支', 'ghost', () => act('prepare', id, '已创建审批卡。')) : null}
        </Row> : null}
        {section === 'blocked' ? <Stack gap="xs">
          {item.pausedAt ? <Badge>已暂停后续派工</Badge> : null}
          <Text>{item.question ? `待答问题 ${item.question.id} · ${item.question.text}` : item.detail}</Text>
          {item.workerReceipt?.reportPath ? <Text size="xs">原 Worker 报告 {item.workerReceipt.reportPath}</Text> : null}
          {item.workerReceipt?.summary ? <Text size="sm">{item.workerReceipt.summary}</Text> : null}
          {item.pausedAt ? action('继续任务', 'solid', () => act('unpause',
            { ...id, pausedAt: item.pausedAt }, `${item.id} 已解除暂停，按原依赖继续。`)) : null}
          {!item.pausedAt && item.canMerge && item.mergeRetry ? action('重新申请合并', 'outline',
            () => act('prepareMerge', { ...id, branch: item.mergeRetry }, '已重新生成合并审批，请核对两端提交。')) : null}
          {item.recoverable ? action(form?.mode === 'resume' ? '收起' : item.question ? '回答问题' : '补充要求',
            'ghost', () => toggleDraft(item, 'resume')) : null}
        </Stack> : null}
        {section !== 'approvals' ? <Stack gap="xs">
          <Button variant="ghost" onPress={() => toggleHandoff(item)}>{record ? '收起交接记录' : '看交接记录'}</Button>
          {record?.error ? <Text size="sm">{record.error}</Text> : null}
          {record && !record.data && !record.error ? <Text size="sm">正在读取交接记录…</Text> : null}
          {record?.data?.sourceHandoff ? <Text size="sm">
            来源现场 {record.data.sourceHandoff.from} · {record.data.sourceHandoff.taskId} 第 {record.data.sourceHandoff.version} 版
          </Text> : null}
          {record?.data && !record.data.reports.length && !record.data.artifacts.length
            ? <Text size="sm">本版本暂无 Worker 报告。</Text> : null}
          {record?.data?.reports.map((report) => <Text key={report.seq} size="sm">
            第 {report.attempt} 轮 · {report.verificationPassed ? '复核通过' : 'Worker 报告'} · {report.summary}
          </Text>)}
          {record?.data?.artifacts.map(({ path, attempt }) => <Text key={path} size="xs" muted>
            {path} · 第 {attempt} 轮
          </Text>)}
        </Stack> : null}
        {form && (section === 'reviews' ? !accepted : section === 'blocked' && item.recoverable)
          ? <DraftForm item={item} value={form} /> : null}
        {isOpen && section === 'reviews' ? <Stack gap="sm">
          <Details item={item} />
          {item.canMerge ? <Stack gap="xs">
            <Textarea label="目标本地分支" value={read(targetBranch)} rows={2} maxLength={120}
              onChange={(value) => set(targetBranch, value)} />
            {action('申请合并', 'outline', () => act('prepareMerge',
              { ...id, branch: read(targetBranch).trim() }, '已创建合并审批卡。'), waiting || !read(targetBranch).trim())}
          </Stack> : null}
        </Stack> : null}
      </Stack>
    </Card>
  );
}

export default function Panel() {
  const data = read(board);
  const view = read(selection);
  const { section: current = 'approvals', page, query } = view;
  const section = tabs.find(({ id }) => id === current)!;
  const rows = data?.[current] ?? [];
  const paging = data?.pagination;
  const ready = shows(data, view);
  const pages = paging?.pages[current] ?? 1;
  const count = (id: Tab) => paging?.counts[id] ?? data?.[id].length ?? 0;
  const search = () => navigate({ page: 0, query: read(filter).trim().toLowerCase() });
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={1}>审批与验收</Heading>
        <Button variant="ghost" onPress={refresh}>刷新</Button>
      </Row>
      {data ? <Text size="xs" muted>{data.project}</Text> : null}
      {data?.dispatcherSetup ? <Text size="sm">在 Orca 左侧新建「{data.dispatcherSetup}」，选择代理后确认。队列会自动连接。</Text> : null}
      <Row gap="xs" wrap>
        {tabs.map(({ id, title }) => <Button key={id} variant={current === id ? 'solid' : 'ghost'}
          onPress={() => { resetSelection(); return navigate({ section: id, page: 0 }); }}>{title} {count(id)}</Button>)}
      </Row>
      {pages > 1 || query ? <Row gap="xs" wrap>
        <Input label="任务编号或标题" type="search" value={read(filter)} maxLength={120}
          onChange={(value) => set(filter, value)} onSubmit={search} />
        <Button variant="ghost" onPress={search}>查找</Button>
      </Row> : null}
      {read(message) ? <Text size="sm">{read(message)}</Text> : null}
      {ready && pages > 1 ? <Row align="center" justify="between">
        <Button variant="ghost" disabled={page === 0} onPress={() => navigate({ page: page - 1 })}>上一页</Button>
        <Text size="xs" muted>{page + 1} / {pages}</Text>
        <Button variant="ghost" disabled={page + 1 === pages} onPress={() => navigate({ page: page + 1 })}>下一页</Button>
      </Row> : null}
      {!ready ? <Text muted>正在加载任务</Text> : rows.length === 0 ? (
        <EmptyState title={query ? '没有匹配的任务' : section.empty} />
      ) : rows.map((item) => <TaskCard key={item.id} item={item} section={current} />)}
      {ready && current === 'reviews' && data?.accepted?.length ? <Button variant="ghost"
        onPress={() => set(showAccepted, !read(showAccepted))}>{read(showAccepted) ? '收起已验收成果' : '查看已验收成果'} {data.accepted.length}</Button> : null}
      {ready && current === 'reviews' && read(showAccepted) ? data?.accepted?.map((item) =>
        <TaskCard key={item.id} item={item} section="reviews" accepted />) : null}
    </Stack>
  );
}
