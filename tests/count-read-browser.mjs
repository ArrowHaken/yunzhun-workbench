// Two real browser contexts, a disposable loopback host and a controllable reader. No OCR service.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const oid='lab-PO-1220-01',sid='entry-TEST-09',other='entry-TEST-10';
const fixture={fconc:'818000',fviab:'91.4'};
const checkedValues={fconc:'165000',fviab:'77.8'};
const fixtureText='8.18 × 10⁵',checkedText='1.65 × 10⁵';
const jobs=[],errors=[],writes=[],servers=[];
async function readCount(bytes){
  assert.ok(bytes.length);
  const job=Promise.withResolvers();jobs.push(job);return job.promise;
}
async function waitFor(check,why){
  const until=Date.now()+7500;
  while(Date.now()<until){if(await check())return;await delay(35);}
  assert.fail(why);
}
async function launch(options={}){
  const app=demo({original:true,monthly:true,readCount,...options}).listen(0,'127.0.0.1');
  servers.push(app);await once(app,'listening');
  return 'http://127.0.0.1:'+app.address().port+'/lab/';
}
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const desktop=await browser.newPage({viewport:{width:1366,height:850},locale:'zh-CN'});
const phone=await browser.newPage({viewport:{width:375,height:812},locale:'zh-CN',isMobile:true,hasTouch:true});
let root;
const oa=selector=>desktop.locator(selector),ph=selector=>phone.locator(selector);
const state=async()=> (await (await fetch(root+'api/state')).json()).state;
const record=async(id=sid)=>(await state()).D[id].dissoc;
const status=async(status,id=sid)=>waitFor(async()=>(await record(id)).countRead?.status===status,`${id} 未进入 ${status}`);
const value=async(key,expected)=>desktop.waitForFunction(([k,v])=>document.querySelector(`.pg.on input[data-k="${k}"]`)?.value===v,[key,expected]);
const first=ph('.sblk').first(),count=first.locator('.slot').first();
const hint=oa('.pwrap .count-read'),retry=oa('.pwrap [data-count-retry]');
const batch=(id,key)=>oa(`#bcTables [data-bl="s:${id}"][data-bk="${key}"]`);
const manual=oa('input[data-k=fviab]');
const cursor=()=>manual.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,el.closest('.pg').scrollTop]);
async function open(id=oid){
  await desktop.goto(root);
  await oa(`[data-open="${id}"] .oc-open`).click();await oa('.top-prog [data-si="2"]').click();
}
async function image(color){
  const base64=await phone.evaluate(fill=>{
    const c=document.createElement('canvas');c.width=180;c.height=90;
    const ctx=c.getContext('2d');ctx.fillStyle=fill;ctx.fillRect(0,0,180,90);
    return c.toDataURL('image/jpeg').split(',')[1];
  },color);
  return {buffer:Buffer.from(base64,'base64'),name:'test.jpg',mimeType:'image/jpeg'};
}
async function link(slot,color){
  const response=phone.waitForResponse(r=>r.url()===root+'api/photo-link');
  if(color)await slot.locator('[data-up]').first().setInputFiles(await image(color));
  else {phone.once('dialog',d=>d.accept());await slot.locator('[data-del]').click();}
  assert.ok((await response).ok());await ph('#busy').waitFor({state:'hidden'});
  if(color)await slot.locator('img').evaluate(el=>el.decode());
}
const posted=r=>r.url()===root+'api/state' && r.request().method()==='POST';
const saved=()=>desktop.waitForResponse(r=>posted(r) && r.ok());
const refresh=page=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
async function retryPhoto(file){
  const result=desktop.waitForResponse(r=>r.url()===root+'api/photo-retry');
  await retry.click();const res=await result;
  assert.ok(res.ok());assert.deepEqual(res.request().postDataJSON(),{sid,file});
  await hint.filter({hasText:'识别中'}).waitFor();assert.ok(await retry.isDisabled());
}

