// 每次只访问本次启动的原版内存实例。用浏览器时钟推进既有轮询，不手动刷新列表。
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {planRuns} from '../demo/run-plan.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function launch(initialLab){
  const server=demo({original:true,monthly:true,initialLab}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  async function api(path,body,token){
    const res=await fetch(origin+path,body && {method:'POST',headers:{'content-type':'application/json',...(token?{'x-view-token':token}:{})},body:JSON.stringify(body)});
    const result=await res.json();assert.ok(res.ok && result.ok,`${path}: ${result.error}`);return result;
  }
  return {origin,api,state:async()=>(await api('/lab/api/state')).state,close(){server.closeAllConnections();server.close();}};
}

const planId='lab-PO-1222-04',existing='lab-PO-1220-01';
async function fixtures(at){
  const seed=await launch();
  try{
    const lab=await seed.state(),order=lab.ORDERS.find(o=>o.id===planId);
    const samples=lab.SAMPLES.filter(s=>s.oid===planId);
    for(const s of samples)delete lab.D[s.id].load.onmachine;
    delete lab.ORD[planId].load.ldate;
    lab.ORD[existing].dissoc.op='唐子涵';
    const {next,notice}=planRuns(lab,order,samples.map((s,i)=>({name:s.name,execCount:[1,0,2][i]})),null,{name:'销售'});
    next.LOADPLAN.find(p=>p.orderId===planId).at=at;
    Object.assign(notice,{id:'plan-rev-3',revision:3,at});
    return next;
  }finally{seed.close();}
}

