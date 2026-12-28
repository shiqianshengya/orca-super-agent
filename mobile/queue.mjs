import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { allowedPushEndpoint, generateVapidKeys, sanitizeAuditEntry } from './notify.mjs'

export class Problem extends Error {
  constructor(message, status = 409) { super(message); this.status = status }
}
const queueContract='mobile-queue/v2'
const ownerActions = new Set(['merge','deploy','credential_change','destructive_write','network_publish','github_repo_create','self_heal_apply'])
const counted = new Set('home board tasks detail handoff notifications audit submit answer supplement pause unpause review rework decide notifications_read push_subscribe push_unsubscribe'.split(' '))
const requireThat = (ok, message = '请求参数无效，请刷新后重试。') => { if (!ok) throw new Problem(message) }
const cut = (text, n = 480) => typeof text === 'string' ? text.slice(0, n) : ''
const stamp = card => createHash('sha256').update(JSON.stringify([card.id, card.taskId, card.kind,
  card.version, card.source, card.target, card.expected, card.method, card.tree,card.scope,card.expiresAt,card.confirmTarget,card.backup,card.contract,card.queueScope,card.operationId])).digest('hex')
const idOk = id => typeof id === 'string' && /^A-\d{3,12}(?:\.\d{1,3})?$/.test(id)
const textOf = (value, max) => {
  requireThat(typeof value === 'string' && value.trim() && value.length <= max, '请填写内容并检查字数。')
  return value
}
function summary(t) {
  return {
    id:t.id, version:t.version, goal:cut(t.goal,185), state:t.state, phase:t.phase, pausedAt:t.pausedAt || null,
    worker:t.workerId, effort:t.effort, attempt:t.attempt, updatedAt:t.updatedAt, parentId:t.parentId,
    dependencies:t.dependencies, total:t.childIds?.length, detail:cut(t.detail,300),
  }
}
function brief(row) {
  return { id:row.id, version:row.version, title:row.title, pausedAt:row.pausedAt, detail:row.detail,
    question:row.question?.text, kind:row.card?.kind, status:row.card?.status, summary:cut(row.summary,150) }
}

