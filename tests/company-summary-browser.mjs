import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const require=createRequire(import.meta.url),{chromium}=require('playwright'),ExcelJS=require('exceljs');
const keys=['actualIncome','paid','issued','tailUnpaid','reserved','availableAdvance'];
const amounts=r=>keys.map(k=>r[k]);
const total=rows=>keys.map(k=>rows.reduce((n,r)=>n+Math.round(r[k]*100),0)/100);
const number=s=>Number(s.replaceAll(',',''));

function example(){
  const s=staffFixtures();
  function company(ids,companyId,company){
    for(const c of s.customers)if(ids.includes(c.id))Object.assign(c,{companyId,company});
    for(const o of s.orders)if(ids.includes(o.customerId))Object.assign(o,{companyId,companyName:company});
  }
  company(['C01','C02'],'co1','海棠医学中心');
  company(['C04'],'co2','海棠医学中心');
  company(['C03','C06'],'U03','示例大学 · 生科院');
  const first=s.orders.find(o=>o.customerId==='C01' && o.signed),second=s.orders.find(o=>o.customerId==='C02');
  first.sign.snapshot.total=30000;second.sign.snapshot.total=7800;
  s.projects[first.id]={discount:2000,discountReason:'协议减款'};
  s.orders.push({...first,id:'void',no:'PO-VOID',voided:true},{...first,id:'cancel',no:'PO-CANCEL',cancelled:true});
  s.payments=s.payments.filter(e=>e.customerId!=='C02');
  s.payments.push({id:'HK-A',customerId:'C01',at:'2026-12-10',amount:10000,by:'内勤'});
  s.collectionTransfers=s.collectionTransfers.filter(e=>e.customerId!=='C02');
  s.advances=s.advances.filter(e=>e.customerId!=='C01');
  s.invoiceDocs=s.invoiceDocs.filter(e=>e.customerId!=='C01');
  s.invoiceDocs.find(e=>e.customerId==='C02').amount=7800;
  s.invoiceDocs.find(e=>e.customerId==='C05').amount=3600.25;
  // 两个未关联客户即使与已建档单位同名，也不能按名称合并。
  for(const id of ['C08','C09'])s.customers.push({id,name:'未关联'+id,company:'海棠医学中心'});
  s.orders.push({...first,id:'unlinked',no:'PO-UNLINKED',companyId:'',customerId:'C08',
    sign:{signedAt:'2026-12-06',snapshot:{total:1530.25,serviceType:'普通测序'}}});
  return s;
}

