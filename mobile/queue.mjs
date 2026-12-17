import { existsSync, readFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { generateVapidKeys, sanitizeAuditEntry } from './notify.mjs'

export class Problem extends Error {
  constructor(message, status = 409) { super(message); this.status = status }
}
const requireThat = (ok, message = '请求参数无效，请刷新后重试。') => { if (!ok) throw new Problem(message) }
const cut = (text, n = 480) => typeof text === 'string' ? text.slice(0, n) : ''
const stamp = card => createHash('sha256').update(JSON.stringify([card.id, card.taskId, card.kind,
  card.version, card.source, card.target, card.expected, card.method, card.tree])).digest('hex')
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
export async function connectQueue(root) {
  root = resolve(root)
  const configPath = join(root,'project.json')
  const engine = join(root,'orca-super-agent')
  const checkTarget = () => {
    const target = readFileSync(join(root,'queue-target.txt'),'utf8').replace(/^\uFEFF/,'').trim()
    const panel = JSON.parse(readFileSync(join(root,'orca-approval-card','src','local.json'),'utf8').replace(/^\uFEFF/,''))
    for (const path of [target, panel.project]) requireThat(resolve(path).toLowerCase() === configPath.toLowerCase(),
      '桌面调度者与验收卡没有指向同一队列，已停止访问。')
  }
  checkTarget()
  const mod = name => import(pathToFileURL(join(engine,name+'.mjs')))
  const [{loadConfig},{Store},{taskCommand},{Approvals},{taskQuestion}] =
    await Promise.all(['agent','controller','task-commands','approvals','worker-report'].map(mod))
  const config = loadConfig(configPath)
  requireThat(existsSync(join(config.dataDir,'tasks.sqlite')), '未找到原队列，拒绝创建新库。')
  const store = new Store(config.dataDir)
  store.verifyScope(config.projectPath,config.mode)
  store.db.exec('PRAGMA busy_timeout = 1500')
  store.db.exec(`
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
    CREATE TABLE IF NOT EXISTS mobile_push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      origin TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `)
  const approvals = new Approvals(store, config)
  const command = (operation,input) => taskCommand(store,config,operation,input)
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
    return ['merge','handoff'].map(k => approvals.byTask(t.id,t.version,k))
      .find(c => ['pending','approved','applying'].includes(c?.status))
  }
  function item(t,children=true) {
    const c = latestCard(t)
    const question = taskQuestion(t)
    const reviewed = Boolean(approvals.byTask(t.id,t.version,'review'))
    const reviewable = config.approvals && !t.parentId && t.state === 'completed' && t.result?.version === t.version && !reviewed
    const prior = t.result ?? t.evidence
    return { ...summary(t), goal:cut(t.goal,12000), detail:cut(t.detail,2200), model:t.run?.effectiveModel ?? t.model,
      reviewed, reviewable, question, summary:cut(prior?.summary ?? t.workerReceipt?.summary,4000),
      acceptance:t.acceptance?.map(({id,text})=>({id,text})),
      checks:prior?.checks?.map(({name,status,details,criterionId}) => ({name,status,details:cut(details,1200),criterionId})),
      files:prior?.files?.slice(0,30).map(x=>cut(x,320)), lastInstruction:cut(t.instructions?.at(-1)?.text,1200),
      card:c && {id:c.id, status:c.status, kind:c.kind, source:c.source, target:c.target, expected:c.expected,
        description:cut(c.description,1600), fingerprint:stamp(c)},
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
    return store.db.prepare('SELECT COUNT(*) AS n FROM mobile_notifications WHERE read_at IS NULL').get().n
  }
  function syncNotifications() {
    const nowIso = new Date().toISOString()
    const inserted = []
    const insertStmt = store.db.prepare(`
      INSERT OR IGNORE INTO mobile_notifications(id, kind, task_id, version, title, body, dedupe_key, created_at, read_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `)
    const emit = (kind, taskId, version, title, body, dedupeKey) => {
      const id = randomBytes(8).toString('hex')
      const res = insertStmt.run(id, kind, taskId ?? null, version ?? null, cut(title, 80), cut(body, 160), dedupeKey, nowIso)
      if (res.changes > 0) inserted.push({ id, kind, taskId: taskId ?? null, version: version ?? null, title: cut(title, 80), body: cut(body, 160), createdAt: nowIso })
    }
    store.transaction(() => {
      for (const t of store.list()) {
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
      const seqRow = store.db.prepare('SELECT value FROM mobile_meta WHERE key = ?').get('last_notify_seq')
      const lastSeq = seqRow ? Number(seqRow.value) : 0
      const events = store.db.prepare(`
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
          const provider = payload.provider || '模型'
          emit('quota_exhausted', ev.task_id, payload.version ?? null, `${ev.task_id ? ev.task_id + ' ' : ''}额度不足`, `${provider} 触发额度限制`, `notify:quota_exhausted:${ev.task_id || provider}:${ev.seq}`)
        }
      }
      if (maxSeq > lastSeq) {
        store.db.prepare('INSERT INTO mobile_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('last_notify_seq', String(maxSeq))
      }
      const nowMs = Date.now()
      const pauses = store.db.prepare('SELECT provider, until_ms FROM quota_pauses WHERE until_ms > ?').all(nowMs)
      for (const p of pauses) {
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
    requireThat(sub && typeof sub.endpoint === 'string' && /^https?:\/\//i.test(sub.endpoint) && sub.endpoint.length <= 2048, '推送订阅地址无效。')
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
      store.db.prepare('DELETE FROM mobile_push_subscriptions WHERE endpoint = ?').run(q.endpoint)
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
  function read(q) {
    switch(q.op) {
      case 'home': {
        const recent=command('status',{recentRoots:true}).reverse().map(summary)
        const {approvals:a,reviews:r,blocked:b,pagination}=command('listApprovals',{page:0})
        const pulse=store.controller()?.heartbeat
        const busy = store.list({states:['launching','running','routing','report_pending','cancel_pending']})
        const { unreadCount: unreadNotifications } = syncNotifications()
        return {project:rootName, approvalsEnabled:!!config.approvals,
          alive:!!pulse && Math.abs(Date.now()-Date.parse(pulse)) < config.staleMs, heartbeat:pulse,
          counts:pagination.counts, busy:busy.map(summary).slice(0,12), recent,
          pending:[...a,...b,...r].slice(0,3).map(brief),
          unreadNotifications}
      }
      case 'tasks': {
        const search=cut(q.query,100).trim().toLowerCase()
        const page=Number.isSafeInteger(q.page)&&q.page>=0?q.page:0
        const list=store.list().reverse().filter(t=>search ? (t.id+' '+t.goal).toLowerCase().includes(search) : !t.parentId)
        const start=page*20
        return {items:list.slice(start,start+20).map(summary),total:list.length,page}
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
  function change(q) {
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
        const result=command('decide',{id:c.id,decision:q.decision})
        requireThat(result.status===(q.decision==='approve'?'approved':'rejected'),'另一设备已先处理这张卡。')
        return {...base,status:result.status}
      }
      default: throw new Problem('不支持的操作。',400)
    }
    return {id:t.id,version:get(t.id).version}
  }
  return {
    close:()=>store.close(),
    syncNotifications,
    pushSubscriptions,
    removePushSubscription,
    vapidKeys,
    recordAudit,
    request(q) {
      checkTarget()
      requireThat(q && typeof q==='object' && !Array.isArray(q) && typeof q.op==='string')
      if(['home','board','tasks','detail','handoff','notifications','audit'].includes(q.op)){
        // Newer approval snapshots already own a transaction. Avoid nested transactions.
        if(q.op==='home'||q.op==='board'||q.op==='notifications') return read(q)
        return store.transaction(()=>read(q),{deferred:true})
      }
      try {return change(q)} catch(e) {
        if(e instanceof Problem) throw e
        throw new Problem(/^[\u4e00-\u9fff]/.test(e.message)?cut(e.message,160):'操作未确认，请刷新核对后再继续。')
      }
    }
  }
}
