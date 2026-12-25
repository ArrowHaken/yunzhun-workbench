import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function check(width){
  const app=demo({monthly:true,original:true}).listen(0,'127.0.0.1');
  await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port,oid='lab-PO-1223-01';
  const page=await browser.newPage({viewport:{width,height:815},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()]);});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const frame=page.frameLocator('iframe:not([hidden])'),$=s=>frame.locator(s);
  const edit=$('[data-edit-samples]'),dialog=$('dialog.sample-editor'),names=$('.sample-rows input');
  const open=async()=>{await $(`[data-open="${oid}"] .oc-open`).click();await $('.top-prog').waitFor();};
  const stage=async i=>{await $(`.top-prog [data-si="${i}"]`).click();await $(`.top-prog .on[data-si="${i}"]`).waitFor();};
  const shot=async label=>{
    const clipped=await $('html,.pg,.pg-in,.sample-bar,.sample-grid,dialog,.sample-table').evaluateAll(els=>els.filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className));
    assert.deepEqual(clipped,[],label+' overflow: '+clipped);
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+`/samples-${label}-${width}.png`});
  };
  const save=async()=>{
    const post=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/lab/api/state') && r.request().postDataJSON().action==='edit_samples');
    await dialog.locator('[type=submit]').click();const answer=await (await post).json();assert.ok(answer.ok,answer.error);
    await dialog.waitFor({state:'detached'});return answer.state;
  };
  const get=async route=>(await fetch(origin+route)).json();
  try{
    await page.goto(origin+'/console/#/lab-oa');await open();
    const original=await $('.samlist .sl-i').allTextContents();assert.equal(original.length,4);
    await stage(1);await shot('recv');await edit.click();await names.first().waitFor();
    await names.first().fill('管壁-01');await dialog.locator('[aria-label="移除第 2 份样本"]').click();
    await dialog.locator('[data-add]').click();await names.last().fill('管壁-01');
    await dialog.locator('[type=submit]').click();assert.match(await $('[role=alert]:visible').innerText(),/重复/);
    await names.last().fill('管壁-04');await shot('edit');
    const recv=await save(),incoming=recv.SAMPLES.filter(s=>s.oid===oid);
    assert.deepEqual(incoming.map(s=>s.name),['管壁-01',...original.slice(2),'管壁-04']);
    await edit.click();await dialog.locator('input[type=number]').fill('3');await dialog.locator('input[type=number]').press('Enter');
    assert.equal(await names.count(),3);await dialog.locator('[data-cancel]').click();
    assert.match(await $('.sample-bar').innerText(),/4 份/);
    await stage(0);assert.deepEqual(await $('.samlist .sl-i').allTextContents(),original);
    await stage(2);const field=$('input[data-k=kit]');assert.equal(await field.inputValue(),'');
    await field.click();await $('#pickPanel.on .pk-c').first().click();assert.ok(await field.inputValue());
    await field.click();await $('#pickPanel.on .pk-q').click();await stage(1);await stage(2);assert.equal(await field.inputValue(),'');
    const fold=$('[data-fold="分选"]');if(!await fold.evaluate(el=>el.open))await fold.locator('summary').click();
    const pick=method=>$(`.pick[data-k=sort] [data-v="${method}"]`).click();
    for(const method of ['流式分选','磁珠分选']){
      await pick(method);await edit.waitFor();await edit.click();await dialog.waitFor();
      assert.equal(await names.first().inputValue(),'管壁-01');await dialog.locator('[data-cancel]').click();
      await pick('无');assert.equal(await edit.count(),0);
    }
    await pick(width<600?'磁珠分选':'流式分选');await edit.scrollIntoViewIfNeeded();await shot('sort');await edit.click();
    await names.first().fill('本批-A');await dialog.locator('[data-more]').click();await names.last().fill('本批-B');
    await dialog.locator('select').selectOption(incoming[0].id);await shot('outputs');
    const saved=await save(),outputs=saved.SAMPLES.filter(s=>s.oid===oid);
    assert.equal(outputs.length,5);assert.equal(outputs.at(-1).sourceId,incoming[0].id);
    assert.deepEqual(await $('[data-tab-sid]').allTextContents(),outputs.map(s=>s.name));
    await stage(1);assert.deepEqual(await $('.ro-tbl tbody .ro-sn').allTextContents(),incoming.map(s=>s.name));
    await stage(0);assert.deepEqual(await $('.samlist .sl-i').allTextContents(),original);
    await page.reload();await open();await stage(2);assert.equal(await field.inputValue(),'');
    assert.match(await $('.sample-bar').innerText(),/5 份/);await stage(3);assert.equal(await $('[data-tab-sid]').count(),5);
    const photos=(await get('/lab/api/photo-needs')).orders.find(o=>o.id===oid);
    assert.deepEqual(photos.receipts.map(s=>s.name),incoming.map(s=>s.name));assert.equal(photos.sampleCount,5);
    assert.ok(photos.samples.every(s=>s.slots.every(x=>x.stage!=='recv')));
    const recovered=demo({monthly:true,original:true,initialLab:saved}).listen(0,'127.0.0.1');await once(recovered,'listening');
    try{
      const after=await (await fetch('http://127.0.0.1:'+recovered.address().port+'/lab/api/state')).json();
      assert.deepEqual(after.state,saved);
    }finally{recovered.closeAllConnections();recovered.close();}
    await stage(2);await edit.click();page.once('dialog',d=>d.accept());await dialog.locator('[data-reset]').click();
    await dialog.waitFor({state:'detached'});await stage(1);await edit.waitFor();assert.match(await $('.sample-bar').innerText(),/4 份/);
    assert.deepEqual(errors,[]);console.log('PASS',width,'收样、手选清空、两类分选、原单和照片、撤销、重启恢复');
  }catch(e){
    console.error(width,errors,await $('.sample-editor [role=alert],#toast,.sv,.sample-bar').allTextContents());
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+`/samples-error-${width}.png`});throw e;
  }finally{await page.close();app.closeAllConnections();app.close();}
}
try{for(const width of [1366,375])await check(width);}finally{await browser.close();}
