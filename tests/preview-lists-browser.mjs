import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {reviewAccount} from './review-login.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function checkRecord($,state,sample){
  const {id,oid,name}=sample,order=state.ORDERS.find(o=>o.id===oid);
  await $(`[data-rv-pick="${id}"][aria-pressed=true]`).waitFor();
  await $('.rv-audit:focus').waitFor();
  assert.equal(await $('.rv-order .pg-h h2').innerText(),'组织解离');
  assert.ok((await $('.rv-order .pg-h').innerText()).includes(order.no));
  assert.ok((await $('.sbody.is-ro .ro-grid').innerText()).includes(state.ORD[oid].dissoc.opdate));
  const active=$('.ro-tbl [data-rv-row][aria-current=true]');
  assert.equal(await active.getAttribute('data-rv-row'),id);
  assert.equal(await active.locator('.ro-sn').innerText(),name);
  assert.ok((await active.innerText()).includes(state.D[id].dissoc.dnote));
  assert.equal(await active.locator('[data-count-cell]').count(),2);
  assert.equal(await $('[data-rv-row][aria-current=true] + .rv-decision .rv-audit').count(),1);
  assert.ok((await $('.rv-focus').innerText()).includes(name));
  assert.equal(await $('.rv-order :is(input,textarea,select,.pbtn2,[data-reopen],[data-savestage],[data-donestage],[data-count-retry])').count(),0);
  assert.ok(await $('.rv-audit').evaluate(el=>{
    const box=el.getBoundingClientRect(),header=document.querySelector('.rv-header').getBoundingClientRect();
    return header.top>=-1 && box.top>=header.bottom-1 && box.bottom<=innerHeight+1 && box.left>=-1 && box.right<=innerWidth+1;
  }),'进入后审核区和订单信息应可见');
}

