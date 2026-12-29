// Exercise the real photo page and order form against disposable loopback instances only.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {attachedPhotos} from '../demo/photos.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
async function launch(options={}){
  const app=demo({original:true,monthly:true,...options}).listen(0,'127.0.0.1');
  await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  const get=async path=>{
    const r=await fetch(origin+path);assert.equal(r.status,200,path);return r.json();
  };
  return {origin,get,close(){app.closeAllConnections();app.close();}};
}
async function check(width){
  const server=await launch();
  const {get,origin}=server;
  const mobile=width<=480;
  const page=await browser.newPage({viewport:{width,height:860},isMobile:mobile,hasTouch:mobile,locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  const errors=[];
  page.setDefaultTimeout(4600);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)errors.push([r.url(),r.status()]);});
  await page.route('**/*',r=>{
    if(new URL(r.request().url()).origin===origin)return r.continue();
    errors.push('外部请求');return r.abort();
  });
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const row=no=>$('[data-open="lab-'+no+'"]');
  const needs=async()=> (await get('/lab/api/photo-needs')).orders;
  const state=async()=> (await get('/lab/api/state')).state;
  const post=(route,body)=>fetch(origin+'/lab/api/'+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const photo=async color=>({name:'mock.png',mimeType:'image/png',buffer:Buffer.from(await page.evaluate(color=>{
    const c=document.createElement('canvas');c.width=360;c.height=120;const ctx=c.getContext('2d');
    ctx.fillStyle=color;ctx.fillRect(0,0,360,120);ctx.fillStyle='white';ctx.font='bold 24px sans-serif';ctx.fillText('TEST / 22',110,70);
    return c.toDataURL('image/png').split(',')[1];
  },color),'base64')});
  const imgOK=async img=>{await img.waitFor();assert.ok(await img.evaluate(async el=>{await el.decode();return el.naturalWidth===360 && el.naturalHeight===120;}));};
  const shot=async name=>{
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/photo-'+name+'-'+width+'.png',animations:'disabled'});
  };
  const openForm=async no=>{await row(no).locator('.oc-open').click();await $('.top-prog [data-si="1"]').click();};
  const back=async()=>{await $('#railBack').click();await $('#orderQuery').waitFor();};
  const formSlot=key=>$(`.pg.on .pwrap[data-photo-key="${key}"]`);
  const batchSlot=(key,id)=>$(`#bcTables .bc-photo[data-photo-key="${key}"][data-photo-sid="${id}"]`);
  async function buttonOnly(slot,hasPhoto=false){
    const button=slot.getByRole('button',{name:hasPhoto?'换照片':'上传照片',exact:true});
    await button.waitFor();assert.ok(await button.isEnabled());
    assert.equal(await slot.locator('input:not([type=file]),textarea,[contenteditable],.inp').count(),0);
    assert.equal(await slot.locator('input[type=file][hidden][accept="image/*"]').count(),1);
    assert.equal(await slot.locator('.pview').count(),Number(hasPhoto));
    await button.locator('svg use').waitFor({state:'visible'});
    assert.ok(await button.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().height>=
      (matchMedia('(pointer: coarse)').matches?44:32)));
    return button;
  }
  async function selectPhoto(slot,file,replace=false){
    const button=await buttonOnly(slot,replace);
    const [dialog]=await Promise.all([page.waitForEvent('filechooser'),
      mobile?button.tap():replace?button.click():button.press('Enter')]);
    assert.equal(await dialog.element().getAttribute('type'),'file');await dialog.setFiles(file);
  }
  const link=async perform=>{
    const response=page.waitForResponse(r=>r.url().endsWith('/lab/api/photo-link') && r.request().method()==='POST');
    await perform();assert.equal((await response).status(),200);await $('#busy').waitFor({state:'hidden'});
  };
  try{
    const start=await state(),finance=await get('/staff/api/settlement');
    const orders=await needs();
    assert.equal(orders.length,23);assert.equal(orders.reduce((n,o)=>n+o.sampleCount,0),47);
    assert.equal(orders.find(o=>o.no==='PO-20261223-03').sampleCount,6);
    assert.ok(orders.every(o=>o.samples.every(s=>s.slots[0].field==='recvimg' && !s.slots[0].due)));
    const multi='PO-1222-01',sid='entry-TEST-22';
    const receiptOrder=orders.find(o=>o.legacyNo===multi);
    assert.deepEqual([receiptOrder.missing,receiptOrder.total],[0,0]);
    const legacy=structuredClone(start),oldText='旧留档-23.jpg';
    legacy.D['entry-TEST-23'].recv.recvimg=oldText;
    legacy.D['entry-TEST-09'].dissoc.countimg='PH-261224-03';
    legacy.ORD['lab-PO-1221-02'].dissoc.sort='磁珠';
    assert.equal((await post('state',{state:legacy,baseState:start})).status,200);
    assert.equal((await post('photo',{image:'data:image/png;base64,Zm9v'})).status,400);
    await page.goto(origin+'/console/#/lab-oa');
    await page.route('**/lab/api/photo-needs',r=>r.abort('failed'),{times:1});
    await $('#railPhotos').click();await $('#retry').waitFor();assert.match(await $('#view').innerText(),/订单读取失败/);
    await $('#retry').click();await row(multi).waitFor();
    assert.equal(await $('#nAll').innerText(),'23');assert.equal(await $('#nMiss').innerText(),'16');
    await shot('list');
    await $('#q').fill(multi);assert.equal(await $('#view .ord-no').innerText(),'PO-20261222-01');await $('#q').fill('');
    await row('PO-1215-04').click();assert.equal(await $('[data-up]').count(),0);await $('#back').click();
    await $('#q').fill('KD-22-A');assert.equal(await $('#view .ord').count(),1);
    await $('#q').fill('HX260022');assert.equal(await $('#view .ord').count(),1);
    assert.equal(await $('#nMiss').innerText(),'0');
    await $('#seg [data-f=miss]').click();assert.equal(await row(multi).count(),0);
    await $('#seg [data-f=all]').click();
    await row(multi).click();await $('.stab.on[data-st=recv]').waitFor();
    assert.equal(await $('.sblk').count(),2);
    assert.equal(await $('[data-st=recv] i').innerText(),'选填');
    assert.deepEqual(await $('.slot .lb').allTextContents(),['收样图（选填）','收样图（选填）']);
    const first=$('.sblk').first(),second=$('.sblk').last();
    const a=await photo('#146851'),b=await photo('#876799');
    await link(async()=>{
      assert.equal(await first.locator('[data-camera]').count(),Number(mobile));
      const opened=page.waitForEvent('filechooser');await first.locator('[data-up]').click();await (await opened).setFiles(a);
    });
    await imgOK(first.locator('img'));assert.equal(await second.locator('img').count(),0);
    assert.equal(await $('[data-st=recv] i').innerText(),'已传 1 张');
    const one=(await needs()).find(o=>o.legacyNo===multi);
    assert.deepEqual([one.total,one.missing,...one.samples.map(s=>s.missing)],[0,0,0,0]);
    await shot('attached');
    const firstFile=(await state()).D[sid].recv.recvimg__t;
    assert.equal((await state()).D['entry-TEST-23'].recv.recvimg__t,undefined);
    const target={file:firstFile,stage:'recv',field:'recvimg',sid};
    for(const changes of [{stage:'load'},{sid:'miss'},{field:'sname'},{sid:'entry-TEST-05'}]){
      assert.equal((await post('photo-link',{...target,...changes})).status,403);
    }
    await link(()=>first.locator('[data-up]').setInputFiles(b));await imgOK(first.locator('img'));
    const changed=(await state()).D[sid].recv.recvimg__t;
    assert.notEqual(firstFile,changed);
    assert.equal((await post('photo-link',{...target,previous:firstFile,file:''})).status,409);
    assert.equal((await fetch(origin+'/lab/api/photo/'+firstFile)).status,404);
    await link(()=>second.locator('[data-up]').setInputFiles(a));
    await $('#back').click();assert.equal(await $('#q').inputValue(),'HX260022');
    await $('#seg [data-f=done]').click();await row(multi).waitFor();assert.equal(await $('#nDone').innerText(),'1');
    await row(multi).click();page.once('dialog',d=>d.accept());
    assert.deepEqual((await state()).SAMPLES,start.SAMPLES);
    await link(()=>second.locator('[data-del]').click());
    assert.equal(await $('[data-st=recv] i').innerText(),'已传 1 张');
    assert.equal((await state()).D['entry-TEST-23'].recv.recvimg__t,undefined);
    assert.equal((await state()).D[sid].recv.recvimg__t,changed);
    await page.reload();await openForm(multi);
    await $('[data-tab-sid="entry-TEST-22"]').click();await imgOK($('.pview img').first());
    await $('.pview').first().click();await imgOK($('#photoBox.on img'));await $('#pboxClose').click();
    await $('[data-tab-sid="entry-TEST-23"]').click();
    const receipt=formSlot('recvimg');assert.equal(await receipt.innerText(),'上传照片');
    await selectPhoto(receipt,b);await imgOK(receipt.locator('img'));await buttonOnly(receipt,true);
    await $('[data-batch-sk=recv]').first().click();
    const batch=batchSlot('recvimg','entry-TEST-23');
    await imgOK(batch.locator('img'));
    const prior=await batch.locator('img').getAttribute('src');
    await batch.locator('.pview').click();await imgOK($('#photoBox.on img'));
    assert.equal(await $('#pboxImg').getAttribute('src'),prior);await $('#pboxClose').click();
    await selectPhoto(batch,a,true);
    await batch.locator('img:not([src="'+prior+'"])').waitFor();await imgOK(batch.locator('img'));
    assert.equal(await receipt.locator('img').getAttribute('src'),await batch.locator('img').getAttribute('src'));
    await $('#bcDone').click();await back();
    await $('#railPhotos').click();await row(multi).filter({hasText:'当前已齐'}).waitFor();
    await row(multi).click();await imgOK(second.locator('img'));await $('#back').click();
    await row('PO-1221-01').click();assert.equal(await $('.stab.on').getAttribute('data-st'),'dissoc');
    await $('.stab[data-st=recv]').click();
    await link(()=>first.locator('input[data-up]').first().setInputFiles(a));
    assert.equal(await $('.stab.on').getAttribute('data-st'),'recv');
    await $('#back').click();await $('#back').click();await openForm('PO-1221-01');
    assert.equal(await $('.ro-tbl [data-photo-key] :is(input,.pbtn2)').count(),0);
    await $('.ro-tbl .pview').click();await imgOK($('#photoBox.on img'));await $('#pboxClose').click();
    const saved=await state();
    assert.equal(saved.D['entry-TEST-23'].recv.recvimg,oldText);
    // The order editor stamps edits, but never submits a stage or changes a review for an attachment.
    const submitted=s=>s.SAMPLES.map(sample=>[sample.id,Object.fromEntries(Object.entries(sample.st).filter(([,v])=>v.state || v.review))]);
    assert.deepEqual(submitted(saved),submitted(start));
    assert.equal(saved.D['entry-TEST-20'].recv.recvimg__t.startsWith('local-'),true);
    const initialPhotos={};
    for(const file of attachedPhotos(saved))initialPhotos[file]=Buffer.from(await (await fetch(origin+'/lab/api/photo/'+file)).arrayBuffer()).toString('base64');
    assert.equal(Object.keys(initialPhotos).length,3);
    const restart=await launch({initialLab:saved,initialPhotos});
    try {
      const after=await restart.get('/lab/api/photo-needs');assert.deepEqual(after.orders,await needs());
      for(const [file,encoded] of Object.entries(initialPhotos)){
        const r=await fetch(restart.origin+'/lab/api/photo/'+file);assert.equal(r.headers.get('content-type'),'image/jpeg');
        assert.equal(Buffer.from(await r.arrayBuffer()).toString('base64'),encoded);
      }
    } finally{restart.close();}
    console.log('PASS',width,'拍照清单、失败重试、按样本上传和替换、删除、刷新、表单互通、归档保护、照片迁移');
    await back();await openForm('PO-1221-02');await $('.top-prog [data-si="2"]').click();
    await buttonOnly(formSlot('beadimg'));assert.equal(await formSlot('sortimg').count(),0);
    await back();await openForm('PO-1220-01');await $('.top-prog [data-si="2"]').click();
    for(const key of ['countimg','microimg','sortimg'])await buttonOnly(formSlot(key));
    assert.equal(await formSlot('sortimg').getAttribute('data-photo-label'),'流式分选图');
    assert.equal(await $('.pg.on :is([data-photo-key=beadimg],[data-photo-stage=load])').count(),0);
    for(const key of ['dnote','fconc','fviab'])assert.ok(await $(`.pg.on input[data-k="${key}"]`).isEditable());
    assert.equal(await formSlot('countimg').innerText(),'上传照片');await shot('form');
    await $('[data-batch-sk=dissoc]').first().click();
    const sample='entry-TEST-10';
    for(const key of ['countimg','microimg','sortimg'])await buttonOnly(batchSlot(key,sample));
    for(const key of ['dnote','fconc','fviab'])assert.ok(await $(`#bcTables input[data-bl="s:${sample}"][data-bk="${key}"]`).isEditable());
    const sort=batchSlot('sortimg',sample);
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/lab/api/state') && r.request().method()==='POST' &&
      r.request().postDataJSON().state?.D[sample].sort?.sortimg__t && r.ok()),selectPhoto(sort,b)]);
    await imgOK(sort.locator('img'));
    const linked=await state();assert.ok(linked.D[sample].sort.sortimg__t.startsWith('local-'));
    assert.equal(linked.D[sample].dissoc.sortimg__t,undefined);assert.equal(linked.D[sample].sort.sortimg,undefined);
    assert.equal(linked.D['entry-TEST-09'].dissoc.countimg,'PH-261224-03');
    assert.equal(linked.D['entry-TEST-09'].sort?.sortimg__t,undefined);
    await $('#bcDone').click();await $(`[data-tab-sid="${sample}"]`).first().click();await buttonOnly(formSlot('sortimg'),true);
    const pickSort=async value=>{
      const details=$('details[data-fold="分选"]');
      if(!await details.evaluate(el=>el.open))await details.locator('summary').click();
      await $(`.pick[data-k=sort] [data-v="${value}"]`).click();
    };
    const flowFile=linked.D[sample].sort.sortimg__t;
    await pickSort('磁珠分选');
    assert.equal(await formSlot('sortimg').count(),0);
    const beads=formSlot('beadimg');
    assert.equal(await beads.getAttribute('data-photo-label'),'磁珠分选图');
    assert.equal(await beads.getAttribute('data-photo-stage'),'sort');
    await Promise.all([page.waitForResponse(r=>r.url().endsWith('/lab/api/state') && r.request().method()==='POST' &&
      r.request().postDataJSON().state?.D[sample].sort?.beadimg__t && r.ok()),selectPhoto(beads,a)]);
    const both=await state(),beadFile=both.D[sample].sort.beadimg__t;
    assert.ok(beadFile.startsWith('local-'));assert.notEqual(beadFile,flowFile);
    assert.equal(both.D[sample].sort.sortimg__t,flowFile);assert.equal(both.D[sample].dissoc.beadimg__t,undefined);
    assert.equal(both.D['entry-TEST-09'].sort?.beadimg__t,undefined);
    await beads.locator('.pview').click();await imgOK($('#photoBox.on img'));assert.match(await $('#pboxName').innerText(),/磁珠分选图/);
    await $('#pboxClose').click();await shot('beads');
    const none=async()=>assert.equal(await $('.pg.on [data-photo-stage=sort],#sheet.on #bcTables [data-photo-stage=sort]').count(),0);
    const resume=Promise.withResolvers();
    await page.route('**/lab/api/photo',async r=>{await resume.promise;await r.continue();},{times:1});
    try {
      await Promise.all([page.waitForRequest('**/lab/api/photo'),selectPhoto(beads,b,true)]);
      await pickSort('流式分选');
    } finally { resume.resolve(); }
    await $('#toast.on').filter({hasText:'记录已更新，请重新选择照片'}).waitFor();
    assert.equal(await formSlot('sortimg').locator('img').getAttribute('src'),'api/photo/'+flowFile);
    await pickSort('无');await none();await pickSort('其他');await none();
    await $('[data-batch-sk=dissoc]').first().click();await none();
    const method=$('#bcShared select[data-bk=sort]');
    for(const value of ['去死','去碎片','无','其他']){await method.selectOption(value);await none();}
    for(const [value,key,file] of [['磁珠分选','beadimg',beadFile],['流式分选','sortimg',flowFile]]){
      await method.selectOption(value);
      assert.deepEqual(await $('#bcTables [data-photo-stage=sort]').evaluateAll(els=>els.map(el=>el.dataset.photoKey)),[key,key]);
      assert.equal(await $('#bcTables th').filter({hasText:value+'图'}).count(),1);
      await buttonOnly(batchSlot(key,'entry-TEST-09'));await buttonOnly(batchSlot(key,sample),true);
      assert.equal(await batchSlot(key,sample).locator('img').getAttribute('src'),'api/photo/'+file);
      assert.equal(await $('#bcTables [data-photo-stage=load]').count(),0);
    }
    await $('#bcDone').click();await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();
    assert.equal(await formSlot('sortimg').locator('img').getAttribute('src'),'api/photo/'+flowFile);
    assert.deepEqual((await state()).D[sample].sort,both.D[sample].sort);
    console.log('PASS',width,'普通表单和批量表切换分选入口、历史简称、流式和磁珠同样本独立留存、不适用时不显示旧图');
    await back();await openForm('PO-1219-02');await $('.top-prog [data-si="3"]').click();
    await buttonOnly(formSlot('gem'));await $('[data-batch-sk=load]').first().click();
    await buttonOnly(batchSlot('gem','entry-TEST-17'));assert.equal(await $('[data-photo-stage=sort]').count(),0);await $('#bcDone').click();
    assert.deepEqual(await get('/staff/api/settlement'),finance);assert.deepEqual(errors,[]);
    console.log('PASS',width,'六类照片位仅显示上传或换图按钮，批量预览与分选图归属正确，旧文字、备注和读数保留');

    for(const [no,count,attach] of [['PO-TEST-01',1,false],['PO-1223-01',4,false],['PO-1223-02',3,true]]){
      const ids=start.SAMPLES.filter(s=>s.oid==='lab-'+no).map(s=>s.id);
      assert.equal(ids.length,count);
      await back();await openForm(no);
      const field=$('.pg.on [data-field=recvimg]');
      assert.equal(await field.locator('.lb .t').innerText(),'收样图（选填）');
      assert.equal(await field.getAttribute('data-required'),'0');assert.equal(await field.locator('.rq').count(),0);
      if(count>1){
        await $('[data-batch-sk=recv]').click();
        assert.equal(await $('#bcTables th').filter({hasText:'收样图（选填）'}).count(),1);
        assert.equal(await $('#bcTables [data-photo-key=recvimg] .pbtn2').count(),count);
        if(attach){
          const target=batchSlot('recvimg',ids[1]);
          await selectPhoto(target,a);await imgOK(target.locator('img'));
          assert.equal(await $('#bcTables [data-photo-key=recvimg] img').count(),1);
          await shot('optional-batch');
        }
        await $('#bcDone').click();
      }
      await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();
      const files=s=>ids.map(id=>s.D[id].recv.recvimg__t || '');
      const draft=files(await state());
      if(attach)assert.match(draft[1],/^local-/);
      assert.deepEqual(draft,ids.map((id,i)=>attach && i===1?draft[1]:''));
      await $('[data-donestage]:enabled').click();
      assert.equal(await $('#shOk').innerText(),'确认');assert.equal(await $('#shIn .miss').count(),0);
      await $('#shOk').click();await $('#toast.on').filter({hasText:'已确认 '+count+' 个样品'}).waitFor();
      await page.reload();await openForm(no);
      assert.equal(await $('.ro-tbl th').filter({hasText:'收样图（选填）'}).count(),1);
      assert.equal(await $('.ro-tbl [data-photo-key=recvimg] img').count(),Number(attach));
      const result=await state();assert.deepEqual(files(result),draft);
      assert.ok(ids.every(id=>result.SAMPLES.find(s=>s.id===id).st.recv.state==='已提交'));
      const checked=(await needs()).find(o=>o.id==='lab-'+no);
      assert.deepEqual(checked.samples.map(s=>s.slots.find(p=>p.field==='recvimg').file),draft);
      assert.ok(checked.samples.every(s=>s.slots.find(p=>p.field==='recvimg').due===false));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'收样图选填：单份和四份零图、三份仅第二份一张，草稿、确认、刷新和清单归属一致');
  } catch(e){
    console.error('页面',width,errors,(await $('body').innerText().catch(()=>'')).slice(0,280));
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/photo-failed-'+width+'.png'});
    throw e;
  } finally{await page.close();server.close();}
}
try{
  const results=await Promise.allSettled((process.env.WIDTHS || '1366,375').split(',').map(w=>check(Number(w))));
  for(const result of results)if(result.status==='rejected')throw result.reason;
}finally{await browser.close();}
