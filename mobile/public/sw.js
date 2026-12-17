// Install metadata only. Never store task data, session responses or approval actions.
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
  if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response(
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Orca</title><h2>暂时离线</h2><p>请确认电脑上的手机服务正在运行。恢复连接后，请先核对原任务。</p><a href="/">重新连接</a>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})))
})
