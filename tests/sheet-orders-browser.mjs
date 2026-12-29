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
  const page=await browser.newPage({viewport:{width,height:870},locale:'zh-CN',serviceWorkers:'block'});
  page.setDefaultTimeout(5500);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin)return route.continue();
    errors.push('非隔离请求');return route.abort();
  });
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  const api=async(path,body)=>{
    const response=await fetch(origin+path,body && {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200,path);return response.json();
  };
  const csv=async button=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    let result='';for await(const bytes of await download.createReadStream())result+=bytes.toString('utf8');
    return result;
  };
  const frame=page.frameLocator('#stage iframe:not([hidden])'),$=s=>frame.locator(s);
  const no='PO-20261216-02',ref='CFX260007',target=$('.ocord-row[data-open="lab-PO-1216-02"]');
  try{
    const archive='/register/api/library-archive',records='/outsource/api/records';
    const ids=[];
    for(const [revision,amount] of [12,18].entries()){
      const response=await api(archive,{action:'dispatch',orderNo:no,ref,amount,revision,vendor:['公司甲','公司乙'][revision]});
      ids.push(response.id);
    }
    assert.equal(new Set(ids).size,2);
    const before=await api(records);
    before.data.demo.push({id:'manual-neighbor',no:no+'0',partner:'其他公司',status:'处理中'});
    await api(records,before);
    await page.goto(origin+'/console/#/lab-oa');await $('#orderQuery').fill(no);
    await target.locator('[data-related=library-archive]').click();
    await $('dialog [data-dispatch]').click();
    await $('#wrap tbody .batch-cell').first().waitFor();
    assert.equal(await $('#orderQuery').inputValue(),no);
    assert.deepEqual(await $('#wrap .record-id').allTextContents(),ids);
    const rows=await $('#wrap tbody tr').allInnerTexts();
    assert.match(rows[0],/公司甲.*12.*已送出/s);assert.match(rows[1],/公司乙.*18.*已送出/s);
    assert.ok(await $('#btnAdd').isDisabled());assert.equal(await $('#wrap .delbtn').count(),0);
    const sent=await csv($('#btnCsv'));assert.ok(ids.every(id=>sent.includes(id)));assert.ok(!sent.includes('其他公司'));
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await $('#wrap .record-id').first().evaluate(el=>el.offsetWidth>=160 && el.offsetHeight<70));
    if(width<700)assert.ok(await $('#wrap').evaluate(el=>el.scrollWidth>el.clientWidth));
    await $('#products button').filter({hasText:'外送记录'}).click();
    for(const partner of ['外送甲','外送乙']){
      await $('#btnAdd').click();const tr=$('#wrap tbody tr').last();
      assert.equal(await tr.locator('[data-f=no]').inputValue(),no);
      await tr.locator('[data-f=partner]').fill(partner);
      await tr.locator('[data-f=status]').fill('已交接');
    }
    await $('#btnSave').click();await $('#saveText').filter({hasText:'已保存'}).waitFor();
    const saved=await api(records),manual=saved.data.demo.filter(r=>r.no===no);
    assert.deepEqual(saved.data.demo.slice(0,before.data.demo.length),before.data.demo);
    assert.deepEqual(Object.keys(saved.data),['demo']);assert.equal(manual.length,2);
    assert.equal(new Set(manual.map(r=>r.id)).size,2);assert.ok(!manual.some(r=>ids.includes(r.id)));
    const exported=await csv($('#btnCsv'));assert.ok(manual.every(r=>exported.includes(r.id)));assert.ok(!exported.includes('其他公司'));
    await $('#orderQuery').fill(no+'0');assert.equal(await $('#wrap tbody tr').count(),1);
    await $('#orderQuery').fill(no);await $('#products button').filter({hasText:'送测批次'}).click();
    await $('#wrap tbody tr').last().locator('.open-order').click();await target.waitFor();
    assert.equal(await $('#orderQuery').inputValue(),no);assert.equal(await $('.ocord-row').count(),1);
    assert.equal((await api(archive)).revision,2);assert.deepEqual(errors,[]);
    console.log('PASS',width,'原单进入外送、同单两批与两次手工记录、排除相似单号、独立 CSV、版本与原单返回');

    const {state}=await api('/lab/api/state'),lib=state.LIBRARIES.find(l=>l.no===ref);
    const sample=state.SAMPLES.find(s=>s.id===lib.sid),batch=state.ORD[sample.oid];
    batch.order.platform='Illumina X plus';batch.order.model='NovaSeq X Plus';batch.order.parts=[{name:'主库',amount:'80',unit:'G'},{name:'附库',amount:'500',unit:'M'}];
    batch.load.kittype2='已核试剂盒';
    Object.assign(state.LD[lib.id].seq,{outG:'100',outGTrace:'10+100'});
    await api('/lab/api/state',{state,baseState:{rev:state.rev}});
    const summaries=await api(archive),summary=summaries.rows.find(r=>r.ref===ref);
    const expected=(await api('/gridsheet/api/documents/demo/workbook')).oaRows.find(r=>r.ref===ref);
    assert.equal(expected.model,'NovaSeq X Plus');assert.equal(expected.plat,batch.order.platform);
    const oa=await browser.newPage({viewport:{width,height:870},locale:'zh-CN',serviceWorkers:'block'});
    oa.setDefaultTimeout(5000);
    await oa.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    try{
      await oa.goto(origin+'/lab/');await oa.locator('[data-open="lab-PO-1216-02"] .oc-open').click();
      await oa.locator('.top-prog [data-si="5"]').click();
      await oa.locator('.sh-tbl').filter({hasText:batch.order.platform}).waitFor();
      await oa.locator('[data-tab-sid="entry-TEST-08"]').click();
      const plat=oa.locator('select[data-sh-key="plat"]').first();
      assert.equal(await plat.inputValue(),batch.order.platform);
      assert.deepEqual(await plat.locator('option').allTextContents(),['','Illumina X plus','Illumina NovaSeq 6000','华大','真迈']);
      await plat.selectOption('真迈');assert.equal(await plat.inputValue(),'真迈');
      await oa.locator('[data-tab-sid="entry-TEST-07"]').click();
      await oa.locator('.sh-tbl').filter({hasText:batch.order.platform}).waitFor();
      await oa.locator('[data-tab-sid="entry-TEST-08"]').click();assert.equal(await plat.inputValue(),'真迈');
    }finally{await oa.close();}
    assert.equal(expected.receivedG,'10+100');assert.equal(expected.kittype,'已核试剂盒');
    await target.locator('[data-related=index-ledger]').click();
    await $(`tr[data-ref="${ref}"] summary`).filter({hasText:'2 批'}).waitFor();
    for(const key of ['model','ldate','kittype','receivedG','receivedM'])assert.equal(summary[key],expected[key]);
    await $(`tr[data-ref="${ref}"] .received`).filter({hasText:'10+100 G'}).waitFor();
    await page.locator('#backToOrder').click();await target.locator('[data-related=gridsheet]').click();
    for(const [i,count] of [25,23].entries()){
      await $('#sheetTabs .sheet-tab').nth(i).click();
      await $(i?'#yzSeqBand':'#yzBand').waitFor();
      await $(`.yz-flt-col option:nth-child(${count+11}):last-child`).waitFor({state:'attached'});
      assert.equal(await $('#colHeaderTrack .col-head').count(),count);
      assert.ok(batch.order.custname && batch.load.ldate);
      assert.deepEqual(await $('body').evaluate((el,ref)=>{
        const i=Array.from({length:100},(_,n)=>n).find(n=>window.YZ.read(n,0)===ref);
        return [window.YZ.read(i,1),window.YZ.read(i,2),!!window.YZ.check(i,1,''),!!window.YZ.check(i,2,'改名')];
      },ref),[batch.load.ldate,batch.order.custname,true,true]);
      if(i)assert.deepEqual(await $('body').evaluate(()=>window.YZ_SEQ_SCHEMA.columns.find(c=>c.key==='plat').options),
        ['Illumina X plus','Illumina NovaSeq 6000','华大','真迈']);
      const owner=await $('body').evaluate(()=>{window.YZ.moveTo(0,2);return window.YZ.read(0,2);});
      assert.ok(owner);await page.keyboard.press('Delete');
      assert.equal(await $('body').evaluate(()=>window.YZ.read(0,2)),owner);
      if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/grid-'+i+'-'+width+'.png',animations:'disabled'});
      await $('.yz-flt-q').fill(batch.order.custname);await $('#yzFltCnt').filter({hasText:/^[1-9]/}).waitFor();
      await $('.yz-flt-q').fill('10+100');await $('#yzFltCnt').filter({hasText:'1 / 47 行'}).waitFor();
      await $('.yz-flt-res-btn').click();
      const headers=await $('.yz-flt-res thead th').allTextContents();
      assert.deepEqual(headers.slice(0,4),['行','文库编号','上机日期','客户姓名']);
      assert.equal(headers.filter(s=>s==='上机日期').length,1);
      const at=name=>$('.yz-flt-res tbody tr td').nth(headers.indexOf(name));
      for(const [key,value] of Object.entries({'订单号':no,'上机日期':batch.load.ldate,'客户姓名':batch.order.custname,'试剂盒类型':'已核试剂盒','测序平台型号':'NovaSeq X Plus',
        '各文库下单量':'主库 80 G；附库 500 M','分批送出（G）':'12+18','累计已送（G）':'30','剩余（G）':'50','分次收到（G）':'10+100'})){
        assert.equal(await at(key).textContent(),value);assert.equal(await at(key).getAttribute('aria-readonly'),'true');
      }
      await $('.yz-flt-res-a').filter({hasText:'复制全部'}).click();
      assert.match(await $('body').evaluate(()=>window.copied),/10\+100/);
      await at('上机日期').dblclick();assert.equal(await at('上机日期').evaluate(el=>el.isContentEditable),false);
      const subset=await csv($('.yz-flt-res-a').filter({hasText:'导出 CSV'}));
      assert.ok(subset.includes('已核试剂盒') && subset.includes('10+100') && subset.includes(ref) && subset.includes(batch.order.custname));
      assert.equal(subset.trim().split('\r\n').length,2);
      await $('.yz-flt-res .is-close').click();
      const all=await csv($('#exportBtn'));
      assert.ok(all.includes('上机日期') && all.includes('已核试剂盒') && all.includes('10+100'));
      assert.equal(all.trim().split('\r\n').length,48);
      if(i)assert.deepEqual(await $('body').evaluate(()=>['10+100','10+新增90','10++100'].map(v=>window.YZ.check(0,13,v)===null)),[true,true,false]);
    }
    const writable=state.LIBRARIES.find(l=>!l.st?.seq?.state && !state.LD[l.id]?.seq?.outG);
    assert.ok(writable);
    await $('.yz-flt-q').evaluate((input,ref)=>{
      input.value=ref;input.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('.yz-flt-res-btn').click();
    },writable.no);
    assert.equal(await $('.yz-flt-res td[data-col="0"]').textContent(),writable.no);
    const cell=$('.yz-flt-res td[data-col="13"]');await cell.dblclick();await cell.fill('10+100');
    const savedGrid=page.waitForResponse(r=>r.request().method()==='PUT' && new URL(r.url()).pathname.endsWith('/workbook'));
    await cell.press('Enter');assert.ok((await savedGrid).ok());
    await $('.yz-flt-res .is-close').click();await $('#saveText').filter({hasText:'已保存'}).waitFor();
    const synced=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/api/sync'));
    await $('#yzSyncBtn').click();const syncResult=await (await synced).json();
    assert.equal(syncResult.stats.pushed,1,JSON.stringify(syncResult.stats));
    const syncedSeq=(await api('/lab/api/state')).state.LD[writable.id].seq;
    assert.equal(syncedSeq.outGTrace,'10+100');assert.equal(syncedSeq.outG,'100');
    const reopened=await api('/gridsheet/api/documents/demo/workbook');
    const cells=reopened.payload.sheets[1].cells;
    const r=Object.keys(cells).find(k=>k.endsWith(':0') && cells[k].v===writable.no).split(':')[0];
    assert.equal(cells[r+':11'].v,'10+100');assert.equal(reopened.oaRows.find(row=>row.ref===writable.no).receivedG,'10+100');
    assert.equal(reopened.payload.sheets[1].colCount,21);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'Index 批次、两表派生列查询/只读/复制/导出，原 23/21 列、分批余量与收数回写重开');
  }catch(e){
    console.error({width,errors,filter:await $('#yzFltCnt').allTextContents(),tabs:await $('.sheet-tab.is-active').allTextContents()});throw e;
  }finally{await page.close();app.closeAllConnections();app.close();}
}
try{for(const width of [1366,375])await check(width);}finally{await browser.close();}
