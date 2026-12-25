import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {demo} from './preview.mjs';
import {photoApp} from '../demo/photo-app.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const dir=resolve(process.argv[2],'public');
const browser=await chromium.launch({channel:'chrome'});
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;};
async function check(width){
  const jobs=[];
  const app=demo({original:true,monthly:true,readCount(){
    const job=Promise.withResolvers();jobs.push(job);return job.promise;
  }}),lab=await listen(app);
  const photo=photoApp(dir,{port:app.address().port,mount:'/lab'}),root=await listen(photo);
  const page=await browser.newPage({viewport:{width,height:800},isMobile:width<820,hasTouch:width<820,locale:'zh-CN'});
  page.setDefaultTimeout(5500);
  const errors=[],checks=[];let previews=0;
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{
    if(r.url()===root+'/api/photo-preview')previews++;
    if(r.url()===root+'/api/photo-check')checks.push(r.status());
    else if(r.status()>=400)errors.push([r.status(),r.url()]);
  });
  const $=s=>page.locator(s),shot=async name=>{
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await $('body').evaluate(el=>[...el.querySelectorAll('button:not([hidden]),.photo-actions label')].every(e=>e.getBoundingClientRect().right<=innerWidth+1)));
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/photos-${name}-${width}.png`});
  };
  const get=async url=>{const r=await fetch(url);assert.ok(r.ok);return r.json();};
  const upload=async (selector,color)=>{
    const img=await page.evaluate(color=>{const c=document.createElement('canvas');c.width=420;c.height=160;
      const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,c.width,c.height);return c.toDataURL().split(',')[1];},color);
    const wait=page.waitForResponse(r=>r.url()===root+'/api/photo-link');
    const chooser=page.waitForEvent('filechooser');await $(selector).first().click();
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await (await chooser).setFiles({name:'photo.png',mimeType:'image/png',buffer:Buffer.from(img,'base64')});
    assert.ok((await wait).ok());await $('#busy').waitFor({state:'hidden'});
    await $('.shot img').first().evaluate(el=>el.decode());
    assert.equal(await $('.shot img').first().evaluate(el=>el.naturalWidth),420);
  };
  try{
    assert.equal((await get(root+'/.well-known/catsco-app.json')).app_id,'yunzhun-photos');
    assert.equal((await get(root+'/manifest.webmanifest')).start_url,'./');
    assert.deepEqual(await get(root+'/api/photo-needs'),await get(lab+'/lab/api/photo-needs'));
    assert.equal((await fetch(root+'/api/state')).status,404);
    assert.equal((await fetch(root+'/api/photo',{method:'POST',headers:{origin:'https://example.org'}})).status,403);
    await page.goto(root+'/');await $('.ord').first().waitFor();
    assert.equal(await page.title(),'云准拍照');assert.ok(!await $('#back').isVisible());
    assert.equal(await $('#nAll').innerText(),'23');await shot('list');
    await $('#q').fill('HX260022');await $('.ord').click();
    assert.equal(await $('.sblk').count(),2);assert.equal(await $('button[data-camera]').count(),2);
    assert.equal(await $('input[capture=environment][hidden]').count(),2);
    await page.waitForFunction(()=>{
      const icons=[...document.querySelectorAll('.photo-icon use')];
      return icons.length===6 && icons.every(el=>el.getBBox().width>0);
    });
    await shot('order');await upload('input[data-up]:not([capture])','#215745');
    const current=async()=> (await get(lab+'/lab/api/state')).state.D['entry-TEST-22'].recv.recvimg__t;
    const a=await current();assert.ok(a);assert.ok((await fetch(lab+'/lab/api/photo/'+a)).ok);
    await upload('.shot input:not([capture])','#5f5351');assert.notEqual(await current(),a);await shot('image');
    assert.deepEqual(await get(root+'/api/photo-needs'),await get(lab+'/lab/api/photo-needs'));
    await page.goBack();await $('#q').waitFor();assert.equal(await $('#q').inputValue(),'HX260022');
    await $('.ord').click();await $('#photoRefresh').click();await $('#photoRefresh:enabled').waitFor();
    await $('#back').click();await $('#q').waitFor();assert.equal(await $('.ord').count(),1);
    await $('#q').fill('PO-1215-04');await $('.ord').click();assert.equal(await $('[data-up]').count(),0);
    await $('#back').click();await $('#q').fill('PO-1228-01');await $('.ord').click();await $('[data-st=dissoc]').click();
    const sid='entry-TEST-03',state=async()=>(await get(lab+'/lab/api/state')).state;
    const before=await state();assert.equal(before.SAMPLES.find(s=>s.id===sid).st.dissoc.review.state,'passed');
    const slot=$('.sblk').first().locator('.slot').first(),values=slot.locator('.read-values');
    const preview=page.waitForRequest(r=>r.url()===root+'/api/photo-preview');
    await upload('input[data-up]:not([capture])','#245746');await preview;
    await slot.locator('.read-state').filter({hasText:'识别中'}).waitFor();
    const input=await $('.sblk').first().locator('.slot').nth(1).locator('[data-camera]').elementHandle();
    const linked=await state();assert.equal(linked.rev,before.rev+1);
    const file=linked.D[sid].dissoc.countimg__t;assert.ok(file);
    assert.deepEqual(linked.D[sid].dissoc,{...before.D[sid].dissoc,countimg__t:file});
    assert.deepEqual(linked.SAMPLES,before.SAMPLES);assert.equal(jobs.length,1);
    jobs[0].resolve({fconc:'165000',fviab:'77.8'});
    const edit=slot.getByRole('button',{name:'修改读数'}),conc=slot.locator('[name=fconc]'),rate=slot.locator('[name=fviab]');
    const save=slot.getByRole('button',{name:'保存',exact:true});
    await values.filter({hasText:'1.65 × 10'}).waitFor();assert.match(await values.innerText(),/77\.8%/);
    assert.equal(await values.locator('sup').innerText(),'5');
    await page.waitForFunction(()=>document.querySelector('.read-edit use')?.getBBox().width>0);
    assert.match(await slot.locator('.ok').innerText(),/仅核对/);assert.ok(await input.evaluate(el=>el.isConnected));
    await shot('reading');await page.reload();await $('[data-st=dissoc]').click();
    await values.filter({hasText:'77.8%'}).waitFor();assert.equal(jobs.length,1);assert.deepEqual(await state(),linked);
    await edit.click();assert.equal(await conc.inputValue(),'1.65e+05');assert.equal(await rate.inputValue(),'77.8');
    await rate.fill('82');await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await shot('edit');assert.equal(await rate.inputValue(),'82');
    await slot.getByRole('button',{name:'取消'}).click();assert.deepEqual(await state(),linked);
    await edit.click();await rate.fill('101');await save.click();
    await slot.locator('[role=alert]').filter({hasText:'100%'}).waitFor();assert.equal(await rate.inputValue(),'101');
    assert.deepEqual(await state(),linked);await rate.fill('79.4');await conc.fill('1.85e+05');await save.click();
    await values.filter({hasText:'1.85 × 10'}).waitFor();assert.match(await values.innerText(),/79\.4%/);
    assert.match(await slot.locator('.ok').innerText(),/已核对/);assert.equal(await values.locator('sup').innerText(),'5');
    const checked=await state(),{countRead,...official}=checked.D[sid].dissoc;
    assert.equal(checked.rev,linked.rev+1);assert.deepEqual(official,linked.D[sid].dissoc);assert.deepEqual(checked.SAMPLES,linked.SAMPLES);
    assert.deepEqual(countRead.checked.values,{fconc:'185000',fviab:'79.4'});assert.deepEqual(countRead.checked.applied,[]);
    const reads=previews;await page.reload();await $('[data-st=dissoc]').click();
    await values.filter({hasText:'79.4%'}).waitFor();assert.equal(previews,reads);assert.deepEqual(await state(),checked);
    await edit.click();assert.equal(await conc.inputValue(),'1.85e+05');await conc.fill('120000');
    const remote=(await get(root+'/api/photo-needs')).orders.flatMap(o=>o.samples).find(s=>s.id===sid).slots.find(s=>s.field==='countimg');
    const correction=await fetch(root+'/api/photo-check',{method:'POST',headers:{origin:root,'content-type':'application/json'},
      body:JSON.stringify({sid,file,version:remote.countRead.version,values:{fconc:'203000',fviab:''}})});
    assert.ok(correction.ok);await save.click();await slot.locator('[role=alert]').filter({hasText:'已更新'}).waitFor();
    assert.equal(await conc.inputValue(),'120000');assert.ok(await save.isDisabled());
    await slot.getByRole('button',{name:'重新读取'}).click();await values.filter({hasText:'2.03 × 10'}).waitFor();
    assert.match(await values.innerText(),/未填写/);assert.doesNotMatch(await values.innerText(),/79\.4%|77\.8%/);
    await $('#back').click();await $('#q').fill('PO-1220-01');await $('.ord').click();await $('[data-st=dissoc]').click();
    await upload('input[data-up]:not([capture])','#955740');await slot.locator('.read-state').filter({hasText:'识别中'}).waitFor();
    assert.equal(jobs.length,2);jobs[1].resolve({fviab:'0'});
    await values.filter({hasText:'0%'}).waitFor();assert.match(await values.innerText(),/未读出/);
    assert.match(await slot.locator('.ok').innerText(),/待核对/);assert.doesNotMatch(await slot.locator('.ok').innerText(),/仅核对/);
    assert.equal((await state()).D['entry-TEST-09'].dissoc.fviab,'0');
    await edit.click();assert.equal(await conc.inputValue(),'');assert.equal(await rate.inputValue(),'0');
    await conc.fill('165000');await rate.fill('77.8%');await save.click();await values.filter({hasText:'1.65 × 10'}).waitFor();
    const draft=(await state()).D['entry-TEST-09'].dissoc;
    assert.deepEqual([draft.fconc,draft.fviab],['165000','77.8']);assert.deepEqual(draft.countRead.values,{fviab:'0'});
    assert.deepEqual(draft.countRead.checked.applied,['fconc','fviab']);assert.deepEqual(draft.countRead.auto,{});
    assert.deepEqual(checks,[400,200,409,200]);assert.deepEqual(errors,[]);
    console.log('PASS',width,'独立拍照、指数与核对、取消、错误和冲突、审核原件保护、重开及草稿回填');
  }finally{
    for(const job of jobs)job.resolve({});
    await page.close();for(const s of [photo,app]){s.closeAllConnections();s.close();}
  }
}
try{for(const w of [375,320,820,1366])await check(w);}finally{await browser.close();}
