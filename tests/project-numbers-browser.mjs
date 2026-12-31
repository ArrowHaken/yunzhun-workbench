import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const require=createRequire(import.meta.url),{chromium}=require('playwright'),ExcelJS=require('exceljs');
const store=staffFixtures(),opening=store.openingBalances[0],order=store.orders.find(o=>o.customerId===opening.customerId);
Object.assign(opening,{count:1,paid:31000,issued:31000,note:'旧凭据 H-001'});
Object.assign(order,{id:'original-order',legacyNo:order.no,no:'PO-20261212-01'});
const before=structuredClone(store),key='期初-'+opening.customerId,label='期初汇总 · 1 单',signNo=order.sign.snapshot.signNo;

async function verify(page,origin,legacy){
  const $=s=>page.locator(s),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5000);
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(!legacy || url.pathname!=='/staff/api/settlement')return route.continue();
    // 模拟旧接口：期初项目和分配行的 no 仍是客户键，分配行未带历史单数。
    const response=await route.fetch(),json=await response.json();
    for(const r of [...json.rows,...json.rows.flatMap(r=>r.allocations),...json.entries.flatMap(e=>e.allocations)]){
      if(!r.opening)continue;
      r.no=key;delete r.openingLabel;if(r.projectId)delete r.openingCount;
    }
    for(const issue of json.review)issue.ref=issue.ref.replace(label,key);
    return route.fulfill({response,json});
  });
  async function check(table){
    const cell=$(table+' tbody tr').filter({hasText:label}).locator('td:first-child');
    await cell.waitFor();
    assert.match(await cell.innerText(),/2026-11-30/);
    assert.equal(await cell.locator('button').count(),0);
    assert.ok(!(await $(table).textContent()).includes(key));
    const real=$(table+' tbody tr').filter({hasText:order.no}).locator('td:first-child');
    assert.ok((await real.textContent()).includes(signNo));
    if(table!=='.quick-look')assert.equal(await real.locator('button').getAttribute('data-order'),order.id);
  }
  await page.goto(origin+'/staff/#project');await check('.project-cash');
  assert.ok(!(await $('#view').textContent()).includes(key));
  assert.ok((await $('.book-review').textContent()).includes(label+' / HK-1216'));
  const old=$('.project-cash tr').filter({hasText:label});
  await old.locator('[data-account]').click();await check('.quick-look');await $('#mX').click();
  await old.locator('[data-parts]').click();await $('#modal summary').click();
  assert.equal(await $('#modal .modal-h b').innerText(),'分配明细 · '+label);
  assert.ok(!(await $('#modal').textContent()).includes(key));
  assert.equal(await $('#modal [data-order]').count(),0);await $('#mX').click();
  for(const q of [order.no,order.legacyNo,signNo]){
    await $('#pjQ').fill(q.toLowerCase());
    assert.deepEqual(await $('.project-cash [data-order]').allTextContents(),[order.no]);
  }
  await $('#pjQ').fill(key);assert.equal(await $('.project-cash tbody tr').count(),0);
  assert.ok(await $('#bXlsx').isDisabled());await $('#pjQ').fill('期初汇总');
  assert.equal(await $('.project-cash tbody tr').count(),1);
  const result=page.waitForResponse(r=>r.url().endsWith('/projects.xlsx'));await $('#bXlsx').click();
  const response=await result,wb=new ExcelJS.Workbook();assert.ok(response.ok());
  assert.deepEqual(response.request().postDataJSON().ids,[opening.id]);await wb.xlsx.load(await response.body());
  const ws=wb.getWorksheet('项目表');assert.equal(ws.rowCount,2);
  assert.equal(ws.getCell('A2').value,null);assert.ok(ws.getRow(2).values.includes(label));
  await $('#pjQ').clear();await $('#showServiceFields').check();await check('.pjt');
  await $('#pjQ').fill(key);assert.equal(await $('.pjt tbody tr').count(),0);
  await $('#pjQ').fill('H-001');assert.ok((await $('.pjt tbody').innerText()).includes(label));
  await page.goto(origin+'/staff/#summary/client/'+opening.customerId);await check('.account-orders');
  await $('#accountProjects').click();await check('.summary-projects');
  await $('.summary-projects [data-order]').click();await $('#orderInfoTitle').waitFor();
  assert.equal(await $('#oNo').innerText(),order.no);
  assert.deepEqual(errors,[]);
}

const server=demo({accounts:true,persistence:{readStore:()=>store,serial:fn=>fn(),writeStore:()=>assert.fail('不应写入')}}).listen(0,'127.0.0.1');
let browser;
try{
  await once(server,'listening');
  browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
  for(const width of [1366,375]){
    const page=await browser.newPage({viewport:{width,height:850},locale:'zh-CN',reducedMotion:'reduce'});
    try{await verify(page,'http://127.0.0.1:'+server.address().port,width===375);}finally{await page.close();}
    console.log('PASS',width,'项目编号、期初摘要、两种视图、搜索、导出、明细与原单跳转');
  }
  assert.deepEqual(store,before);
}finally{await browser?.close();server.closeAllConnections();server.close();}
