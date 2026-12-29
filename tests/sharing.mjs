import {createRequire} from 'node:module';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo().listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
const errors=[];
async function devices(path){
  return Promise.all([0,1].map(async()=>{
    const page=await browser.newPage({locale:'zh-CN'});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    const response=await page.goto(base+path);
    assert.equal(response.status(),200);
    return page;
  }));
}
try {
  const [first,other]=await devices('/register/');
  for(const page of [first,other]){
    await page.locator('#syncStatus').filter({hasText:'共享版本 0'}).waitFor();
    await page.getByRole('checkbox',{name:'选择 TEST-01'}).check();
  }
  await first.locator('#markCancel').click();
  await first.locator('#syncStatus').filter({hasText:'共享版本 1'}).waitFor();
  const stale=other.waitForResponse(r=>r.request().method()==='PUT');
  await other.locator('#markCancel').click();
  assert.equal((await stale).status(),409);
  await other.locator('#syncStatus').filter({hasText:'本次未提交'}).waitFor();
  await other.locator('#refreshState').click();
  await other.locator('#syncStatus').filter({hasText:'共享版本 1'}).waitFor();
  assert.equal(await other.locator('tr.c-cancel').count(),0);
  await other.locator('[data-view=cancel]').click();
  await other.locator('tr.c-cancel').waitFor();
  await other.locator('[data-view=wait]').click();
  const shared=await (await fetch(base+'/register/api/register-state')).json();
  assert.deepEqual(shared.data,{status:{'demo|TEST-01':'cancel'},total:{},g:{},extra:[]});
  console.log('PASS 共享台账：旧版本未覆盖，刷新后与另一端一致');
  await other.getByRole('checkbox',{name:'选择 TEST-02'}).check();
  await other.locator('#q').fill('TEST-03');
  await other.locator('#selAll').click();
  assert.match(await other.locator('#selN').innerText(),/已选 1 个/);
  await other.locator('#markCancel').click();
  await other.locator('#syncStatus').filter({hasText:'共享版本 2'}).waitFor();
  await first.reload();await first.locator('#syncStatus').filter({hasText:'共享版本 2'}).waitFor();
  await first.locator('[data-view=cancel]').click();
  assert.deepEqual(await first.locator('tr.c-cancel input[aria-label]').evaluateAll(els=>els.map(e=>e.ariaLabel)),['选择 TEST-01','选择 TEST-03']);
  assert.equal((await (await fetch(base+'/register/api/register-state')).json()).data.status['demo|TEST-02'],undefined);
  console.log('PASS 先选 02、再筛 03 并全选：重新打开仅 03 被本次取消');
  await first.locator('[data-view=wait]').click();
  await first.locator('#selAll').click();
  await first.route('**/register/api/register-state',route=>route.abort('failed'),{times:1});
  assert.ok(await first.locator('#batchSplit').isDisabled());
  await first.locator('#markSent').click();await first.locator('#batchOk').click();
  await first.locator('#batchError').filter({hasText:'回执未确认'}).waitFor();
  assert.ok(await first.locator('#batchOk').isDisabled());
  await first.locator('#batchNo').click();
  await first.locator('#syncStatus').filter({hasText:'共享版本 2'}).waitFor();
  assert.equal(await first.locator('#tbody .keytxt').count(),2);
  await first.locator('[data-view=sent]').click();
  assert.match(await first.locator('#tbody').innerText(),/暂无送测流水/);
  await first.locator('[data-view=wait]').click();await first.locator('#refreshState').click();
  await first.locator('#syncStatus').filter({hasText:'共享版本 2'}).waitFor();
  await first.locator('#selAll').click();await first.locator('#markSent').click();await first.locator('#batchOk').click();
  await first.locator('#syncStatus').filter({hasText:'共享版本 3'}).waitFor();
  assert.match(await first.locator('#tbody').innerText(),/暂无待送测记录/);
  await other.reload();await other.locator('#syncStatus').filter({hasText:'共享版本 3'}).waitFor();
  await other.locator('[data-view=sent]').click();
  assert.deepEqual(await other.locator('#tbody .keytxt').allTextContents(),['TEST-02','TEST-04']);
  const times=await other.locator('.sent-time').allTextContents();
  assert.equal(times[0],times[1]);assert.match(times[0],/^\d{4}-\d{2}-\d{2} /);
  await other.locator('#selAll').click();
  for(const id of ['markSent','batchSplit','markCancel'])assert.ok(await other.locator('#'+id).isHidden());
  console.log('PASS 断网未误移除，整批送出后待办清空，另一端只读流水、同批同时间');
  const legacy=await browser.newPage({timezoneId:'America/Los_Angeles'});
  await legacy.route('**/register/api/register-state',route=>route.fulfill({json:{ok:true,revision:1,dataset:'preview-v1',canWrite:false,
    at:'2026-12-27T00:00:00Z',sentAt:{'demo|TEST-01':'2026-12-21T15:59:59Z','demo|TEST-03':'2026-12-21T16:00:00Z'},
    data:{status:{'demo|TEST-01':'sent','demo|TEST-02':'sent','demo|TEST-03':'sent'},g:{},total:{},extra:[]}}}));
  await legacy.goto(base+'/register/');await legacy.locator('#syncStatus').filter({hasText:'只读'}).waitFor();
  await legacy.locator('[data-view=sent]').click();
  assert.deepEqual(await legacy.locator('.sent-time').allTextContents(),['2026-12-22 00:00:00','2026-12-21 23:59:59','日期未记录']);
  for(const [day,ref] of [['2026-12-22','TEST-03'],['2026-12-21','TEST-01'],['unknown','TEST-02']]){
    await legacy.locator('#sentDay').selectOption(day);
    assert.deepEqual(await legacy.locator('.keytxt').allTextContents(),[ref]);
  }
  await legacy.locator('[data-view=wait]').click();
  assert.deepEqual(await legacy.locator('.keytxt').allTextContents(),['TEST-04']);
  await legacy.close();
  console.log('PASS 按北京时间跨日倒序与日期筛选，旧记录无日期单列');
  const [editor,peer]=await devices('/outsource/');
  const cell=p=>p.locator('input[data-f="note"]');
  for(const p of [editor,peer]) assert.equal(await cell(p).inputValue(),'');
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const writes=[];
  await editor.route('**/outsource/api/records', async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const body=route.request().postDataJSON();
    writes.push([body.revision,body.data.demo[0].note]);
    const response=await route.fetch();
    if(writes.length===1) await hold;
    await route.fulfill({response});
  });
  await cell(editor).fill('第一版');
  await editor.locator('#btnSave').click();
  await editor.locator('#saveState[data-s="saving"]').waitFor();
  await cell(editor).fill('回执抵达前的最后输入');
  release();
  await editor.locator('#saveText').filter({hasText:'已保存'}).waitFor();
  assert.deepEqual(writes,[[0,'第一版'],[1,'回执抵达前的最后输入']]);
  console.log('PASS 保存中再次编辑：两次提交串行，保留最后一次输入');
  await cell(peer).fill('第二台设备的输入');
  await peer.locator('#btnSave').click();
  await peer.locator('#saveText').filter({hasText:'未覆盖'}).waitFor();
  assert.equal(await cell(peer).inputValue(),'第二台设备的输入');
  const pendingDownload=peer.waitForEvent('download');
  await peer.locator('#btnDraft').click();
  const draft=await pendingDownload;
  const stream=await draft.createReadStream();let raw='';for await(const chunk of stream)raw+=chunk;
  assert.equal(JSON.parse(raw).data.demo[0].note,'第二台设备的输入');
  await editor.reload();
  assert.equal(await cell(editor).inputValue(),'回执抵达前的最后输入');
  assert.deepEqual(errors,[]);
  console.log('PASS 外送表：另一端旧版本保留草稿，未覆盖已保存内容');
  await editor.route('**/outsource/api/records',route=>route.fulfill({json:{ok:true,data:{demo:[{id:'r',note:'旧系统'}]}}}));
  await editor.reload();await editor.locator('#saveText').filter({hasText:'只读'}).waitFor();
  assert.equal(await cell(editor).isEditable(),false);
  for(const selector of ['#btnSave','#btnAdd','.delbtn'])assert.equal(await editor.locator(selector).isDisabled(),true);
  console.log('PASS 无版本的旧接口：可看，不能覆盖记录');
} catch(e) {
  console.error(errors);throw e;
} finally {
  await browser.close();server.closeAllConnections();server.close();
}