// 只复制原版虚构待审夹具。用原服务实际确认，验证每次更新仅针对当前样本。
async function reviewFixture(){
  const seed=demo({original:true,monthly:true}).listen(0,'127.0.0.1');
  await once(seed,'listening');
  try{
    const {state}=await (await fetch('http://127.0.0.1:'+seed.address().port+'/lab/api/state')).json();
    const base=state.SAMPLES.find(s=>s.st?.dissoc?.state==='待审核');
    assert.notEqual(state.OID,base.oid);
    const initialPhotos={},pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    function photo(){const file='local-'+randomUUID()+'.png';initialPhotos[file]=pixel;return file;}
    state.ORD[base.oid].dissoc.sort='流式分选';
    for(const suffix of ['-2','-3']){
      const row={...structuredClone(base),id:base.id+suffix,name:base.name+suffix};
      state.SAMPLES.push(row);
      const data=state.D[row.id]=structuredClone(state.D[base.id]);
      data.recv.sname=row.name;
      data.dissoc.dnote='审核备注 <'+row.name+'>';
      data.dissoc.microimg__t=photo();
      data.sort={sortimg__t:photo()};
      const {fconc,fviab}=data.dissoc;
      data.dissoc.countimg__t=photo();
      data.dissoc.countRead={status:'ready',values:{fconc,fviab}};
    }
    return {initialLab:state,initialPhotos};
  }finally{seed.closeAllConnections();seed.close();}
}
async function run(width,account){
  const server=demo({original:true,monthly:true,liveUI:true,reviewAccount:account}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width,height:880},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  const errors=[],writes=[];
  const $=selector=>page.locator(selector);
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin)return route.abort();
    if(req.method()!=='GET')writes.push(url.pathname);
    if(url.pathname!=='/sales/api/orders')return route.continue();
    const response=await route.fetch(),json=await response.json();
    const [old,empty,current,other]=json.orders;
    old.additions={list:[{date:'2026-12-20',names:['旧版条目'],text:'补单备注<旧>',note:'补录原因'}],total:1};
    empty.additions={list:[],latest:null,total:0,totalBumps:0};
    current.additions=[{kind:'analysis',orderNo:'NEW-DETAIL',names:['新版条目'],refs:['ROW-42'],remark:'测试追加'}];
    other.additions={list:null};
    return route.fulfill({response,json});
  });
  try{
    await page.goto(origin+'/sales/');
    await $('#ordList .ord').first().waitFor();
    const n=await $('#ordList .ord').count();
    assert.ok(n>=4);
    for(const [query,detail] of [['旧版条目','补单备注<旧>'],['ROW-42','NEW-DETAIL']]){
      await $('#orderQuery').fill(query);
      assert.equal(await $('#ordList .ord').count(),1);
      await $('#ordList .ord .ord-no').first().click();
      assert.ok((await $('#orderDetail[open] .addition').innerText()).includes(detail));
      await page.keyboard.press('Escape');
      await $('#orderQuery').fill('');
      assert.equal(await $('#ordList .ord').count(),n);
    }
    await page.goto(origin+'/lab/');
    await $('#railReviewPreview .rnav-n').filter({hasText:/^[1-9]/}).waitFor();
    const pending=Number(await $('#railReviewPreview .rnav-n').innerText());
    const {state}=await (await page.request.get(origin+'/lab/api/state')).json();
    const sample=state.SAMPLES.find(s=>s.st?.dissoc?.state==='待审核');
    await $(`[data-open="${sample.oid}"] [data-rv-open]`).click();
    await checkRecord($,state,sample);
    assert.equal(await $('[data-grade-review]').count(),account?0:1);
    await $('[data-rv-back]').click();await $('.rv-list').waitFor();await $('#railList').click();
    await $('#railReviewPreview').click();
    assert.equal(await $('[data-rv-sid]').count(),pending);
    await $('[data-rv-sid]').first().click();
    await checkRecord($,state,sample);
    assert.equal(await $('[data-grade-review]').count(),account?0:1);
    assert.deepEqual(writes,[]);
    if(account){
      for(const standalone of [false,true]){
        if(standalone)await page.goto(origin+'/lab/review.html');
        await $('[data-review-account]').click();
        await $('.rv-login [name=username]').fill(account.name);
        await $('.rv-login [name=password]').fill(account.password);
        await $('.rv-login [type=submit]').click();
        await $('#railReview.on').waitFor({state:'attached'});
        await $('[data-rv-sid]').first().click();
        await $('[data-grade-review]').waitFor();
        await $('[data-review-account]').click();
        await $('#railReviewPreview').waitFor({state:'attached'});
        if(standalone){
          await $('.rv-list .rv-action').first().click();
          await checkRecord($,state,sample);
          assert.equal(await $('.order-list').count(),0);
        }else await $('.order-list').waitFor();
        assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
      }
    }else{
      assert.equal(await $('[data-review-account]').count(),0);
      assert.doesNotMatch(await $('.rv-head').innerText(),/登录|只读|未连接/);
      assert.match(await $('#railReviewPreview').innerText(),/评级审核/);
      await $('[data-grade-review]').click();await $('.rv-confirmed').waitFor();
      assert.deepEqual(writes,['/lab/api/review-desk']);
      await $('[data-rv-back]').click();assert.equal(await $('[data-rv-sid]').count(),pending-1);
      await page.reload();await $('.order-list').waitFor();await $('#railReviewPreview').click();
      await $('.rv-list').waitFor();assert.equal(await $(`[data-rv-sid="${sample.id}"]`).count(),0);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'新旧订单和详情、'+(account?'显式配置账号的兼容测试':'工作台无需二次登录，提交后刷新复核'));
  }finally{
    await page.close();server.closeAllConnections();server.close();
  }
}
async function independent(width){
  const server=demo({original:true,monthly:true,liveUI:true,reviewDesk:true,...await reviewFixture()}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,api=origin+'/lab/api/';
  const context=await browser.newContext({viewport:{width,height:840},locale:'zh-CN'});
  const errors=[];
  context.setDefaultTimeout(6500);
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const get=async path=>(await context.request.get(api+path)).json();
  const post=async(path,data)=>(await context.request.post(api+path,{data})).status();
  try{
    const me=await get('me');assert.equal(me.viewer.canReviewGrades,false);assert.ok(me.viewer.reviewDesk);
    const {state,rev}=await get('state'),sample=state.SAMPLES.find(s=>s.st?.dissoc?.state==='待审核');
    const [,second,third]=state.SAMPLES.filter(s=>s.oid===sample.oid);
    const data={action:'grade_review',rev,sampleId:sample.id,grade:'B'};
    assert.equal(await post('state',data),403);
    assert.equal(await post('review-desk',{action:'edit_samples'}),403);
    assert.equal(await post('review-desk',{...data,rev:rev-1}),409);
    const entry=await context.newPage();
    await entry.goto(origin+'/console/#/lab-oa');
    const lab=entry.frameLocator('#stage iframe:not([hidden])');
    await lab.locator('#railReviewPreview .rnav-n').filter({hasText:/^[1-9]/}).waitFor();
    await lab.locator(`[data-open="${sample.oid}"] [data-rv-open]`).click();
    await checkRecord(s=>lab.locator(s),state,sample);
    await lab.locator('[data-rv-back]').click();
    const [page]=await Promise.all([entry.waitForEvent('popup'),lab.locator('[data-review-link]').click()]);
    await page.waitForURL(origin+'/lab/review.html');
    const $=s=>page.locator(s);
    const shot=async name=>{
      assert.ok(await $('.pg').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/review-'+name+'-'+width+'.png',animations:'disabled'});
    };
    const item=$('[data-rv-sid="'+sample.id+'"] .rv-action');
    await item.filter({hasText:'审核'}).waitFor();await shot('list');
    assert.equal(await $('.rail:visible,[data-review-account]').count(),0);
    const writes=[];
    page.on('request',r=>{if(r.method()==='POST')writes.push([r.url(),r.postDataJSON()]);});
    await $(`[data-rv-sid="${second.id}"] .rv-action`).click();
    await checkRecord($,state,second);
    assert.equal(await $('[data-rv-pick]').count(),3);
    assert.deepEqual(await $('[data-rv-row]').evaluateAll(rows=>rows.map(row=>row.dataset.rvRow)),[sample.id,second.id,third.id]);
    await shot('detail');
    for(const key of ['countimg','microimg','sortimg']){
      const file=state.D[second.id][key==='sortimg'?'sort':'dissoc'][key+'__t'];
      await $(`[aria-current=true] [data-photo-key="${key}"] .pview`).click();
      await $('#photoBox.on').waitFor();
      assert.equal(await $('#pboxImg').getAttribute('src'),'api/photo/'+file);
      assert.ok(await $('#pboxImg').evaluate(async img=>{await img.decode();return img.naturalWidth>0;}));
      assert.ok((await $('#pboxName').innerText()).includes(second.name));
      await $('#pboxClose').click();
    }
    await $('[data-grade-set=C]').click();
    await $(`[data-rv-pick="${sample.id}"]`).click();await checkRecord($,state,sample);
    assert.notEqual(await $('[data-grade-set].on').getAttribute('data-grade-set'),'C');
    await $(`[data-rv-pick="${second.id}"]`).click();await checkRecord($,state,second);
    assert.equal(await $('[data-grade-set].on').getAttribute('data-grade-set'),'C');
    assert.deepEqual(writes,[]);
    for(const [i,current] of [second,third,sample].entries()){
      if(i)await checkRecord($,state,current);
      assert.equal(await $('[data-rv-pick]').count(),3-i);
      const grade=i?'B':'C';
      if(i)await $('[data-grade-set=B]').click();
      const response=page.waitForResponse(r=>r.url()===api+'review-desk' && r.request().method()==='POST');
      await $('[data-grade-review]').click();assert.equal((await response).status(),200);
      await $('.rv-confirmed').nth(i).waitFor();
      assert.deepEqual(writes[i],[api+'review-desk',{action:'grade_review',rev:rev+i,sampleId:current.id,grade}]);
    }
    await $('.rv-finished').waitFor();assert.equal(writes.length,3);
    assert.equal(await $('[data-grade-review],[data-grade-set],[data-rv-pick]').count(),0);
    assert.equal(await $(`[data-rv-row="${second.id}"] .pview`).count(),3);
    assert.equal(await $('.rv-audit').count(),0);
    const updated=(await get('state')).state.SAMPLES.find(s=>s.id===sample.id).st.dissoc.review;
    assert.equal(updated.byId,me.viewer.reviewDesk.id);assert.equal(updated.grade,'B');
    assert.deepEqual(await get('me'),me);
    await page.reload();await $('.rv-list').waitFor();assert.equal(await item.count(),0);
    // Older workspaces may have a pending marker but no inputs. Only change the browser fixture.
    state.SAMPLES=state.SAMPLES.filter(s=>s!==second && s!==third);
    state.D[sample.id].dissoc={};
    await page.route('**/lab/api/state',route=>route.fulfill({json:{ok:true,state,rev,me:{id:me.viewer.id}}}));
    await page.reload();await item.filter({hasText:'查看缺项'}).waitFor();
    assert.match(await $('.rv-list .pg-h').innerText(),/0 份待审.*1 份待补资料/s);
    assert.match(await $('.rv-divider').innerText(),/待补资料/);
    await shot('incomplete');await item.click();await $('p.rv-missing').waitFor();
    assert.equal(await $('[data-grade-review],[data-grade-set]').count(),0);
    const local=await context.newPage();
    await local.route('**/lab/api/state',route=>route.fulfill({json:{ok:true,state,rev,me:{id:me.viewer.id}}}));
    await local.goto(origin+'/lab/');
    await local.locator(`[data-open="${sample.oid}"]`).filter({hasText:'待补资料'}).waitFor();
    await local.locator('#railReviewPreview').click();await local.locator('.rv-action').click();
    await local.locator('[data-rv-source]').click();await local.locator('[data-reopen]').waitFor();
    assert.equal(await local.locator('.pg-h h2').innerText(),'组织解离');
    assert.match(await local.locator('.pg-h').innerText(),/待补资料/);
    assert.equal(await local.locator('[data-grade-review]').count(),0);await local.close();
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'独立评审：原单全表、照片回看、逐份定位与确认、提交及刷新、操作范围与版本校验');
  }finally{await context.close();server.closeAllConnections();server.close();}
}
try{await run(1440);await run(390);await independent(1440);await independent(390);await run(1440,reviewAccount);}finally{await browser.close();}
