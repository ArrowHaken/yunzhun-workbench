import {createRequire} from 'node:module';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {demo} from './preview.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const tabs=['订单信息','收样入库','组织解离','上机','回收扩增与建库','测序','加测'];
const filters=['全部','待收样','待解离','待上机','待扩增建库','待测序','已完成','已归档'];
const no='PO-1209-01', multi='PO-1228-01';
async function check(width){
  // Retain the sparse legacy fixtures here to cover missing dates and unlinked orders.
  const server=demo({original:true,monthly:true,scenarios:false}).listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({viewport:{width,height:840},timezoneId:'Asia/Shanghai',locale:'zh-CN',serviceWorkers:'block'});
  const errors=[];
  page.setDefaultTimeout(4700);
  page.on('dialog',async d=>{errors.push('意外弹窗：'+d.message());await d.dismiss();});
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.copied=s;}}}));
  page.on('pageerror',e=>errors.push(e.stack));
  page.on('response',res=>{if(res.status()>=400)errors.push([res.status(),res.url()]);});
  page.on('console',msg=>{if(msg.type()==='error' && !msg.text().includes('net::ERR_FAILED'))errors.push(msg.text());});
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin===origin)return route.continue();
    errors.push('非本机请求：'+u.origin);return route.abort();
  });
  const view=page.frameLocator('#stage iframe:not([hidden])');
  const $=s=>view.locator(s),rows=$('.ocord-row'),search=$('#orderQuery');
  const row=n=>$('[data-open="lab-'+n+'"]');
  const shot=async(name,clip)=>{
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/oa-${name}-${width}.png`,animations:'disabled',clip});
  };
  const selected=page.locator('#tabs [aria-selected=true]');
  const back=async (n,target)=>{
    assert.ok(!page.url().includes('PO-'));
    assert.equal(new URL(page.url()).hash,'#/'+target);
    assert.equal(await selected.getAttribute('id'),'tab-'+target);
    assert.equal(await page.locator('#linkedNo').innerText(),n);
    await page.locator('#backToOrder').click();
    await row(n).locator('.oc-open:focus').waitFor();
    assert.equal(new URL(page.url()).hash,'#/lab-oa');
    assert.equal(await selected.getAttribute('id'),'tab-lab-oa');
    assert.ok(await page.locator('#labContext').isHidden());
  };
  const json=async url=>{const res=await fetch(origin+url);assert.ok(res.ok);return res.json();};
  const copyOptions=async()=>{
    if(!await $('#copyOptions[open]').count())await $('#copyOptions summary').click();
  };
  const copied=async id=>{
    if(id!=='copyForm')await copyOptions();
    await $('#'+id).click();
    return $('body').evaluate(()=>window.copied.split('\n').map(line=>line.split('\t')));
  };
  const checkLedger=async()=>{
    await $('#clearLinked').click();
    assert.deepEqual(await $('#tabs button').allTextContents(),['诺禾90','瑞普基因22','海普洛斯 · 华大14']);
    assert.equal(await $('#tabs').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    assert.equal(await $('#tbody').getByText(/^TEST-/).count(),0);
    for(const [i,size,count,required] of [[0,90,19,6],[1,22,9,7],[2,14,18,7]]){
      await $('#tabs button').nth(i).click();
      assert.equal(await $('#tbody tr').count(),size);
      assert.equal(await $('#thead th').count(),count+3);
      assert.equal(await $('#copyForm').isDisabled(),true);
      const first=$('#tbody tr').first();
      await first.locator('input').check();
      const head=await $('#thead th').allTextContents(),req=await $('#thead th.req').allTextContents();
      assert.equal(req.length,required);
      await copyOptions();await $('#withHead').uncheck();
      const raw=await copied('copyForm');
      assert.equal(raw.length,1);assert.equal(raw[0].length,count);
      const shown=await first.locator('td').evaluateAll(cells=>cells.slice(3).map(c=>c.querySelector('.gap')?'':c.textContent));
      assert.ok(shown.every((v,i)=>v===raw[0][i]),'平台列值和原表不一致');
      await copyOptions();await $('#withHead').check();
      assert.deepEqual((await copied('copyForm'))[0],head.slice(3));
      assert.deepEqual((await copied('copyReq'))[0],req);
      assert.deepEqual((await copied('copyAll'))[0],head);
      assert.ok((await copied('copyPlain'))[0][0]===await first.locator('.keytxt').textContent());
      if(!i)await shot('ledger');
      if(i===2){
        const serial=head.indexOf('序列号')-3;
        assert.ok(serial>=0 && raw[0][serial]);
        await $('#q').fill(raw[0][serial]);
        assert.ok(await $('#tbody tr.sel').count()===1,'按序列号查不到原记录');
        await $('#q').fill('');
      }
      await $('#tbody input').nth(1).check();
      const multiple=await copied('copyForm');
      assert.equal(multiple.length,3);
      assert.ok(multiple.every(line=>line.length===count));
      assert.ok(multiple[1].every((value,col)=>value===raw[0][col]));
      assert.equal(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      assert.equal(await $('.copy-tools button').evaluateAll(bs=>bs.every(b=>b.scrollWidth<=b.clientWidth+1)),true);
    }
    assert.equal((await json('/register/api/register-state')).revision,0,'复制不应登记送测');
    await $('#tabs button').first().click();
    await $('#tbody input').first().check();
    const before=Number(await $('#tbody .g b').first().textContent());
    const ref=await $('#tbody .keytxt').first().textContent();
    const mode=name=>$(`[data-view=${name}]`).click();
    const saved=n=>$('#syncStatus').filter({hasText:'本机版本 '+n}).waitFor();
    for(const [revision,amount] of [[1,before/2],[2,before/4]]){
      await $('#batchSplit').click();await $('#batchG').fill(String(amount));await $('#batchOk').click();await saved(revision);
      assert.equal(await $('#tbody tr').count(),90);assert.equal(await $('#tbody tr.sel').count(),0);
      assert.equal(await $('#tabs button').first().textContent(),'诺禾90');
      assert.deepEqual((await $('#tbody .keytxt').allTextContents()).filter(t=>t===ref),[ref]);
      assert.equal(await $('#tbody .keytxt').first().evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
      assert.equal(await $('#tbody .remainder').count(),1);
      assert.equal(Number(await $('#tbody .g b').first().textContent()),amount);
      assert.equal(await $('#tbody .chip.wait').count(),90);
      await $('#tbody input').first().check();
    }
    const [,remaining]=await copied('copyForm');
    await $('#refreshState').click();await $('#tbody tr.sel').waitFor({state:'detached'});
    await mode('sent');
    assert.deepEqual(await $('#tbody .keytxt').allTextContents(),[ref,ref]);
    assert.deepEqual((await $('#tbody .g b').allTextContents()).map(Number),[before/4,before/2]);
    assert.deepEqual(await $('#tbody tr td:last-child').allTextContents(),['第 2 批','第 1 批']);
    const dates=await $('.sent-time').allTextContents();
    assert.ok(dates[0]>=dates[1] && /^\d{4}-\d\d-\d\d /.test(dates[1]));
    assert.equal(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    await shot('history');
    await $('#sentDay').selectOption(dates[0].slice(0,10));await $('#selAll').click();
    for(const id of ['markSent','batchSplit','markCancel'])assert.equal(await $('#'+id).isHidden(),true);
    const [fields,receipt]=await copied('copyAll');
    assert.deepEqual(fields,await $('#thead th').allTextContents());
    assert.deepEqual(receipt,[ref,String(before/4),dates[0],'诺禾','第 2 批']);
    await $('#tabs button').nth(1).click();await $('#tbody input').first().check();
    const [,second]=await copied('copyForm');
    assert.ok(second.length===19 && second.some(Boolean) && second.every((cell,i)=>cell===remaining[i]),'分批后平台列不完整');
    assert.equal((await json('/register/api/register-state')).revision,2);
    await mode('wait');assert.ok(await $('#actions').isHidden());
    await $('#tbody input').first().check();await $('#markSent').click();await $('#batchOk').click();await saved(3);
    assert.equal(await $('#tabs button').first().textContent(),'诺禾89');
    assert.ok(!(await $('#tbody .keytxt').allTextContents()).includes(ref));
    await $('#tabs button').nth(1).click();await $('#tbody input').first().check();await $('#markSent').click();await $('#batchOk').click();await saved(4);
    await mode('sent');
    assert.deepEqual(await $('#tabs button').allTextContents(),['全部平台4','诺禾3','瑞普基因1','海普洛斯 · 华大0']);
    await $('#q').fill(ref);
    assert.deepEqual((await $('#tbody .g b').allTextContents()).map(Number),[before/4,before/4,before/2]);
    await mode('wait');await $('#tabs button').first().click();
    assert.equal(await $('#tbody tr').count(),89);
    console.log('PASS',width,'三平台 126 行、原列序与留空、连续分批只留余量、整条移除、跨平台流水和只读复制');
  };
  const checkSheets=async()=>{
    assert.equal(await $('#sheetTabs .sheet-tab').count(),2);
    assert.deepEqual(await $('body').evaluate(()=>[Object.keys(window.YZ_INDEX_NUMS.tables).length,Object.values(window.YZ_INDEX_NUMS.tables).flat().length]),[8,801]);
    for(const [i,n] of [[0,23],[1,21],[0,23]]){
      await $('#sheetTabs .sheet-tab').nth(i).click();
      await $(i?'#yzSeqBand':'#yzBand').waitFor();
      await $(`.yz-flt-col option:nth-child(${n+1}):last-child`).waitFor({state:'attached'});
      await $('#yzFltCnt').filter({hasText:'2 / 126 行'}).waitFor();
      assert.equal(await $('.yz-band').count(),1);
      assert.equal(await $('#colHeaderTrack .col-head').count(),n);
      assert.ok(await $('#colHeaderTrack').evaluate((track,idx)=>{
        const schema=idx?window.YZ_SEQ_SCHEMA:window.YZ_SCHEMA;
        const heads=track.querySelectorAll('.col-head');
        return schema.columns.every((col,i)=>heads[i].textContent.trim().startsWith(col.label));
      },i),'切工作表后表头与原版列不一致');
      const vp=$('#gridViewport');
      await vp.evaluate(el=>el.scrollTo(0,0));
      await $('.is-flt-hit[data-col="0"]').nth(1).waitFor();
      assert.equal(await $('.is-flt-hit[data-col="0"]').count(),2);
      const groups=await $('.yz-band-cell').evaluateAll(nodes=>nodes.map(el=>el.className.split('yz-g-').pop()));
      assert.deepEqual(groups,i?['pre','seq','add']:['pre','amp','lib']);
      const labels=await $('.yz-flt-col option:not([value="-1"])').allTextContents();
      assert.equal(labels[0],'文库编号');
      assert.equal(new Set(labels).size,n);
      if(i)assert.ok(labels.slice(-6).every(label=>label.startsWith('加测')));
      assert.deepEqual(await $('body').evaluate(()=>window.YZ_SCHEMA.columns.filter(c=>window.YZ_SEQ.columnKeys.includes(c.key)).map(c=>c.key)),['seqno']);
      for(const [fraction,top] of [[0.5,0],[1,1180]]){
        const pos=await vp.evaluate(async(el,[fraction,top])=>{
          el.scrollTo((el.scrollWidth-el.clientWidth)*fraction,top);
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const rect=el.getBoundingClientRect(),x=rect.left+25,y=rect.top+52;
          const cell=document.elementFromPoint(x,y)?.closest('.cell');
          const pinned=[document.querySelector('.yz-band-cell.yz-g-pre'),document.querySelector('.col-head[data-col="0"]'),cell];
          return {offset:el.scrollLeft,col:cell?.dataset.col,row:Number(cell?.dataset.row),
            aligned:pinned.every(node=>node && Math.abs(node.getBoundingClientRect().left-rect.left)<1),
            hasID:cell?.textContent.startsWith('TEST-')};
        },[fraction,top]);
        assert.ok(pos.offset>0 && pos.aligned && pos.hasID && pos.col==='0',JSON.stringify(pos));
        if(top)assert.ok(pos.row>20);
        await vp.click({position:{x:25,y:52}});
        assert.deepEqual(await vp.evaluate(el=>[window.YZ.sel(),el.scrollLeft]),[{r:pos.row,c:0},pos.offset]);
        assert.ok(await vp.evaluate(el=>Math.abs(el.getBoundingClientRect().left-document.querySelector('.selection-box').getBoundingClientRect().left)<1));
      }
      await shot(i?'pinned-second':'pinned-first');
      await vp.evaluate(el=>el.scrollTo(0,0));
      await $('.yz-flt-res-btn').click();
      assert.deepEqual(await $('.yz-flt-res thead th').allTextContents(),['行',...labels]);
      await $('.yz-flt-res-a').filter({hasText:'复制全部'}).click();
      assert.deepEqual(await $('body').evaluate(()=>window.copied.split('\n')[0].split('\t')),['行',...labels]);
      await $('.yz-flt-res-b').evaluate(el=>el.scrollLeft=el.scrollWidth);
      assert.ok(await $('.yz-flt-res-b').evaluate(el=>Math.abs(el.getBoundingClientRect().left-el.querySelector('td[data-col="0"]').getBoundingClientRect().left)<6));
      await $('.yz-flt-res .is-close').click();
      if(i)await shot('grid-second');
    }
  };
  try{
    await page.goto(origin+'/console/#/lab-oa');await row(no).waitFor();
    assert.deepEqual(await $('.fb-tag .fb-cn').allTextContents(),filters);
    assert.deepEqual(await $('.rnav-t,.rnav-sub').allTextContents(),['订单列表','进度预警','拍照上传','样本总表']);
    await shot('list');
    assert.equal(await rows.count(),6);assert.doesNotMatch(await $('#newBar').innerText(),/999/);
    assert.match(await $('#newBar').innerText(),/未登记日期/);
    const clipped=await $('.order-list,.order-list .pg-in,.ocord-wrap,.ocord-row,.ocord td,.ocord button,.fb-tag,.fbar,.newbar').evaluateAll(els=>
      els.filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(clipped,[]);
    assert.ok(await $('.oc-acts svg').first().evaluate(el=>el.getBBox().width>0));
    assert.equal(await $('.oc-no [data-related],.oc-no [data-arch]').count(),0);
    await row(no).scrollIntoViewIfNeeded();
    const scroll=await $('.order-list').evaluate(el=>el.scrollTop);
    await row(no).locator('.oc-no').click();await $('.top-prog').waitFor();
    assert.deepEqual(await $('.top-prog b').allTextContents(),tabs);
    assert.ok(await $('.top-prog b').evaluateAll(els=>els.every(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1)));
    await shot('tabs',{x:0,y:0,width,height:325});
    await $('#railExport').click();await $('#exJson').waitFor();await $('#shClose2').click();
    for(const i of [1,2,3,4,5,6,0]){
      await $(`.top-prog [data-si="${i}"]`).click();
      await $(`.top-prog [aria-current="step"][data-si="${i}"]`).waitFor();
      assert.deepEqual(await $('.top-prog b').allTextContents(),tabs);
    }
    await $('#railBack').click();await row(no).locator('.oc-open:focus').waitFor();
    assert.ok(Math.abs(await $('.order-list').evaluate(el=>el.scrollTop)-scroll)<70);
    await $('#nbGo').click();assert.equal(await rows.count(),4);assert.equal(await row(no).count(),0);
    assert.match(await $('#orderCount').innerText(),/本次提醒/);
    await $('[data-fclear]').click();assert.equal(await rows.count(),6);
    const names=await $('#fCust option').evaluateAll(opts=>opts.filter(o=>o.textContent.includes('林老师')).map(o=>[o.textContent,o.value]));
    assert.equal(names.length,2);assert.notEqual(names[0][1],names[1][1]);
    await $('#fCust').selectOption(names.find(([title])=>title.includes('示例研究院'))[1]);
    assert.equal(await rows.count(),1);assert.match(await rows.innerText(),/PO-1215-04/);
    assert.deepEqual(await $('#fSales option').allTextContents(),['全部（1）','销售乙（1）']);
    await $('[data-fclear]').click();
    await search.evaluate(el=>{el.focus();el.value='林';el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));});
    assert.equal(await rows.count(),6);
    await search.dispatchEvent('compositionend');assert.equal(await rows.count(),2);
    await search.fill('销售乙');assert.equal(await rows.count(),2);
    await search.fill('不存在的单位');assert.equal(await rows.count(),0);assert.match(await $('.empt').innerText(),/不存在的单位/);
    await search.fill('test-03');assert.equal(await rows.count(),1);
    await row(multi).locator('.oc-open').click();
    await $('.top-prog [data-si="1"]').click();
    await $('.sbody [data-tab-sid]').last().click();
    assert.equal(await $('.sbody .on[data-tab-sid]').first().innerText(),'TEST-04');
    await $('[data-savestage]').click();await $('#toast').filter({hasText:'草稿已保存'}).waitFor();
    await $('.top-prog [data-si="5"]').click();
    const arrow=$('.sbody [data-ro="1"]:visible').first();
    if(await arrow.count() && await arrow.isEnabled())await arrow.click();
    await $('#railBack').click();await row(multi).locator('.oc-open:focus').waitFor();
    await row(multi).locator('[data-oid]').click();
    const edited=$('#shIn .nname').last();
    await edited.fill('TEST-04 本机草稿');
    await page.locator('#tab-sales').click();
    await $('#who').waitFor();
    await page.locator('#tab-lab-oa').click();
    assert.equal(await edited.inputValue(),'TEST-04 本机草稿');
    const posted=page.waitForResponse(r=>r.url().endsWith('/lab/api/state') && r.request().method()==='POST' &&
      r.request().postDataJSON().state?.SAMPLES?.some(s=>s.name==='TEST-04 本机草稿'));
    await $('#nOk').click();assert.equal((await posted).status(),200);
    assert.ok((await json('/lab/api/state')).state.SAMPLES.some(s=>s.name==='TEST-04 本机草稿'));
    console.log('PASS',width,'原版工作台、七页签、单号命中、返回定位、精确提醒、同名隔离、组合输入');
    await row(multi).locator('[data-related=index-ledger]').click();
    await $('#count').filter({hasText:/^订单筛选 · 显示 2 \/ 4$/}).waitFor();
    assert.equal(await $('#tbody tr').count(),2);await checkLedger();await back(multi,'index-ledger');
    assert.equal(await search.inputValue(),'test-03');
    await row(multi).locator('[data-related=gridsheet]').click();
    await $('#yzFltCnt').filter({hasText:'2 / 126 行'}).waitFor();
    assert.equal(await $('.yz-flt-q').inputValue(),multi);
    assert.deepEqual(await $('#yzFlt,.app-header,.header-actions,.doc-block').evaluateAll(els=>els.filter(el=>el.scrollWidth>el.clientWidth+2).map(e=>e.className)),[]);
    assert.equal(await $('.is-flt-hit[data-col="0"]').count(),2);
    await shot('grid');await checkSheets();await back(multi,'gridsheet');
    await search.fill('PO-1220-01');await $('[data-related=gridsheet]').click();
    await $('#yzFltCnt').filter({hasText:'本单尚无关联编号'}).waitFor();await back('PO-1220-01','gridsheet');
    await $('[data-related=index-ledger]').click();await $('#tbody').getByText('本单暂无关联台账记录',{exact:false}).waitFor();
    await $('#tbody button').click();assert.equal(await $('#tbody tr').count(),89);await back('PO-1220-01','index-ledger');
    console.log('PASS',width,'原版云表外壳和台账、精确关联两行、无编号、跨页保留查询和焦点');
    await search.fill(no);
    const dialog=$('dialog.yz-record');
    const submit=async()=>{await dialog.locator('[type=submit]').click();await dialog.waitFor({state:'detached'});};
    assert.equal(await $('[data-related=start]').count(),0);
    const current=(await json('/lab/api/state')).state;
    assert.ok(!current.ORDERS.find(o=>o.id==='lab-PO-1220-01').actualStartedAt);
    const legacy=structuredClone(current);legacy.SAMPLES.find(s=>s.oid==='lab-'+no).st.dissoc={state:'已提交'};
    legacy.OID='lab-'+no;legacy.ORD[legacy.OID].dissoc={};
    legacy.ORD[legacy.OID].recv={arrive:'2026-12-05',indate:'2026-12-05'};
    const saved=await fetch(origin+'/lab/api/state',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({state:legacy,baseState:current})});
    assert.equal(saved.status,200);await page.reload();await row(no).waitFor();await search.fill(no);
    const draft=(await saved.json()).state,receipt=structuredClone(draft);
    assert.equal(draft.ORDERS.find(o=>o.id===draft.OID).actualStartedAt,'');
    assert.equal(await $('[data-related=start]').count(),0);
    assert.equal((await json('/staff/api/settlement/commissions')).items.some(r=>r.no===no),false);
    assert.equal((await json('/staff/api/settlement')).entries.find(e=>e.id==='HK-1218').amount,60000);
    receipt.SAMPLES.find(s=>s.oid===receipt.OID).st.recv={state:'已提交',at:'2026-12-06 01:25'};
    const received=await fetch(origin+'/lab/api/state',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({state:receipt,baseState:draft})});
    assert.equal(received.status,200);
    const started=(await received.json()).state.ORDERS.find(o=>o.id===receipt.OID);
    assert.equal(started.startEvidence.source,'receipt');assert.equal(started.recordHistory.length,1);
    await page.reload();await row(no).waitFor();await search.fill(no);
    assert.match(await row(no).locator('.oc-record').innerText(),/2026-12-05/);
    const item=(await json('/staff/api/settlement/commissions')).items.find(r=>r.no===no);
    assert.equal(item.estimate,2100);assert.equal(item.actualStartedAt,'2026-12-05');
    await $('[data-related=read]').click();await submit();
    assert.ok((await json('/sales/api/orders/'+no)).order.planDelivery.readAt);
    await $('[data-arch]').click();
    assert.match(await dialog.locator('.ref').innerText(),/PO-1209-01[\s\S]*陈老师[\s\S]*示例单位一/);
    await dialog.locator('textarea').fill('客户确认结案');await page.keyboard.press('Escape');
    await dialog.locator('[name=keep]').click();assert.equal(await dialog.locator('textarea').inputValue(),'客户确认结案');
    await page.route('**/lab/api/order-record',route=>route.abort('failed'),{times:1});
    await dialog.locator('[type=submit]').click();await dialog.locator('[name=refresh]').waitFor();
    assert.equal(await dialog.locator('textarea').inputValue(),'客户确认结案');
    await dialog.locator('[name=refresh]').click();await dialog.locator('[type=submit]:enabled').waitFor();
    await shot('archive');await submit();
    assert.equal((await json('/staff/api/settlement')).rows.find(r=>r.no===no).archiveReason,'客户确认结案');
    await $('[data-arch]').click();assert.match(await dialog.innerText(),/实验员甲/);await submit();
    assert.equal((await json('/lab/api/order-record')).orders[0].arch,undefined);
    await $('[data-exp]').click();await $('#oeCsv').waitFor();await $('#oeClose').click();
    await $('[data-oid]').click();await $('#shIn h3').filter({hasText:no}).waitFor();await $('#shClose3').click();
    assert.equal(await $('#railReview,[data-review-account]').count(),0);
    for(const id of ['railAlert','railAll']){
      await $('#'+id).click();await $('#'+id+'.on').waitFor();await $('#railList').click();await row(no).waitFor();
    }
    await $('#railPhotos').click();await $('#view [data-open="lab-'+no+'"]').waitFor();
    assert.equal(await $('#view [data-open]').count(),(await json('/lab/api/state')).state.ORDERS.length);
    await $('#back').click();await row(no).waitFor();
    await row('PO-1220-01').locator('.oc-no').click();await $('.top-prog').waitFor();
    await $('#railBack').click();await row('PO-1220-01').locator('.oc-open:focus').waitFor();
    await page.locator('#tab-gridsheet').click();
    await $('#backToList:visible,.doc-row-title:visible').first().waitFor();
    if(await $('#backToList').isVisible())await $('#backToList').click();
    await $('.doc-row-title').first().waitFor();
    assert.deepEqual((await $('.doc-row-title').allTextContents()).sort(),['扩增建库送测','云准 · 项目表','云准 · 开票回款','库检记录'].sort());
    await shot('books');
    for(const [title,count] of [['云准 · 项目表',21],['云准 · 开票回款',18]]){
      await $('.doc-open').filter({hasText:title}).click();
      await $(`.yz-flt-col option:nth-child(${count+1}):last-child`).waitFor({state:'attached'});
      assert.equal(await $('.yz-band').count(),0);
      assert.equal(await $('body.yz-on').count(),0);
      assert.equal(await $('.yz-flt-q').inputValue(),'');
      if(count===21){
        const saved=page.waitForResponse(r=>r.url().endsWith('/projects/workbook') && r.request().method()==='PUT');
        await $('#cellsLayer .cell[data-row="1"][data-col="1"]').click();
        await page.keyboard.press('F2');await $('#cellEditor').fill('本机示例');await page.keyboard.press('Enter');
        assert.equal((await saved).status(),200);
        const wb=await json('/gridsheet/api/documents/projects/workbook');
        assert.equal(wb.payload.sheets[0].cells['1:1'].v,'本机示例');
      }
      await $('#backToList').click();await $('.doc-row-title').first().waitFor();
    }
    console.log('PASS',width,'四张表 23 / 21 / 21 / 18 列，冻结、横纵滚动、选择、筛选与切表保存');
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'原版收样回传提成、通知、草稿防丢、断网重试、归档撤销、无外部请求');
  }catch(e){
    console.error(errors,await $('.top-prog .on,.pg-h h2,#orderCount,#yzFltCnt,dialog [role=status]').allTextContents().catch(()=>[]));
    await shot('failed');throw e;
  }finally{await page.close();server.closeAllConnections();server.close();}
}
try{for(const w of (process.env.WIDTHS || '1440,390,820,320').split(','))await check(Number(w));}
finally{await browser.close();}
