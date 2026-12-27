import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium,webkit } from 'playwright'
import {fixture} from './fixture.mjs'
import { join } from 'node:path'
import {mkdirSync} from 'node:fs'

const dir=process.env.ORCA_SCREEN_DIR
if(dir)mkdirSync(dir,{recursive:true})
for(const [engine,options] of [[chromium,{channel:'msedge'}],[webkit,{executablePath:process.env.WEBKIT_EXE}]]){
  test(engine.name()+' phone and desktop share replies, approval, rework and dispatch',async t=>{
    const f=await fixture(t)
    const {t:question,group,a,b}=f.seed()
    const browser=await engine.launch({...options,headless:true})
    t.after(()=>browser.close())
    const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:390,height:844},locale:'zh-CN'})
    page.setDefaultTimeout(5500)
    const errors=[]
    page.on('pageerror',e=>errors.push(String(e)))
    const find=s=>page.locator(s).first()
    const click=s=>find(s).tap()
    const act=s=>click('[data-act="'+s+'"]')
    const submit=s=>click('#'+s+' button:not([type=button])')
    const open=id=>click('[data-id="'+id+'"]')
    const tab=name=>click('[data-tab="'+name+'"]')
    const capture=async name=>{
      if(dir) await page.screenshot({path:join(dir,engine.name()+'-'+name+'.png')})
    }
    const fit=async()=>{
      for(const [width,height] of [[320,568],[360,760],[768,1024],[844,390],[390,844]]){
        await page.setViewportSize({width,height})
        await page.waitForTimeout(55)
        const diff=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
        assert.ok(diff<=1,engine.name()+' overflow '+width+'px by '+diff)
      }
    }
    try{
      const pc=await browser.newPage()
      await pc.goto(f.service.adminOrigin)
      await pc.locator('#issue').click()
      await pc.waitForFunction(()=>document.querySelector('#digits').innerText.replace(/\s/g,'').length===12)
      const code=await pc.locator('#digits').innerText()
      assert.equal(await pc.locator('#url').innerText(),f.service.internal)
      assert.ok(await pc.locator('#qr').isVisible())
      await page.goto(f.service.internal)
      await find('#pair').waitFor()
      await fit();await capture('pair')
      await find('#pair input').fill(code)
      await submit('pair')
      await find('.stats').waitFor()
      await pc.getByText('撤销',{exact:true}).waitFor()
      // A failed initial home read used to leave session=false forever.
      // WebKit routes may bypass Playwright interception once the SW activates.
      await page.addInitScript(()=>{
        if(!sessionStorage.getItem('simulateOffline'))return
        window.missedOps=[]
        const request=window.fetch
        window.fetch=(url,opts)=>{
          if(url==='/api' && sessionStorage.getItem('simulateOffline')){
            window.missedOps.push(JSON.parse(opts.body).op)
            return window.missedOps.length===1
              ? Promise.resolve(new Response('{"error":"relay unavailable"}',{status:503}))
              : Promise.reject(new TypeError('network unavailable'))
          }
          return request(url,opts)
        }
      })
      await page.evaluate(()=>sessionStorage.setItem('simulateOffline','1'))
      await page.reload()
      await page.getByText('重试',{exact:true}).waitFor()
      await page.waitForFunction(()=>window.missedOps.length>1)
      assert.deepEqual(await page.evaluate(()=>Array.from(new Set(window.missedOps))),['home'])
      await page.evaluate(()=>{
        sessionStorage.removeItem('simulateOffline')
        window.dispatchEvent(new Event('online'))
      })
      await find('.stats').waitFor()
      await fit();await capture('dashboard')
      await tab('board')
      await find('.pills').waitFor()
      await open(a.id)
      await find('[data-act=approve]').waitFor()
      await fit();await capture('approve')
      await act('approve')
      await submit('action')
      await page.waitForFunction(()=>!document.querySelector('dialog').open)
      assert.equal(f.cards.get('review-123').status,'approved')
      await tab('board')
      await click('[data-section=blocked]')
      await open(question.id)
      await act('answer')
      await find('dialog textarea').fill('华为浏览器与 Safari')
      await submit('action')
      await page.waitForFunction(()=>!document.querySelector('dialog').open)
      assert.equal(f.store.get(question.id).answers[0].text,'华为浏览器与 Safari')
      await tab('board');await click('[data-section=blocked]')
      await open(b.id);await act('supplement')
      await find('dialog textarea').fill('本地测试环境已就绪，仅复核原条件')
      await submit('action')
      await page.waitForFunction(()=>!document.querySelector('dialog').open)
      assert.equal(f.store.get(b.id).version,2)
      await tab('board');await click('[data-section=reviews]')
      await open(group.id);await act('all')
      await find('dialog textarea').fill('重新核对桌面与手机的全部标准')
      await fit();await capture('rework')
      await submit('action')
      await page.waitForFunction(()=>!document.querySelector('dialog').open)
      assert.ok(group.childIds.every(id=>f.store.get(id).version===2))
      const plan=async()=>{
        await tab('add')
        await find('#send textarea').fill('移动端并行验收')
        for(const s of ['外观','交互']){
          await act('step')
          await page.locator('fieldset textarea[name=task]').last().fill('只读检查'+s)
          await page.locator('fieldset textarea[name=criteria]').last().fill(s+'通过')
        }
        await page.locator('[name=intensity]').last().selectOption('high')
      }
      await plan()
      await fit()
      // Discard the real server's first committed submit response at the fetch boundary.
      await page.evaluate(()=>{
        const original=window.fetch.bind(window)
        window.fetch=async(...args)=>{
          const response=await original(...args)
          if(response.ok && JSON.parse(args[1].body).op==='submit'){
            window.fetch=original
            throw new TypeError('lost response')
          }
          return response
        }
      })
      await submit('send')
      await page.getByText('连接中断，未确认结果。',{exact:false}).waitFor()
      assert.equal(f.store.get('A-005').childIds.length,2)
      await page.reload()
      await plan()
      await submit('send')
      await find('[data-act=pause]').waitFor()
      assert.equal(f.store.find('A-006'),undefined)
      assert.equal(f.store.get('A-005.2').intensity,'high')
      const status=f.mcp('task_status',{taskId:'A-005'}).tasks[0]
      assert.equal(status.children.length,2)
      await act('pause');await submit('action')
      await find('[data-act=unpause]').waitFor()
      assert.ok(f.store.get(status.id).pausedAt)
      await act('unpause');await submit('action')
      await find('[data-act=pause]').waitFor()
      assert.equal(f.store.get(status.id).pausedAt,null)
      await act('handoff')
      await page.getByText('暂无记录').first().waitFor()
      await tab('user'); await act('logout');await submit('action')
      await find('#pair').waitFor()
      await pc.getByText('尚未配对设备',{exact:true}).waitFor()
      await pc.locator('#role').selectOption('member')
      await pc.locator('#issue').click()
      await pc.locator('#expires').filter({hasText:'成员'}).waitFor()
      await find('#pair input').fill(await pc.locator('#digits').innerText())
      await submit('pair')
      await find('.stats').waitFor()
      await tab('user')
      await page.getByText('成员（不可批准）',{exact:false}).waitFor()
      await pc.close()
      assert.deepEqual(errors,[])
    }catch(e){
      console.log({engine:engine.name(), errors, hint:(await page.locator('main').innerText()).slice(-270)})
      await capture('failure')
      throw e
    }
  })
}