async function check(width,initialLab,displayTime){
  const {origin,api,state,close}=await launch(initialLab);
  const context=await browser.newContext({viewport:{width,height:850},locale:'zh-CN',timezoneId:'America/Los_Angeles',
    isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
  const errors=[],writes=[];
  context.setDefaultTimeout(6000);
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const row=id=>$(`[data-open="${id}"]`),query=$('#orderQuery'),bar=$('#newBar');
  const enter=async(id,i)=>{await row(id).locator('.oc-open').click();await stage(i);};
  const stage=async i=>{await $(`.top-prog [data-si="${i}"]`).click();await $(`.top-prog .on[data-si="${i}"]`).waitFor();};
  const back=async()=>{await $('#railBack').click();await query.waitFor();};
  const save=async()=>{await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();};
  const date=$('#in_load_ldate .pv'),op=$('.pick[data-k=op] .on');
  const fits=async selector=>assert.deepEqual(await $(selector).evaluateAll(nodes=>nodes.filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1)
    .map(el=>[el.className,el.clientWidth,el.scrollWidth])),[]);
  async function arrive(name){
    const customer=(await api('/sales/api/ct/list')).customers[0];
    const {token}=await api('/customer/api/lookup',{code:customer.code});
    const {inviteId}=await api('/sales/api/invites',{customerId:customer.id,requestId:crypto.randomUUID(),serviceName:'常规服务',unitPrice:'130.05'});
    const {id}=await api('/customer/api/intake',{inviteId,requestId:crypto.randomUUID(),kit:'常规服务',phone:'00000000000',
      seq:false,send:'2026-12-03',names:[name+'-1',name+'-2'],count:2},token);
    const order=await api('/customer/api/intake/confirm',{id},token);
    await page.clock.fastForward(8100);
    await bar.filter({hasText:order.orderNo}).waitFor();
    assert.equal(await bar.locator('[data-receive]').getAttribute('data-receive'),'lab-'+order.orderId);
    return 'lab-'+order.orderId;
  }
  try{
    // 此时设备仍是 12 月 23 日，北京已是 12 月 24 日。
    await page.clock.install({time:new Date('2026-12-23T16:30:00Z')});
    await page.goto(origin+'/console/#/lab-oa');await bar.waitFor();
    assert.equal(await bar.locator('b').innerText(),'7');
    await fits('.order-list,.fbar,.newbar,.nb-info,.ocord button');
    await $('#nbX').click();await bar.waitFor({state:'hidden'});
    await query.fill('NL-07-1');await query.evaluate(el=>el.setSelectionRange(1,4));
    const incoming=await arrive('OA-A');
    assert.deepEqual(await query.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd,el.value]),[true,1,4,'NL-07-1']);
    assert.equal(await row(incoming).count(),0);assert.equal(await bar.locator('b').innerText(),'1');
    await query.fill('');await $('.order-list').evaluate(el=>el.scrollTop=el.scrollHeight);
    const latest=await arrive('OA-B');
    assert.equal(await bar.locator('b').innerText(),'2');
    assert.ok(await bar.evaluate(el=>el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<innerHeight));
    assert.deepEqual(writes,[]);
    await bar.locator('[data-receive]').click();await $('.top-prog .on[data-si="1"]').waitFor();
    assert.match(await $('.sample-bar').innerText(),/OA-B-1、OA-B-2/);
    assert.equal((await state()).ORDERS.find(o=>o.id===latest).actualStartedAt,'');
    await back();assert.equal(await bar.locator('b').innerText(),'1');
    await row(incoming).locator('[data-receive]').click();await $('.top-prog .on[data-si="1"]').waitFor();
    assert.match(await $('.sample-bar').innerText(),/OA-A-1、OA-A-2/);
    console.log('PASS',width,'两次真实转单自动提醒、补登单置前、搜索光标和筛选保留、提醒与行内直达收样');

    await stage(2);assert.equal(await op.innerText(),(await api('/lab/api/me')).viewer.username);
    await $('.pick[data-k=op] [data-v="唐子涵"]').click();await $('.sample-rail [data-tab-sid]').last().click();
    assert.equal(await op.innerText(),'唐子涵');await save();
    const pending=await state();
    assert.equal(pending.ORD[incoming].dissoc.op,'唐子涵');
    assert.equal(pending.ORDERS.find(o=>o.id===incoming).planRequired,true);
    assert.ok(!pending.LOADPLAN.some(p=>p.orderId===incoming));
    await stage(3);assert.equal(await $('.sh-empty').innerText(),'待销售确认上机计划');
    assert.equal(await $('[data-savestage],[data-donestage],[data-batch-sk],[data-tab-sid],[data-jump-missing],.pg-in input,.pbtn2').count(),0);
    await stage(2);assert.equal(await op.innerText(),'唐子涵');
    await back();assert.equal(await bar.count(),0);
    assert.equal(await row(incoming).getAttribute('data-status'),'recv');
    await enter(existing,2);assert.equal(await op.innerText(),'唐子涵');await back();
    await enter('lab-PO-1219-02',3);assert.equal(await date.innerText(),initialLab.ORD['lab-PO-1219-02'].load.ldate);
    assert.equal(await $('[data-field=onmachine],[data-field=execn],[data-exec-count],.sh-empty').count(),0);
    await save();await back();
    assert.deepEqual((await state()).ORD[incoming].load,pending.ORD[incoming].load);
    console.log('PASS',width,'新转单只锁无计划上机填报、收样与质检可用、保留手改操作人、兼容旧单日期');

    const dialog=$('dialog.yz-record'),openPlan=()=>row(planId).locator('[data-related=read]').click();
    await row('lab-PO-1209-01').locator('[data-related=read]').click();
    await dialog.filter({hasText:'第 2 版'}).waitFor();assert.equal(await dialog.locator('table').count(),0);
    assert.equal(await dialog.locator('.fields').innerText(),'该版未留存样本明细');
    await dialog.locator('[name=cancel]').click();await dialog.waitFor({state:'detached'});
    await openPlan();await dialog.filter({hasText:'第 3 版'}).waitFor();
    assert.equal(await dialog.locator('.facts').innerText(),`第 3 版 · ${displayTime} 送达`);
    assert.deepEqual(await dialog.locator('tbody td').allTextContents(),['NL-07-1','1 次','NL-07-2','0 次','NL-07-3','2 次']);
    assert.deepEqual(await dialog.locator('tfoot td').allTextContents(),['合计 3 份','3 次']);
    await fits('dialog.yz-record,.plan-items');
    await dialog.locator('[name=cancel]').click();await dialog.waitFor({state:'detached'});
    assert.ok(!(await state()).LOADPLAN.find(p=>p.orderId===planId).notice.read);
    await openPlan();await dialog.locator('[type=submit]').click();await dialog.waitFor({state:'detached'});
    assert.equal((await state()).LOADPLAN.find(p=>p.orderId===planId).notice.read.id,'plan-rev-3');
    await enter(planId,3);const plan=$('[data-plan-note]');assert.equal(await plan.count(),1);
    assert.equal(await plan.locator('i').innerText(),displayTime);
    assert.match(await plan.innerText(),/本管计划 1 次/);
    assert.ok(await plan.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('.sbody').getBoundingClientRect().top &&
      el.getBoundingClientRect().bottom<innerHeight && el.getBoundingClientRect().top>=document.querySelector('.top-prog').getBoundingClientRect().bottom));
    assert.equal(await date.innerText(),'2026-12-24');
    await fits('.pg-in,.plan-note,.f[data-field=ldate],#in_load_ldate');
    assert.ok(await $('#in_load_ldate').evaluate(el=>{
      const r=el.getBoundingClientRect(),q=el.closest('.f').querySelector('.quick').getBoundingClientRect();
      return (q.left>=r.right && q.left-r.right<=16 && q.top<r.bottom) || (q.top>=r.bottom && q.top-r.bottom<=8 && q.left===r.left);
    }),'日期和快捷按钮间距过大');
    const quick=v=>$(`.quick[data-k=ldate] [data-v="${v}"]`).click();
    await quick('昨天');assert.equal(await date.innerText(),'2026-12-23');
    await quick('今天');assert.equal(await date.innerText(),'2026-12-24');await quick('昨天');
    assert.deepEqual(await $('.sample-rail [data-tab-sid]').allTextContents(),['NL-07-1','NL-07-3-1','NL-07-3-2']);
    await $('.sample-rail [data-tab-sid]').nth(1).click();assert.match(await plan.innerText(),/本管计划 2 次/);
    await $('.sample-rail [data-tab-sid]').last().click();assert.match(await plan.innerText(),/本管计划 2 次/);
    assert.equal(await date.innerText(),'2026-12-23');await save();
    assert.equal((await state()).ORD[planId].load.ldate,'2026-12-23');
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'本单明细、零次、旧通知缺明细提示与已读回执、置顶和弹窗时间一致',displayTime,'北京时间快捷日期和切换保留');
  }finally{await context.close();close();}
}
try{
  for(const [width,at,displayTime] of [
    [1366,'2026-12-24T04:11:50Z','2026-12-24 12:11'],
    [375,'2026-12-23T10:12:30-08:00','2026-12-24 02:12'],
    [320,'2026-12-24 12:11:50','2026-12-24 12:11:50']
  ])await check(width,await fixtures(at),displayTime);
}finally{await browser.close();}
