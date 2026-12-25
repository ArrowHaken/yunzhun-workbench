// The real deletion and intake routes write only to the disposable preview. Stub legacy responses and network failures.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {addService} from '../yunzhun-staff-desk/services.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function check(width){
  let store;
  const server=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height:width<600?740:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
  context.setDefaultTimeout(5000);
  const page=await context.newPage(),$=selector=>page.locator(selector),errors=[],deletes=[],intakes=[];
  const base={customerId:'C04',customerName:'测试客户',salesId:'sales-demo-b',samples:['QA-1','QA-2'],unitPrice:10};
  const parent={...base,id:'root',no:'PO-20261224-01',signed:true,sign:{snapshot:{total:20,quantity:2}}};
  const original=structuredClone(parent);
  const seller={role:'sales',id:base.salesId,customerIds:[base.customerId]};
  const serviceSamples=base.samples.map(name=>({id:name,sourceId:name,ref:name,name,sourceName:name}));
  function add(kind,sampleIds){
    const {orderId}=addService(store,parent,{kind,orderNo:parent.no,requestId:'fixture-'+kind,sampleIds,quantity:sampleIds.length,
      unitPrice:10},{confirmed:true,serviceSamples},seller);
    return store.orders.find(o=>o.id===orderId);
  }
  let mode='legacy',release,reads=0;
  const hold=new Promise(resolve=>{release=resolve;});
  page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/sales/api/orders' && req.headers()['x-demo-seller']==='2'){
      reads++;
      if(mode==='legacy')return route.fulfill({json:{ok:true,orders:[{...base,id:'old',no:'PO-OLD'},
        {...base,id:'invalid',no:'PO-BAD',canDelete:'true'},{...base,id:'locked',no:'PO-LOCK',canDelete:false,deleteReason:'已签认 <b>不可删除</b>'},
        {...base,id:'other',salesId:'sales-demo',no:'PO-OTHER',canDelete:true}]}});
    }
    if(url.pathname.endsWith('/delete')){
      deletes.push(req);
      if(mode==='offline')return route.abort();
      if(mode==='wrong')return route.fulfill({json:{ok:true,orderId:parent.id,orderNo:parent.no}});
      if(mode==='success')await hold;
    }
    if(url.pathname==='/sales/api/intake' && req.method()==='POST')intakes.push(req);
    return route.continue();
  });
  const fits=async label=>{
    const bad=await page.evaluate(()=>Array.from(document.querySelectorAll('html,.ord,.ord-act,.ord-origin,.nrow,dialog[open],.pb-b,.pb-f,button'))
      .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className));
    assert.deepEqual(bad,[],`${width} ${label}: ${bad}`);
  };
  try{
    store.orders.push(parent);
    const child=add('analysis',base.samples),extra=add('extra',[base.samples[0]]);
    const extraRow=$('#ord-'+extra.id),childUrl=origin+'/sales/api/orders/'+child.id+'/delete';
    await page.goto(origin+'/sales/');await $('.ord').first().waitFor();
    await $('#who').click();await $('[data-n="周明远"]').click();await $('#ord-old').waitFor();
    const remove='[data-act="delete"]',ok=$('#deleteOrder #pbOk'),cancel=$('#deleteOrder #pbCancel');
    assert.equal(await $('#ord-other').count(),0);assert.equal(await $(remove).count(),0);
    for(const [id,reason] of [['locked','已签认 <b>不可删除</b>'],['old','当前工作台版本不支持删除'],['invalid','当前工作台版本不支持删除']]){
      await $('#ord-'+id+' .ord-no').click();assert.ok((await $('#detailBody').innerText()).includes(reason));
      assert.equal(await $('#detailActions '+remove).count(),0);await page.keyboard.press('Escape');
    }
    mode='live';await $('#refreshOrders').click();await $('#ord-root').waitFor();
    const counts=async()=>[Number(await $('#allCount').innerText()),Number(await $('#pendingCount').innerText())];
    const [all,pending]=await counts();
    assert.equal(await $(remove).count(),2);await $('#ord-root .ord-no').click();
    assert.match(await $('#detailBody').innerText(),/删除限制.*不能删除/s);assert.equal(await $('.addition').count(),2);
    await page.keyboard.press('Escape');
    await extraRow.locator(remove).click();assert.ok((await $('#deleteOrder').innerText()).includes(extra.no));
    assert.ok((await $('#deleteOrder').innerText()).includes('不影响原单 '+parent.no));await page.keyboard.press('Escape');
    const row=$('.ord-family[data-parent="root"] .ord-analysis'),query=$('#orderQuery'),stage=$('#orderStage');
    await $('[data-scope=todo]').click();await query.fill(child.no);await stage.selectOption('待发起签认');
    assert.equal(await $('.ord-origin .ord-no').innerText(),parent.no);await fits('子单检索');
    await row.locator(remove).click();assert.equal(await cancel.evaluate(b=>b===document.activeElement),true);
    assert.ok((await $('#deleteOrder').innerText()).includes(child.no));
    assert.ok((await $('#deleteOrder').innerText()).includes('只删除此单，不影响原单 '+parent.no));
    await fits('删除确认');await cancel.click();assert.equal(deletes.length,0);
    await row.locator('.ord-no').click();await $('#detailActions '+remove).click();
    for(const failure of ['conflict','offline','wrong']){
      // Simulate a concurrent issue after the seller opened the dialog.
      if(failure==='conflict')child.sign={version:1};
      mode=failure;await ok.click();await $('#deleteOrder #pbOk:enabled').waitFor();
      assert.match(await $('.entry-error').innerText(),mode==='conflict'?/签认.*不能删除/:/删除结果未确认，请刷新核对本单/);
      if(failure==='conflict')delete child.sign;
      assert.equal(await row.count(),1);
    }
    mode='success';const before=reads;
    const sent=page.waitForRequest(childUrl);
    await ok.evaluate(b=>{b.click();b.click();});await sent;await page.keyboard.press('Escape');
    assert.ok(await ok.isDisabled());release();await $('#deleteOrder').waitFor({state:'detached'});
    assert.equal(deletes.length,4);assert.ok(reads>before);
    for(const req of deletes){
      assert.equal(req.url(),childUrl);assert.equal(req.method(),'POST');
      assert.equal(req.headers()['x-demo-seller'],'2');assert.deepEqual(req.postDataJSON(),{orderNo:child.no});
    }
    assert.equal(await query.inputValue(),child.no);assert.equal(await stage.inputValue(),'待发起签认');
    assert.equal(await $('[data-scope=todo]').getAttribute('aria-pressed'),'true');
    assert.equal(await $('#orderMatches').innerText(),'找到 0 笔订单');assert.deepEqual(await counts(),[all,pending-1]);
    await $('[data-scope=all]').click();await $('#resetOrders').click();
    assert.equal(await $('#ord-root .ord-no').innerText(),parent.no);assert.equal(await $('#ord-'+child.id).count(),0);
    await $('#ord-root .ord-no').click();assert.equal(await $('.addition').count(),1);
    assert.ok((await $('.addition').innerText()).includes(extra.no));await page.keyboard.press('Escape');
    await extraRow.locator(remove).click();await ok.click();await $('#deleteOrder').waitFor({state:'detached'});
    assert.deepEqual(await counts(),[all-1,pending-2]);assert.equal(await extraRow.count(),0);assert.equal(deletes.length,5);
    assert.deepEqual(store.orders.find(o=>o.id===parent.id),{...original,additions:[]});
    assert.deepEqual(store.removedAdditions.map(r=>r.order.id),[child.id,extra.id]);
    console.log('PASS',width,'列表和详情、删除限制、原单保留、拒绝与异常回执、防重、检索及计数');

    await $('[data-sect=new]').click();await $('#list .item[data-id="C04"]').click();await $('[data-mode=fill]').click();
    await $('#kit2').selectOption('分析服务');await $('#typePick button').first().click();await $('#speciesPick button').first().click();
    const count=$('#cnt'),names=$('#names input'),invalid=$('#names [aria-invalid=true]');
    await count.fill('3');assert.equal(await invalid.count(),0);
    await names.nth(0).fill('  Ａｂ-０１ ');await names.nth(1).fill('aB-01');await names.nth(2).fill(' AB-01 ');
    assert.equal(await invalid.count(),3);assert.match(await $('#nameError0').innerText(),/第 2 行重复/);
    assert.match(await $('#nameError1').innerText(),/第 1 行重复/);await fits('重复名称');
    await $('#btnSubmit').click();await $('#names input[data-i="1"]:focus').waitFor();assert.equal(intakes.length,0);
    await names.nth(1).fill('AB-02');assert.equal(await invalid.count(),2);assert.match(await $('#nameError0').innerText(),/第 3 行重复/);
    await count.fill('2');assert.equal(await invalid.count(),0);await count.fill('3');
    await names.nth(2).fill('ＡＢ-02');assert.equal(await invalid.count(),2);
    await names.nth(2).fill('AB-03');assert.equal(await invalid.count(),0);assert.equal(await $('.name-error:visible').count(),0);
    await $('#btnSubmit').click();await $('#done.on').waitFor();assert.equal(intakes.length,1);
    assert.deepEqual(intakes[0].postDataJSON().names,['Ａｂ-０１','AB-02','AB-03']);
    assert.deepEqual(errors,[]);console.log('PASS',width,'代填重名即时提示、提交拦截、增减行、修正后原文登记');
  }finally{
    release();await context.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}
try{for(const width of [1366,375,320])await check(width);}finally{await browser.close();}
