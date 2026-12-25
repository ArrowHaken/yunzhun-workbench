import {createRequire} from 'node:module';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {demo} from './preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const errors=[];
async function exercise(width){
  const server=demo({lab:true,monthly:true}).listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height:width>400?850:812},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const page=await context.newPage();
  page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message));
  const frame=page.frameLocator('#stage iframe:not([hidden])');
  const button=name=>frame.getByRole('button',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true}).click();
  const json=async path=>{const response=await fetch(base+path);assert.ok(response.ok,path);return response.json();};
  const no='PO-1209-01',endpoint='/lab/api/order-record';
  const record=()=>json(endpoint);
  async function finances(){
    const {items}=await json('/staff/api/settlement/commissions');
    const {rows,allocations}=await json('/staff/api/settlement');
    return {items,project:rows.find(r=>r.orderId===no),allocation:allocations.find(r=>r.orderId===no && r.entryId==='HK-1218')};
  }
  const dialog=frame.locator('dialog.yz-record');
  const rows=frame.locator('tbody tr');
  const shot=async name=>{
    const overflow=await frame.locator('html').evaluate(root=>root.scrollWidth-root.clientWidth);
    assert.ok(overflow<2,`${width} ${name} 溢出 ${overflow}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/${name}-${width}.png`,animations:'disabled'});
  };
  try{
    await page.goto(base+'/console/#/lab-oa');await frame.locator('td.start').first().waitFor();await shot('lab-orders');
    await frame.locator('#query').fill('TEST-03');assert.equal(await rows.count(),1);
    for(const [name,selector] of [['云表','#query'],['台账','#q']]){
      await button(name).click();
      await frame.locator('tbody').filter({hasText:'TEST-04'}).waitFor();
      await frame.locator('#count').filter({hasText:/^2 条|显示 2/}).waitFor();
      assert.equal(await frame.locator(selector).inputValue(),'PO-1228-01');
      assert.equal(await rows.count(),2);assert.match(await rows.first().innerText(),/TEST-03/);
      assert.ok(!page.url().includes('PO-'));
      if(name==='云表'){await button('测序与加测').click();assert.equal(await rows.count(),2);}
      await shot(name==='云表'?'lab-grid':'lab-index');
      await tab('实验工作台');assert.equal(await frame.locator('#query').inputValue(),'TEST-03');
    }
    console.log('PASS',width,'同单两条全部定位、返回保留筛选');
    await frame.locator('#query').fill(no);
    const pending=await finances(),before=await record();
    const {items,project,allocation}=pending;
    assert.equal(items.some(r=>r.orderId===no || r.no===no),false);
    assert.ok(items.some(r=>r.orderId==='PO-1228-01' && r.actualStartedAt && r.status==='pending'));
    assert.equal(project.signedAmount,60000);assert.equal(project.payAllocated,60000);assert.equal(project.commission,0);
    assert.equal(allocation.status,'blocked');assert.equal(allocation.reason,'待入库');
    assert.equal(allocation.actualStartedAt,'');assert.equal(allocation.commission,null);
    assert.equal(await rows.locator('td.start').innerText(),'待入库');
    assert.equal(await button('登记开工日').count(),0);
    const manual=await fetch(base+endpoint,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({id:'lab-'+no,no,action:'start',revision:before.rev,actualStartedAt:'2026-12-05'})});
    assert.equal(manual.status,400);assert.deepEqual(await finances(),pending);assert.deepEqual(await record(),before);
    await button('计划通知 · 第 2 版').click();
    assert.ok(!(await json('/sales/api/orders/'+no)).order.planDelivery.readAt);
    await button('确认已读').click();await dialog.waitFor({state:'detached'});
    await rows.getByText('第 2 版通知已读').waitFor();
    const receipt=(await json('/sales/api/orders/'+no)).order.planDelivery;
    assert.ok(receipt.delivered && receipt.readAt && receipt.readBy==='实验员甲');
    console.log('PASS',width,'待入库回款保留且不进提成队列、拒绝手填不改账、通知显式已读');
    await button('归档').click();await dialog.locator('textarea').fill('客户确认部分结束');
    await dialog.locator('[name=delivered]').fill('仅交付第一期');
    await page.route('**'+endpoint,route=>route.abort('failed'),{times:1});
    await button('确认归档').click();await button('核对最新记录').waitFor();
    assert.equal(await dialog.locator('textarea').inputValue(),'客户确认部分结束');
    assert.equal((await record()).orders[0].arch,undefined);await shot('lab-offline');
    await button('核对最新记录').click();await dialog.locator('[type=submit]:enabled').waitFor();
    const state=await record();
    const concurrent=await fetch(base+endpoint,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({...state.orders[1],action:'archive',revision:state.rev,reason:'另一端提交'})});
    assert.equal(concurrent.status,200);
    await button('确认归档').click();await dialog.getByText(/未提交/).waitFor();
    assert.equal(await dialog.locator('[name=delivered]').inputValue(),'仅交付第一期');
    await button('核对最新记录').click();await dialog.locator('[type=submit]:enabled').waitFor();
    let release,arrived,posts=0;
    const hold=new Promise(r=>{release=r;}),sent=new Promise(r=>{arrived=r;});
    await page.route('**'+endpoint,async route=>{
      if(route.request().method()!=='POST')return route.continue();
      posts++;const response=await route.fetch();arrived();await hold;await route.fulfill({response});
    });
    await dialog.locator('[type=submit]').evaluate(b=>{b.click();b.click();});
    await sent;
    try{
      assert.equal(posts,1);assert.ok(await dialog.isVisible());assert.equal(await frame.locator('#feedback').innerText(),'');
      assert.doesNotMatch(await rows.innerText(),/已归档/);
    }finally{release();}
    await dialog.waitFor({state:'detached'});await page.unroute('**'+endpoint);
    await frame.locator('#feedback').filter({hasText:'已归档'}).waitFor();
    await page.reload();await frame.locator('#query').fill(no);await button('查看归档').click();
    assert.match(await dialog.innerText(),/仅交付第一期/);await shot('lab-archive');
    const data=(await json('/staff/api/settlement')).rows.find(r=>r.no===no);
    assert.equal(data.archiveReason,'客户确认部分结束');assert.equal(data.signedAmount,60000);
    const customer=await json('/customer/api/orders/'+no);assert.doesNotMatch(JSON.stringify(customer),/客户确认部分结束|仅交付第一期|startEvidence/);
    const desk=await page.context().newPage();desk.setDefaultTimeout(4000);desk.on('pageerror',e=>errors.push(e.message));
    await desk.goto(base+'/sales/');await desk.locator('[data-n="销售甲"]').click();await desk.locator('[data-sect="orders"]').click();
    const salesOrder=desk.locator('#ord-'+no);
    await salesOrder.getByRole('button',{name:'查看归档'}).click();
    assert.match(await salesOrder.locator('.ord-follow').innerText(),/客户确认部分结束.*仅交付第一期/);
    assert.match(await desk.locator('#detailBody').innerText(),/客户确认部分结束.*仅交付第一期/s);
    await desk.goto(base+'/staff/#project');await desk.locator('#pjQ').fill(no);
    await desk.locator('.project-cash tr').filter({hasText:no}).filter({hasText:'仅交付第一期'}).waitFor();
    await desk.locator('#showServiceFields').check();await desk.locator('.pjt tr').filter({hasText:no}).filter({hasText:'客户确认部分结束'}).waitFor();
    await desk.close();
    await page.route('**'+endpoint,async route=>{await route.fetch();await route.abort();},{times:1});
    await button('撤销归档').click();await button('核对最新记录').click();
    await dialog.getByText(/未重复提交/).waitFor();assert.ok(await button('撤销归档').isDisabled());
    await button('关闭').click();await button('归档').waitFor();
    assert.equal((await json('/sales/api/orders/'+no)).order.archive,undefined);
    assert.equal((await record()).rev,4);
    console.log('PASS',width,'断网、版本冲突、双击、销售/项目反馈、撤销回执丢失');
  }finally{await page.context().close();server.closeAllConnections();server.close();}
}
try{for(const width of [1366,375])await exercise(width);assert.deepEqual(errors,[]);}
finally{await browser.close();}
