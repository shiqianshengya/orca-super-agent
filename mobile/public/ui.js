const $=s=>document.querySelector(s)
const content=$('#content'),dock=$('#dock'),signal=$('#signal'),sheet=$('#sheet'),bell=$('#bell')
const paths={
  home:'M3 10 12 3l9 7v10h-6v-6H9v6H3z',
  tasks:'M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1',
  board:'M5 4h3m8 0h3v17H5V4m3-2h8v5H8zM8 14l3 3 5-6',
  user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0',
  add:'M12 5v14M5 12h14',right:'m9 5 7 7-7 7',back:'m14 5-7 7 7 7',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6l4 1',
  refresh:'M20 3v6h-6M4 21v-6h6M5 8a8 8 0 0 1 14-1l1 2M4 15l1 2a8 8 0 0 0 14-1',
  check:'m5 12 4 4L19 6',x:'M6 6l12 12M6 18 18 6',lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  play:'M6 4l14 8-14 8z',pause:'M8 5v14M16 5v14',more:'M3 12h18M15 6l6 6-6 6',
}
const icon=name=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]||paths.right}"/></svg>`
const html=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const states={queued:'排队中',group_active:'协作中',routing:'分配中',launching:'启动中',running:'执行中',needs_input:'待补充',attention:'需核对',report_pending:'等待回执',cancel_pending:'取消中',cancelled:'已取消',completed:'已交付',awaiting_approval:'待审批'}
const phases={investigate:'调查',implement:'实现',verify:'复核'}
const tabs={home:'工作台',tasks:'任务',add:'派工',board:'验收卡',user:'设备'}
const sections={approvals:'待审批',blocked:'需处理',reviews:'待验收'}
const notifyKinds={task_completed:'任务完成',approval_pending:'待审批',env_blocked:'环境阻塞',quota_exhausted:'额度不足'}
const auditActions={pair:'设备配对',submit:'手机派工',decide:'审批决定',answer:'回答问题',supplement:'补充要求',pause:'暂停派工',unpause:'继续派工',rework:'要求返工',revoke:'撤销设备'}
const button=(act,text,kind='soft',attrs='')=>`<button type="button" data-act="${act}" class="${kind}" ${attrs}>${text}</button>`
const badge=t=>`<small class="badge ${t.pausedAt?'warn':t.state==='completed'?'good':t.state==='cancelled'?'muted':['needs_input','attention','awaiting_approval'].includes(t.state)?'warn':''}">${t.pausedAt?'已暂停':states[t.state]||'查看'}</small>`
const title=(label,after='')=>`<div class="line"><h2>${label}</h2>${after}</div>`
const noItems=s=>`<div class="empty">${icon('check')}${s}</div>`
const block=(label,body)=>body?`<section class="box">${title(label)}${body}</section>`:''
let tab='home',detail,home,section='approvals',query='',page=0,busy=false,session=false,epoch=0,toastTimer,view,back=[],handoff,action,lastUnread=null,pushEnabled=false
const total=h=>Object.values(h.counts).reduce((x,y)=>x+y,0)
function notify(text){
  const toast=$('#toast')
  toast.textContent=text;toast.hidden=false;clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>{toast.hidden=true},3900)
}
const key=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')
async function api(op,fields={}){
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),45000)
  try {
    const res=await fetch('/api',{method:'POST',redirect:'error',headers:{'content-type':'application/json','x-orca-client':'mobile-2'},
      body:JSON.stringify({...fields,op}),cache:'no-store',signal:controller.signal})
    const data=await res.json()
    if(!res.ok){
      if(res.status===401 && op!=='pair')unpair()
      throw Object.assign(Error(data.error),{known:![502,503,504].includes(res.status)})
    }
    return data
  }catch(e){throw e.known ? e : Error('连接中断，未确认结果。请刷新核对后再试。')}
  finally{clearTimeout(timer)}
}
const install=$('.install').outerHTML,welcome=$('#welcome').innerHTML
function unpair(){
  retryRead=false
  epoch++;session=false;home=view=detail=action=handoff=null;back=[];dock.hidden=true;bell.hidden=true
  lastSubmission=null;lastUnread=null;pushEnabled=false;query='';page=0;tab='home'
  if(sheet.open)sheet.close()
  $('#toast').hidden=true
  signal.textContent='设备连接';signal.className=''
  if(!$('#pair'))content.innerHTML=welcome
  $('#pair button').innerHTML='连接控制中心 '+icon('more')
  $('#pair button').disabled=false
}
function nav(){
  dock.hidden=false
  dock.innerHTML=Object.entries(tabs).map(([k,v])=>button('tab',`<span>${icon(k)}${k==='board'&&total(home)?'<i>'+total(home)+'</i>':''}</span>${v}`,
    (tab===k?'chosen ':'')+(k==='add'?'plus':''),`data-tab="${k}" aria-label="${v}"`)).join('')
}
function row(t){
  const label=t.goal || t.title
  const note=t.question || t.summary || [t.worker,phases[t.phase],t.total?t.total+' 个子任务':''].filter(Boolean).join(' · ') || t.detail
  return `<button type="button" class="row" data-id="${html(t.id)}" data-act="open"><div><div class="rowtitle"><b>${html(t.id)}</b><small>v${html(t.version)}</small>
    ${t.state?badge(t):t.kind?'<small class="badge warn">'+(t.kind==='merge'?'合并审批':'交接审批')+'</small>':''}</div>
    <strong>${html(label)}</strong>${note?'<small class="note">'+html(note)+'</small>':''}</div>${icon('right')}</button>`
}
const rows=(items,empty='暂无任务')=>items.length?'<div class="list">'+items.map(row).join('')+'</div>':noItems(empty)
function dashboard(h){
  const c=h.counts
  return `<section class="hero"><div class="eyebrow">${html(h.project)}　/　工作台</div>
  <h1>${total(h)?'<em>'+total(h)+'</em> 项待处理':'当前已清空'}</h1>
  <p>${h.busy.length?'执行中的任务 '+h.busy.length+' 项':h.alive?'总控在线，等待派工':'请检查电脑上的总控'}</p></section>
  <section class="stats">${Object.entries(sections).map(([k,v])=>button('section','<b>'+c[k]+'</b><span>'+v+icon('right')+'</span>',k,'data-section="'+k+'"')).join('')}</section>
  ${h.pending.length?title('需要你处理',button('pending','全部 '+icon('right'),'link'))+rows(h.pending):''}
  ${h.busy.length?title('正在执行')+rows(h.busy):''}
  ${title('最近任务',button('tasks','全部 '+icon('right'),'link'))}${rows(h.recent.slice(0,5),'点击下方的派工发布第一项任务')}`
}
function listing(data){
  const board=tab==='board'
  const pages=board?data.pagination.pages[section]:Math.max(1,Math.ceil(data.total/20))
  if(board)page=data.pagination.page
  return `<div class="line"><h1>${board?'验收卡':'全部任务'}</h1>${button('refresh',icon('refresh'),'icon','aria-label="刷新"')}</div>
  ${board?'<div class="pills">'+Object.entries(sections).map(([k,v])=>button('section',v+' '+data.pagination.counts[k],section===k?'selected':'','data-section="'+k+'"')).join('')+'</div>':''}
  <form class="search" id="search"><input name="query" aria-label="搜索" maxlength="100" placeholder="按任务编号或标题搜索" value="${html(query)}"><button class="soft">搜索</button></form>
  ${rows(data.items,query?'没有匹配的任务':'这里暂时没有等待处理的任务')}
  ${pages>1?'<div class="line pager">'+button('prev','上一页','soft',!page?'disabled':'')+(page+1)+' / '+pages+button('next','下一页','soft',page>=pages-1?'disabled':'')+'</div>':''}
  ${board&&!query&&data.accepted.length?title('最近已验收')+rows(data.accepted):''}`
}
function detailView(t){
  const c=t.card
  const field=(name,value)=>value?`<div class="field"><span>${name}</span><b>${html(value)}</b></div>`:''
  const controls=[]
  if(t.pausedAt)controls.push(button('unpause','继续派工','primary'))
  else if(!['completed','cancel_pending','cancelled'].includes(t.state))controls.push(button('pause',icon('pause')+'暂停派工'))
  if(t.state==='needs_input'&&!t.total)controls.unshift(button(t.question?'answer':'supplement',t.question?'回答问题':'补充要求','primary'))
  if(t.reviewable)controls.push(button('review',icon('check')+'通过验收','primary'),button('rework',t.total?'指定返工':'要求返工'),t.total?button('all','全部返工','danger'):'')
  if(c?.status==='pending'){
    controls.unshift(button('reject','拒绝','danger'))
    if(c.canApprove!==false)controls.unshift(button('approve','批准执行','primary'))
  }
  const info=field('执行者',t.worker)+field('模型',[t.model,t.effort].filter(Boolean).join(' · '))+field('工作阶段',phases[t.phase])+field('前置任务',t.dependencies?.join('、'))
  return `<div class="line">${button('back',icon('back')+'返回','link')}${button('refresh',icon('refresh'),'icon','aria-label="刷新"')}</div>
    <section class="box"><div class="rowtitle"><b>${t.id}</b><small>v${t.version} · 第 ${t.attempt} 轮</small>${badge(t)}</div><h2 class="wrap">${html(t.goal)}</h2>
    ${t.delivery?'<div class="callout"><b>'+({completed:'交付清单',partial:'部分交付，仍有未通过项',working:'调度者处理中'})[t.delivery.outcome]+' · '+t.delivery.done+'/'+t.delivery.lines.length+'</b>'+
      t.delivery.lines.map(r=>'<p class="wrap">'+html(r.id)+' · v'+r.version+' · '+html(({working:'处理中',done:'已完成',approval:'待授权',waiting:'等待前置',blocked:'未通过'})[r.status])+' · 检查通过 '+r.passed+'/'+r.checks+' · 报告列出 '+r.files+' 个文件 '+html(r.pair)+'</p>').join('')+'</div>':''}
    ${info}${t.detail?'<p class="wrap">'+html(t.detail)+'</p>':''}
    ${t.question?'<div class="callout"><b>Worker 提问 · '+html(t.question.id)+'</b><p>'+html(t.question.text)+'</p></div>':''}
    ${c?'<div class="callout"><b>'+(c.kind==='merge'?'合入本地分支':c.kind==='handoff'?'本地交接分支':'负责人执行 · '+html(c.kind))+'</b>'+field('来源提交',c.source)+field('目标',c.target)+field('原目标',c.expected)+field('执行条件',c.reason)+'<p class="wrap">'+html(c.description)+'</p></div>':''}
    ${t.reviewed?'<p class="ok">已通过人工验收</p>':''}
    <div class="actions">${controls.join('')}</div></section>
    ${block('最近补充',html(t.lastInstruction))}
    ${block('验收条件',t.acceptance?.map(a=>'<p><b>'+html(a.id)+'</b>　'+html(a.text)+'</p>').join(''))}
    ${t.children?title('子任务 · '+t.children.length)+rows(t.children):''}
    ${block('交付摘要',t.summary?'<p class="wrap">'+html(t.summary)+'</p>':'')}
    ${block('验证证据',t.checks?.map(a=>'<p><b>'+html(a.criterionId)+' '+html(a.name)+'</b> · '+html(({passed:'通过',failed:'失败',skipped:'跳过'})[a.status])+'<br>'+html(a.details)+'</p>').join(''))}
    ${button('handoff','查看交接记录 '+icon('right'),'soft fill')}
    ${handoff?block('交接记录',handoff.reports.map(r=>'<p class="wrap">第 '+html(r.attempt)+' 轮 · '+html(r.worker)+'<br>'+html(r.summary)+'</p>').join('')+handoff.artifacts.map(a=>'<p>'+html(a.path)+'</p>').join('')||'暂无记录'):''}`
}
function dispatch(){
  return `<h1>发布任务</h1><p class="intro">${html(home.project)} · 与桌面调度者共用原队列</p>
  <form id="send" class="box"><label>任务目标<textarea name="text" rows="5" required maxlength="12000" placeholder="描述需要交付的成果、约束和验收标准"></textarea></label>
  <div id="steps"></div>${button('step',icon('add')+'添加子任务','soft fill')}
  <p class="intro">可单独提交目标，或明确拆成 2–6 个子任务。无依赖的子任务可并行，模型与强度沿用原队列策略。</p>
  <div class="error" role="alert"></div><button class="primary fill">提交派工 ${icon('more')}</button></form>
  <p class="caption">${icon('lock')}不会新建第二个总控</p>`
}
function addStep(){
  const n=$('#steps').children.length
  if(n===6) return notify('最多 6 个子任务')
  $('#steps').insertAdjacentHTML('beforeend',`<fieldset><legend>子任务 ${n+1}</legend>
    <label>具体工作<textarea required rows="2" name="task" maxlength="2500"></textarea></label>
    <label>验收条件（每行一条）<textarea required name="criteria" rows="2" maxlength="2705"></textarea></label>
    <label>任务强度<select name="intensity"><option value="low">常规 · 低</option><option value="medium">中等</option><option value="high">复杂 · 高</option></select></label>
    <label class="choice"><input type="checkbox" name="readonly" checked>只读核对</label>
    ${n?'<label class="choice"><input type="checkbox" name="wait">等待前面所有子任务完成</label>':''}
    ${button('remove','移除此项','link')}</fieldset>`)
}
function submission(f){
  const steps=[...f.querySelectorAll('fieldset')]
  if(steps.length===1)throw Error('请至少填写两个子任务，或移除子任务直接提交目标。')
  if(!steps.length)return f.elements.text.value
  if(f.elements.text.value.length>5000)throw Error('含子任务时，总目标最多 5000 字。')
  const tasks=steps.map((step,i)=>{
    const get=name=>step.querySelector('[name="'+name+'"]')
    const acceptance=get('criteria').value.split('\n').map(x=>x.trim()).filter(Boolean)
    if(!acceptance.length || acceptance.length>6 || acceptance.some(x=>x.length>450))throw Error('每个子任务填写 1–6 条验收条件，每条最多 450 字。')
    return {goal:get('task').value,key:'step-'+i,readOnly:get('readonly').checked,intensity:get('intensity').value,acceptance,
      dependsOn:get('wait')?.checked?Array.from({length:i},(_,j)=>'step-'+j):[]}
  })
  return 'SUPER_AGENT_PLAN\n'+JSON.stringify({goal:f.elements.text.value,tasks})
}
function device(s){
  return '<h1>我的设备</h1>'+block('已连接 · '+html(home.project),'<p>'+html(s.name)+' · '+(s.role==='member'?'成员（不可批准）':'负责人')+'</p><p>配对时间　'+new Date(s.paired).toLocaleString()+'</p><p>到期时间　'+new Date(s.expires).toLocaleString()+'</p>')+
    install+block('连接说明','<p>设备与原调度者共用同一项目。桌面服务需持续运行。手机端退出或电脑撤销后，必须重新配对。</p>')+
    '<div class="actions">'+button('audit','操作审计记录 '+icon('right'),'soft fill')+button('logout','断开这台设备','danger fill')+'</div>'
}
function pushStatusText(){
  if(!window.isSecureContext)return {supported:false,reason:'当前非 HTTPS 安全环境，已回退为前台可见提醒。'}
  if(!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window))
    return {supported:false,reason:'当前浏览器不支持 Web Push（iOS 需先添加到主屏幕并从桌面打开），已回退为前台可见提醒。'}
  if(Notification.permission==='denied')return {supported:false,reason:'系统通知权限已被拒绝，已回退为前台可见提醒。'}
  if(pushEnabled)return {supported:true,active:true,reason:'Web Push 已开启（需电脑端手机服务保持运行与联网）。'}
  return {supported:true,active:false,reason:'尚未开启 Web Push，当前使用前台可见提醒。'}
}
function notificationsView(data){
  const ps=pushStatusText()
  const pushBtn=ps.supported?(ps.active?button('push_off','关闭系统推送','soft fill'):button('push_on','开启 Web Push 推送','primary fill')):''
  const list=data.items.length?'<div class="list">'+data.items.map(n=>`<button type="button" class="row ${n.readAt?'':'unread-row'}" data-act="open_note" data-id="${html(n.id)}" data-task="${html(n.taskId||'')}">
    <div><div class="rowtitle">${n.readAt?'':'<span class="unread-dot"></span>'}<b>${html(notifyKinds[n.kind]||n.kind)}</b><small>${new Date(n.createdAt).toLocaleString()}</small></div>
    <strong>${html(n.title)}</strong><small class="note">${html(n.body)}</small></div>${n.taskId?icon('right'):''}</button>`).join('')+'</div>':noItems('暂无通知记录')
  return `<div class="line">${button('home_back',icon('back')+'返回','link')}${button('refresh',icon('refresh'),'icon','aria-label="刷新"')}</div>
    <h1>通知中心</h1>
    <section class="box"><div class="line"><h2>推送状态</h2>${data.unreadCount?button('read_all','全部已读','link'):''}</div>
    <p class="wrap">${html(ps.reason)}</p>${pushBtn}</section>${list}`
}
function auditView(data){
  const pages=Math.max(1,Math.ceil(data.total/20))
  const list=data.items.length?'<div class="list">'+data.items.map(a=>{
    const meta=[a.taskId,a.version?'v'+a.version:'',a.outcome==='refused'?'操作未获批准':a.decision==='approve'?'批准':a.decision==='reject'?'拒绝':'',a.scope==='all'?'全部返工':a.scope==='one'?'指定返工':'',a.deviceName||a.targetDeviceName||a.source].filter(Boolean).join(' · ')
    return `<div class="row"><div><div class="rowtitle"><b>${html(auditActions[a.action]||a.action)}</b><small>${new Date(a.at).toLocaleString()}</small></div>
      <strong>${html(meta||'系统操作')}</strong></div></div>`
  }).join('')+'</div>':noItems('暂无操作审计记录')
  return `<div class="line">${button('user_back',icon('back')+'返回','link')}${button('refresh',icon('refresh'),'icon','aria-label="刷新"')}</div>
    <h1>操作审计</h1><p class="intro">仅记录操作类型、设备与任务编号，不含配对码、密钥或任务正文。</p>${list}
    ${pages>1?'<div class="line pager">'+button('prev','上一页','soft',!page?'disabled':'')+(page+1)+' / '+pages+button('next','下一页','soft',page>=pages-1?'disabled':'')+'</div>':''}`
}
function setStatus(){
  signal.className=home.alive?'online':''
  signal.textContent=(home.alive?'总控在线':'总控待检查')+' · '+home.project
  bell.hidden=false
  const unread=Number(home.unreadNotifications||0)
  const dot=bell.querySelector('i')
  dot.hidden=!unread
  dot.textContent=unread>99?'99+':String(unread)
  if(lastUnread!==null && unread>lastUnread)notify('有 '+(unread-lastUnread)+' 条新通知，点击右上角铃铛查看')
  lastUnread=unread
}
let loading=0,retryRead=false,retryTimer
async function refresh(quiet=false,initial){
  const ticket=++epoch
  clearTimeout(retryTimer)
  loading++
  try {
    if(!session || tab==='home'&&!detail){
      const h=initial || await api('home')
      if(ticket!==epoch)return
      home=h;session=true
    }
    nav()
    const result=detail ? initial || await api('detail',{id:detail}):tab==='tasks'||tab==='board'?await api(tab,{query,page,section}):tab==='notifications'?await api('notifications'):tab==='audit'?await api('audit',{page}):tab==='user'?await api('session'):home
    if(ticket!==epoch || (quiet&&(sheet.open || document.activeElement?.matches('input,textarea,select'))))return
    retryRead=false
    setStatus()
    if(result.pagination && !query){home.counts=result.pagination.counts;nav()}
    if(tab==='notifications' && typeof result.unreadCount==='number'){home.unreadNotifications=result.unreadCount;setStatus()}
    const old=view
    if(quiet && JSON.stringify(result)===JSON.stringify(old))return
    view=result
    content.innerHTML=detail?detailView(view):tab==='home'?dashboard(home):tab==='add'?dispatch():tab==='user'?device(view):tab==='notifications'?notificationsView(view):tab==='audit'?auditView(view):listing(view)
  }catch(e){
    if(ticket!==epoch)return
    retryRead=!e.known
    if(retryRead)retryTimer=setTimeout(()=>{if(ticket===epoch)auto()},3500)
    signal.className='';signal.textContent=retryRead?'连接中断，正在自动重连':'连接异常'
    if(!quiet){view=null;content.innerHTML=noItems(html(e.message))+button('refresh','重试','primary fill')}
  }finally{loading--}
}
function go(next,id=null,snapshot){
  if(sheet.open)sheet.close()
  if(!id){back=[];page=0;query=''}
  if(next==='board'&&!id&&!home.counts[section])section=Object.keys(sections).find(k=>home.counts[k])||'approvals'
  tab=next;detail=id;handoff=null;view=null
  content.innerHTML=noItems('正在读取…')
  window.scrollTo(0,0);return refresh(false,snapshot)
}
const labels={approve:'批准执行',reject:'拒绝审批',pause:'暂停派工',unpause:'继续派工',answer:'回答问题',supplement:'补充要求',review:'通过验收',rework:'指定返工',all:'全部返工',logout:'断开设备'}
function openForm(verb){
  const t=view
  const words={approve:['handoff','merge'].includes(t.card?.kind)?'批准仅对本卡的提交和目标有效，电脑总控将继续核验并执行。':'批准仅对本卡的操作与目标有效，由负责人核对并执行。',reject:'拒绝后该操作不会执行。',review:'确认已核对交付内容及全部验收条件？',
    all:'本组全部子任务将按原依赖重新执行，保留原工作区与验收条件。',rework:'只重开选中任务和依赖它的后续任务。',answer:t.question?.text,
    supplement:'新增一版任务要求，原工作区和验收条件继续保留。',pause:'暂停后续派工，正在执行的轮次会继续保存回执。',unpause:'恢复后仍须满足所有前置依赖。',logout:'退出后需要在电脑上重新配对。'}
  const needText=['answer','supplement','all','rework'].includes(verb)
  action={verb,t}
  sheet.innerHTML=`<form id="action"><div class="line"><h2>${labels[verb]}</h2>${button('close',icon('x'),'icon','aria-label="关闭"')}</div>
  ${t.id?'<b>'+html(t.id)+' · v'+html(t.version)+'</b>':''}
  <p class="wrap">${html(words[verb])}</p>
  ${verb==='approve'?'<div class="callout wrap">'+(t.card.source?html(t.card.source)+' → ':'')+html(t.card.target)+'</div>':''}
  ${verb==='approve'&&t.card.expiresAt?'<p>有效至 '+html(new Date(t.card.expiresAt).toLocaleString())+'</p>':''}
  ${verb==='approve'&&t.card.confirmTarget?'<p class="wrap">备份 SHA-256 '+html(t.card.backup)+'</p><label>再次输入完整操作目标<input name="confirmation" required autocomplete="off"></label>':''}
  ${verb==='rework'&&t.children?'<label>选择子任务<select name="childId" required><option value="">请选择</option>'+t.children.map(c=>'<option value="'+c.id+'">'+c.id+' · '+html(c.goal)+'</option>').join('')+'</select></label>':''}
  ${needText?'<label>'+(['all','rework'].includes(verb)?'返工原因':'补充内容')+'<textarea name="text" required rows="4" maxlength="1200"></textarea></label>':''}
  <div class="error" role="alert"></div><button class="primary fill">确认${labels[verb]}</button></form>`
  sheet.showModal()
}
document.addEventListener('click',async event=>{
  const b=event.target.closest('[data-act]')
  if(!b||busy)return
  const {act,id}=b.dataset
  if(act==='tab')return go(b.dataset.tab)
  if(act==='notifications')return go('notifications')
  if(act==='audit')return go('audit')
  if(act==='home_back')return go('home')
  if(act==='user_back')return go('user')
  if(act==='tasks')return go('tasks')
  if(act==='pending')return go('board')
  if(act==='refresh')return refresh()
  if(act==='read_all'){
    try{const r=await api('notifications_read',{all:true});home.unreadNotifications=r.unreadCount;setStatus();await refresh()}
    catch(e){notify(e.message)}
    return
  }
  if(act==='open_note'){
    const taskId=b.dataset.task
    try{const r=await api('notifications_read',{ids:[id]});home.unreadNotifications=r.unreadCount;setStatus()}catch{}
    if(taskId){back.push(null);return go('tasks',taskId)}
    return refresh()
  }
  if(act==='push_on'){
    try{
      const perm=await Notification.requestPermission()
      if(perm!=='granted'){notify('未授予通知权限，将继续使用前台可见提醒');return refresh()}
      const reg=await navigator.serviceWorker.ready
      const raw=Uint8Array.from(atob(view.vapidPublicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
      const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:raw})
      await api('push_subscribe',{subscription:sub.toJSON()})
      pushEnabled=true;notify('已开启 Web Push 推送');return refresh()
    }catch(e){notify('推送开启失败，已回退前台提醒：'+e.message);return refresh()}
  }
  if(act==='push_off'){
    try{
      const reg=await navigator.serviceWorker.ready
      const sub=await reg.pushManager.getSubscription()
      if(sub){await api('push_unsubscribe',{endpoint:sub.endpoint});await sub.unsubscribe()}
      pushEnabled=false;notify('已关闭系统推送');return refresh()
    }catch(e){notify(e.message);return refresh()}
  }
  if(act==='step')return addStep()
  if(act==='remove'){
    b.closest('fieldset').remove()
    ;[...document.querySelectorAll('#steps fieldset')].forEach((x,i)=>{
      x.querySelector('legend').textContent='子任务 '+(i+1)
      if(!i)x.querySelector('[name=wait]')?.closest('label').remove()
    })
    return
  }
  if(act==='open'){back.push(detail);return go(tab,id)}
  if(act==='back'){detail=back.pop()||null;handoff=null;view=null;content.innerHTML=noItems('正在读取…');return refresh()}
  if(act==='section'){section=b.dataset.section;tab='board';detail=null;back=[];page=0;query='';return refresh()}
  if(act==='next'||act==='prev'){page+=act==='next'?1:-1;scrollTo(0,0);return refresh()}
  if(act==='close')return sheet.close()
  if(act==='handoff'){
    const tick=++epoch
    try{const h=await api('handoff',{id:detail,version:view.version})
      if(tick!==epoch)return
      handoff=h;content.innerHTML=detailView(view);content.lastElementChild.scrollIntoView({behavior:'smooth'})
    }catch(e){notify(e.message)}
    return
  }
  if(labels[act])openForm(act)
})
let lastSubmission
async function submitOnce(text){
  if(lastSubmission?.text!==text){
    lastSubmission={text,requestId:'mobile-'+key(),snapshot:true}
    // Store only an opaque retry ID and digest, never a task body or credential.
    try{
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).join('.')
      const prior=JSON.parse(sessionStorage.getItem('orca.pending'))
      if(prior?.hash===hash)lastSubmission.requestId=prior.requestId
      sessionStorage.setItem('orca.pending',JSON.stringify({hash,requestId:lastSubmission.requestId}))
    }catch{}
  }
  const result=await api('submit',lastSubmission)
  lastSubmission=null
  try{sessionStorage.removeItem('orca.pending')}catch{}
  return result
}
document.addEventListener('submit',async event=>{
  event.preventDefault()
  const f=event.target
  if(busy)return
  const input=new FormData(f),field=k=>input.get(k)
  if(f.id==='search'){query=field('query');page=0;return refresh()}
  const error=f.querySelector('.error')
  error.textContent=''
  busy=true;epoch++
  const send=f.querySelector('button:not([type=button])')
  const label=send.innerHTML
  send.disabled=true
  send.textContent='正在提交…'
  try{
    if(f.id==='pair'){
      const paired=await api('pair',{code:field('code')})
      await refresh(false,paired.home)
    }else if(f.id==='send'){
      const text=submission(f)
      if(!text.trim()||text.length>12000)throw Error('请检查任务总长度，最多 12000 字。')
      const task=await submitOnce(text)
      back=[null];await go('tasks',task.id,task.detail)
      notify(task.id+' 已登记到桌面队列')
    }else{
      const {verb,t}=action
      if(verb==='logout'){await api('logout');unpair();return}
      const args={id:t.id,version:t.version}
      if(field('text')!=null){args.text=field('text');if(!args.text.trim())throw Error('请填写具体内容。')}
      let op=verb
      if(['reject','approve'].includes(verb))Object.assign(args,{cardId:t.card.id,fingerprint:t.card.fingerprint,decision:verb,confirmation:field('confirmation')}),op='decide'
      if(verb==='answer')args.questionId=t.question.id
      if(['pause','unpause'].includes(verb))args.pausedAt=t.pausedAt
      if(['all','rework'].includes(verb)){args.scope=verb==='all'?'all':'one';args.childId=field('childId');op='rework'}
      const result=await api(op,{...args,snapshot:true})
      sheet.close()
      handoff=null
      await refresh(false,result.detail)
      notify(verb==='approve'?(['handoff','merge'].includes(t.card.kind)?'批准已登记，等待总控执行':'批准已登记，请负责人执行'):labels[verb]+'已提交')
    }
  }catch(e){error.textContent=e.message}
  finally{busy=false;send.disabled=false;send.innerHTML=label}
})
sheet.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
const auto=()=>{
  if((session || retryRead) && tab!=='add' && !loading && !busy && !sheet.open && !document.hidden && !document.activeElement?.matches('input,textarea,select'))refresh(true)
}
setInterval(auto,15000)
document.addEventListener('visibilitychange',auto)
window.addEventListener('online',auto)
window.addEventListener('pageshow',auto)
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').then(r=>r.pushManager?.getSubscription()).then(s=>{pushEnabled=Boolean(s)}).catch(()=>{})
if(document.documentElement.hasAttribute('data-pair'))unpair()
else {content.innerHTML=noItems('正在连接控制中心…');refresh()}
