// Exercise the shipped list, dialog and sheet filter with minimal DOM hosts and synthetic records.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {changeRecord} from '../yunzhun-light-oa/order-record.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const page=await browser.newPage({locale:'zh-CN'});
page.setDefaultTimeout(4000);
const files={
  '/lab/order-list.css':'yunzhun-light-oa/order-list.css','/lab/order-icons.svg':'yunzhun-light-oa/order-icons.svg',
  '/lab/app.js':'yunzhun-light-oa/app.js','/lab/order-panel.js':'yunzhun-light-oa/order-panel.js',
  '/grid/adapter.js':'yunzhun-gridsheet/dist/yz-adapter.js'
};
const shell='<iframe src="/lab/" width="1100" height="540"></iframe>';
const lab=['collabNotice','pager','meta','chip','steps','rail','sheet','shIn','saveState','toast','top','bar','me']
  .map(id=>`<div id="${id}"></div>`).join('')+`<script>
  window.FIELDS={stages:[]};window.GRADE={};window.OaCollaboration={};window.OaSync={serialize:JSON.stringify};
  </script><script src="app.js"></script>`;
const grid=`<input id="workbookTitle" value="扩增建库送测"><div id="editorView"><div id="colHeaderTrack"></div>
  <div id="gridShell"></div></div><span id="saveText">已保存</span><div id="yzSyncHint">同步状态读取中…</div>
  <button id="yzSyncBtn"><span class="yz-sync-text"></span></button><script>
  window.YZ_SCHEMA={columns:[{key:'id',label:'编号'}]};
  window.YZ={read:(r,c)=>c===0?({0:'TEST-01',4:'TEST-010',72:'TEST-02'})[r] || '':''};
  if(location.pathname.endsWith('/d/demo')){
    window.YZ_IDENTITY_COLUMNS=[{key:'custname'}];
    window.YZ.currentRevision=()=>7;
    window.YZ.applyPayload=(_,revision)=>{window.applied=revision;return true;};
  }
  </script><script src="/grid/adapter.js"></script>`;
let state={ORDERS:[{id:'L1',no:'A-001'},{id:'L2',no:'B-002'}],rev:1,
  SAMPLES:[{id:'S1',oid:'L1',st:{dissoc:{state:'已提交'}}}]},sync;
