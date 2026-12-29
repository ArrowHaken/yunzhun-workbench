import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function check(width){
  const app=demo({original:true,liveUI:true,financeExamples:false}).listen(0,'127.0.0.1');
  await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  const page=await browser.newPage({viewport:{width,height:810},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6500);
  const $=s=>page.locator(s),statePath='/lab/api/state';
  const state=async()=> (await (await fetch(origin+statePath)).json()).state;
  const records=[41,42,43,44],sid=n=>'entry-TEST-'+n,lid=n=>'ref-TEST-'+n;
  const single=n=>$(`[data-sh-key=demul][data-sh-lib="${lid(n)}"]`);
  const batch=n=>$(`#bcTables [data-bk=demul][data-bl="${lid(n)}"]`);
  const open=async()=>{
    await page.goto(origin+'/lab/');await $('[data-open=lab-PO-1222-03] .oc-open').click();
    await $('.top-prog [data-si="4"]').click();
  };
  const saved=(n,value)=>page.waitForResponse(r=>r.url()===origin+statePath && r.request().method()==='POST' &&
    r.request().postDataJSON()?.state?.LD?.[lid(n)]?.lib?.demul===value);
  try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const lab=await state(),refs=records.map(n=>lab.LIBRARIES.find(l=>l.id===lid(n)).no);
    lab.D[sid(42)].load.kittype2='行内 华大 记录';
    lab.D[sid(43)].load.kittype2='未匹配';
    lab.LD[lid(44)].lib={demul:'历史手填'};
    const seed=await fetch(origin+statePath,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({state:lab,baseState:{rev:lab.rev}})});
    assert.ok(seed.ok);
    await open();
    for(const [i,value] of ['10X','MGI','','历史手填'].entries()){
      const n=records[i];await $(`[data-tab-sid="${sid(n)}"]`).click();assert.equal(await single(n).inputValue(),value);
    }
    await $(`[data-tab-sid="${sid(41)}"]`).click();
    const edited=saved(41,'MGI');await single(41).selectOption('MGI');assert.ok((await edited).ok());
    assert.equal((await state()).LD[lid(42)].lib?.demul,undefined);

    // This stage normally uses the inline library table. Expose its separate batch
    // renderer only in this test page; do not add a new production toolbar action.
    await page.route(/\/lab\/app\.js(?:\?.*)?$/,async route=>{
      const response=await route.fetch(),code=await response.text();
      const marker='function batchTableDialog(sk, proc) {';
      assert.ok(code.includes(marker));
      await route.fulfill({response,body:code.replace(marker,`window.openTestBatch=()=>batchTableDialog('lib'); ${marker}`)});
    },{times:1});
    await open();await page.evaluate(()=>window.openTestBatch());
    for(const [i,value] of ['MGI','MGI','','历史手填'].entries())assert.equal(await batch(records[i]).inputValue(),value);
    const updated=saved(43,'10X');await batch(43).selectOption('10X');await $('#bcDone').click();assert.ok((await updated).ok());
    await $(`[data-tab-sid="${sid(43)}"]`).click();assert.equal(await single(43).inputValue(),'10X');

    await page.goto(origin+'/gridsheet/d/demo');await $('#yzSyncBtn:enabled').waitFor();
    const ready=()=>page.waitForFunction(()=>window.YZ?.currentRevision?.() && /^已保存/.test(document.querySelector('#saveText').textContent.trim()));
    await ready();
    const grid=()=>page.evaluate(refs=>{
      const c=window.YZ_SCHEMA.columns.findIndex(f=>f.key==='demul');
      const rows=refs.map(ref=>Array.from({length:100},(_,i)=>i).find(r=>window.YZ.read(r,0)===ref));
      return {c,rows,values:rows.map(r=>window.YZ.read(r,c))};
    },refs);
    const {c,rows,values}=await grid();assert.deepEqual(values,['MGI','MGI','10X','历史手填']);
    const put=page.waitForResponse(r=>r.request().method()==='PUT' && new URL(r.url()).pathname.endsWith('/workbook'));
    await page.evaluate(([r,c])=>window.YZ.write(r,c,'10X'),[rows[1],c]);assert.ok((await put).ok());await ready();
    const post=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/sync'));
    await $('#yzSyncBtn').click();const result=await (await post).json();
    assert.deepEqual(result.conflicts,[]);assert.equal(result.stats.pushed,1);
    const after=await state();assert.deepEqual(after.LIBRARIES.map(l=>l.no),lab.LIBRARIES.map(l=>l.no));
    const expected=['MGI','10X','10X','历史手填'];
    assert.deepEqual(records.map(n=>after.LD[lid(n)].lib.demul),expected);
    await page.reload();await ready();assert.deepEqual((await grid()).values,expected);
    await open();await $(`[data-tab-sid="${sid(42)}"]`).click();assert.equal(await single(42).inputValue(),'10X');
    assert.deepEqual(errors,[]);console.log('PASS',width,'单录、批填控件、云表按编号带入、人工双向同步与重开');
  }finally{await page.close();app.closeAllConnections();app.close();}
}
try{for(const width of [1366,375])await check(width);}finally{await browser.close();}
