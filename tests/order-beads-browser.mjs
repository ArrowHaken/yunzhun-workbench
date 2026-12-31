import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function check(width){
  const server=demo({original:true,liveUI:true,financeExamples:false}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/lab/api/state';
  const page=await browser.newPage({viewport:{width,height:810},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(6500);
  const $=s=>page.locator(s),single=$('#in_load_beads'),button=$('[data-batch-sk=load]');
  const batch=$('#sheet.batch.on #bcShared select[data-bk=beads][data-bl="__ord__"]');
  const state=async()=>(await (await fetch(url)).json()).state;
  const open=async oid=>{
    await page.goto(origin+'/lab/');await $(`[data-open="${oid}"] .oc-open`).click();
    await $('.top-prog [data-si="3"]').click();
  };
  const both=async value=>{
    assert.equal(await single.inputValue(),value);await button.click();
    assert.equal(await batch.inputValue(),value);await $('#bcDone').click();
    assert.equal(await single.inputValue(),value);
  };
  const save=async()=>{
    await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();
    return state();
  };
  try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    const lab=await state(),exact='lab-PO-1219-02',prefix='lab-PO-1222-03',legacy='lab-PO-1222-04';
    const empty='lab-PO-1222-01',unknown='lab-PO-1220-01',mixed='lab-PO-1228-01',locked='lab-PO-1216-02';
    const kit=lab.ORD[exact].order.kittype,base=lab.ORD[prefix].order.kittype;
    lab.ORD[prefix].order.kittype=base+'+虚构附项';lab.ORD[prefix].load.beads=null;
    lab.D['entry-TEST-46'].load.beads='历史手填';
    lab.ORD[empty].order.kittype='';lab.ORD[unknown].order.kittype='虚构清单外原值';
    delete lab.SAMPLES.find(s=>s.id==='entry-TEST-03').st.load;
    const seed=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({state:lab,baseState:{rev:lab.rev}})});
    assert.ok(seed.ok);

    await open(exact);assert.equal(await single.inputValue(),kit);
    // 批填打开时共用值为空，不能依赖单表先把默认值写进去。
    await single.fill('');await button.click();assert.equal(await batch.inputValue(),kit);
    const other=await page.evaluate(kit=>window.FIELDS.beads.find(v=>v!==kit),kit);
    await batch.selectOption(other);await $('#bcDone').click();assert.equal(await single.inputValue(),other);
    assert.equal((await save()).ORD[exact].load.beads,other);
    await open(exact);await both(other);
    const manual='手填  & <保留> "甲"';
    await single.fill(manual);await both(manual);assert.equal((await save()).ORD[exact].load.beads,manual);

    await open(prefix);await both(base);assert.equal((await save()).ORD[prefix].load.beads,base);
    await open(legacy);await both('历史手填');assert.equal((await save()).ORD[legacy].load.beads,'历史手填');
    await open(empty);await both('');assert.ok(!(await save()).ORD[empty].load?.beads);
    await open(unknown);await both(lab.ORD[unknown].order.kittype);await save();
    await open(locked);await $('.sbody.is-ro').waitFor();
    assert.equal(await single.count(),0);assert.equal(await button.count(),0);
    await open(mixed);await both('');
    const after=await save();
    for(const oid of [locked,mixed])assert.equal(after.ORD[oid].load.beads,lab.ORD[oid].load.beads);
    for(const oid of [exact,prefix,legacy,empty,unknown,mixed,locked])assert.deepEqual(after.ORD[oid].order,lab.ORD[oid].order);
    assert.deepEqual(after.LIBRARIES,lab.LIBRARIES);assert.deepEqual(errors,[]);
    console.log('PASS',width,'上机 beads 单表、批填、手填保存、历史值、空值与只读保护');
  }finally{await page.close();server.closeAllConnections();server.close();}
}
try{for(const width of [1366,375])await check(width);}finally{await browser.close();}
