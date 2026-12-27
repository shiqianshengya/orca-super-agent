// Opt in explicitly. Only a temporary isolated queue and synthetic tasks leave this PC.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {fixture} from './fixture.mjs'

test('public HTTPS → isolated mobile → dispatcher → exactly one Worker',{timeout:240000},async t=>{
  const f=await fixture(t)
  const p=spawn(process.execPath,['--no-warnings',fileURLToPath(new URL('../start.mjs',import.meta.url)),f.root,'--ephemeral-admin'],{windowsHide:true,
    env:{...process.env,LOCALAPPDATA:f.root}})
  const exit=once(p,'exit')
  let publicUrl,admin,logs=''
  const host=async op=>{
    const r=await fetch(admin+'/api',{method:'POST',headers:{origin:admin,'content-type':'application/json','x-orca-client':'mobile-2'},body:JSON.stringify({op})})
    return r.json()
  }
  p.stdout.on('data',b=>{
    logs+=b
    admin ||= logs.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/)?.[0]
    publicUrl ||= logs.match(/https:\/\/[a-z0-9-]+\.app\.lhr\.life(?=\s)/)?.[0]
  })
  let browser
  try{
    for(let i=0;i<85&&!publicUrl&&p.exitCode===null;i++)await delay(1000)
    assert.ok(publicUrl && admin,'The isolated relay could not start. Check the relay and the local pairing port.')
    assert.equal((await host('status')).url,publicUrl)
    browser=await chromium.launch({channel:'msedge',headless:true})
    const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844}})
    page.setDefaultTimeout(60000)
    const start=Date.now()
    page.on('response',r=>console.log(Date.now()-start,new URL(r.url()).pathname,r.status()))
    await page.goto(publicUrl,{waitUntil:'domcontentloaded'})
    await page.locator('#pair').waitFor()
    await page.locator('#pair button:enabled').waitFor()
    const pair=await host('issue')
    await page.locator('#pair input').fill(pair.code)
    await page.locator('#pair button').tap()
    await page.locator('.stats').waitFor()
    assert.equal((await host('status')).devices.length,1)
    await page.locator('[data-tab=add]').tap()
    await page.locator('#send textarea').fill('核对隔离项目主页标题')
    await page.locator('#send button.primary').tap()
    await page.locator('[data-act=pause]').waitFor()
    await f.worker.tick()
    assert.equal(f.mcp('task_status',{taskId:'A-001'}).tasks[0].state,'running')
    assert.equal(f.launches.length,1)
    console.log('Paired, queued, original MCP saw A-001, one simulated Worker started.')
  }finally{
    await browser?.close()
    if(p.exitCode===null && admin)await host('stop').catch(()=>{})
    await Promise.race([delay(1500),exit])
    if(p.exitCode===null)p.kill()
    await exit
  }
})
