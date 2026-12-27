const el=id=>document.getElementById(id)
let pending=false,closed=false
async function run(op='status',id){
  if(pending || closed)return
  pending=true
  try{
    const r=await fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-orca-client':'mobile-2'},body:JSON.stringify({op,id,role:el('role').value})})
    const v=await r.json()
    if(!r.ok)throw Error(v.error)
    if(v.stopped){closed=true;document.querySelector('main').textContent='手机连接已关闭，桌面队列继续运行。';return}
    if(v.url){
      el('qr').hidden=false
      if(el('qr').src!==v.qr)el('qr').src=v.qr
      el('url').href=v.url
      el('url').textContent=v.url
      el('issue').disabled=false
    }else{
      el('issue').disabled=true
      el('qr').hidden=true
      el('url').removeAttribute('href')
      el('url').textContent='正在重新连接…'
    }
    el('digits').textContent=v.code?.match(/.{4}/g).join(' ')||''
    el('expires').textContent=v.code?(v.inviteRole==='member'?'成员':'负责人')+' · 有效至 '+new Date(v.expires).toLocaleTimeString()+' · 一次有效':''
    el('devices').replaceChildren(...v.devices.map(d=>{
      const row=document.createElement('article'),b=document.createElement('button')
      row.textContent=d.name+' · '+(d.role==='member'?'成员':'负责人')+' · '+new Date(d.paired).toLocaleString()
      b.className='light';b.textContent='撤销';b.onclick=()=>run('revoke',d.id)
      row.append(b);return row
    }))
    if(!v.devices.length)el('devices').textContent='尚未配对设备'
    el('info').textContent=v.url?(v.fixed?'固定网址在线':'临时网址在线，重连可能换址'):(v.fixed?'等待固定网址恢复':'临时网址连接中')
  }catch{
    el('info').textContent='无法访问配对服务，请重新启动。'
    el('digits').textContent=''
    el('expires').textContent=''
    el('issue').disabled=true
    el('qr').hidden=true
    el('url').removeAttribute('href')
    el('url').textContent=''
  }finally{pending=false}
}
el('issue').onclick=()=>run('issue')
el('stop').onclick=()=>{if(confirm('关闭手机服务并撤销所有移动会话？桌面任务会继续。'))run('stop')}
run()
setInterval(()=>run(),3000)
