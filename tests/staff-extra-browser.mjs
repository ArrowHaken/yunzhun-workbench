import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {client,preparePlan} from './feedback-flow.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
async function check(browser,width){
  let store;
  const server=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,api=client(origin),errors=[],posts=[];
  const page=await browser.newPage({viewport:{width,height:width>800?880:740},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    isMobile:width<600,hasTouch:width<600,reducedMotion:'reduce'});
  const $=selector=>page.locator(selector);
  page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  async function fit(){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.top,.order-actions,.modal-in,.modal-b,.modal-f,.extra-row,.extra-total,.detail-records')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(spill,[]);assert.deepEqual(errors,[]);
  }
  try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const {customer}=await api('/sales/api/ct/customer',{name:'加测老师',company:'测试单位',pending:true});
    const {id}=await api('/sales/api/intake',{requestId:crypto.randomUUID(),customerId:customer.id,kit:'常规服务',seq:true,
      names:['样本甲','样本乙'],count:2,unitPrice:'1000',agent:'联系人',send:'2026-12-24',phone:'00000000000',parts:[{name:'主库',amount:'100',unit:'G'}]});
    const {token}=await api('/customer/api/lookup',{code:customer.code});
    const {orderId,orderNo}=await api('/customer/api/intake/confirm',{id},{'x-view-token':token});
    await preparePlan(api,orderId,[2,1]);
    const path='/staff/api/orders/'+orderId,original=structuredClone(store.orders.find(o=>o.id===orderId));
    const {serviceSamples}= (await api(path)).order;
    assert.equal(serviceSamples.length,3);
    const selected=serviceSamples.filter(s=>s.sourceId===serviceSamples[0].sourceId);
    assert.equal(selected.length,2);
    await page.route(origin+path+'/add-service',async route=>{
      posts.push(route.request().postDataJSON());
      // 首次已经记账但未收到回执，原样重试不能再生成一张子单。
      if(posts.length===1){
        const response=await route.fetch();assert.equal(response.status(),200,await response.text());
        return route.fulfill({status:502,json:{ok:false,error:'回执丢失'}});
      }
      await route.continue();
    });
    await page.goto(origin+'/staff/#orders');
    const open=oid=>$(`.otb tr[data-order="${oid}"] button`).click();
    await open(orderId);await $('#bAddTest').click();await fit();
    assert.equal(await $('[data-pick-sample]').count(),3);assert.equal(await $('[data-amount]:disabled').count(),3);
    await $('#bkSave').click();assert.match(await $('#bkError').innerText(),/请选择/);
    await $('#addAll').check();assert.equal(await $('[data-amount]:enabled').count(),3);
    await $('#addAll').uncheck();await $('#mCancel').click();assert.equal(posts.length,0);
    await $('#bAddTest').click();await $('#addUnit').selectOption('M');await $('#addPrice').fill('15.50');
    const indexes=selected.map(s=>serviceSamples.indexOf(s));
    for(const i of indexes){
      assert.ok((await $('#addSamples .extra-row').nth(i).innerText()).includes(serviceSamples[i].ref));
      await $('[data-pick-sample]').nth(i).check();
    }
    const a=$('[data-amount]').nth(indexes[0]),b=$('[data-amount]').nth(indexes[1]);
    await a.fill('10.025');await b.fill('1.0005');await $('#bkSave').click();
    assert.match(await $('#bkError').innerText(),/各编号/);assert.equal(posts.length,0);
    await b.fill('1.005');await $('#addPrice').fill('0');await $('#bkSave').click();
    assert.match(await $('#bkError').innerText(),/单价/);assert.equal(posts.length,0);
    await $('#addPrice').fill('15.50');await $('[data-pick-sample]').nth(indexes[1]).uncheck();
    assert.equal(await $('#addQuantity').innerText(),'合计 10.025 M');assert.ok(await b.isDisabled());
    await $('[data-pick-sample]').nth(indexes[1]).check();await $('#addRemark').fill('第二批 <b>加测</b>');
    assert.equal(await $('#addQuantity').innerText(),'合计 11.03 M');assert.equal(await $('#addCost').innerText(),'金额 170.97 元');await fit();
    await $('#bkSave').click();await $('#bkError').filter({hasText:'回执丢失'}).waitFor();
    await $('#bkSave').click();await $('#moneyForm').waitFor({state:'detached'});
    assert.equal(posts.length,2);assert.deepEqual(posts[0],posts[1]);
    assert.deepEqual(posts[0],{orderNo,kind:'extra',requestId:posts[0].requestId,sampleIds:selected.map(s=>s.id),
      amounts:selected.map((s,i)=>({id:s.id,quantity:[10.025,1.005][i]})),quantity:11.03,unit:'M',unitPrice:'15.50',remark:'第二批 <b>加测</b>'});
    const {additions,...parent}=store.orders.find(o=>o.id===orderId);assert.deepEqual(parent,original);assert.equal(additions.length,1);
    const children=store.orders.filter(o=>o.parentOrderId===orderId);assert.equal(children.length,1);
    const child=children[0];assert.equal(child.serviceItems[0].total,170.97);assert.equal(child.salesId,parent.salesId);assert.ok(!child.sign);
    await $('.detail-records').filter({hasText:child.no}).waitFor();assert.match(await $('.detail-records').innerText(),/10\.025M.*1\.005M.*170\.97.*<b>加测<\/b>/s);
    await fit();await $('#bBack').click();await open(child.id);await $('#orderInfoTitle').waitFor();
    assert.equal(await $('#bAddTest').count(),0);assert.match(await $('.detail').innerText(),/原单号[\s\S]*11\.03 M[\s\S]*170\.97/);await fit();
    for(const override of [{serviceSamples:[]},{archive:{at:'2026-12-24'}},{voided:true},{parentOrderId:'parent'},{sign:{revokedAt:'2026-12-24'}}]){
      await $('#bBack').click();await page.route(origin+path,async route=>route.fulfill({json:{ok:true,order:{...original,serviceSamples,...override}}}),{times:1});
      await open(orderId);await $('#orderInfoTitle').waitFor();assert.equal(await $('#bAddTest').count(),0);
    }
    const added=await api('/sales/api/orders/'+orderId+'/add-service',{kind:'analysis',orderNo,requestId:crypto.randomUUID(),
      sampleIds:serviceSamples.map(s=>s.id),unitPrice:'300'});
    await $('#bBack').click();
    await $(`tr[data-order="${orderId}"] + tr.analysis-row[data-order="${added.orderId}"]`).waitFor();
    await $('#fQ').fill(added.orderNo);await $('.otb tbody tr:last-child:nth-child(2)').filter({hasText:added.orderNo}).waitFor();
    await open(added.orderId);await $('#orderInfoTitle').waitFor();assert.equal(await $('#orderProgressTitle').count(),0);
    await page.goto(origin+'/customer/?code='+encodeURIComponent(customer.code));
    await $(`.ord[data-open="${orderId}"]`).filter({hasText:'追加分析'}).waitFor();
    assert.equal(await $('.ord[data-open]').count(),2);assert.equal(await $(`.ord[data-open="${added.orderId}"]`).count(),0);
    await fit();
    assert.deepEqual(errors,[]);console.log('PASS',width,'内勤收费加测金额、重试、子单与无效入口，内勤与客户追加分析归原单',server.address().port);
  }finally{await page.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{for(const width of [1366,375,320])await check(browser,width);}finally{await browser.close();}
