import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {reviewAccount,loginReview} from './review-login.mjs';
import {seedLabScenarios} from '../demo/lab-scenarios.mjs';

const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch(process.env.CHROME ? {executablePath:process.env.CHROME} : {channel:'chrome'});
const stages = ['recv','dissoc','review','load','lib','seq','add','done','archived'];
const trial = 'PO-TEST-01';

async function check(width) {
  const app = demo({original:true,monthly:true,reviewAccount}).listen(0, '127.0.0.1');
  await once(app,'listening');
  const origin = 'http://127.0.0.1:' + app.address().port;
  const page = await browser.newPage({viewport:{width,height:850},timezoneId:'Asia/Shanghai',locale:'zh-CN',serviceWorkers:'block'});
  const errors = [];
  page.setDefaultTimeout(5500);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) errors.push([r.status(),r.url()]); });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push(route.request().url()); return route.abort();
  });
  const frame = page.frameLocator('#stage iframe:not([hidden])');
  const $ = s => frame.locator(s);
  const row = no => $(`[data-open="lab-${no}"]`);
  const state = async () => (await (await fetch(origin+'/lab/api/state')).json()).state;
  const status = async (no,stage) => assert.equal(await row(no).getAttribute('data-status'),stage, no);
  const open = async no => { await row(no).locator('.oc-open').click(); await $('.top-prog').waitFor(); };
  const stage = async n => { await $(`.top-prog [data-si="${n}"]`).click(); await $(`.top-prog .on[data-si="${n}"]`).waitFor(); };
  const back = async () => { await $('#railBack').click(); await $('#orderQuery').waitFor(); };
  const shot = async name => {
    if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}/scenario-${name}-${width}.png`,animations:'disabled'});
    const clipped = await $('html,.pg,.pg-in,.pg-foot,.fb-tag,.ocord-row,.top-prog,.sh-h').evaluateAll(els =>
      els.filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(clipped,[],name+' 横向溢出: '+JSON.stringify(clipped));
  };
  async function saveThrough(button, match) {
    const response = page.waitForResponse(r=>r.url()===origin+'/lab/api/state' && r.request().method()==='POST' && match(r.request().postDataJSON()));
    await button.click();
    const result = await (await response).json();
    assert.ok(result.ok, result.error);
    return result.state;
  }
  const commit = async (step,key,sub=false) => {
    const kind = step >= 4 ? 'LIBRARIES' : 'SAMPLES';
    const id = (step >= 4 ? 'ref-' : 'entry-')+'TEST-24';
    await $(sub ? `[data-substage="${key}"]` : '[data-donestage]:enabled').click();
    const result = await saveThrough($('#shOk'), b=>b.state?.[kind].some(s=>s.id===id && s.st[key]?.state));
    assert.equal(result[kind].find(s=>s.id===id).st[key].state,key==='dissoc'?'待审核':'已提交');
    await $('#sheet.on').waitFor({state:'detached'});
  };
  try {
    await page.goto(origin+'/console/#/lab-oa');
    await row(trial).waitFor();
    const before = await state();
    assert.equal(await $('[data-related=start]').count(),0);
    assert.equal(before.ORDERS.length,23);
    for(const [no,day] of [['PO-1215-04','2026-12-15'],['PO-1216-02','2026-12-16'],['PO-1220-01','2026-12-20']]){
      assert.equal(before.ORDERS.find(o=>o.id==='lab-'+no).actualStartedAt,day);
    }
    assert.equal(new Set(before.LIBRARIES.map(l=>l.no)).size,47);
    for(const order of before.ORDERS){
      const items=before.SAMPLES.filter(s=>s.oid===order.id);
      assert.equal(new Set(items.map(s=>s.name)).size,items.length,order.no);
      assert.ok(items.every(s=>s.name && before.D[s.id].recv.sname===s.name));
    }
    assert.ok(before.ORDERS.every(o=>before.SAMPLES.some(s=>s.oid===o.id)));
    await shot('list');
    for (const k of stages) {
      const tab=$(`[data-f="${k}"]`);
      await tab.click();
      const rows=await $('.ocord-row').evaluateAll(els=>els.map(el=>el.dataset.status));
      assert.ok(rows.length && rows.every(x=>x===k),k+': '+rows.join(','));
      assert.equal(Number(await tab.locator('.fb-cnt').innerText()),rows.length);
    }
    await $('[data-f=all]').click();
    const config=await $('body').evaluate(()=>{
      const {shipRules,shipOpts,sampleTypes,kitTypes,speciesList,staffPick}=window.FIELDS;
      return {shipRules,shipOpts,sampleTypes,kitTypes,speciesList,staffPick};
    });
    for(const o of before.ORDERS){
      const {order,recv}=before.ORD[o.id];
      assert.doesNotMatch(o.no+JSON.stringify(order),/示例|模拟|测试|演示|样例|TEST|MOCK|DEMO/);
      assert.ok(config.sampleTypes.includes(order.stype) && config.shipOpts.includes(order.ship));
      assert.ok(config.kitTypes.includes(order.kittype) && config.speciesList.includes(order.species));
      assert.ok(config.staffPick.includes(recv.op) && config.staffPick.includes(recv.chk));
      assert.match(o.no,/^PO-2026\d{4}-\d+$/);
      if(o.legacyNo!=='PO-1223-04' && config.shipRules[order.stype])assert.equal(order.ship,config.shipRules[order.stype]);
    }
    const pending=before.ORDERS.filter(o=>before.SAMPLES.some(s=>s.oid===o.id && !s.st.recv?.state));
    assert.equal(pending.length,7);
    assert.deepEqual(new Set(pending.map(o=>before.ORD[o.id].order.stype)),new Set(config.sampleTypes));
    const temperatures={'冰袋/碎冰':'4 ℃','干冰':'-80 ℃','液氮':'-196 ℃','常温':'常温'};
    const shipping=async way=>{
      assert.equal(await $('.pick[data-k=ship] button.on').getAttribute('data-v'),way);
      assert.ok((await $('#ro_recv_temp').innerText()).startsWith(temperatures[way]));
      assert.match(await $('.pg-h .num').innerText(),/^5\/5/);
    };
    for (const o of pending){
      await open(o.id.slice(4));
      const info=before.ORD[o.id].order;
      assert.ok((await $('.ro-grid').innerText()).includes(info.ship));
      if(o.legacyNo==='PO-1222-02')await shot('order');
      await stage(1);await shipping(info.ship);
      if(o.legacyNo==='PO-1222-02')await shot('receipt');
      if(o.legacyNo==='PO-1223-04'){
        await $('.pick[data-k=ship] [data-v="干冰"]').click();await shipping('干冰');
        await saveThrough($('[data-savestage]'),b=>b.state?.ORD[o.id]?.recv.ship==='干冰');
        await page.reload();await open(o.legacyNo);await stage(1);await shipping('干冰');
        assert.equal((await state()).ORD[o.id].order.ship,'液氮');
      }
      await back();
    }
    for(const term of ['PO-TEST-01','PO-1222-02','PO-20261222-02']){
      await $('#orderQuery').fill(term);assert.equal(await $('.ocord-row .oc-open').innerText(),'PO-20261222-02');
    }
    await $('#orderQuery').fill('冻存组织');assert.ok(await $('.ocord-row').count());
    await $('#orderQuery').fill('');
    console.log('PASS',width,'六类收样、四种运输方式、客户指定、改选并刷新、旧单号检索');
    await $('#railAll').click();
    const aggregate=$('[data-all-i]').filter({hasText:'CL-15-A'});
    const current=before.LD['ref-TEST-05'].lib;
    assert.ok(await $('body').evaluate((_,{idxkind,idx})=>{
      const {alias,tables}=window.YZ_INDEX_NUMS;return tables[alias[idxkind] || idxkind].includes(idx);
    },current));
    assert.match(await aggregate.innerText(),/合格[\s\S]*2026-12-16[\s\S]*海桐科技/);
    assert.ok((await aggregate.innerText()).includes(current.idx));
    await $('#railList').click();
    await open('PO-1215-04');
    assert.deepEqual(await $('.sl-i').allTextContents(),['CL-15-A','CL-15-B']);
    assert.match(await $('.ro-grid').innerText(),/南澜研究院/);
    await shot('archived');
    for (const i of [1,2,3,4,5,6]) {
      await stage(i);
      const text = await $('.sbody').innerText();
      assert.match(text,/CL-15-A|CF260005/);
      assert.match(text,/顾晴|唐子涵|2026-12-/);
      if (i>=4) {
        await $('[data-tab-sid="entry-TEST-06"]').click();
        assert.equal(await $('.sh-tbl tbody .sh-no').first().innerText(),'CF260006');
        await $('[data-tab-sid="entry-TEST-05"]').click();
      }
    }
    await back(); await open('PO-1216-02'); await stage(5);
    await $('[data-tab-sid="entry-TEST-08"]').click();
    assert.equal(await $('[data-sh-key=seqlot]').inputValue(),'SQ-1216-08');
    await $('[data-sh-key=seqlot]').fill('本机改动');
    const edited = await saveThrough($('[data-savestage]'), b=>b.state?.LD['ref-TEST-08']?.seq?.seqlot==='本机改动');
    assert.equal(edited.LD['ref-TEST-07'].seq.seqlot,'SQ-1216-07');
    await back(); await status('PO-1216-02','seq');
    await page.reload(); await open('PO-1216-02'); await stage(5);
    await $('[data-tab-sid="entry-TEST-08"]').click();
    assert.equal(await $('[data-sh-key=seqlot]').inputValue(),'本机改动');
    await back(); await status(trial,'recv');
    console.log('PASS',width,'九档筛选、归档两样本、七阶段回显、跨样本编辑及刷新');
    await open(trial);
    for (const i of [1,2,3,4,5,6]) {
      await stage(i);
      if (i>=4) assert.ok((await $('.sh-inp').evaluateAll(els=>els.filter(e=>e.value).length))>=2);
      if (i===4) await shot('library');
    }
    await back(); await status(trial,'recv');
    for (const [i,key,next] of [[1,'recv','dissoc'],[2,'dissoc','review'],[3,'load','lib'],[4,'library_prep','seq'],[5,'seq','add'],[6,'add','done']]) {
      await open(trial); await stage(i);
      if(key==='load')await $('.pick[data-k=qc2] [data-v="合格"]').click();
      if (key==='dissoc') {
        const readings={fvol:'0.5',fconc:'436000',fviab:'86',fclump:'8',fdebris:'11'};
        const field=k=>$(`.pg.on input[data-k="${k}"]`),grade=$('.pg.on [data-field=grade] .grd-g');
        for(const [k,value] of Object.entries(readings))await field(k).fill(value);
        const original=await grade.innerText();
        assert.match(original,/^[A-D]$/);
        for(const [k,value] of Object.entries(readings)){
          await field(k).fill('');
          assert.equal(await grade.count(),0,k);
          assert.match(await $('.pg.on [data-field=grade]').innerText(),/未评级/);
          await field(k).fill(value);
          assert.equal(await grade.innerText(),original,k);
        }
        await field('fconc').fill('4.36 × 10⁵');
        assert.match(await $('.pg.on [data-field=ftotal]').innerText(),/218,000/);
        assert.equal(await grade.innerText(),original);
        await field('fconc').fill(readings.fconc);
      }
      if (i===4) {
        await commit(i,'amplification',true);
        await back(); await status(trial,'lib'); await open(trial); await stage(i);
      }
      await commit(i,key,i===4);
      await back(); await status(trial,next);
      assert.equal((await state()).ORDERS.find(o=>o.id==='lab-'+trial).actualStartedAt,'2026-12-22');
      assert.match(await row(trial).locator('.oc-record').innerText(),/2026-12-22/);
      if (key==='dissoc') {
        await loginReview($); await $('[data-rv-sid="entry-TEST-24"]').click();
        await $('[data-grade-set=B]').click(); await shot('review');
        await saveThrough($('[data-grade-review]'), b=>b.action==='grade_review');
        await $('.ok-rev').waitFor(); await $('#railList').click(); await status(trial,'load');
      }
    }
    await open(trial); await stage(6); await $('[data-reopen]').click();
    assert.ok(await $('[data-sh-key=addG]').isEditable());
    await back(); await status(trial,'add');
    await $('[data-open="lab-PO-1221-01"] .oc-open').click(); await stage(2);
    await $('[data-review-order]').click();
    await saveThrough($('[data-grade-review]'), b=>b.action==='grade_review');
    await $('.ok-rev').waitFor(); await $('[data-review-account]').click(); await $('#orderQuery').waitFor();
    assert.equal(await $('#railReview').count(),0);await status('PO-1221-01','load');
    const final = await state();
    const other=rows=>rows.filter(o=>o.id!=='lab-'+trial);
    assert.deepEqual(other(final.ORDERS),other(before.ORDERS));
    const started=final.ORDERS.find(o=>o.id==='lab-'+trial);
    assert.equal(started.actualStartedAt,'2026-12-22');assert.equal(started.recordHistory.length,1);
    assert.equal(started.startEvidence.source,'receipt');assert.equal(started.startEvidence.stage,'recv');
    assert.equal(started.startEvidence.sampleId,'entry-TEST-24');
    assert.deepEqual(final.LOADPLAN,before.LOADPLAN);
    assert.deepEqual(seedLabScenarios(final),final);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'全流程确认、审核、分步提交、加测重开；无外部请求');
    const multi='PO-1223-01';await open(multi);await stage(2);
    assert.equal(await $('.sample-days,[data-operation-day]').count(),0);
    await stage(1);
    await $('[data-savestage]').click();await $('#toast').filter({hasText:'草稿已保存'}).waitFor();
    const dateDraft=await state();
    assert.equal(dateDraft.ORDERS.find(o=>o.id==='lab-'+multi).actualStartedAt,'');
    const receive=async sid=>{
      await $('[data-donestage]:enabled').click();
      return saveThrough($('#shOk'),b=>b.state?.SAMPLES.some(s=>s.id===sid && s.st.recv?.state==='已提交'));
    };
    const result=await receive('entry-TEST-30');
    const order=result.ORDERS.find(o=>o.id==='lab-'+multi);
    assert.equal(order.actualStartedAt,'2026-12-23');assert.equal(order.recordHistory.length,1);
    assert.equal(result.SAMPLES.filter(s=>s.oid===order.id && s.st.recv?.state==='已提交').length,4);
    await back();await page.reload();await row(multi).waitFor();
    assert.match(await row(multi).locator('.oc-record').innerText(),/2026-12-23/);
    await open(multi);await stage(1);await $('[data-reopen]').click();
    // Persist the reopen first: an identical same-minute confirmation can be a local no-op.
    await $('[data-savestage]').click();await $('#toast').filter({hasText:'草稿已保存'}).waitFor();
    const reopened=await state();
    assert.ok(reopened.SAMPLES.some(s=>s.oid===order.id && !s.st.recv?.state));
    assert.deepEqual(reopened.ORDERS.find(o=>o.id===order.id),order);
    const replay=await receive('entry-TEST-30');
    assert.ok(replay.SAMPLES.filter(s=>s.oid===order.id).every(s=>s.st.recv?.state==='已提交'));
    assert.deepEqual(replay.ORDERS.find(o=>o.id===order.id),order);
    await back();assert.deepEqual(errors,[]);console.log('PASS',width,'四份收样草稿、整单提交、刷新与重开仅记一次');
    const short='PO-1209-01';
    const commission=async()=> (await (await fetch(origin+'/staff/api/settlement/commissions')).json()).items.find(r=>r.orderId===short);
    assert.equal(await commission(),undefined,'未入库不进入提成队列');
    assert.equal(await row(short).locator('.oc-open').innerText(),'PO-20261209-01');
    await open(short);await stage(1);
    const received=await receive('entry-TEST-01');
    assert.equal(received.ORDERS.find(o=>o.id==='lab-'+short).actualStartedAt,'2026-12-09');
    const item=await commission();
    assert.deepEqual([item.actualStartedAt,item.rate,item.estimate,item.status],['2026-12-09',3.5,2100,'pending']);
    await back();await page.reload();await row(short).waitFor();
    assert.match(await row(short).locator('.oc-record').innerText(),/2026-12-09/);
    assert.deepEqual(await commission(),item);assert.deepEqual(errors,[]);
    console.log('PASS',width,'历史短号与年号同单：待入库到提成回传、刷新不重算');
    // Exercise legacy orders without a declared shipping method, independently of the seeded values.
    const legacy=structuredClone(before);
    for(const o of pending){
      delete legacy.ORD[o.id].order.ship;
      delete legacy.ORD[o.id].recv.ship;
    }
    delete legacy.SAMPLES.find(s=>s.id==='entry-TEST-25').type;
    legacy.SAMPLES.find(s=>s.id==='entry-TEST-23').type='新鲜组织';
    const oldApp=demo({original:true,monthly:true,initialLab:legacy}).listen(0,'127.0.0.1');
    await once(oldApp,'listening');
    const oldOrigin='http://127.0.0.1:'+oldApp.address().port;
    try {
      await page.route(oldOrigin+'/**',route=>route.continue());
      await page.goto(oldOrigin+'/console/#/lab-oa');
      for(const o of pending){
        await open(o.id.slice(4));await stage(1);
        const expected=config.shipRules[legacy.ORD[o.id].order.stype];
        if(!expected || o.legacyNo==='PO-1222-01'){
          assert.equal(await $('.pick[data-k=ship] button.on').count(),0);
          assert.match(await $('.pg-h .num').innerText(),/^4\/5/);
        }else await shipping(expected);
        await back();
      }
      assert.deepEqual(errors,[]);
      console.log('PASS',width,'老单按类型带出、混合与未知类型留空');
    } finally { oldApp.closeAllConnections();oldApp.close(); }
  } catch (error) {
    console.error(width,errors,await $('.pg-h h2,.rail-order,#shIn h3,#toast,.sv').allTextContents().catch(()=>[]));
    if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}/scenario-failed-${width}.png`});
    throw error;
  } finally { await page.close(); app.closeAllConnections(); app.close(); }
}
try {
  const checks = await Promise.allSettled((process.env.WIDTHS || '1366,375').split(',').map(w=>check(Number(w))));
  for (const test of checks) if (test.status==='rejected') throw test.reason;
} finally { await browser.close(); }