import {writeFileSync} from 'node:fs'
for(const [engine,options] of [[chromium,{channel:'msedge'}],[webkit,{executablePath:process.env.WEBKIT_EXE}]]){
  test(engine.name()+' delivery summary shows the shared result at 320px',async t=>{
    const f=await fixture(t,{pushIntervalMs:0})
    writeFileSync(join(f.root,'delivery-policy.json'),JSON.stringify({schema:1,mode:'delivery',
      project:f.config.projectPath,queue:f.config.dataDir,afterEvent:0}))
    const {group}=f.seed()
    const browser=await engine.launch({...options,headless:true})
    t.after(()=>browser.close())
    const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:320,height:650}})
    page.setDefaultTimeout(8500)
    await page.goto(f.service.internal)
    await page.locator('#pair input').fill((await f.admin('issue')).code)
    await page.locator('#pair button:not([type=button])').first().tap()
    await page.locator('.stats').waitFor()
    await page.locator('[data-tab=board]').first().tap()
    await page.locator('[data-section=reviews]').first().tap()
    await page.locator('[data-id="'+group.id+'"]').first().tap()
    await page.getByText('交付清单 · 3/3',{exact:true}).waitFor()
    assert.ok(await page.locator('[data-act=all]').isVisible())
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    if(dir)await page.screenshot({path:join(dir,engine.name()+'-delivery.png')})
  })
}