let status={ok:true,enabled:true,hasDocument:true,documentId:'book',revision:8,differences:{sheetOnly:2,sourceOnly:0}};
let statusCount=0,postCount=0;
const errors=[];
page.on('pageerror',e=>errors.push(e.stack));
page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
await page.route('**/*',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  const html={'/':shell,'/lab/':lab,'/grid/':grid,'/grid/d/demo':grid}[path];
  if(html)return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(files[path])return route.fulfill({contentType:path.endsWith('.svg')?'image/svg+xml':path.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(new URL('../'+files[path],import.meta.url))});
  const data=json=>route.fulfill({json});
  if(path==='/lab/api/state' && req.method()==='GET')return data({ok:true,state,rev:state.rev,me:{id:'editor'}});
  if(path==='/lab/api/me')return data({ok:true,authenticated:true,viewer:{id:'editor',username:'示例'}});
  if(path==='/lab/api/order-record'){
    const result=changeRecord(state,req.postDataJSON(),{ok:true,id:'editor',name:'示例'});
    if(result.state)state=result.state;
    return route.fulfill({status:result.status,json:{...result.body,state}});
  }
  if(path.endsWith('/sync/status')){statusCount++;return data(await status);}
  if(path.endsWith('/sync')){postCount++;sync=req.postDataJSON();return data({ok:true,revision:9});}
  if(path.endsWith('/documents/demo/workbook') && req.url().endsWith('?view=identity'))
    return data({ok:true,document:{id:'demo'},revision:9,payload:{sheets:[]}});
  errors.push(path);return route.abort();
});
try{
  await page.goto('http://127.0.0.1:7788/');
  const frame=page.frameLocator('iframe');
  await frame.locator('[data-arch="L1"]').waitFor();
  await frame.locator('#orderQuery').fill('A-001');
  assert.equal(await frame.locator('[data-arch]').count(),1);
  await frame.locator('[data-arch="L1"]').click();
  await frame.locator('dialog textarea').fill('确认结束');
  await frame.locator('dialog [type=submit]').click();
  await frame.locator('#toast').filter({hasText:'已归档'}).waitFor();
  assert.equal(state.ORDERS[0].arch.reason,'确认结束');
  await frame.locator('[data-arch="L1"]').click();await frame.locator('dialog [type=submit]').click();
  await frame.locator('#toast').filter({hasText:'已撤销归档'}).waitFor();
  assert.equal(await frame.locator('[data-related="start"],[data-operation-day]').count(),0);
  assert.equal(state.ORDERS[0].actualStartedAt,undefined);
  console.log('PASS 原工作台脚本：搜索、归档、撤销、未入库无手填入口');
  await page.locator('iframe').evaluate(el=>el.src='/grid/');
  await frame.locator('#yzFlt').waitFor();
  await frame.locator('#yzSyncHint').filter({hasText:'仅云表 2'}).waitFor();
  await page.locator('iframe').evaluate(el=>el.contentWindow.postMessage({type:'yunzhun-focus-order',no:'A-001',refs:['TEST-01','TEST-02']},location.origin));
  await frame.locator('#yzFltCnt').filter({hasText:'2 / 3'}).waitFor();
  await frame.locator('.yz-flt-clr').click();assert.equal(await frame.locator('#yzFltCnt').innerText(),'');
  await frame.locator('#yzSyncBtn').click();await frame.locator('#yzSyncBtn:not(.is-busy)').waitFor();
  assert.deepEqual(sync,{documentId:'book',baseRevision:8});
  assert.deepEqual(errors,[]);
  console.log('PASS 原云表适配器：精确匹配、跨空行、差异提示、同步版本');

  const linked={enabled:true,manual:true,hasDocument:true,documentId:'demo',revision:8};
  const btn=frame.locator('#yzSyncBtn'),hint=frame.locator('#yzSyncHint');
  status=linked; // 旧生产宿主漏掉 ok 时，不能永远显示“读取中”。
  await page.locator('iframe').evaluate(el=>el.src='/grid/d/demo');
  await hint.filter({hasText:'点击同步重试'}).waitFor();
  status={...linked,ok:true,documentId:''};
  await btn.click();await frame.locator('#yzSyncBtn:not(.is-busy)').waitFor();
  assert.match(await hint.innerText(),/点击同步重试/);
  assert.equal(postCount,1);

  // 等待状态时编辑了本地内容，即使保存状态随后恢复，也不自动提交。
  let delayed=Promise.withResolvers();
  status=delayed.promise;
  await btn.click();await frame.locator('#yzSyncBtn.is-busy').waitFor();
  await frame.locator('#workbookTitle').dispatchEvent('input');
  delayed.resolve({...linked,ok:true});
  await frame.locator('#yzSyncBtn:not(.is-busy)').waitFor();
  assert.equal(postCount,1);

  delayed=Promise.withResolvers();status=delayed.promise;
  const before=statusCount;
  await page.locator('iframe').evaluate(el=>el.src='/grid/d/demo?reopen=1');
  await hint.filter({hasText:'同步状态读取中'}).waitFor();
  await btn.evaluate(el=>{el.click();el.click();});
  await frame.locator('#yzSyncBtn.is-busy').waitFor();
  status={...linked,ok:true};delayed.resolve(status);
  await frame.locator('#yzSyncBtn:not(.is-busy)').waitFor();
  assert.equal(await btn.evaluate(()=>window.applied),9);
  await hint.filter({hasText:'尚未同步'}).waitFor();
  assert.equal(statusCount-before,2,'初次加载与点击共用请求，成功后另读一次状态');
  assert.equal(postCount,2,'重复点击只产生一次新提交');
  assert.deepEqual(sync,{documentId:'demo',baseRevision:7},'不使用状态接口中更高的版本号覆盖本地');
  assert.deepEqual(errors,[]);
  console.log('PASS 云表状态异常和恢复、阻止编辑期间提交、合并等待请求、保留本地版本并回读');
}catch(e){console.error(errors);throw e;}finally{await browser.close();}