async function verify(page,origin,book,width){
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5500);
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await page.goto(origin+'/console/#/staff-desk');
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const unit=key=>$(`[data-org-key="${key}"]`),rows=$('.account-units tbody tr'),header=$('.unit-balance .account-path');
  const summary=async()=> (await $('.unit-balance .summary b').allTextContents()).map(number);
  const company=key=>book.companies.find(r=>r.orgKey===key);
  const rowAmounts=async row=>(await row.locator('td.cash').evaluateAll(cells=>cells.map(td=>td.firstChild.textContent))).map(s=>
    ['已结清','无需再付','暂无签单'].includes(s)?0:number(s));
  async function layout(){
    const overflow=await $('#view').evaluate(view=>[view,...view.querySelectorAll('.unit-balance,.unit-balance .summary .s span,.account-units .bookscroll,.account-units td')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],`${width}px 横向溢出 ${JSON.stringify(overflow)}`);
    assert.deepEqual(errors,[]);
  }
  await $('#bookGroup').selectOption('companies');await header.waitFor();
  assert.equal(await rows.count(),book.companies.length);
  assert.deepEqual(await summary(),amounts(book.totals));
  assert.match(await header.innerText(),/5 家单位.*2 户单位待核[\s\S]*9 位客户 · 18 单/);
  assert.deepEqual(await $('.account-quick [data-post]').allTextContents(),['开票','记回款']);
  assert.ok(await $('#openInvoiceImport').isVisible());
  for(const r of book.companies){
    assert.deepEqual(await rowAmounts(unit(r.orgKey)),amounts(r),r.orgKey);
    assert.equal(await unit(r.orgKey).locator('td').nth(1).textContent(),r.count+' 单');
  }
  const hai=[35800,10000,7800,25800,0,0];
  assert.deepEqual(await rowAmounts(unit('org:co1')),hai);
  assert.deepEqual(await rowAmounts(unit('org:U07')),[40800,36000,40800,4800,0,0]);
  assert.equal(await unit('org:U07').locator('td').nth(1).textContent(),'9 单');
  assert.deepEqual(await rowAmounts(unit('org:U03')),[19800,10000,7600,5800,4000,2000]);
  assert.deepEqual(await rowAmounts(unit('org:U05')),[3200,3200,3600.25,0,0,1800]);
  assert.match(await unit('org:U05').innerText(),/含预开 400.25/);
  assert.match(await unit('single:C09').innerText(),/暂无签单/);
  assert.equal(company('single:C08').actualIncome,1530.25);await layout();
  for(const [status,match] of [['paid',r=>r.count && !r.bookUnpaid],['reserve',r=>r.reserved],['advance',r=>r.advanceBalance],
    ['due',r=>r.tailUnpaid],['unpaid',r=>r.invoicedUnpaid]]){
    const matches=book.companies.filter(match);await $('#bookStatus').selectOption(status);
    assert.deepEqual(await rows.evaluateAll(rs=>rs.map(r=>r.dataset.orgKey)),matches.map(r=>r.orgKey));
    assert.deepEqual(await summary(),total(matches));
  }
  await $('#bookClear').click();await $('#bookQ').fill('海棠医学中心');assert.equal(await rows.count(),4);
  await $('#bookQ').fill('co2');await $('#accountAudit').click();
  assert.deepEqual(await summary(),[12600,12600,0,0,0,0]);
  assert.match(await $('.balance-facts').textContent(),/云准实收8,000.00 元代收待转回4,600.00 元/);
  await $('#bookQ').fill('陈老师');await $('#bookStatus').selectOption('due');
  assert.equal(await rows.count(),1);assert.deepEqual(await summary(),hai);
  await unit('org:co1').locator('.account-post button').click();await $('#backUnits').waitFor();
  assert.match(await header.innerText(),/海棠医学中心[\s\S]*2 位客户 · 2 单/);
  assert.deepEqual(await summary(),hai);assert.equal(await rows.count(),2);
  assert.deepEqual(await rowAmounts(rows.filter({hasText:'陈老师'})),[28000,10000,0,18000,0,0]);
  assert.deepEqual(await rowAmounts(rows.filter({hasText:'林老师'})),[7800,0,7800,7800,0,0]);
  await layout();await $('#accountAudit').click();await layout();
  await $('#bookStatus').selectOption('unpaid');assert.deepEqual(await summary(),[7800,0,7800,7800,0,0]);
  await $('#bookQ').fill('不匹配');assert.deepEqual(await summary(),[0,0,0,0,0,0]);
  await $('#bookClear').click();assert.deepEqual(await summary(),hai);assert.equal(await rows.count(),2);
  await $('[data-client="C01"]').click();await $('#backAccounts').click();assert.deepEqual(await summary(),hai);
  await rows.first().locator('[data-projects]').click();await $('#backSummary').click();await $('#backUnits').waitFor();
  assert.deepEqual(await summary(),hai);
  assert.equal(await $('[data-post="advance"]').count(),0);
  for(const action of ['payment','invoice']){
    await $(`.account-units [data-customer="C02"][data-post="${action}"]`).click();
    assert.equal(await $('#bkCustomer').inputValue(),'C02');await $('#mX').click();
  }
  await $('#backUnits').click();assert.equal(await $('#bookQ').inputValue(),'陈老师');
  assert.equal(await $('#bookStatus').inputValue(),'due');assert.equal(await $('#accountAudit').getAttribute('aria-expanded'),'true');
  assert.deepEqual(await summary(),hai);assert.equal(await rows.count(),1);
  assert.ok(await unit('org:co1').locator('.account-post button').evaluate(b=>b===document.activeElement));
  await $('#bookClear').click();await unit('org:U07').locator('td:first-child button').click();
  assert.match(await header.innerText(),/9 单/);await $('[data-projects]').click();
  assert.match(await $('.summary-projects').innerText(),/期初汇总 · 8 单/);await $('#backSummary').click();await $('#backUnits').waitFor();
  assert.deepEqual(await summary(),[40800,36000,40800,4800,0,0]);await layout();
  console.log('PASS',width,'单位累计净额、期初单数、同名隔离、筛选合计、客户核对、原单返回和快捷操作');
}

const store=example(),before=structuredClone(store);
const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:()=>assert.fail('浏览对账不应写入账本')}}).listen(0,'127.0.0.1');
await once(server,'listening');const origin=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
  const book=await (await fetch(origin+'/staff/api/settlement')).json();assert.equal(book.ok,true);
  const xlsx=new ExcelJS.Workbook();await xlsx.xlsx.load(Buffer.from(await (await fetch(origin+'/staff/api/settlement/export.xlsx')).arrayBuffer()));
  const ws=xlsx.getWorksheet('单位总表'),col=label=>ws.getRow(1).values.indexOf(label);
  const row=ws.getRows(2,ws.rowCount-1).find(r=>r.getCell(col('单位编号')).value==='co1');
  assert.deepEqual(['订单数','应收','已结算','开票总额','还需支付'].map(label=>row.getCell(col(label)).value),[2,35800,10000,7800,25800]);
  browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
  for(const width of [1366,375,1024,900,320]){
    const page=await browser.newPage({viewport:{width,height:width>860?860:812},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
    try{await verify(page,origin,book,width);}finally{await page.close();}
  }
  assert.deepEqual(store,before);
}finally{await browser?.close();server.closeAllConnections();server.close();}
