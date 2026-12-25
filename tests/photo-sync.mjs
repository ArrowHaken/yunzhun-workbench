// Cross-device test: both browsers stay open against a disposable workspace.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {demo} from './preview.mjs';
import {photoApp} from '../demo/photo-app.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const listen=async server=>{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
};
const app=demo({original:true,monthly:true,readCount:async()=>({})}),root=await listen(app);
const home=photoApp(resolve(process.argv[2],'public'),{port:app.address().port,mount:'/lab'}),mobile=await listen(home);
const browser=await chromium.launch({channel:'chrome'});
const desktop=await browser.newPage({viewport:{width:1300,height:720},locale:'zh-CN'});
const phone=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:375,height:800},locale:'zh-CN'});
const errors=[],writes=[];
for(const page of [desktop,phone]){
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{
    const post=r.request().method()==='POST' && r.url()===root+'/lab/api/state';
    if(post)writes.push(r.status());
    if(r.status()>=400 && !(post && r.status()===409))errors.push([r.status(),r.url()]);
  });
}
const frame=desktop.frameLocator('#stage iframe:not([hidden])'),oa=s=>frame.locator(s),ph=s=>phone.locator(s);
const state=async()=> (await (await fetch(root+'/lab/api/state')).json()).state;
const sid='entry-TEST-22',other='entry-TEST-23',oid='lab-PO-1222-01';
const choose=id=>oa(`[data-tab-sid="${id}"]`).click();
async function open(id){
  await oa(`[data-open="${id}"] .oc-open`).click();await oa('.top-prog [data-si="1"]').click();
  await ph('#q').fill(id.slice(4));await ph(`[data-open="${id}"]`).click();await ph('[data-st="recv"]').click();
}
const saved=()=>desktop.waitForResponse(r=>r.url()===root+'/lab/api/state' && r.request().method()==='POST' && r.ok());
async function image(color){
  const buffer=Buffer.from(await phone.evaluate(fill=>{
    const canvas=document.createElement('canvas');canvas.width=240;canvas.height=120;
    const ctx=canvas.getContext('2d');ctx.fillStyle=fill;ctx.fillRect(0,0,240,120);return canvas.toDataURL().split(',')[1];
  },color),'base64');
  return {buffer,name:'photo.png',mimeType:'image/png'};
}
async function change(i,color,slot=0){
  const row=ph('.sblk').nth(i).locator('.slot').nth(slot);
  const result=phone.waitForResponse(r=>r.url()===mobile+'/api/photo-link');
  if(color)await row.locator('[capture=environment]').setInputFiles(await image(color));
  else {phone.once('dialog',d=>d.accept());await row.locator('[data-del]').click();}
  const reply=await result;assert.ok(reply.ok(),await reply.text());
  await ph('#busy').waitFor({state:'hidden'});
  if(color)return (await row.locator('img').getAttribute('src')).split('/').pop();
}
async function shown(selector,file){
  const img=oa(`${selector} img[src$="${file}"]`);
  await img.waitFor();assert.equal(await img.evaluate(async el=>{await el.decode();return el.naturalWidth;}),240);
}
const field=oa('input[data-k=store__c]'),upload=oa('.pwrap[data-photo-key=recvimg] .pbtn2');
const cursor=()=>field.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,el.closest('.pg').scrollTop]);
try{
  await Promise.all([desktop.goto(root+'/console/#/lab-oa'),phone.goto(mobile+'/')]);
  await open(oid);await choose(sid);
  assert.equal(await ph('[data-st=sort],[data-st=load]').count(),0);
  assert.equal(await upload.innerText(),'上传照片');
  const initial=saved();await field.fill('位号 A-01');await initial;
  await field.evaluate(el=>el.setSelectionRange(2,4));const before=await cursor(),count=writes.length;
  const first=await change(0,'#287065');await shown('.pwrap',first);
  assert.equal(await upload.innerText(),'换照片');
  assert.deepEqual(await cursor(),before);assert.equal(writes.length,count);
  assert.equal((await state()).D[other].recv.recvimg__t,undefined);
  await oa('.pview').click();await shown('#photoBox.on',first);
  const next=await change(0,'#583d76');await shown('.pwrap',next);await shown('#photoBox.on',next);
  await oa('#pboxClose').click();await choose(other);assert.equal(await oa('.pview').count(),0);
  await oa('[data-batch-sk=recv]').first().click();
  const batch=id=>`.bc-photo:has(input[data-bl="s:${id}"])`;
  await shown(batch(sid),next);
  const second=await change(1,'#5c4352');await shown(batch(other),second);await shown('.pwrap',second);
  await oa(batch(sid)+' .pview').click();await shown('#photoBox.on',next);
  await change(0,null);await oa(batch(sid)+' img').waitFor({state:'detached'});await shown(batch(other),second);
  await oa('#photoBox.on').waitFor({state:'hidden'});assert.equal(await oa(batch(sid)+' .pbtn2').innerText(),'上传照片');
  await oa('#bcDone').click();await choose(sid);assert.equal(await oa('.pg.on .pview').count(),0);
  assert.equal(await field.inputValue(),'位号 A-01');assert.equal(await upload.innerText(),'上传照片');
  console.log('PASS 双设备不刷新，新增、重拍、预览、删除、多样本和批量视图，保留输入与滚动位置');

  // Let a phone upload win the race against an already-sent autosave.
  let release;const hold=new Promise(done=>{release=done;});
  const pending=desktop.waitForRequest(r=>r.method()==='POST' && r.url()===root+'/lab/api/state');
  await desktop.route('**/lab/api/state',async route=>{
    if(route.request().method()==='POST')await hold;
    await route.continue();
  });
  const complete=saved();await field.fill('位号 B-01');await pending;
  const race=await change(0,'#304852');await field.fill('位号 B-02');release();await complete;
  await shown('.pwrap',race);assert.equal(await field.inputValue(),'位号 B-02');
  assert.ok(writes.includes(409));assert.equal(await oa('#collabNotice').isVisible(),false);
  const after=await state();assert.equal(after.D[sid].recv.store__c,'位号 B-02');
  assert.equal(after.D[sid].recv.recvimg,undefined);
  assert.equal(after.D[sid].recv.recvimg__t,race);assert.equal(after.D[other].recv.recvimg__t,second);
  await desktop.unroute('**/lab/api/state');
  if(process.env.SHOTS)await desktop.screenshot({path:process.env.SHOTS+'/oa-live-photo.png'});
  console.log('PASS 手机上传与电脑保存并发，保留后续输入，两张照片均未丢失');

  const linked=saved(),picker=desktop.waitForEvent('filechooser');await upload.click();
  await (await picker).setFiles(await image('#5e492c'));await linked;
  const fromDesktop=(await state()).D[sid].recv.recvimg__t;assert.notEqual(fromDesktop,race);
  await ph(`.sblk:first-child img[src$="${fromDesktop}"]`).waitFor({timeout:10000});
  assert.equal(await ph('.stab.on').getAttribute('data-st'),'recv');
  console.log('PASS OA 换图，手机页面留在原单原环节并显示新图');

  await field.blur();await oa('#railBack').click();await oa('#orderQuery').waitFor();
  await ph('#back').click();await open('lab-PO-1221-01');
  const readonly=await change(0,'#253b52');await shown('.ro-tbl',readonly);
  await oa('.ro-tbl .pview').click();await shown('#photoBox.on',readonly);await oa('#pboxClose').click();
  await change(0,null);await oa('.ro-tbl .pview').waitFor({state:'detached'});
  console.log('PASS 已提交只读表格、预览和删除同步，无需重新编辑');

  await oa('#railBack').click();await ph('#back').click();await open('lab-PO-1220-01');
  await oa('.top-prog [data-si="2"]').click();await ph('[data-st=dissoc]').click();
  assert.equal(await ph('[data-st=load]').count(),0);
  const left=await change(0,'#6a5348'),right=await change(0,'#3e5a51',1);
  await shown('.pwrap:has(input[data-img=countimg])',left);await shown('.pwrap:has(input[data-img=microimg])',right);
  await ph('[data-st=sort]').click();assert.deepEqual(await ph('.slot .lb').allTextContents(),['流式分选图','流式分选图']);
  const sorted=await change(1,'#2c5650');
  await shown('[data-sort-photos] [data-photo-sid="entry-TEST-10"]',sorted);
  assert.equal(await oa('[data-sort-photos] img').count(),1);
  await oa('[data-sort-photos] button').click();await shown('#photoBox.on',sorted);
  await change(1,null);await oa('#photoBox.on').waitFor({state:'hidden'});
  console.log('PASS 不同图位独立关联，另一个样本的分选照片可预览，删除后大图同步关闭');

  await oa('#railBack').click();await ph('#back').click();await open('lab-PO-1219-02');
  await oa('.top-prog [data-si="2"]').click();await ph('[data-st=sort]').click();
  assert.deepEqual(await ph('.slot .lb').allTextContents(),['磁珠分选图','磁珠分选图']);
  const beadId='entry-TEST-18',beadSlot=`.is-ro [data-photo-stage=sort][data-photo-key=beadimg][data-photo-sid="${beadId}"]`;
  const bead=await change(1,'#003e73');await shown(beadSlot,bead);
  assert.equal(await oa('.is-ro [data-photo-key=sortimg],.is-ro [data-photo-key=gem],.is-ro .pbtn2').count(),0);
  assert.equal(await oa('[data-sort-photos] strong').innerText(),'磁珠分选图');
  assert.equal((await state()).D[beadId].sort.beadimg__t,bead);
  assert.equal((await state()).D[beadId].sort.sortimg__t,undefined);
  await oa(beadSlot+' .pview').click();await shown('#photoBox.on',bead);
  assert.match(await oa('#pboxName').innerText(),/磁珠分选图/);
  const replaced=await change(1,'#964e12');await shown('#photoBox.on',replaced);
  await change(1,null);await oa('#photoBox.on').waitFor({state:'hidden'});await oa(beadSlot).waitFor({state:'detached'});
  await ph('[data-st=load]').click();assert.deepEqual(await ph('.slot .lb').allTextContents(),['油包水图','油包水图']);
  console.log('PASS 独立手机页只列适用入口，磁珠照片新增、替换、删除同步到 OA 只读页与大图，油包水仅上机');

  await oa('#railBack').click();await ph('#back').click();await open('lab-PO-1228-01');
  await oa('.top-prog [data-si="3"]').click();await ph('[data-st=load]').click();
  const last=await change(1,'#2c6555');await shown('.ro-tbl [data-photo-sid="entry-TEST-04"][data-photo-key=gem]',last);
  assert.equal(await oa('.ro-tbl [data-photo-sid="entry-TEST-03"] img').count(),0);
  await oa('#railBack').click();await ph('#back').click();await open(oid);await choose(sid);
  let unlock;const latch=new Promise(done=>{unlock=done;});
  await desktop.route('**/lab/api/state',async route=>{
    if(route.request().method()==='POST')await latch;
    await route.continue();
  });
  const pausing=desktop.waitForRequest(r=>r.method()==='POST' && r.url()===root+'/lab/api/state');
  await oa('.pfile').setInputFiles(await image('#38523a'));const pendingImage=(await pausing).postDataJSON().state.D[sid].recv.recvimg__t;
  const winning=await change(0,'#713a4c');unlock();await oa('#collabNotice').waitFor();
  await shown('.pwrap',pendingImage);assert.notEqual(pendingImage,winning);
  assert.equal((await state()).D[sid].recv.recvimg__t,winning);
  assert.deepEqual(errors,[]);
  console.log('PASS 只读页照片按样本定位；两端同时替换同一张图时保留冲突，不覆盖先保存的照片');
}finally{
  await browser.close();for(const s of [home,app]){s.closeAllConnections();s.close();}
}
