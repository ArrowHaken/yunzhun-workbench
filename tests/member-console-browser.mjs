import assert from 'node:assert/strict';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';
import {labStaff} from '../demo/roles.mjs';

// Exercise the real local menu and the already open frames, without mocked routes.
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo({original:true,monthly:true,liveUI:true,acceptance:true}).listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
try{
  const page=await browser.newPage({viewport:{width:1366,height:860},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[];
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.text().startsWith('[render]'))errors.push(m.text());});
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const tab=id=>page.locator('#tab-'+id).click();
  const current=page.frameLocator('#stage iframe:not([hidden])');
  const $=s=>current.locator(s);
  const pick=k=>$(`.pick[data-k=${k}] button:enabled`);
  const save=async()=>{
    await $('button[type=submit]').click();
    await $('[role=status]').filter({hasText:'名单已保存'}).waitFor();
  };
  const shot=async label=>{
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/${label}.png`,animations:'disabled'});
  };
  await page.goto(base+'/console/#/lab-oa');
  const open=async()=>{
    await $('[data-open="lab-batch-20261229-01"] .oc-open').click();
    await $('.top-prog [data-si="1"]').click();
    await pick('op').first().waitFor();
  };
  await open();
  const original=await pick('op').allTextContents();
  await tab('members');
  for(const [role,index] of [['operator',1],['checker',0]]){
    await $(`[name=${role}Default]`).uncheck();
    await $(`[name=${role}][value=preview-${index}]`).check();
  }
  await save();await shot('members-1366');
  await tab('lab-oa');
  await pick('chk').filter({hasText:labStaff[1]}).waitFor({state:'detached'});
  assert.deepEqual(await pick('op').allTextContents(),[labStaff[1],'其他']);
  assert.deepEqual(await pick('chk').allTextContents(),[labStaff[0],'其他']);
  await pick('op').first().scrollIntoViewIfNeeded();await shot('member-choices');
  await tab('members');
  await page.reload();
  await $('[name=operator][value=preview-1]').waitFor();
  assert.ok(await $('[name=operator][value=preview-1]').isChecked());
  assert.ok(await $('[name=checker][value=preview-0]').isChecked());
  await page.setViewportSize({width:375,height:812});
  await shot('members-375');
  assert.ok(await $('body').evaluate(b=>b.scrollWidth<=b.ownerDocument.documentElement.clientWidth));
  await page.setViewportSize({width:1366,height:860});
  await tab('lab-oa');await open();
  assert.deepEqual(await pick('op').allTextContents(),[labStaff[1],'其他']);
  await tab('members');
  await $('[name=operatorDefault]').check();await save();
  await tab('lab-oa');
  await pick('op').filter({hasText:labStaff[0]}).waitFor();
  assert.deepEqual(await pick('op').allTextContents(),original);
  assert.deepEqual(await pick('chk').allTextContents(),[labStaff[0],'其他']);
  await tab('members');
  await $('[name=operatorNames]').fill('测试操作甲、测试操作乙');
  await $('[name=checker][value=preview-0]').uncheck();
  await $('[name=checkerNames]').fill('测试复核丙');
  await save();await tab('lab-oa');
  await pick('op').filter({hasText:'测试操作乙'}).waitFor();
  assert.deepEqual(await pick('op').allTextContents(),['测试操作甲','测试操作乙','其他']);
  assert.deepEqual(await pick('chk').allTextContents(),['测试复核丙','其他']);
  assert.deepEqual(errors,[]);
  console.log('PASS 成员与权限菜单、两份独立名单、页签返回、整页重载、恢复默认、窄屏');
}finally{await browser.close();server.closeAllConnections();server.close();}