async function photoPost(path,body){
  const response=await fetch(root+'api/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();assert.ok(response.ok && result.ok,`${path}: ${result.error}`);return result;
}
async function checkPhoto(id,values){
  const {orders}=await (await fetch(root+'api/photo-needs')).json();
  const slot=orders.flatMap(o=>o.samples).find(s=>s.id===id).slots.find(sl=>sl.field==='countimg');
  await photoPost('photo-check',{sid:id,file:slot.file,version:slot.countRead.version,values});
  return (await record(id)).countRead.checked;
}
async function replacePhoto(id,previous,color){
  const file=color?(await photoPost('photo',{image:'data:image/jpeg;base64,'+(await image(color)).buffer.toString('base64')})).file:'';
  await photoPost('photo-link',{sid:id,field:'countimg',stage:'dissoc',previous,file});
  await refresh(desktop);return file;
}
async function amount(box,mantissa,exponent){
  const label=box.locator('.count-amount'),expected=mantissa+(exponent===undefined?'':` × 10${exponent}`)+' 个/mL';
  await label.filter({hasText:expected}).waitFor();assert.equal(await label.textContent(),expected);
  assert.deepEqual(await label.locator('sup').allTextContents(),exponent===undefined?[]:[String(exponent)]);
}
async function tableStatus(box,text){
  await box.filter({hasText:text}).waitFor();
  assert.doesNotMatch(await box.textContent(),/图片读数|浓度|活率|%|\d/);
  assert.equal(await box.locator('.count-amount').count(),0);
}

async function checkDraftPhotos(initialLab,initialPhotos){
  const lab=structuredClone(initialLab),row=lab.D[sid].dissoc;
  Object.assign(row,fixture,{countRead:{status:'ready',values:fixture,auto:{...fixture},duplicate:false}});
  await Promise.all([desktop.goto('about:blank'),phone.goto('about:blank')]);
  root=await launch({initialLab:lab,initialPhotos,readCount:async()=>fixture});
  await desktop.setViewportSize({width:1366,height:850});await open();
  await oa('.pwrap[data-photo-key=countimg] .pview').click();await amount(oa('#pboxRead'),'8.18',5);
  const firstCheck=await checkPhoto(sid,checkedValues);
  assert.deepEqual(firstCheck.applied,['fconc','fviab']);
  await value('fconc',checkedText);await value('fviab',checkedValues.fviab);
  assert.equal((await record()).fconc,checkedValues.fconc);
  for(const box of [hint,oa('#pboxRead')]){
    await amount(box,'1.65',5);assert.match(await box.innerText(),/已核对/);assert.match(await box.innerText(),/77\.8%/);
  }
  assert.equal(await retry.count(),0);await oa('#pboxClose').click();
  await oa('[data-batch-sk=dissoc]').first().click();
  assert.equal(await batch(sid,'fconc').inputValue(),checkedText);
  const secondCheck=await checkPhoto(sid,{fconc:'0',fviab:''});await refresh(desktop);
  assert.notEqual(firstCheck.id,secondCheck.id);await value('fconc','0');await value('fviab','');
  const batchHint=oa(`#bcTables [data-count-sid="${sid}"]`);
  await tableStatus(batchHint,'已核对');
  assert.equal(await batch(sid,'fconc').inputValue(),'0');assert.equal(await batch(sid,'fviab').inputValue(),'');
  assert.equal(await batch(other,'fconc').inputValue(),'');assert.equal(await oa('[data-count-retry]').count(),0);
  const checkedRow=await record();assert.deepEqual(checkedRow.countRead.values,fixture);assert.deepEqual(checkedRow.countRead.auto,{});
  await oa('#bcDone').click();await amount(hint,'0');
  console.log('PASS 核对后缩略图、大图、草稿和批量表同步，保留百分号、零和清空项；核对图无重试');

  const hold=Promise.withResolvers();
  await desktop.route('**/lab/api/state',async route=>{
    if(route.request().method()==='POST')await hold.promise;
    await route.fallback();
  });
  try {
    const sent=desktop.waitForRequest(r=>r.url()===root+'api/state' && r.method()==='POST');
    await manual.fill('OA 手填甲');await sent;await manual.fill('OA 手填乙');
    const before=await cursor(),n=writes.length;
    await checkPhoto(sid,checkedValues);const ack=saved();hold.resolve();await ack;
    await value('fconc',checkedText);assert.deepEqual(await cursor(),before);
    assert.deepEqual(writes.slice(n),[409,200]);assert.equal(await oa('#collabNotice').isVisible(),false);
  } finally {hold.resolve();await desktop.unroute('**/lab/api/state');}
  const edited=await record();assert.equal(edited.fviab,'OA 手填乙');assert.deepEqual(edited.countRead.checked.applied,['fconc']);
  assert.match(await hint.innerText(),/77\.8%/);
  await checkPhoto(sid,{fconc:'',fviab:'0'});await refresh(desktop);await value('fconc','');await value('fviab','OA 手填乙');
  assert.match(await hint.innerText(),/活率 0%/);assert.equal(await hint.locator('.count-amount').count(),0);
  await replacePhoto(sid,row.countimg__t,'#476782');await status('ready');await refresh(desktop);
  await hint.filter({hasText:'已识别'}).waitFor();assert.ok(await retry.isEnabled());await value('fviab','OA 手填乙');
  assert.equal((await record()).countRead.checked,undefined);
  console.log('PASS 核对与在途草稿冲突自动合并，手填值和光标保留；换图恢复新图识别和重试');

  // Deliver the phone check and a peer's matching manual edit in one poll.
  const release=Promise.withResolvers();
  await desktop.route('**/lab/api/state',async route=>{await release.promise;await route.fallback();});
  try {
    const checked=await checkPhoto(sid,checkedValues);assert.deepEqual(checked.applied,['fconc']);
    const baseState=await state(),peer=structuredClone(baseState);
    peer.D[sid].dissoc.fviab=checked.values.fviab;
    await photoPost('state',{baseState,state:peer});
    release.resolve();await refresh(desktop);await value('fconc',checkedText);
    assert.equal(await manual.inputValue(),'OA 手填乙');assert.match(await hint.innerText(),/77\.8%/);
    await manual.fill('本机继续编辑');await oa('#collabNotice').waitFor();
    assert.equal(writes.at(-1),409);assert.equal(await manual.inputValue(),'本机继续编辑');
    assert.equal((await record()).fviab,checked.values.fviab);
  } finally {release.resolve();await desktop.unroute('**/lab/api/state');}
  console.log('PASS 他人手填与核对值相同但不在 applied 中，仅合并核对写入项，保留普通编辑冲突');
}

async function checkLockedPhotos(initialLab,initialPhotos){
  const approved='entry-TEST-03',sibling='entry-TEST-04',pending='entry-TEST-20',archived='entry-TEST-05';
  const row=id=>initialLab.D[id].dissoc;
  const cell=id=>oa(`.ro-tbl [data-photo-sid="${id}"][data-photo-key=countimg]`);
  const reveal=id=>cell(id).locator('img').evaluate(el=>el.scrollIntoView({block:'center',inline:'center'}));
  const badge=id=>cell(id).locator('.count-preview');
  const official=()=>oa('.ro-tbl [data-count-cell],.revbar-t,.pg-h .ro-tag').allTextContents();
  const previews=[],oldFile=row(approved).countimg__t,hold=Promise.withResolvers();
  let oldReply;
  const savedValues={fconc:'123456789012',fviab:'0'};
  row(pending).fconc=checkedValues.fconc;
  row(pending).countRead={status:'ready',values:{fconc:' '},auto:{fconc:row(pending).fconc}};
  row(sibling).countRead={status:'ready',values:{...savedValues,fviab:fixture.fviab},auto:{}};
  let result={fviab:'0'};
  await Promise.all([desktop.goto('about:blank'),phone.goto('about:blank')]);
  // This reader always settles. Hold the old HTTP reply, not the shared recognition queue.
  root=await launch({initialLab,initialPhotos,readCount:async()=>{if(!result)throw Error('test');return result;}});
  await desktop.route('**/lab/api/photo-preview',async route=>{
    const req=route.request(),body=req.postDataJSON();
    previews.push({method:req.method(),...body});
    if(body.file!==oldFile)return route.fallback();
    oldReply=await route.fetch();await hold.promise;await route.fulfill({response:oldReply});
  });
  try {
    const start=await state(),postCount=writes.length;
    await desktop.setViewportSize({width:1366,height:850});await open('lab-PO-1221-01');
    await cell(pending).locator('img').waitFor({state:'attached'});
    assert.equal(await oa('.ro-tbl [data-count-cell=fconc]').first().innerText(),checkedText);
    const review=await official();await reveal(pending);
    await tableStatus(badge(pending),'待核对');
    assert.equal(await oa('[data-count-retry]').count(),0);assert.deepEqual(await official(),review);
    await cell(pending).locator('.pview').click();await oa('#pboxRead').filter({hasText:'活率 0%'}).waitFor();
    assert.match(await oa('#pboxRead').innerText(),/图片读数 · 待核对/);
    assert.doesNotMatch(await oa('#pboxRead').innerText(),/浓度/);
    await oa('#pboxClose').click();await refresh(desktop);
    await delay(1000);assert.deepEqual(await state(),start);assert.equal(writes.length,postCount);
    assert.deepEqual(previews,[{method:'POST',sid:pending,file:row(pending).countimg__t}]);
    console.log('PASS 待审核图只读预览，保留零和缺项，不拿正式值补缺，原件、审核状态及版本未变');

    await cell(pending).locator('.pview').click();
    const reviewCheck=await checkPhoto(pending,{fconc:checkedValues.fconc,fviab:''});await refresh(desktop);
    assert.deepEqual(reviewCheck.applied,[]);
    await tableStatus(badge(pending),'已核对');
    await amount(oa('#pboxRead'),'1.65',5);assert.match(await oa('#pboxRead').innerText(),/已核对/);
    assert.doesNotMatch(await oa('#pboxRead').innerText(),/活率|%/);
    assert.deepEqual(await official(),review);await oa('#pboxClose').click();
    assert.equal(previews.length,1);assert.equal(await oa('[data-count-retry]').count(),0);
    console.log('PASS 待审核核对只更新图片读数，清空的项不从旧预览补回');

    await desktop.setViewportSize({width:375,height:812});await open('lab-PO-1228-01');
    await cell(approved).locator('img').waitFor({state:'attached'});
    const submitted=await official();result=fixture;
    await tableStatus(badge(sibling),'已识别');
    assert.ok(await badge(sibling).evaluate(el=>el.scrollWidth<=el.clientWidth));
    await delay(180);assert.equal(previews.length,1);
    await cell(sibling).locator('.pview').click();await amount(oa('#pboxRead'),'1.23456789012',11);
    assert.match(await oa('#pboxRead').innerText(),/91\.4%/);await oa('#pboxClose').click();
    await reveal(approved);await waitFor(()=>oldReply,'可见计数图未自动请求');
    assert.deepEqual((await oldReply.json()).read.values,fixture);
    await oa(`[data-tab-sid="${sibling}"]`).first().click();await reveal(approved);
    await oa(`[data-tab-sid="${approved}"]`).first().click();await reveal(approved);
    await cell(approved).locator('.pview').click();await oa('#pboxRead').filter({hasText:'识别中'}).waitFor();
    await refresh(desktop);assert.equal(await oa('[data-count-retry]').count(),0);
    const approvedCheck=await checkPhoto(approved,{fconc:'',fviab:checkedValues.fviab});await refresh(desktop);
    assert.deepEqual(approvedCheck.applied,[]);
    await tableStatus(badge(approved),'已核对');
    await oa('#pboxRead').filter({hasText:'已核对'}).waitFor();assert.match(await oa('#pboxRead').innerText(),/77\.8%/);
    assert.equal(await oa('#pboxRead .count-amount').count(),0);assert.deepEqual(await official(),submitted);
    result=savedValues;
    const newer=await replacePhoto(approved,oldFile,'#176f88');
    await oa(`#pboxImg[src$="${newer}"]`).waitFor();
    await amount(oa('#pboxRead'),'1.23456789012',11);
    assert.ok(await oa('#pboxRead').evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
    const stale=desktop.waitForResponse(r=>r.url()===root+'api/photo-preview' && r.request().postDataJSON().file===oldFile);
    hold.resolve();await (await stale).finished();await desktop.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    await amount(oa('#pboxRead'),'1.23456789012',11);await tableStatus(badge(approved),'已识别');
    assert.doesNotMatch(await badge(approved).innerText(),/已核对|8\.18/);
    await oa('#pboxClose').click();await refresh(desktop);
    for(const width of [320,375]){
      await desktop.setViewportSize({width,height:812});await reveal(approved);
      assert.ok(await badge(approved).evaluate(el=>{
        const sample=el.closest('tr').querySelector('.ro-sn'),name=document.createRange();
        name.selectNodeContents(sample);
        const wrap=el.closest('.ro-wrap').getBoundingClientRect(),rect=el.getBoundingClientRect();
        return name.getClientRects().length===1 && rect.left>=sample.getBoundingClientRect().right &&
          rect.right<=wrap.right && el.scrollWidth<=el.clientWidth;
      }),`${width}px 状态超出可视区域或被样品列遮挡`);
    }
    assert.deepEqual(previews.slice(1),[oldFile,newer].map(file=>({method:'POST',sid:approved,file})));
    assert.deepEqual(await official(),submitted);assert.equal((await record(approved)).countRead,undefined);
    console.log('PASS 表格只显示状态，大图保留图片读数；窄屏、换图及旧回包不串写');

    result=null;const failed=await replacePhoto(approved,newer,'#784940');
    await tableStatus(badge(approved),'识别失败');
    assert.equal(await oa('[data-count-retry]').count(),0);assert.deepEqual(await official(),submitted);
    await replacePhoto(approved,failed,null);await cell(approved).locator('img').waitFor({state:'detached'});
    assert.equal(await badge(approved).count(),0);
    assert.deepEqual(await official(),submitted);assert.equal(previews.length,4);
    const after=await state();assert.deepEqual(after.SAMPLES,start.SAMPLES);
    assert.deepEqual(after.D[approved].dissoc,Object.fromEntries(Object.entries(start.D[approved].dissoc).filter(([k])=>k!=='countimg__t')));
    assert.equal(after.rev,start.rev+5);assert.equal(writes.length,postCount);
    await open('lab-PO-1215-04');await reveal(archived);await cell(archived).locator('.pview').click();
    await oa('#photoBox.on img').waitFor();await delay(180);
    assert.equal(await oa('[data-count-retry],.count-preview').count(),0);assert.equal(previews.length,4);
    console.log('PASS 识别失败、删除不改正式数据；归档原图仍可看，不请求读数或提供重试');
  } finally {hold.resolve();await desktop.unroute('**/lab/api/photo-preview');}
}

try {
  root=await launch();
  const initialLab=await state();
  for(const page of [desktop,phone]){
    page.setDefaultTimeout(8500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith(root) && !/api\/(read-count|fill-count)/.test(url))return route.continue();
      errors.push(url);return route.abort();
    });
    page.on('response',r=>{
      if(posted(r))writes.push(r.status());
      if(r.status()>=400 && !(posted(r) && r.status()===409))errors.push([r.status(),r.url()]);
    });
  }
  await Promise.all([open(),phone.goto(root+'photos.html')]);
  await ph(`[data-open="${oid}"]`).click();await ph('[data-st=dissoc]').click();
  assert.equal(await oa('[data-ai-all],[data-count-retry]').count(),0);
  await link(count,'#367861');await waitFor(()=>jobs.length===1,'未触发后台识别');
  await link(first.locator('.slot').nth(1),'#ac8456');
  assert.ok((await record()).microimg__t);assert.equal(jobs.length,1);
  await hint.filter({hasText:'识别中'}).waitFor();assert.ok(await retry.isDisabled());
  assert.ok(await ph('html').evaluate(e=>e.scrollWidth<=e.clientWidth));
  assert.equal(await ph('.stab.on').getAttribute('data-st'),'dissoc');
  console.log('PASS 手机关联后立即拍下一张，OA 保持原页，非计数图不触发读数');

  // The autosave has already left the form when the reader finishes. Its 409 must rebase only photo fields.
  const latch=Promise.withResolvers();
  await desktop.route('**/lab/api/state',async route=>{
    if(route.request().method()==='POST') await latch.promise;
    await route.fallback();
  });
  try {
    const postedDraft=desktop.waitForRequest(r=>r.url()===root+'api/state' && r.method()==='POST');
    await manual.fill('手填甲');await postedDraft;
    await manual.fill('手填乙');await manual.evaluate(el=>el.setSelectionRange(1,2));
    const position=await cursor();
    jobs[0].resolve(fixture);await status('ready');const savedDraft=saved();latch.resolve();await savedDraft;
    await value('fconc',fixtureText);assert.deepEqual(await cursor(),position);
  } finally {latch.resolve();await desktop.unroute('**/lab/api/state');}
  assert.ok(writes.includes(409));assert.equal(await oa('#collabNotice').isVisible(),false);
  assert.equal((await record()).fviab,'手填乙');assert.deepEqual((await record()).countRead.auto,{fconc:fixture.fconc});
  const nextInput=await first.locator('.slot').nth(1).locator('[data-up]').elementHandle();
  await refresh(phone);await count.locator('.read-state').filter({hasText:'已识别'}).waitFor();
  assert.ok(await nextInput.evaluate(el=>el.isConnected));
  await open();await value('fconc',fixtureText);await value('fviab','手填乙');
  console.log('PASS 409 自动合并、保留后续手填与光标，重进 OA 有读数，手机仅更新状态');

  await link(count,'#4d5086');await status('pending');await refresh(desktop);
  await value('fconc','');await value('fviab','手填乙');
  const replaced=(await record()).countimg__t;
  await waitFor(()=>jobs.length===2,'换图未排队');jobs[1].reject(Error('test'));await status('failed');
  await refresh(desktop);await hint.filter({hasText:'识别失败'}).waitFor();
  await refresh(phone);await count.locator('.ok').filter({hasText:'识别失败'}).waitFor();
  assert.ok(await count.locator('[data-up]').isEnabled());
  await retryPhoto(replaced);await waitFor(()=>jobs.length===3,'重试未排队');
  jobs[2].resolve({fconc:fixture.fconc});await status('review');await refresh(desktop);
  await hint.filter({hasText:'待核对'}).waitFor();await value('fconc',fixtureText);await value('fviab','手填乙');
  await link(count,null);await refresh(desktop);await value('fconc','');await value('fviab','手填乙');
  assert.equal(await retry.count(),0);assert.equal((await record()).countRead,undefined);
  console.log('PASS 换图、失败、单图重试、部分读数和删除，只清除本图自动值');

  const linked=saved();await oa('.pfile[data-img=countimg]').setInputFiles(await image('#744533'));await linked;
  await hint.filter({hasText:'识别中'}).waitFor();await waitFor(()=>jobs.length===4,'桌面保存未排队');
  await oa('[data-batch-sk=dissoc]').first().click();
  const postCount=writes.length;
  jobs[3].resolve(fixture);await status('ready');await value('fconc',fixtureText);
  assert.equal(await batch(sid,'fconc').inputValue(),fixtureText);assert.equal(await batch(other,'fconc').inputValue(),'');
  assert.equal(writes.length,postCount);
  await oa('#bcDone').click();await hint.filter({hasText:'已识别'}).waitFor();
  console.log('PASS OA 上传保存自动触发，原地更新表单与批量表，读数不串样本、不触发额外写入');

  const baseState=await state(),peer=structuredClone(baseState);
  peer.D[sid].dissoc.fconc='他人填写';
  const changed=await fetch(root+'api/state',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({baseState,state:peer})});
  assert.ok(changed.ok);await refresh(desktop);
  await manual.fill('本地修改');await oa('#collabNotice').waitFor();
  assert.equal((await record()).fconc,'他人填写');await value('fviab','本地修改');await value('fconc',fixtureText);
  assert.equal(writes.at(-1),409);
  console.log('PASS 他人的普通修改不作为照片回填，不越过冲突保护');

  const initialPhotos={};
  for(const [i,id] of [sid,'entry-TEST-20','entry-TEST-03','entry-TEST-05','entry-TEST-04'].entries()){
    const file='local-'+randomUUID()+'.jpg';
    initialPhotos[file]=(await image(['#865980','#454637','#867f78','#bcbabb','#926573'][i])).buffer.toString('base64');
    (initialLab.D[id].dissoc??={}).countimg__t=file;
  }
  await Promise.all([desktop.goto('about:blank'),phone.goto('about:blank')]);
  root=await launch({initialLab,initialPhotos});
  await open();await retryPhoto(initialLab.D[sid].dissoc.countimg__t);
  await waitFor(()=>jobs.length===5,'无历史状态的照片无法重试');jobs[4].resolve(fixture);await status('ready');
  await refresh(desktop);await value('fviab',fixture.fviab);
  console.log('PASS 可编辑记录的旧图无状态仍可重试');

  await desktop.setViewportSize({width:375,height:812});
  await Promise.all([open(),phone.goto(root+'photos.html')]);
  await ph(`[data-open="${oid}"]`).click();await ph('[data-st=dissoc]').click();
  const override=saved();await manual.fill('人工修正');await override;
  assert.deepEqual((await record()).countRead.auto,{fconc:fixture.fconc});
  await link(count,'#5a7382');await waitFor(()=>jobs.length===6,'未收到第一张新图');
  const old=(await record()).countimg__t;
  await link(count,'#378351');await status('pending');
  const current=(await record()).countimg__t;
  assert.notEqual(current,old);jobs[5].resolve(fixture);
  await waitFor(()=>jobs.length===7,'旧图完成后未处理最新照片');
  await value('fconc','');await value('fviab','人工修正');
  await oa(`.pwrap img[src$="${current}"]`).waitFor();
  assert.equal((await record()).countRead.status,'pending');
  jobs[6].resolve(fixture);await value('fconc',fixtureText);await value('fviab','人工修正');
  assert.deepEqual((await record()).countRead.auto,{fconc:fixture.fconc});
  console.log('PASS 连续换图不接收旧图的迟到结果，已改过的自动值按人工填写保留');

  const second=ph('.sblk').nth(1).locator('.slot').first();
  await link(second,'#378351');await status('ready',other);
  await hint.filter({hasText:'重复图'}).waitFor();
  await count.locator('.read-state').filter({hasText:'重复图'}).waitFor();
  assert.equal((await record(other)).fviab,fixture.fviab);
  await value('fviab','人工修正');
  assert.ok(await hint.evaluate(el=>el.getBoundingClientRect().right<=document.documentElement.clientWidth));
  assert.ok(await ph('html').evaluate(e=>e.scrollWidth<=e.clientWidth));
  await link(second,null);await hint.filter({hasText:'重复图'}).waitFor({state:'hidden'});
  await hint.filter({hasText:'已识别'}).waitFor();assert.equal((await record()).countimg__t,current);
  assert.equal((await record(other)).countRead,undefined);await value('fviab','人工修正');
  console.log('PASS 窄屏双端同步重复图标记，移除其中一张不影响另一份记录');
  const conc=oa('.pg.on input[data-k=fconc]');
  const beforeFocus=await record();
  await conc.focus();await conc.blur();
  await value('fconc',fixtureText);
  assert.deepEqual(await record(),beforeFocus);
  const corrected=saved();await conc.fill('1.65 × 10⁵');await conc.blur();await corrected;
  await value('fconc',checkedText);
  assert.equal((await record()).fconc,checkedValues.fconc);assert.deepEqual((await record()).countRead.auto,{});
  await open();await value('fconc',checkedText);
  await oa('[data-batch-sk=dissoc]').first().click();
  await batch(sid,'fconc').fill('123456789012');await batch(sid,'fconc').blur();
  await waitFor(async()=>await batch(sid,'fconc').inputValue()==='1.23456789012 × 10¹¹','批量浓度显示丢失有效数字');
  await waitFor(async()=>(await record()).fconc==='123456789012','批量浓度保存丢失有效数字');
  assert.ok(await batch(sid,'fconc').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  const changedBatch=saved();await batch(sid,'fconc').fill('1220000');await batch(sid,'fconc').blur();await changedBatch;
  assert.equal(await batch(sid,'fconc').inputValue(),'1.22 × 10⁶');
  await oa('#bcDone').click();await value('fconc','1.22 × 10⁶');
  assert.equal((await record()).fconc,'1220000');
  await oa('#railBack').click();await oa('#railAll').click();
  assert.ok(await oa('.all-tbl td').filter({hasText:'1.22 × 10⁶'}).count());
  console.log('PASS 手动核对和批量修改后，回填框、重开及样本总表显示指数，存储保留十进制');
  await checkDraftPhotos(initialLab,initialPhotos);
  await checkLockedPhotos(initialLab,initialPhotos);
  assert.deepEqual(errors,[]);
} finally {
  for(const job of jobs)job.resolve({});
  await browser.close();
  for(const s of servers){s.closeAllConnections();s.close();}
}
