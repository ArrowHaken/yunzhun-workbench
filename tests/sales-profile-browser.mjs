import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import sharp from 'sharp';
import {demo} from './preview.mjs';

// Replay the fixed-login host contract using only this disposable loopback store.
let store;
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo({checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
try{
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,orders=structuredClone(store.orders);
  const page=await browser.newPage({serviceWorkers:'block',locale:'zh-CN'}),$=s=>page.locator(s);
  const errors=[],writes=[];
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  const login=async seller=>{
    const headers={'x-demo-seller':seller};
    const {name,sellerId}=await fetch(origin+'/sales/api/my-profile',{headers}).then(r=>r.json());
    await page.setExtraHTTPHeaders(headers);
    await page.route(origin+'/sales/api/ct/list',r=>r.fulfill({json:{ok:true,salesIdentity:name,salesId:sellerId,
      portalUrl:origin+'/customer/',customers:[{id:'C01',code:'DEMO01',name:'示例客户'}]}}));
    await page.goto(origin+'/sales/');
    await $('#whoName:enabled').waitFor();assert.ok(await $('#who').isHidden());
  };
  const open=async()=>{await $('#whoName').click();await $('#signatureChoose').waitFor();};
  const save=async()=>{await $('#signatureSave').click();await $('#signatureDialog').waitFor({state:'hidden'});};
  const name=$('#signatureName'),phone=$('#signaturePhone'),say=$('#say');
  await login('1');await $('#list .item').click();await $('#btnCopy:enabled').waitFor();await open();
  assert.equal(await name.inputValue(),'销售甲');assert.equal(await phone.inputValue(),'');
  assert.equal(await $('#signaturePreview img').count(),0);
  await name.fill('   ');await $('#signatureSave').click();assert.equal(await name.getAttribute('aria-invalid'),'true');
  await name.fill('  工作甲  ');await phone.fill('020-00000001');
  const buffer=await sharp({create:{width:64,height:16,channels:3,background:'#164535'}}).png().toBuffer();
  await $('#signatureFile').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer});
  await $('#signatureCancel').waitFor();assert.deepEqual(writes,[]);
  const prepared=await $('#signaturePreview img').getAttribute('src');await save();
  assert.equal(await $('#whoName').innerText(),'工作甲');assert.match(await say.inputValue(),/工作甲/);
  await $('#btnCopy').click();await $('#btnOpen').waitFor();await $('#btnCopy:enabled').waitFor();
  const copied=await page.evaluate(()=>window.copied);
  assert.match(copied,/工作甲/);assert.doesNotMatch(copied,/销售甲|020-00000001|data:image/);
  assert.equal(new URL(copied.split('\n').at(-1)).searchParams.get('sales'),'工作甲');
  await open();await name.fill('工作乙');await save();
  assert.equal(await say.inputValue(),copied);assert.equal(store.invites[0].sales,'工作甲');
  await $('#btnNextInvite').click();await $('#btnCopy:enabled').waitFor();assert.match(await say.inputValue(),/工作乙/);
  await page.setViewportSize({width:320,height:660});await page.reload();
  await $('#whoName').filter({hasText:'工作乙'}).waitFor();await open();
  assert.equal(await name.inputValue(),'工作乙');assert.equal(await phone.inputValue(),'020-00000001');
  assert.equal(await $('#signaturePreview img').getAttribute('src'),prepared);
  assert.ok(await $('#signatureDialog').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await $('#signatureClose').click();await page.route(origin+'/sales/api/notification-templates',r=>r.abort());
  await $('#list .item').click();await $('#btnCopy:enabled').waitFor();assert.match(await say.inputValue(),/工作乙/);
  await login('2');await open();
  assert.equal(await name.inputValue(),'销售乙');assert.equal(await phone.inputValue(),'');
  assert.equal(await $('#signaturePreview img').count(),0);
  assert.deepEqual(writes,['/sales/api/my-signature','/sales/api/invites','/sales/api/my-signature']);
  assert.deepEqual(store.orders,orders);assert.deepEqual(errors,[]);
  console.log('PASS 固定登录账号编辑资料、刷新、邀请姓名、签名预览与账号隔离');
}finally{await browser.close();server.close();}
