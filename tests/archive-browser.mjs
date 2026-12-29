import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const image=await require('sharp')({create:{width:60,height:40,channels:3,background:'#609594'}}).png().toBuffer();
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const screenshot=async (page,name)=>{
  if(process.env.SHOTS)await page.screenshot({animations:'disabled',path:`${process.env.SHOTS}/archive-${name}-${page.viewportSize().width}.png`});
};
async function check(width){
  const app=demo({original:true,liveUI:true}).listen(0,'127.0.0.1');await once(app,'listening');
  const root='http://127.0.0.1:'+app.address().port;
  const page=await browser.newPage({viewport:{width,height:880},locale:'zh-CN'});
  const errors=[];
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.copied=s;}}}));
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)errors.push([r.url(),r.status()]);});
  page.setDefaultTimeout(6200);
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const panel=$('dialog.yz-library-archive'),close=async()=>{await panel.locator('[data-close]').click();await panel.waitFor({state:'detached'});};
  const json=async path=>{const r=await fetch(root+path);assert.equal(r.status,200);return r.json();};
  const ref='CFX260007',other='CFX260008',no='PO-20261216-02';
  const row=$(`.ocord-row[data-open="lab-PO-1216-02"]`),target=$(`#tbody tr[data-ref="${ref}"]`);
  const back=async()=>{await page.locator('#backToOrder').click();await row.waitFor();};
  try{
    await page.goto(root+'/console/#/lab-oa');
    await $('#orderQuery').fill(no);
    await row.locator('[data-related=index-ledger]').click();
    await target.waitFor();assert.equal(await $('#tbody tr').count(),2);
    assert.equal(await $('.views button').filter({hasText:'OA 订单'}).count(),0);
    const sibling=$(`#tbody tr[data-ref="${other}"]`);
    const company=sibling.locator('.vendor select');
    const names=['诺禾','瑞普基因','海普洛斯 · 华大'];
    assert.deepEqual(await company.locator('option').allTextContents(),['选择公司',...names]);
    assert.match(await sibling.locator('.vendor').innerText(),/云岚数据/);
    await company.selectOption('诺禾');
    await sibling.locator('.vendor small').waitFor({state:'detached'});
    assert.deepEqual((await json('/register/api/library-archive?orderNo='+no)).rows.map(r=>[r.plannedVendor,r.sent]),[['云岚数据',0],['诺禾',0]]);
    assert.equal(await $('#sentCount').isHidden(),true);
    await $('[data-view=wait]').click();await $('#tabs [data-company=nuohe]').click();
    await sibling.waitFor();assert.equal(await $('#tbody tr').count(),1);
    await sibling.locator('input').check();assert.ok(await $('#markSent').isEnabled());
    assert.ok(await $('#batchSplit').isEnabled());assert.ok(await $('#markCancel').isHidden());
    await $('#copyForm').click();
    const form=await $('body').evaluate(()=>window.copied.split('\t'));
    assert.equal(form.length,19);assert.equal(form[5],other);assert.equal(form[11],'80');
    await $('#clearSel').click();await $('#tabs [data-company=pending]').click();
    assert.equal(await $('#tbody tr').count(),1);await target.waitFor();
    await $('#tabs [data-company=all]').click();await $('[data-view=all]').click();
    for(const [i,amount] of [12,18].entries()){
      await target.locator('.dispatch').click();await $('#dispatchVendor').selectOption(names[i]);
      await $('#dispatchAmount').fill(String(amount));await $('#dispatchSubmit').click();
      await target.locator('summary').filter({hasText:`${i+1} 批`}).waitFor();
    }
    await $('[data-view=sent]').click();assert.equal(await $('#tbody tr').count(),2);
    for(const [id,n] of [['nuohe','12'],['ruipu','18']]){
      await $(`#tabs [data-company=${id}]`).click();assert.equal(await $('#tbody tr').count(),1);
      assert.equal(await target.locator('.g b').textContent(),n);
    }
    await $('[data-view=all]').click();assert.equal(await target.locator('.g b').textContent(),'50');
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await screenshot(page,'combined');
    await back();await row.locator('[data-related=gridsheet]').click();
    await $('#yzFltCnt').filter({hasText:'2 / 47 行'}).waitFor();
    await $('[data-sheet-id="sheet-seq"]').first().click();await $('#yzFindReport').click();
    const cell=$(`.yz-report-link[data-ref="${ref}"]`);
    await cell.waitFor();assert.match(await cell.getAttribute('title'),/已送 30 G，剩余 50 G/);
    assert.equal(await $('.yz-report-link:visible').count(),2);
    await screenshot(page,'filter');await cell.click();
    await panel.locator('[data-new]').click();
    await panel.locator('[name=all]').check();
    assert.equal(await panel.locator('[name=vendor]').inputValue(),'');
    await panel.locator('[name=vendor]').fill('诺禾');
    await panel.locator('[name=externalNo]').fill('Q-123');
    for(const [i,id] of [ref,other].entries()){
      if(i)await panel.locator('[data-add]').click();
      const line=panel.locator('.la-field').nth(i);
      await line.locator('select').selectOption(id);
      await line.locator('[name=fieldName]').fill('回执号');
      await line.locator('[name=fieldValue]').fill('号码'+id);
    }
    await panel.locator('[data-library-file]').setInputFiles([
      {name:'原件.csv',mimeType:'text/csv',buffer:Buffer.from('id,code\nL1,123\n')},
      {name:'配图.png',mimeType:'image/png',buffer:image}
    ]);
    await panel.locator('[name=fileRef]').last().selectOption(other);
    await panel.locator('button[type=submit]').click();
    await panel.locator('article').filter({hasText:'Q-123'}).waitFor();
    assert.equal(await panel.locator('article img').count(),0);
    assert.ok(!(await panel.locator('article').innerText()).includes('号码'+other));
    await close();await cell.filter({hasText:'1 份'}).waitFor();
    await back();await row.locator('[data-related=library-archive]').click();
    await panel.locator('article img').waitFor();
    await panel.locator('article img').evaluate(el=>el.decode());
    assert.match(await panel.innerText(),/号码CFX260007/);assert.match(await panel.innerText(),/号码CFX260008/);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));await screenshot(page,'order');await close();
    await row.locator('[data-related=index-ledger]').click();await target.locator('.oa-report button').filter({hasText:'查看报告'}).click();
    await panel.locator('article').waitFor();assert.equal(await panel.locator('article img').count(),0);await close();
    await screenshot(page,'ledger');
    await page.goto(root+'/console/#/gridsheet/qc');
    await $('#yzQc [data-pending]').click();
    assert.equal(await page.locator('#tab-mail-archive').count(),0);
    assert.ok(await page.locator('#backToOrder').isHidden());
    const mail=frame.frameLocator('.qc-mail iframe'),m=s=>mail.locator(s);
    const query=mail.getByRole('searchbox',{name:'搜索邮件档案'});
    await query.fill(other);await m('[data-status=linked]').click();
    await m('#rows .subject').filter({hasText:'Q-123'}).click();
    await m('#detail').filter({hasText:other}).waitFor();
    await page.locator('#tab-lab-oa').click();await row.waitFor();
    assert.equal(await $('#orderQuery').inputValue(),no);
    await page.locator('#tab-gridsheet').click();
    await m('#detail').filter({hasText:other}).waitFor();
    await m('#close').click();
    assert.equal(await query.inputValue(),other);
    assert.equal(await m('[data-status=linked]').getAttribute('aria-pressed'),'true');
    assert.equal(await m('#rows .subject').innerText(),'Q-123');
    const docs=await json('/register/api/library-archive?orderNo='+no);
    assert.deepEqual(docs,await json('/gridsheet/api/library-archive?orderNo='+no));
    assert.deepEqual(docs,await json('/lab/api/library-archive?orderNo='+no));
    assert.equal(docs.reports.length,1);assert.deepEqual(docs.rows.map(r=>r.reportCount),[1,1]);
    const source=docs.reports[0].files[0];assert.equal(await (await fetch(root+'/lab/api/library-archive?file='+source.id)).text(),'id,code\nL1,123\n');
    assert.ok(!(await fetch(root+'/customer/api/library-archive?file='+source.id)).ok);
    assert.equal((await json('/register/api/register-state')).revision,0);
    // Recreate the broken hosted page without any injected catalogue.
    await page.route('**/register/',async route=>{
      const response=await route.fetch(),html=await response.text();
      const a=html.indexOf('const VENDORS = '),b=html.indexOf('const $ = s => document.querySelector(s);');
      assert.ok(a>0 && b>a);await route.fulfill({response,body:html.slice(0,a)+'/*__EXISTING_CATALOGUE__*/\n'+html.slice(b)});
    });
    await page.goto(root+'/register/');await page.locator(`#tbody tr[data-ref="${other}"] .oa-report button`).filter({hasText:'查看报告'}).click();
    await page.locator('dialog.yz-library-archive article img').evaluate(el=>el.decode());
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'按单定位、三公司归类、跨公司分批、同单不串行、模板复制、报告和无目录回退');
  }catch(e){await screenshot(page,'error');console.error(errors);throw e;}
  finally{await page.close();app.closeAllConnections();app.close();}
}
async function checkSelection(width){
  const app=demo({original:true,liveUI:true}).listen(0,'127.0.0.1');await once(app,'listening');
  const root='http://127.0.0.1:'+app.address().port+'/register/';
  const page=await browser.newPage({viewport:{width,height:820},locale:'zh-CN'});
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(['POST','PUT'].includes(r.method()))writes.push(r.postDataJSON());});
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.copied=s;}}}));
  page.setDefaultTimeout(5500);
  const $=s=>page.locator(s),ref='CFX260008',unknown='CFX260007',refs=[ref,'H900001','H900002'];
  const choose=async names=>{for(const name of names)await page.getByRole('checkbox',{name:'选择 '+name,exact:true}).check();};
  const get=async name=>(await fetch(root+'api/'+name)).json();
  const quantities=()=>page.evaluate(()=>window.copied.split('\n').map(line=>line.split('\t')[11]));
  const order=async id=>(await get('library-archive')).rows.find(r=>r.ref===id);
  try{
    await page.goto(root);await $('#tabs [data-company=all]').click();
    await $(`tr[data-ref="${ref}"] select`).selectOption('诺禾');
    await $(`tr[data-ref="${ref}"] .vendor small`).waitFor({state:'detached'});
    await choose([ref,unknown]);await $('#markSent').click();
    assert.ok(await $('#batchOk').isDisabled());await $('#batchVendor').selectOption('诺禾');
    await $('#batchCopy').click();assert.deepEqual(await quantities(),['80','80']);
    await $('#batchNo').click();await $('#clearSel').click();
    await choose(refs);
    assert.equal(await $('#copyForm').innerText(),'复制送测单');
    assert.ok(await $('#markCancel').isHidden());
    for(const id of ['copyForm','batchSplit','markSent']){
      const button=$('#'+id);assert.ok(await button.isEnabled());
      assert.ok(await button.evaluate(b=>b.getBoundingClientRect().right<=innerWidth && b.scrollWidth<=b.clientWidth+1));
    }
    await screenshot(page,'mixed');await $('#copyForm').click();
    assert.deepEqual(await quantities(),['80','100','100']);
    await $('#batchSplit').click();await $('#batchG').fill('85');
    assert.ok(await $('#batchOk').isDisabled());assert.match(await $('#batchError').innerText(),/CFX260008 仅剩 80 G/);
    await $('#batchG').fill('20');assert.equal(await $('#batchHint').innerText(),'本次合计 60 G');
    assert.deepEqual(await $('#batchRows td:last-child').allTextContents(),['60 G','80 G','80 G']);
    await screenshot(page,'split');await $('#batchCopy').click();assert.deepEqual(await quantities(),['20','20','20']);
    assert.equal(writes.length,1,'两次复制都不写入');assert.equal(writes[0].action,'setVendor');
    await $('#batchOk').click();await $(`tr[data-ref="${ref}"] .g b`).filter({hasText:/^60$/}).waitFor();
    assert.equal(writes.length,3);assert.equal(writes[1].action,'dispatchBatch');assert.equal(writes[1].items.length,1);
    assert.deepEqual(Object.keys(writes[2].data.status),['诺禾|H900001','诺禾|H900002']);
    assert.deepEqual((await get('register-state')).data.extra.map(r=>r.g0),[80,80]);
    await $('#tabs [data-company=nuohe]').click();await choose(refs);
    await $('#markSent').click();assert.equal(await $('#batchHint').innerText(),'本次合计 220 G');
    await $('#batchNo').click();assert.equal(await $('#tbody .sel').count(),3);
    await $('#markSent').click();await $('#batchOk').click();
    await $(`tr[data-ref="${ref}"]`).waitFor({state:'detached'});
    assert.equal((await get('register-state')).revision,2);
    assert.deepEqual((await order(ref)).batches.map(b=>b.amount),[20,60]);
    await $('[data-view=sent]').click();assert.equal(await $('#tbody tr').count(),6);
    await $('#selAll').click();assert.ok(await $('#markSent').isHidden());
    await $('[data-view=wait]').click();await $('#tabs [data-company=all]').click();
    await choose([unknown,'H900003']);assert.equal(await $('#copyForm').innerText(),'复制台账');
    const before=writes.length;
    await page.route('**/register/api/register-state',async r=>{
      const response=await r.fetch(),state=await response.json();
      await r.fulfill({json:{...state,revision:state.revision+1}});
    },{times:1});
    await $('#markSent').click();await $('#batchVendor').selectOption('诺禾');await $('#batchOk').click();
    await $('#batchError').filter({hasText:'本次未提交'}).waitFor();assert.equal(writes.length,before);
    await $('#batchNo').click();await $('#actions').waitFor({state:'hidden'});
    await $('#syncStatus').filter({hasText:'本机版本 2'}).waitFor();
    await $(`tr[data-ref="${unknown}"] .dispatch:enabled`).waitFor();await choose([unknown,'H900003']);
    await $('#batchSplit').click();await $('#batchG').fill('10');assert.ok(await $('#batchOk').isDisabled());
    await $('#batchVendor').selectOption('瑞普基因');assert.ok(await $('#batchCopy').isHidden());
    await page.route('**/register/api/register-state',r=>r.request().method()==='PUT'?r.abort():r.continue());
    await $('#batchOk').click();await $('#batchError').filter({hasText:'订单文库 1 条已登记，原目录 1 条回执未确认'}).waitFor();
    assert.ok(await $('#batchOk').isDisabled());await $('#batchNo').click();
    await $(`tr[data-ref="${unknown}"] .g b`).filter({hasText:'70'}).waitFor();
    assert.equal((await order(unknown)).plannedVendor,'云岚数据');
    assert.equal((await get('register-state')).revision,2);assert.equal(await $('#tbody .sel').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'混选复制、超量拦截、本批复制、余量送完、待选公司、分组断网核对');
  }catch(e){await screenshot(page,'mixed-error');console.error(errors);throw e;}
  finally{await page.close();app.closeAllConnections();app.close();}
}
try{
  for(const width of [1366,375,320])await checkSelection(width);
  for(const width of [1366,375])await check(width);
}finally{await browser.close();}