// Always import the engine that owns the desktop queue. Never instantiate a second controller.
export async function connectQueue(root, { pushHosts } = {}) {
  root = resolve(root)
  const configPath = join(root,'project.json')
  const engine = join(root,'orca-super-agent')
  let pinned,store;
  const digestConfig=bytes=>createHash('sha256').update(bytes).digest('hex');
  const configDigest=()=>digestConfig(readFileSync(configPath));
  const fileIdentity=file=>{const actual=realpathSync(file),stat=statSync(actual,{bigint:true});requireThat(stat.isFile()&&stat.ino!==0n,'原队列文件不可核实。');return JSON.stringify([process.platform==='win32'?actual.toLowerCase():actual,String(stat.dev),String(stat.ino)])};
  const checkTarget = () => {
    const target = readFileSync(join(root,'queue-target.txt'),'utf8').replace(/^\uFEFF/,'').trim()
    const panel = JSON.parse(readFileSync(join(root,'orca-approval-card','src','local.json'),'utf8').replace(/^\uFEFF/,''))
    for (const path of [target, panel.project]) requireThat(resolve(path).toLowerCase() === configPath.toLowerCase(),
      '桌面调度者与验收卡没有指向同一队列，已停止访问。')
    if(pinned){
      let same=false;try{same=configDigest()===pinned.config&&fileIdentity(pinned.database)===pinned.identity}catch{}
      requireThat(same,'队列绑定或数据文件已变化，停止读取和写入，需重新核对配对。');
      if(store)store.verifyScope(pinned.projectPath,pinned.mode,{existingOnly:true});
    }
  }
  checkTarget()
  const mod = name => import(pathToFileURL(join(engine,name+'.mjs')))
  const [{loadConfig},{Store},{taskCommand},{Approvals},{taskQuestion}] =
    await Promise.all(['agent','controller','task-commands','approvals','worker-report'].map(mod))
  const configBytes=readFileSync(configPath),originalConfig=digestConfig(configBytes),config=loadConfig(configPath,configBytes),database=join(config.dataDir,'tasks.sqlite');
  requireThat(existsSync(database),'未找到原队列，拒绝创建新库。');
  pinned={config:originalConfig,database,identity:fileIdentity(database),projectPath:config.projectPath,mode:config.mode};checkTarget();
  requireThat(typeof Store.openExistingMobile==='function','桌面队列没有安全的既有库打开协议，请先在桌面端核实。');
  store=Store.openExistingMobile(config,checkTarget);
  let approvals;
  try{
    store.db.exec('PRAGMA busy_timeout = 1500');
    store.transaction(()=>{
    checkTarget();
    store.db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_usage (
      device_id TEXT NOT NULL, member_id TEXT NOT NULL, operation TEXT NOT NULL,
      count INTEGER NOT NULL, PRIMARY KEY(device_id,member_id,operation)
    );
    CREATE TABLE IF NOT EXISTS mobile_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_notifications (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      task_id TEXT,
      version INTEGER,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      dedupe_key TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL,
      read_at TEXT
    );
    CREATE INDEX IF NOT EXISTS mobile_notifications_created ON mobile_notifications(created_at DESC);
    CREATE TABLE IF NOT EXISTS mobile_push_attempts (op TEXT PRIMARY KEY, notice_scope TEXT NOT NULL, state TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS mobile_push_pending ON mobile_push_attempts(notice_scope,state);
    CREATE TABLE IF NOT EXISTS mobile_push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `)
    approvals=new Approvals(store,config,{existingOnly:true});
    // Changes made by any desktop connection are recorded in the same transaction.
    // Bootstrap only mobile-specific tables in the verified desktop queue.
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS mobile_dirty (id TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO mobile_meta VALUES('task_revision','0');
      CREATE INDEX IF NOT EXISTS mobile_roots ON tasks((json_extract(data,'$.parentId') IS NULL));
      CREATE INDEX IF NOT EXISTS mobile_unread ON mobile_notifications(read_at) WHERE read_at IS NULL;
    `)
    for(const [table,col] of [['tasks','id'],['approval_cards','task_id']]){
      for(const op of ['insert','update','delete']){
        const row=op==='delete'?'old':'new'
        store.db.exec(`CREATE TRIGGER IF NOT EXISTS mobile_${table}_${op} AFTER ${op} ON ${table}
          BEGIN
            INSERT INTO mobile_dirty VALUES(${row}.${col}) ON CONFLICT DO NOTHING;
            UPDATE mobile_meta SET value=value+1 WHERE key='task_revision';
          END`)
      }
    }
    if(store.statement("INSERT OR IGNORE INTO mobile_meta VALUES('dirty_v1','1')").run().changes)
      store.db.exec('INSERT OR IGNORE INTO mobile_dirty SELECT id FROM tasks')
    checkTarget();
    });
  }catch(error){store.close();throw error}
  const command = (operation,input) => taskCommand(store,config,operation,input)
  const permits=new Set()
  const hash=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
  const queueScope=typeof store.queueIdentity==='function'?store.queueIdentity():null
  const operation=(sub,id)=>hash([queueContract,queueScope,id,sub.origin,hash([sub.endpoint]),sub.deviceId])
  const subscribed=sub=>{
    const current=store.statement('SELECT * FROM mobile_push_subscriptions WHERE endpoint=?').get(sub.endpoint);
    return current&&current.device_id===sub.deviceId&&current.origin===sub.origin&&current.p256dh===sub.keys.p256dh&&current.auth===sub.keys.auth
  }
  const rootName = basename(config.projectPath)
  const get = id => {
    requireThat(idOk(id))
    const t = store.find(id)
    requireThat(t,'此队列没有该任务。')
    return t
  }
  const version = (t,q) => requireThat(t.version === q.version,'任务已更新，请刷新并核对版本。')
  const latestCard = t => {
    if (t.state !== 'awaiting_approval') return
    if (approvals.activeForTask) return approvals.activeForTask(t.id,t.version)
    return ['merge','handoff'].map(k => approvals.byTask(t.id,t.version,k))
      .find(c => ['pending','approved','applying'].includes(c?.status))
  }
  function item(t,children=true) {
    const rawCard = latestCard(t)
    const c=rawCard&&approvals.present?approvals.present(rawCard,t):rawCard
    const question = taskQuestion(t)
    const reviewed = Boolean(approvals.byTask(t.id,t.version,'review'))
    const delivery=approvals.delivery?.(t)
    const reviewable = (!delivery || delivery.outcome==='completed') && config.approvals && !t.parentId && t.state === 'completed' && t.result?.version === t.version && !reviewed
    const prior = t.result ?? t.evidence
    return { ...summary(t), goal:cut(t.goal,12000), detail:cut(t.detail,2200), model:t.run?.effectiveModel ?? t.model,
      delivery, reviewed, reviewable, question, summary:cut(prior?.summary ?? t.workerReceipt?.summary,4000),
      acceptance:t.acceptance?.map(({id,text})=>({id,text})),
      checks:prior?.checks?.map(({name,status,details,criterionId}) => ({name,status,details:cut(details,1200),criterionId})),
      files:prior?.files?.slice(0,30).map(x=>cut(x,320)), lastInstruction:cut(t.instructions?.at(-1)?.text,1200),
      card:c && {id:c.id, status:c.status, kind:c.kind, source:c.source, target:c.target, expected:c.expected,
        contract:c.contract,authorityStatus:c.authorityStatus,executionStatus:c.executionStatus,reason:c.reason,canApprove:c.canApprove,canExecute:c.canExecute,
        description:cut(c.description,1600),confirmTarget:c.confirmTarget,backup:c.backup,expiresAt:c.expiresAt,fingerprint:stamp(c)},
      children:children ? t.childIds?.map(id=>summary(get(id))) : undefined }
  }
  function vapidKeys() {
    const row = store.db.prepare('SELECT value FROM mobile_meta WHERE key = ?').get('vapid_keys')
    if (row) return JSON.parse(row.value)
    const created = generateVapidKeys()
    store.db.prepare('INSERT OR IGNORE INTO mobile_meta(key, value) VALUES (?, ?)').run('vapid_keys', JSON.stringify(created))
    return JSON.parse(store.db.prepare('SELECT value FROM mobile_meta WHERE key = ?').get('vapid_keys').value)
  }
  function unreadCount() {
    return store.statement('SELECT COUNT(*) AS n FROM mobile_notifications WHERE read_at IS NULL').get().n
  }
  function syncNotifications() {
    // One read snapshot suffices when neither the task set nor event cursor changed.
    if(store.statement(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM mobile_dirty)
        AND NOT EXISTS(SELECT 1 FROM quota_pauses WHERE until_ms>?)
        AND coalesce((SELECT max(seq) FROM events),0)<=
          coalesce((SELECT CAST(value AS INTEGER) FROM mobile_meta WHERE key='last_notify_seq'),0)`).get(Date.now()))
      return {inserted:[],unreadCount:unreadCount()}
    const nowIso = new Date().toISOString()
    const inserted = []
    const insertStmt = store.statement(`
      INSERT OR IGNORE INTO mobile_notifications(id, kind, task_id, version, title, body, dedupe_key, created_at, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `)
    const emit = (kind, taskId, version, title, body, dedupeKey) => {
      const id = randomBytes(8).toString('hex')
      const res = insertStmt.run(id, kind, taskId ?? null, version ?? null, cut(title, 80), cut(body, 160), dedupeKey, nowIso)
      if (res.changes > 0) inserted.push({ id, kind, taskId: taskId ?? null, version: version ?? null, title: cut(title, 80), body: cut(body, 160), createdAt: nowIso })
    }
    store.transaction(() => {
      const policy=approvals.deliveryMode?.()
      const seen=new Set()
      for (const t of store.queryTasks('SELECT data FROM mobile_dirty d CROSS JOIN tasks t ON t.id=d.id ORDER BY t.rowid')) {
        if (policy && approvals.inDelivery(t,policy)) {
          const root=t.parentId?get(t.parentId):t
          if(seen.has(root.id))continue
          seen.add(root.id)
          const d=approvals.delivery(root,policy)
          if(d.outcome==='working')continue
          const ok=d.outcome==='completed'
          emit(ok?'task_completed':d.approval?'approval_pending':'env_blocked',root.id,root.version,
            root.id+(ok?' 已交付':' 部分交付，仍有未通过项'),
            d.done+'/'+d.lines.length+' 已完成，打开查看交付清单与证据。','notify:delivery:'+d.key)
          continue
        }
        if (t.state === 'completed' && !t.parentId) {
          emit('task_completed', t.id, t.version, `${t.id} 已交付`, t.goal || '任务已完成', `notify:task_completed:${t.id}:v${t.version}`)
        } else if (t.state === 'awaiting_approval') {
          const c = latestCard(t)
          emit('approval_pending', t.id, t.version, `${t.id} 待审批`, c?.description || t.goal || '等待人工审批', `notify:approval_pending:${t.id}:v${t.version}:${c?.id || 'card'}`)
        } else if (t.state === 'needs_input' || t.state === 'attention') {
          const q = taskQuestion(t)
          emit('env_blocked', t.id, t.version, `${t.id} ${t.state === 'needs_input' ? '待补充/阻塞' : '需核对'}`, q?.text || t.detail || t.goal || '需要人工处理', `notify:env_blocked:${t.id}:v${t.version}:r${t.attempt}:${t.state}`)
        }
      }
      store.statement('DELETE FROM mobile_dirty').run()
      const seqRow = store.statement('SELECT value FROM mobile_meta WHERE key = ?').get('last_notify_seq')
      const lastSeq = seqRow ? Number(seqRow.value) : 0
      const events = store.statement(`
        SELECT seq, task_id, kind, payload FROM events
        WHERE seq > ? AND kind IN ('coordinator_blocked', 'controller_stale', 'router_quota', 'worker_report')
        ORDER BY seq ASC LIMIT 200
      `).all(lastSeq)
      let maxSeq = lastSeq
      for (const ev of events) {
        if (ev.seq > maxSeq) maxSeq = ev.seq
        let payload = {}
        try { payload = JSON.parse(ev.payload) } catch {}
        if (ev.kind === 'coordinator_blocked' || ev.kind === 'controller_stale') {
          emit('env_blocked', ev.task_id, null, ev.kind === 'coordinator_blocked' ? '总控环境阻塞' : '总控状态异常', payload.detail || payload.code || '请检查桌面总控与环境状态', `notify:env_blocked:sys:${ev.kind}:${ev.seq}`)
        } else if (ev.kind === 'router_quota' || (ev.kind === 'worker_report' && payload.quota === true)) {
          if (policy && ev.task_id && approvals.inDelivery(store.get(ev.task_id),policy))continue
          const provider = payload.provider || '模型'
          emit('quota_exhausted', ev.task_id, payload.version ?? null, `${ev.task_id ? ev.task_id + ' ' : ''}额度不足`, `${provider} 触发额度限制`, `notify:quota_exhausted:${ev.task_id || provider}:${ev.seq}`)
        }
      }
      if(events.length<200)maxSeq=store.statement('SELECT max(seq) AS seq FROM events').get().seq ?? lastSeq
      if (maxSeq > lastSeq) {
        store.statement('INSERT INTO mobile_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('last_notify_seq', String(maxSeq))
      }
      const nowMs = Date.now()
      const pauses = store.statement('SELECT provider, until_ms FROM quota_pauses WHERE until_ms > ?').all(nowMs)
      for (const p of policy ? [] : pauses) {
        emit('quota_exhausted', null, null, `额度不足 (${p.provider})`, `冷却至 ${new Date(p.until_ms).toLocaleTimeString()}`, `notify:quota_exhausted:pause:${p.provider}:${p.until_ms}`)
      }
    })
    return { inserted, unreadCount: unreadCount() }
  }
  function listNotifications(limit = 50) {
    const { unreadCount: unread } = syncNotifications()
    const rows = store.db.prepare(`
      SELECT id, kind, task_id AS taskId, version, title, body, created_at AS createdAt, read_at AS readAt
      FROM mobile_notifications ORDER BY rowid DESC LIMIT ?
    `).all(Math.min(Math.max(1, Number(limit) || 50), 100))
    return { items: rows, unreadCount: unread, vapidPublicKey: vapidKeys().publicKey }
  }
  function markNotificationsRead(q) {
    const nowIso = new Date().toISOString()
    if (q.all === true) {
      store.db.prepare('UPDATE mobile_notifications SET read_at = ? WHERE read_at IS NULL').run(nowIso)
    } else if (Array.isArray(q.ids) && q.ids.length) {
      const ids = q.ids.filter(x => typeof x === 'string' && x.length <= 64).slice(0, 100)
      if (ids.length) {
        const placeholders = ids.map(() => '?').join(',')
        store.db.prepare(`UPDATE mobile_notifications SET read_at = ? WHERE read_at IS NULL AND id IN (${placeholders})`).run(nowIso, ...ids)
      }
    } else {
      throw new Problem('请指定要标记的通知。', 400)
    }
    return { ok: true, unreadCount: unreadCount() }
  }
  function savePushSubscription(q) {
    const sub = q.subscription
    requireThat(allowedPushEndpoint(sub?.endpoint, pushHosts), '推送订阅地址未获电脑授权。')
    requireThat(sub.keys && typeof sub.keys.p256dh === 'string' && typeof sub.keys.auth === 'string', '推送密钥无效。')
    requireThat(Buffer.from(sub.keys.p256dh, 'base64url').length === 65 && Buffer.from(sub.keys.auth, 'base64url').length === 16, '推送密钥长度无效。')
    store.db.prepare(`
      INSERT INTO mobile_push_subscriptions(endpoint, device_id, p256dh, auth, origin, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth, origin = excluded.origin
    `).run(sub.endpoint, String(q.deviceId || ''), sub.keys.p256dh, sub.keys.auth, String(q.origin || ''), new Date().toISOString())
    return { ok: true }
  }
  function removePushSubscription(q) {
    if (typeof q.endpoint === 'string' && q.endpoint) {
      store.statement('DELETE FROM mobile_push_subscriptions WHERE endpoint = ? AND device_id = ?').run(q.endpoint,q.deviceId)
    } else if (typeof q.deviceId === 'string' && q.deviceId) {
      store.db.prepare('DELETE FROM mobile_push_subscriptions WHERE device_id = ?').run(q.deviceId)
    }
    return { ok: true }
  }
  function pushSubscriptions() {
    return store.db.prepare('SELECT endpoint, device_id AS deviceId, p256dh, auth, origin FROM mobile_push_subscriptions').all()
      .map(r => ({ endpoint: r.endpoint, deviceId: r.deviceId, origin: r.origin, keys: { p256dh: r.p256dh, auth: r.auth } }))
  }
  function recordAudit(entry) {
    const clean = sanitizeAuditEntry(entry)
    store.event(clean.taskId ?? null, 'mobile_audit', clean)
  }
  function listAudit(q) {
    const page = Number.isSafeInteger(q.page) && q.page >= 0 ? q.page : 0
    const action = typeof q.action === 'string' ? q.action.trim() : ''
    const taskId = typeof q.taskId === 'string' ? q.taskId.trim().toUpperCase() : ''
    const clauses = ["kind = 'mobile_audit'"]
    const params = []
    if (action) { clauses.push("json_extract(payload, '$.action') = ?"); params.push(action) }
    if (taskId) { clauses.push('task_id = ?'); params.push(taskId) }
    const where = clauses.join(' AND ')
    const total = store.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE ${where}`).get(...params).n
    const rows = store.db.prepare(`SELECT seq, task_id AS taskId, at, payload FROM events WHERE ${where} ORDER BY seq DESC LIMIT 20 OFFSET ?`).all(...params, page * 20)
    return {
      items: rows.map(r => ({ seq: r.seq, taskId: r.taskId, at: r.at, ...JSON.parse(r.payload) })),
      total,
      page,
    }
  }
  let lastPage, lastHome
  const revisionOf=()=>store.statement("SELECT value FROM mobile_meta WHERE key='task_revision'").get().value
  function read(q) {
    switch(q.op) {
      case 'home': {
        const revision=revisionOf()
        if(lastHome?.revision!==revision){
          const recent=command('status',{recentRoots:true}).reverse().map(summary)
          const {approvals:a,reviews:r,blocked:b,pagination}=command('listApprovals',{page:0})
          const busy=store.list({states:['launching','running','routing','report_pending','cancel_pending']})
          lastHome={revision,rows:{counts:pagination.counts,busy:busy.slice(0,12).map(summary),recent,
            pending:[...a,...b,...r].slice(0,3).map(brief)}}
        }
        const pulse=store.controller()?.heartbeat
        const { unreadCount: unreadNotifications } = syncNotifications()
        return {project:rootName, approvalsEnabled:!!config.approvals,
          alive:!!pulse && Math.abs(Date.now()-Date.parse(pulse)) < config.staleMs, heartbeat:pulse,
          ...structuredClone(lastHome.rows),unreadNotifications}
      }
      case 'tasks': {
        const search=cut(q.query,100).trim().toLowerCase()
        const page=Number.isSafeInteger(q.page)&&q.page>=0?q.page:0
        const start=page*20
        const revision=revisionOf()
        if(lastPage?.revision===revision && lastPage.search===search && lastPage.data.page===page)
          return structuredClone(lastPage.data)
        const remember=(items,total)=>{
          const data={items,total,page}
          lastPage={revision,search,data:structuredClone(data)}
          return data
        }
        if(!search){
          const root="(json_extract(data,'$.parentId') IS NULL)=1"
          const total=store.statement('SELECT count(*) AS n FROM tasks WHERE '+root).get().n
          const items=start>=total?[]:store.queryTasks('SELECT data FROM tasks WHERE '+root+' ORDER BY rowid DESC LIMIT 20 OFFSET ?',start)
          return remember(items.map(summary),total)
        }
        const items=[]
        let total=0
        for(const {id,goal} of store.statement("SELECT id,json_extract(data,'$.goal') AS goal FROM tasks ORDER BY rowid DESC").iterate()){
          if(!(id+' '+goal).toLowerCase().includes(search))continue
          if(total>=start && items.length<20)items.push(summary(get(id)))
          total++
        }
        return remember(items,total)
      }
      case 'board': {
        const section=['blocked','approvals','reviews'].includes(q.section)?q.section:'blocked'
        const board=command('listApprovals',{section,page:Number.isSafeInteger(q.page)&&q.page>=0?q.page:0,query:cut(q.query,100)})
        return {items:board[section].map(brief), pagination:board.pagination, accepted:board.accepted.map(brief)}
      }
      case 'detail': return item(get(q.id))
      case 'handoff': {
        const t=get(q.id)
        version(t,q)
        const {reports,artifacts}=command('handoff',{id:t.id,version:t.version})
        return {reports,artifacts}
      }
      case 'notifications': return listNotifications(q.limit)
      case 'audit': return listAudit(q)
    }
  }
  function change(q, role) {
    if(!['submit','answer','supplement','pause','unpause','review','rework','decide','notifications_read','push_subscribe','push_unsubscribe'].includes(q.op))
      throw new Problem('不支持的操作。',400)
    if(q.op==='notifications_read') return markNotificationsRead(q)
    if(q.op==='push_subscribe') return savePushSubscription(q)
    if(q.op==='push_unsubscribe') return removePushSubscription(q)
    if(q.op==='submit') {
      requireThat(typeof q.requestId==='string' && /^mobile-[a-f0-9]{32}$/.test(q.requestId))
      const created=command('submit',{text:textOf(q.text,12000),requestId:q.requestId})
      return {id:created.id,version:created.version}
    }
    const t=get(q.id)
    version(t,q)
    const base={id:t.id,version:t.version}
    switch(q.op) {
      case 'answer':
        requireThat(typeof q.questionId==='string' && /^v\d+-r\d+$/.test(q.questionId))
        return command('answer',{...base,questionId:q.questionId,text:textOf(q.text,1200)})
      case 'supplement':
        command('continueBlocked',{...base,text:textOf(q.text,1200)})
        break
      case 'pause':
      case 'unpause':
        requireThat((t.pausedAt || null)===q.pausedAt && Boolean(t.pausedAt)===(q.op==='unpause'),'暂停状态已经变化，请刷新。')
        store.setPaused(t.id,q.op==='pause',{version:t.version,pausedAt:t.pausedAt})
        break
      case 'review':
      case 'rework': {
        requireThat(!t.parentId && t.state==='completed' && t.result?.version===t.version, '请从已交付的总任务办理验收。')
        if(q.op==='review') {command('review',base);break}
        requireThat(['all','one'].includes(q.scope))
        const all=q.scope==='all'
        if(all) requireThat(t.childIds?.length && !q.childId)
        else if(t.childIds) requireThat(t.childIds.includes(q.childId),'请选择本组的子任务。')
        else requireThat(!q.childId)
        return command('rework',{...base,text:textOf(q.text,1200),childId:q.childId||undefined,all})
      }
      case 'decide': {
        const c=latestCard(t)
        requireThat(c?.status==='pending' && c.id===q.cardId && c.taskId===t.id && c.version===t.version &&
          stamp(c)===q.fingerprint && ['approve','reject'].includes(q.decision),'审批对象已变化或已处理，请刷新。')
        if (role==='member' && (ownerActions.has(c.kind) || q.decision==='approve')) {
          throw new Problem('此审批需要 owner 权限。',403)
        }
        const result=command('decide',{id:c.id,decision:q.decision,confirmation:q.confirmation})
        requireThat(result.status===(q.decision==='approve'?'approved':'rejected'),'另一设备已先处理这张卡。')
        return {...base,status:result.status}
      }
      default: throw new Problem('不支持的操作。',400)
    }
    return {id:t.id,version:get(t.id).version}
  }
  return {
    contract:queueScope?queueContract:'legacy/read-only',
    close:()=>{permits.clear();store.close()},
    syncNotifications:(...args)=>{checkTarget();return syncNotifications(...args)},
    lastNotice:()=>{checkTarget();return store.statement('SELECT coalesce(max(rowid),0) AS n FROM mobile_notifications').get().n},
    noticesAfter:seq=>{checkTarget();return store.statement(`SELECT rowid AS seq,id,kind,task_id AS taskId,version,title,body,created_at AS createdAt
      FROM mobile_notifications WHERE rowid>? ORDER BY rowid LIMIT 100`).all(seq)},
    reservePush(sub,id) {
      checkTarget();
      if(!queueScope)return null
      // Preserve the old notice lock and old successful operation key through
      // upgrade. Unknown delivery blocks a new endpoint, origin or device.
      const scope=hash(['orca-notice-v1',id]),op=operation(sub,id)
      const old=hash([scope,sub.origin,hash([sub.endpoint]),sub.deviceId])
      const acquired=store.transaction(()=>{
        if(!subscribed(sub)||!store.statement('SELECT 1 FROM mobile_notifications WHERE id=?').get(id))return null
        if(store.statement("SELECT 1 FROM mobile_push_attempts WHERE op=? OR (notice_scope=? AND state IN ('admitted','unknown')) LIMIT 1").get(old,scope))return null
        return store.statement("INSERT OR IGNORE INTO mobile_push_attempts VALUES(?,?,'admitted')").run(op,scope).changes?op:null
      })
      if(acquired)permits.add(acquired)
      return acquired
    },
    issuePush(op,sub,id,eligible,send) {
      if(!permits.delete(op)||operation(sub,id)!==op)return null
      return store.transaction(()=>{
        if(!subscribed(sub)||!store.statement("SELECT 1 FROM mobile_push_attempts WHERE op=? AND state='admitted'").get(op)||
            !store.statement("SELECT 1 FROM mobile_notifications WHERE id=?").get(id)||eligible()!==true)return {}
        return {pending:send()}
      }).pending
    },
    settlePush(op,state) {
      checkTarget();
      permits.delete(op)
      if(!['unknown','provider-accepted','expired'].includes(state))throw Error('Invalid push receipt');
      return store.statement("UPDATE mobile_push_attempts SET state=? WHERE op=? AND state='admitted'").run(state,op).changes;
    },
    pushSubscriptions:(...args)=>{checkTarget();return pushSubscriptions(...args)},
    removePushSubscription:(...args)=>{checkTarget();return removePushSubscription(...args)},
    vapidKeys:(...args)=>{checkTarget();return vapidKeys(...args)},
    recordAudit:(...args)=>{checkTarget();return recordAudit(...args)},
    usage() {
      checkTarget()
      return {
        devices: store.db.prepare('SELECT device_id AS deviceId, member_id AS memberId, operation, count FROM mobile_usage ORDER BY device_id, operation').all(),
        members: store.db.prepare('SELECT member_id AS memberId, operation, SUM(count) AS count FROM mobile_usage GROUP BY member_id, operation ORDER BY member_id, operation').all(),
      }
    },
    recordUsage(device, op) {
      checkTarget();
      if (!counted.has(op)) return
      store.db.prepare(`
        INSERT INTO mobile_usage (device_id,member_id,operation,count) VALUES (?,?,?,1)
        ON CONFLICT(device_id,member_id,operation) DO UPDATE SET count=count+1
      `).run(device.id,device.memberId ?? device.id,op)
    },
    request(q, session) {
      checkTarget()
      requireThat(q && typeof q==='object' && !Array.isArray(q) && typeof q.op==='string')
      const role = session?.role ?? 'owner'
      if (role==='member' && ownerActions.has(q.op)) throw new Problem('此操作需要 owner 权限。',403)
      if(['home','board','tasks','detail','handoff','notifications','audit'].includes(q.op)){
        // Newer approval snapshots already own a transaction. Avoid nested transactions.
        if(q.op==='home'||q.op==='board'||q.op==='notifications') return read(q)
        return store.transaction(()=>read(q),{deferred:true})
      }
      requireThat(queueScope,'原桌面队列缺少新版身份，请先从桌面核对，当前仅可读取。')
      try {return change(q, role)} catch(e) {
        if(q.op==='decide'&&idOk(q.id)){
          // Never echo a client-controlled body, identifier or failure message.
          try{
            checkTarget()
            const current=latestCard(get(q.id))
            if(current?.id===q.cardId&&current.version===q.version&&['approve','reject'].includes(q.decision)){
              recordAudit({action:'decide',taskId:current.taskId,version:current.version,cardId:current.id,
                deviceId:session?.id,decision:q.decision,outcome:'refused',status:e.status===403?'role-denied':'approval-unconfirmed'})
            }
          }catch{/* no write on a foreign binding */}
        }
        if(e instanceof Problem) throw e
        throw new Problem(/^[\u4e00-\u9fff]/.test(e.message)?cut(e.message,160):'操作未确认，请刷新核对后再继续。')
      }
    }
  }
}
