// 每个视口使用独立的原版内存实例，计划变更走销售接口，不写共享预览。
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const oid='lab-PO-1222-04';
const originals=['NL-07-1','NL-07-2','NL-07-3'];
const names=['NL-07-1-1','NL-07-1-2','NL-07-3'];
const rows=state=>state.SAMPLES.filter(s=>s.oid===oid);
const identity=state=>rows(state).map(({st,at,...rest})=>rest);
const libs=state=>state.LIBRARIES.filter(l=>rows(state).some(s=>s.id===l.sid));

async function check(width){
  const server=demo({original:true,monthly:true}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height:850},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
  const errors=[],writes=[];
  context.setDefaultTimeout(6500);
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST' && r.url()===origin+'/lab/api/state')writes.push(r.postDataJSON());});
  async function api(path,body){
    const res=await fetch(origin+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-demo-seller':'2'},
      body:body && JSON.stringify(body)});
    const json=await res.json();assert.ok(res.ok && json.ok,`${path}: ${res.status} ${json.error}`);return json;
  }
  const state=async()=>(await api('/lab/api/state')).state;
  const sales=async()=>(await api('/sales/api/orders')).orders.find(o=>o.id===oid);
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const open=()=>$(`[data-open="${oid}"] .oc-open`).click();
  const stage=i=>$(`.top-prog [data-si="${i}"]`).click();
  const fromOutsource=no=>$('body').evaluate((_,no)=>parent.postMessage({type:'yunzhun-open-order',target:'lab-oa',no,refs:[]},location.origin),no);
  const tabs=$('.sample-rail [data-tab-sid]'),active=$('.sample-rail [data-tab-sid].on');
  const pick=value=>$(`.pick[data-k=qc2] [data-v="${value}"]`).click();
  const save=async()=>{await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();};
  const noOldControls=async selector=>{
    assert.doesNotMatch(await $(selector).innerText(),/是否上机|上机次数|按计划需要拆管/);
    assert.equal(await $(selector).locator('[data-field=execn],[data-field=onmachine],[data-exec-count],[data-split-plan],[data-batch-exec]').count(),0);
  };
  const submit=async()=>{
    await $('[data-donestage]').click();await $('#sheet.on #shOk').click();
    await $('#toast.on').filter({hasText:'已确认 3 个样品的上机'}).waitFor();
  };
  try {
    const {code,samples,qc}=await sales(),path='/sales/api/orders/'+oid;
    assert.deepEqual(samples.map(s=>s.name),originals);
    await api(path+'/report-sent',{code});
    const beforePlan=await api('/lab/api/state');
    const plan=(counts,revision)=>api(path+'/load-plan',{code,revision,samples:samples.map(({name},i)=>({name,execCount:counts[i]}))});
    await page.clock.install({time:new Date('2026-12-25T08:00:00Z')});
    await page.goto(origin+'/console/#/lab-oa');
    await $('[data-open="lab-PO-1222-01"] .oc-open').click();await stage(1);
    assert.equal(await $('[data-field=recvimg]').getAttribute('data-required'),'0');
    assert.equal(await $('[data-field=recvimg] .pbtn2').innerText(),'上传照片');
    await save();await $('#railBack').click();await open();
    const syncPlan=async(counts,revision)=>{
      await plan(counts,revision);
      const fetched=page.waitForResponse(r=>r.url()===origin+'/lab/api/state' && r.request().method()==='GET');
      await page.clock.fastForward(3000);await fetched;
      await $('#saveStateBar,#saveStateRail,#saveState').filter({hasText:'已同步上机计划'}).first().waitFor({state:'attached'});
    };
    if(width===1366){
      await syncPlan([0,1,0]);await stage(3);
      assert.deepEqual(await tabs.allTextContents(),[originals[1]]);await save();
      await page.clock.pauseAt(new Date('2026-12-25T08:01:00Z'));
      await pick('不合格');await plan([0,0,0],1);
      await $('[data-savestage]').click();await $('#collabAction').click();
      await $('[data-run-conflict]').filter({hasText:originals[1]}).waitFor();
      await $('#shClose').click();assert.equal(await $('.pick[data-k=qc2] .on').innerText(),'不合格');
      await $('#collabAction').click();await $('#shOk').click();
      await $('.sh-empty').filter({hasText:'暂无已安排的样品'}).waitFor();
      for(const i of [3,4,5,6]){
        await stage(i);assert.equal(await $('[data-donestage],[data-savestage],[data-tab-sid],.sh-inp,.pbtn2').count(),0);
      }
      const retired=await state();assert.ok(rows(retired).every(s=>s.loadExcluded && !s.runName && !retired.D[s.id].load?.qc2));
      await page.clock.resume();await stage(0);await syncPlan([2,0,1],2);
      console.log('PASS',width,'旧页冲突先核对、保留本地待选、全撤销空态、重新安排不带回旧值');
    }else await syncPlan([2,0,1]);
    await stage(3);await $('[data-plan-note]').waitFor();
    assert.deepEqual(await tabs.allTextContents(),names);
    const initial=await state(), selected=rows(initial).filter(s=>!s.loadExcluded), [one,two,last]=selected;
    const excluded=rows(initial).find(s=>s.loadExcluded);
    assert.equal(two.sourceSampleId,one.id);assert.equal(one.name,originals[0]);
    assert.deepEqual(selected.map(s=>s.runName),names);
    const ref=sm=>initial.LIBRARIES.find(l=>l.sid===sm.id);
    assert.notEqual(ref(one).no,ref(two).no);
    await noOldControls('.pg-in');
    assert.equal(await $('.pick[data-k=qc2] .on').count(),0);
    await pick('合格');await $('[data-donestage]').click();
    assert.equal(await $('#sheet.on').count(),0);assert.equal(await active.innerText(),names[1]);
    assert.match(await $('#toast').innerText(),/NL-07-1-2.*上机结果/);
    assert.equal(await $('.pick[data-k=qc2] .on').count(),0);
    await $('[data-batch-sk=load]').first().click();await noOldControls('#shIn');
    const inBatch=(row,key)=>$(`#bcTables [data-bk="${key}"][data-bl="s:${row.id}"]`);
    assert.deepEqual(await $('#bcTables [data-photo-stage=load][data-photo-key=gem]').evaluateAll(els=>els.map(el=>el.dataset.photoSid)),selected.map(s=>s.id));
    assert.equal(await $('#bcTables [data-photo-stage=sort]').count(),0);
    assert.deepEqual(await $('#bcTables .bc-tbl:has([data-bk=qc2]) .bc-fname b').allTextContents(),names);
    assert.equal(await inBatch(one,'qc2').locator('.on').innerText(),'合格');
    assert.equal(await inBatch(last,'emul').inputValue(),'1');
    await inBatch(two,'emul').fill('3');await inBatch(two,'qc2').locator('[data-v="不合格"]').click();
    assert.equal(await inBatch(two,'abn').count(),1);assert.equal(await inBatch(one,'abn').count(),0);
    await inBatch(last,'qc2').locator('[data-v="合格"]').click();
    assert.ok(await $('.bc-seg[data-bk=qc2]').evaluateAll(els=>els.length===3 && els.every(el=>el.scrollWidth<=el.clientWidth+1)));
    await $('#bcDone').click();assert.equal(await $('input[data-k=emul]').inputValue(),'3');
    await save();const draft=await state();
    assert.deepEqual(identity(draft),identity(initial));assert.deepEqual(libs(draft),libs(initial));
    assert.deepEqual(selected.map(s=>draft.D[s.id].load.qc2),['合格','不合格','合格']);
    assert.deepEqual(selected.map(s=>draft.D[s.id].load.emul),['1','3','1']);
    assert.equal(draft.D[excluded.id].load?.qc2,undefined);
    assert.deepEqual(rows(draft).map(s=>s.st.load?.state),rows(initial).map(s=>s.st.load?.state));
    await submit();await noOldControls('.pg-in');
    const roster=()=>$('.ro-tbl tbody .ro-sn').allTextContents();
    assert.deepEqual(await roster(),names);
    assert.match(await $('.ro-tbl tbody tr').nth(1).innerText(),/不合格/);
    assert.equal(await $('.sbody input').count(),0);
    const saved=await state();assert.deepEqual(identity(saved),identity(initial));
    assert.equal(rows(saved).filter(s=>s.st.load?.state==='已提交').length,3);
    assert.equal(rows(saved).find(s=>s.id===excluded.id).st.load?.state,undefined);
    assert.deepEqual((await sales()).qc.report,qc.report);
    await $('[data-reopen]').click();await $('[data-batch-sk=load]').first().click();
    assert.equal(await inBatch(one,'qc2').count(),0);assert.equal(await inBatch(two,'qc2').count(),1);
    await $('#bcDone').click();await submit();
    for (const i of [4,5,6]) {
      await stage(i);assert.deepEqual(await tabs.allTextContents(),names);assert.equal(await active.innerText(),names[1]);
      assert.equal(await $('.sh-tbl tbody .sh-no').first().innerText(),ref(two).no);
    }
    await stage(2);assert.deepEqual(await roster(),originals);assert.equal(await active.innerText(),originals[0]);
    assert.deepEqual(await $('[data-photo-key=countimg]').evaluateAll(els=>els.map(el=>el.dataset.photoSid)),[one.id,excluded.id,last.id]);
    await stage(1);assert.deepEqual(await roster(),originals);
    assert.deepEqual(await $('[data-photo-key=recvimg]').evaluateAll(els=>els.map(el=>el.dataset.photoSid)),[one.id,excluded.id,last.id]);
    await stage(0);assert.deepEqual(await $('.samlist .sl-i').allTextContents(),originals);
    await $('#railBack').click();await $('#orderQuery').fill(ref(two).no);await $(`[data-open="${oid}"]`).waitFor();
    await open();await stage(3);assert.deepEqual(await roster(),names);
    assert.equal(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    const order=initial.ORDERS.find(o=>o.id===oid);
    await $('#railExport').click();await $('#sheet.on #exSubmissions').click();
    const journal=$('dialog.yz-library-archive[open]');
    await journal.locator('.la-entry').filter({hasText:names[1]}).first().waitFor();
    assert.equal(await journal.locator('[data-order]').innerText(),order.no);
    await journal.locator('[data-close]').click();await journal.waitFor({state:'detached'});
    for(const no of [order.no,order.legacyNo].filter(Boolean)){
      await page.locator('#tab-outsource').click();
      await fromOutsource(no);
      await $(`[data-open="${oid}"] .oc-open:focus`).waitFor();
      assert.equal(await $('#orderQuery').inputValue(),no);assert.equal(await $('.ocord-row').count(),1);
      assert.equal(await $('.oc-n').innerText().then(parseFloat),originals.length);
      await $('#orderQuery').fill('不匹配的旧筛选');
    }
    await $('#railAll').click();await $('#allOid').selectOption(oid);
    assert.deepEqual(await $('.all-tbl tbody td:nth-child(4)').allTextContents(),originals);
    await $('[data-all-mode=lib]').click();assert.deepEqual(await $('.all-tbl tbody td:nth-child(4)').allTextContents(),names);
    await $('.all-tbl tbody tr').nth(1).click();assert.equal(await active.innerText(),names[1]);
    assert.ok(writes.every(w=>!w.action && !w.state.LOADPLAN));assert.deepEqual(errors,[]);
    console.log('PASS',width,'详情交表记录与执行名、外送空编号返回精确定位、总表原样本与执行行切换');
    console.log('PASS',width,'真实销售计划、原样本与照片唯一、独立结果及库、未选排除、批量与缺项保护、提交和重开');

    // 只读回放刚才的计划前后快照，给已审核老样例加新单标记，不伪造质检记录。
    await page.goto(origin+'/console/?replay=plan#/outsource');
    let replay=beforePlan.state;
    const count=writes.length;
    await page.route('**/lab/api/order-record',r=>r.fulfill({json:{ok:true,rev:replay.rev}}));
    await page.route('**/lab/api/state',r=>{
      if(r.request().method()!=='GET')return r.abort();
      const state=structuredClone(replay);state.ORDERS.find(o=>o.id===oid).planRequired=true;
      return r.fulfill({json:{...beforePlan,state,rev:state.rev}});
    });
    await fromOutsource(order.no);
    const waiting=$(`[data-open="${oid}"] .ostag.wait-plan`);
    assert.equal(await waiting.innerText(),'待销售确认上机计划');
    assert.ok(await waiting.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.offsetWidth<=el.parentElement.clientWidth));
    await $(`[data-open="${oid}"] .oc-open:focus`).waitFor();
    await open();await stage(3);assert.equal(await $('.sh-empty').innerText(),'待销售确认上机计划');
    replay=structuredClone(initial);
    replay.ORD[oid].dissoc.sort='磁珠分选';
    // 旧快照中即使额外执行行带了同一张图，也只在原样本展示。
    const mockImage=await page.evaluate(()=>document.createElement('canvas').toDataURL());
    for(const sm of rows(replay))replay.D[sm.id].sort={beadimg__t:mockImage,sortimg__t:mockImage};
    await page.clock.fastForward(3000);await $('[data-plan-note]').waitFor();
    assert.deepEqual(await tabs.allTextContents(),names);
    assert.equal(await $('.sh-empty').count(),0);assert.equal(await $('.pick[data-k=qc2]').count(),1);
    await stage(2);
    assert.deepEqual(await $('[data-sort-photos] [data-photo-key=beadimg]').evaluateAll(els=>els.map(el=>el.dataset.photoSid)),[one.id,excluded.id,last.id]);
    assert.equal(await $('.pg.on [data-photo-key=sortimg],.pg.on [data-photo-stage=load]').count(),0);
    assert.equal(writes.length,count);assert.deepEqual(errors,[]);
    console.log('PASS',width,'外送首次打开 OA、待计划自动恢复、磁珠图只见原样本、油包水按执行行独立，全程无写入');
  } finally { await context.close();server.closeAllConnections();server.close(); }
}
try {for(const width of [1366,375])await check(width);} finally {await browser.close();}
