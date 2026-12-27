// Install metadata only. Never store task data, session responses or approval actions.
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
  if(e.request.mode==='navigate' && e.request.method==='GET' && new URL(e.request.url).origin===self.location.origin)
    e.respondWith(fetch(e.request,{redirect:'error'}).then(r=>{
      if(r.status>=500)throw Error('offline')
      return r
    }).catch(()=>new Response(
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="15"><title>Orca</title><h2>正在恢复连接</h2><p>每 15 秒重试原网址。不会重复提交操作，恢复后请核对原任务。</p><a href="/">立即重连</a>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})))
})
self.addEventListener('push',e=>{
  let data={}
  try{data=e.data?e.data.json():{}}catch{data={title:'Orca 通知',body:e.data?e.data.text():'有新的队列事件'}}
  const title=data.title||'Orca · 移动控制中心'
  const options={body:data.body||'请打开控制中心查看',tag:data.id||data.kind||'orca-notify',icon:'/icon-192.png',data:{taskId:data.taskId||null,id:data.id||null}}
  e.waitUntil(self.registration.showNotification(title,options))
})
self.addEventListener('notificationclick',e=>{
  e.notification.close()
  const taskId=e.notification.data?.taskId
  const target=taskId?'/?task='+encodeURIComponent(taskId):'/'
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
    for(const client of list){if('focus' in client)return client.focus()}
    if(self.clients.openWindow)return self.clients.openWindow(target)
  }))
})
