import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function check(width){
  let store;
  const server=demo({monthly:true,original:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height:760},isMobile:width<700,hasTouch:width<700,
    locale:'zh-CN',serviceWorkers:'block'});
  try{
    await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const page=await context.newPage(),$=s=>page.locator(s),row=i=>$(`[data-name-in="${i-1}"]`);
    const submissions=[],errors=[];
    page.setDefaultTimeout(6000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.url()===origin+'/customer/api/intake')submissions.push(r.postDataJSON());});
    const [customer]=(await (await fetch(origin+'/sales/api/ct/list')).json()).customers;
    const {inviteId}=await (await fetch(origin+'/sales/api/invites',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({requestId:crypto.randomUUID(),customerId:customer.id,serviceName:'分析服务'})})).json();
    assert.ok(inviteId);
    const lookup=page.waitForResponse(origin+'/customer/api/lookup');
    await page.goto(origin+'/customer/?'+new URLSearchParams({code:customer.code,to:'new',invite:inviteId}));
    const {token}=await (await lookup).json();
    const initial=structuredClone(store);
    for(const role of ['customer','sales']){
      const response=await fetch(origin+'/'+role+'/api/intake',{method:'POST',headers:{'content-type':'application/json',
        ...(role==='customer'?{'x-view-token':token}:{})},body:JSON.stringify({requestId:crypto.randomUUID(),
        ...(role==='customer'?{inviteId}:{customerId:customer.id}),count:2,names:['Q12-A',' ｑ１２－ａ ']})});
      assert.equal(response.status,409);
      const fail=await response.json();assert.equal(fail.code,'DUPLICATE_SAMPLE_NAME');
      assert.match(fail.error,/第 1 行.*第 2 行.*重复/);assert.deepEqual(store,initial);
    }
    await $('[data-k=type] button').first().click();await $('[data-k=species] button').first().click();
    assert.equal(await $('[data-k=seqMode]').count(),0,'分析服务无需选择是否测序');
    const count=$('#fCount'),submit=$('#bAct'),remark=$('input[data-k=remark]');
    const marked=() => $('#fRows [aria-invalid=true]').evaluateAll(els=>els.map(el=>Number(el.dataset.nameIn)+1));
    const hint=i=>$(`[data-name="${i-1}"] .sample-name-error`);
    await remark.fill('保留内容');await count.fill('2');assert.deepEqual(await marked(),[]);
    await row(1).fill('Q12-A');await row(2).fill('Q12-A');
    assert.deepEqual(await marked(),[1,2]);
    assert.match(await hint(1).innerText(),/第 2 行重复/);assert.match(await hint(2).innerText(),/第 1 行重复/);
    assert.equal(await row(2).getAttribute('aria-describedby'),await hint(2).getAttribute('id'));
    assert.ok(await row(2).evaluate(el=>document.activeElement===el));
    await submit.click();await $('[data-name-in="1"]:focus').waitFor();
    assert.equal(submissions.length,0);assert.equal(await row(2).inputValue(),'Q12-A');
    await row(2).fill('  ｑ１２－ａ　');assert.deepEqual(await marked(),[1,2]);
    await $('[data-k=sortHas] [data-v="有"]').click();assert.deepEqual(await marked(),[1,2]);
    await count.fill('1');assert.deepEqual(await marked(),[]);assert.equal(await hint(1).textContent(),'');
    await count.fill('5');await row(2).fill('Q12-B');await row(3).fill('q12-b');
    await row(4).fill('Ｑ12-A');await row(5).fill('Q12-a');assert.deepEqual(await marked(),[1,2,3,4,5]);
    assert.match(await hint(1).innerText(),/第 4、5 行/);
    await submit.click();await $('[data-name-in="2"]:focus').waitFor();
    await row(4).fill('Q12-D');await row(5).fill('Q12-E');assert.deepEqual(await marked(),[2,3]);
    await submit.click();await $('[data-name-in="2"]:focus').waitFor();
    assert.equal(submissions.length,0);assert.equal(await remark.inputValue(),'保留内容');
    assert.ok(await $('html, .pg, #fRows, .sample-name-error').evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)));
    assert.ok(await row(3).evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('.pg').getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom;}));
    await row(3).fill('Q12-C');assert.deepEqual(await marked(),[]);
    await submit.click();await $('#cfOk').waitFor();
    // 只在本次内存实例中复现修复前的重名登记，确认必须校验服务端保存的整单。
    store.intakes.find(i=>i.inviteId===inviteId).names[2]='q12-a';
    const before=structuredClone(store),confirmation=page.waitForResponse(origin+'/customer/api/intake/confirm');
    await $('#cfOk').click();await $('#cfNameError').waitFor();
    const denied=await (await confirmation).json();assert.equal(denied.code,'DUPLICATE_SAMPLE_NAME');
    assert.match(denied.error,/第 1 行.*第 3 行.*重复/);assert.equal(await $('#cfNameError').innerText(),denied.error);
    assert.deepEqual(store,before);
    await $('#cfEdit').click();await count.waitFor();
    assert.equal(await remark.inputValue(),'保留内容');assert.equal(await row(3).inputValue(),'Q12-C');
    await row(3).fill('q12-a');assert.deepEqual(await marked(),[1,3]);
    await submit.click();await $('[data-name-in="2"]:focus').waitFor();assert.equal(submissions.length,1);
    await row(3).fill('Ｑ12-C');assert.deepEqual(await marked(),[]);
    await submit.click();await $('#cfOk').click();await $('.done-no b').waitFor();
    const expected=['Q12-A','Q12-B','Ｑ12-C','Q12-D','Q12-E'];
    assert.equal(submissions.length,2);assert.deepEqual(submissions[1].names,expected);
    const order=store.orders.find(o=>o.inviteId===inviteId);
    assert.deepEqual(order.samples.map(s=>s.name),expected);

    const second=await (await fetch(origin+'/sales/api/invites',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({requestId:crypto.randomUUID(),customerId:customer.id,serviceName:'分析服务'})})).json();
    await page.goto(origin+'/customer/?'+new URLSearchParams({code:customer.code,to:'new',invite:second.inviteId}));
    await $('[data-k=type] button').first().click();await $('[data-k=species] button').first().click();
    await count.fill('4');await submit.click();await $('#cfOk').waitFor();
    const blank=['','','',''];
    assert.equal(submissions.at(-1).count,4);assert.deepEqual(submissions.at(-1).names,blank);
    assert.deepEqual(await $('.cfsam-i .n').allTextContents(),['1','2','3','4']);
    await $('#cfOk').click();await $('.done-no b').waitFor();
    const unnamed=store.orders.find(o=>o.inviteId===second.inviteId);
    assert.equal(unnamed.sampleCount,4);assert.deepEqual(unnamed.samples.map(s=>s.name),blank);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'实时行号、调整数量、重绘、聚焦、返回编辑、重名修正和四个空名称转单');
  }finally{await context.close();server.closeAllConnections();server.close();}
}

try{for(const width of [1366,375,320])await check(width);}finally{await browser.close();}
