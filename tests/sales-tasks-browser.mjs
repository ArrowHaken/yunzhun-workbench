// Fixed sales login, synthetic order variants and real report/plan actions on a fresh loopback store.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function run(width,height){
  const server=demo({original:true,monthly:true,liveUI:true,financeExamples:false}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,api=origin+'/sales/api/';
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<600,isMobile:width<600,
    serviceWorkers:'block',locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  context.setDefaultTimeout(6000);
  const page=await context.newPage(),frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const errors=[],writes=[],reads=[],firstRead=Promise.withResolvers();
  const salesId='sales-demo',salesIdentity='许嘉宁',labId='lab-PO-1222-03';
  const order=(id,fields={})=>({id,no:'PO-'+id,salesId,customerId:'C01',customerName:'程老师',companyName:'星湖研究中心',
    unitPrice:80,at:'2026-12-18',samples:['SL-08'],...fields});
  const plan=order('lab-next',{no:'PO-20261218-05',labPreview:true,lifecycle:'loadplan',lifecycleLabel:'待确认上机次数',
    reportSentAt:'2026-12-18',code:'fixture-next',qc:{ready:true}});
  const sign=order('main',{no:'PO-20261217-01',customerName:'郑老师',canIssueProject:true,requiresLoad:false});
  const child={...sign,id:'child',no:sign.no+'-FX',serviceKind:'analysis',parentOrderId:sign.id,parentOrderNo:sign.no};
  const signLink=origin+'/customer/?sign='+'a'.repeat(64);
  const issued=order('issued',{lifecycle:'sign',projectStage:'待客户签认',signLink,labReports:true,labOrderId:'lab-issued',
    reportCode:'fixture-issued',qc:{ready:true},reportSentAt:'2026-12-18',serviceSamples:[{id:'sm-1'}]});
  const others=[order('price',{unitPrice:''}),order('quote',{quotePending:true,quoteVersion:1}),
    order('archived',{signLink,archive:{at:'2026-12-18',reason:'已交付'}}),order('waiting',{lifecycleLabel:'待收样'}),
    issued,order('blocked',{canIssueProject:true,loadJudge:{missing:['SL-08']}}),
    order('review',{lifecycle:'loadplan',qc:{ready:false,pending:1,pendingReview:1}}),
    {...plan,id:'no-samples',no:'PO-EMPTY',samples:[]},{...plan,id:'no-link',no:'PO-LINK',reportSentAt:null,code:''},
    {...plan,id:'done',no:'PO-DONE',lifecycleGroup:'done'},{...plan,id:'signed',no:'PO-SIGNED',signed:true,signLink},
    {...plan,id:'void',no:'PO-VOID',cancelled:true,signLink},{...sign,id:'revoked',no:'PO-REVOKED',signLink,sign:{revokedAt:'2026-12-18'}},
    {...sign,id:'foreign',salesId:'other',data:{salesname:salesIdentity}},{...sign,id:'unowned',salesId:''}];
  let extra=[plan,sign,child],offline=false;
  page.on('pageerror',e=>errors.push(e.message));
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  await context.route('**/*',async route=>{
    const req=route.request(),url=req.url();
    if(new URL(url).origin!==origin)return route.abort();
    if(req.method()!=='GET')writes.push(req);
    if(url===api+'ct/list'){
      const {customers}=await (await route.fetch()).json();
      return route.fulfill({json:{ok:true,salesId,salesIdentity,customers,portalUrl:origin+'/customer/'}});
    }
    if(url===api+'invites')return route.fulfill({json:{ok:true,invites:[{id:'invite',salesId,customerId:'C01',status:'saved',customerName:'程老师'}]}});
    if(url===api+'orders'){
      reads.push(req);await firstRead.promise;
      if(offline)return route.abort();
      const {orders}=await (await route.fetch()).json(),lab=orders.find(o=>o.id===labId);
      // Hosted orders keep the business ID for pricing and use the linked lab ID for both lab actions.
      const linked={...lab,id:'business',labReports:true,labPreview:false,labOrderId:lab.id,labSamples:lab.samples,
        reportCode:lab.code,code:undefined,unitPrice:'',canEditServiceItems:true};
      return route.fulfill({json:{ok:true,orders:[linked,linked,...extra,...others]}});
    }
    return route.continue();
  });
  const badge=$('[data-sect=orders] #todoCount'),filter=$('#taskFilter'),query=$('#orderQuery'),stage=$('#orderStage');
  const resume=()=>page.locator('#stage iframe:not([hidden])').evaluate(f=>f.contentWindow.postMessage({type:'yunzhun-resume'},location.origin));
  const refresh=async()=>{await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();};
  const count=async n=>{
    await $('#taskCount').filter({hasText:new RegExp('^'+n+'$')}).waitFor({state:'attached'});
    assert.equal(await badge.textContent(),n?String(n):'');assert.equal(await badge.isVisible(),n>0);
    assert.equal(await $('[data-sect=orders]').getAttribute('aria-label'),n?`我的订单，${n} 笔待处理`:'我的订单');
  };
  const shot=async name=>{
    const overflow=await $('html').evaluate(root=>[root,...root.querySelectorAll('#sectNav,#taskBar,.order-tools,.order-scopes,.ord,.ord-act,button')]
      .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className));
    assert.deepEqual(overflow,[],`${width} ${name}: ${overflow}`);
    if(await badge.isVisible())assert.ok(await badge.evaluate(el=>{
      const r=el.getBoundingClientRect();return r.width>=20 && r.height>=20 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
    }));
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/sales-tasks-${name}-${width}.png`,animations:'disabled'});
  };
  try{
    await page.goto(origin+'/console/#/sales');await $('#whoName:enabled').waitFor();assert.ok(await $('#who').isHidden());
    await $('#q').fill('海棠');firstRead.resolve();await count(3);
    assert.equal(await $('#q:focus').inputValue(),'海棠');await shot('new');
    await $('[data-sect=commission]').click();await $('#mineFrom').waitFor();await count(3);
    await $('[data-sect=orders]').click();await $('#taskBar').waitFor();await refresh();await count(3);
    assert.equal(await $('#taskKinds').innerText(),'发质检报告 · 填上机次数 · 发起签认');
    assert.equal(await $('#invCount').innerText(),'1');assert.ok(Number(await $('#pendingCount').innerText())>3);
    assert.equal(await $('#ord-foreign,#ord-unowned').count(),0);assert.equal(await $('#ord-business').count(),1);
    assert.ok(await $('#ord-business [data-act=quote]').isVisible());await shot('orders');
    assert.equal(await $(':is(#ord-signed,#ord-void,#ord-revoked,#ord-archived) [data-act=sign]').count(),0);
    await stage.selectOption('待客户签认');
    assert.deepEqual(await $('#ord-issued [data-act]').allTextContents(),['重发确认单','重发质检报告','追加服务']);
    assert.equal(await $('#ord-issued [data-task]').count(),0);
    const buttons=$('#ord-issued .ord-act');
    await buttons.evaluate(el=>el.scrollIntoView({block:'center'}));
    assert.ok(await buttons.evaluate(el=>el.querySelector('[data-act=sign]').offsetTop===el.querySelector('[data-act=report]').offsetTop));
    await shot('resend');
    await $('#ord-issued [data-act=sign]').click();await $('#sfCopy:enabled').click();
    await $('#sfTxt').waitFor({state:'detached'});
    assert.ok(await $('body').evaluate((_,link)=>window.copied.endsWith(link),signLink));
    await $('#ord-issued .ord-no').click();await shot('resend-detail');
    assert.deepEqual(await $('#detailActions [data-act]').allTextContents(),['重发确认单','重发质检报告','追加服务']);
    await page.keyboard.press('Escape');
    assert.deepEqual(writes,[]);await count(3);
    await $('[data-scope=todo]').click();await stage.selectOption('已归档');await query.fill('无匹配');
    await filter.click();assert.equal(await stage.inputValue(),'');assert.equal(await query.inputValue(),'');
    assert.deepEqual((await $('.ord').evaluateAll(rows=>rows.map(r=>r.id))).sort(),['ord-business','ord-child','ord-lab-next','ord-main']);
    assert.equal(await $('.ord-family .ord').count(),2);
    assert.deepEqual((await $('.ord [data-task]').evaluateAll(list=>list.map(b=>b.dataset.task))).sort(),['plan','report','sign','sign']);
    await shot('filtered');await filter.click();await $('[data-scope=invites]').click();await $('.invite-row').waitFor();
    await query.fill('待客户填写');await filter.click();assert.equal(await query.inputValue(),'');await count(3);
    await query.fill('海棠');extra=[];await resume();await count(1);
    assert.equal(await $('#orderQuery:focus').inputValue(),'海棠');assert.equal(await $('.ord').count(),1);
    await $('#ord-business .ord-no').click();assert.match(await $('#detailBody').innerText(),/海棠医学中心.*质检等级/s);
    await $('#detailActions [data-task=report]').click();await $('#rpCopy:enabled').click();
    assert.match(await $('#rpTxt').inputValue(),/PO-20261222-03/);assert.deepEqual(writes,[]);
    await $('#rpSent').click();await $('#ord-business [data-task=plan]').waitFor();await count(1);
    assert.equal(await $('#taskKinds').innerText(),'填上机次数');assert.equal(await $('#ord-business [data-act=report]').innerText(),'重发质检报告');
    await stage.selectOption('待确认上机次数');await $('#ord-business [data-task=plan]').click();
    await $('[data-cnt]').first().fill('2');assert.equal(writes.length,1);await $('#pbOk').click();
    await count(0);assert.equal(await $('#ordEmpty').innerText(),'暂无待处理订单');
    assert.equal(await filter.getAttribute('aria-pressed'),'true');assert.equal(await filter.innerText(),'查看全部订单');
    await $('#toast.on').waitFor({state:'hidden'});await shot('cleared');await filter.click();
    assert.equal(await $('[data-scope=all]').getAttribute('aria-pressed'),'true');assert.ok(await $('#taskBar').isHidden());
    assert.equal(await query.inputValue(),'');assert.equal(await stage.inputValue(),'');
    assert.ok(await $('#ord-business').isVisible());assert.equal(await $('#ord-business [data-act=plan]').innerText(),'更正上机计划');
    await shot('returned');
    await $('[data-scope=todo]').click();assert.ok(await $('#ord-price [data-act=quote]').isVisible());
    assert.ok(await $('#ord-issued [data-act=sign]').isVisible());assert.ok(await $('#ord-archived').isVisible());await count(0);
    // Legacy rows can expose two actions. Only the next required action earns a reminder.
    extra=[order('legacy',{lifecycle:'loadplan',code:'fixture-report',qc:{ready:true}}),
      order('retry',{lifecycle:'load',planDelivery:{id:'notice',revision:2,delivered:false,retryable:true}})];
    await refresh();await count(2);await filter.click();
    assert.ok(await $('#ord-legacy [data-task=report]').isVisible());assert.ok(await $('#ord-legacy [data-act=plan]').isVisible());
    assert.ok(await $('#ord-retry [data-task=retry]').isVisible());
    await query.fill('无匹配');await $('[data-scope=all]').click();assert.equal(await query.inputValue(),'');
    offline=true;await refresh();
    assert.match(await $('#ordEmpty').innerText(),/读取失败/);assert.ok(await badge.isHidden());assert.ok(await $('#taskBar').isHidden());
    offline=false;extra=[];await refresh();await count(0);
    assert.deepEqual(writes.map(r=>[r.method(),r.url()]),['report-sent','load-plan'].map(action=>['POST',api+'orders/'+labId+'/'+action]));
    assert.equal(writes[1].postDataJSON().samples[0].execCount,2);
    assert.ok(reads.every(r=>r.headers()['x-report-view']==='display' && !r.headers()['x-demo-seller']));
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'跨页角标、销售隔离、主子去重、待办筛选、输入保护、发报告到填上机次数、清零后返回全部');
  }finally{firstRead.resolve();await context.close();server.closeAllConnections();server.close();}
}

try{for(const [w,h] of [[1366,850],[375,812],[320,660]])await run(w,h);}
finally{await browser.close();}
