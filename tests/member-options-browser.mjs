import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {demo} from './preview.mjs';
import {labStaff} from '../demo/roles.mjs';
import {memberOptionsRoute,readMemberOptions} from '../yunzhun-staff-desk/member-options.mjs';

// 仅在测试里提供成员管理宿主。真实表单和云表仍由本机脱敏实例提供。
const operator='虚构操作甲',checker=labStaff[0],admin={id:'fixture-admin'};
const members=[{id:'a',name:operator,active:true},{id:'b',name:checker,active:true}];
let store={},viewer=admin;
const host={readStore:()=>store,writeStore:next=>{store=structuredClone(next);},listMembers:()=>members,
  canManageMembers:v=>v===admin,serial:job=>job(),readBody:req=>req.body,
  json:(res,status,json)=>res.route.fulfill({status,json})};
const component=readFileSync(new URL('../yunzhun-staff-desk/member-options-settings.js',import.meta.url),'utf8');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const server=demo({original:true,monthly:true}).listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
try{
  const page=await browser.newPage({viewport:{width:375,height:780},locale:'zh-CN',serviceWorkers:'block'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(5000);
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base)return route.abort();
    if(url.pathname==='/settings')return route.fulfill({contentType:'text/html; charset=utf-8',body:`
      <main></main><script type="module">import {mountMemberOptions} from '/settings.js';
      await mountMemberOptions(document.querySelector('main'),'/options');</script>`});
    if(url.pathname==='/settings.js')return route.fulfill({contentType:'text/javascript; charset=utf-8',body:component});
    if(url.pathname==='/options')return memberOptionsRoute(host,{method:req.method(),headers:req.headers(),body:req.postData()},
      {setHeader(){},route},viewer);
    if(['/lab/fields.js','/gridsheet/yz-schema.js'].includes(url.pathname)){
      const response=await route.fetch();
      return route.fulfill({response,body:(await response.text())+'\nwindow.YZ_MEMBER_OPTIONS='+JSON.stringify(await readMemberOptions(host))+';'});
    }
    return route.continue();
  });
  const $=s=>page.locator(s),save=async()=>{
    await $('button[type=submit]').click();await page.getByText('名单已保存').waitFor();
  };
  const open=async()=>{
    await page.goto(base+'/lab/');await $('[data-open="lab-PO-1222-01"] .oc-open').click();
  };
  const stage=i=>$(`.top-prog [data-si="${i}"]`).click();
  const choices=key=>$(`.pick[data-k="${key}"] button:enabled`).allTextContents();
  const selected=key=>$(`.pick[data-k="${key}"] .on`).allTextContents();
  const options=selector=>$(selector).first().locator('option:enabled').allTextContents();
  await page.goto(base+'/settings');await $('[name=operatorDefault]').uncheck();
  await $('[name=operator][value=a]').check();await save();
  await open();await stage(1);
  assert.deepEqual(await choices('op'),[operator,'其他']);
  assert.deepEqual(await choices('chk'),await page.evaluate(()=>window.FIELDS.staffPick));
  await page.goto(base+'/settings');assert.ok(await $('[name=operator][value=a]').isChecked());
  await $('[name=checkerDefault]').uncheck();await $('[name=checker][value=b]').check();await save();
  await page.reload();assert.ok(await $('[name=checker][value=b]').isChecked());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(store.memberOptions,{revision:2,operator:['a'],checker:['b']});
  await page.setViewportSize({width:1366,height:850});
  await open();await stage(1);
  assert.deepEqual(await choices('chk'),[checker,'其他']);
  await $('.pick[data-k=op] button:enabled').first().click();
  await $('.pick[data-k=chk] [data-oth]').click();await $('[data-oth-for=chk]').fill('虚构外协乙');
  await $('[data-savestage]').click();await $('#toast.on').filter({hasText:'草稿已保存'}).waitFor();
  await stage(2);
  assert.deepEqual(await selected('op'),[]);
  assert.deepEqual(await choices('sortop'),[operator,'其他']);
  await $('[data-batch-sk=dissoc]').click();
  assert.deepEqual(await options('#bcShared select[data-bk=op]'),['',operator,'其他']);
  assert.deepEqual(await options('#bcShared select[data-bk=chk]'),['',checker,'其他']);
  await $('#bcDone').click();await stage(3);
  assert.deepEqual(await selected('lop'),[]);assert.deepEqual(await selected('lochk'),[checker]);
  for(const [i,keys] of [[4,['ampop','ampChk','libop','libChk']],[5,['seqop','seqChk']]]){
    await stage(i);
    for(const key of keys)assert.deepEqual(await options(`select[data-sh-key="${key}"]`),['',key.endsWith('Chk')?checker:operator,'其他']);
  }
  await page.goto(base+'/gridsheet/d/demo');
  for(const i of [0,1]){
    await $('#sheetTabs .sheet-tab').nth(i).click();await $(i?'#yzSeqBand':'#yzBand').waitFor();
    const checked=await page.evaluate(({i,operator,checker})=>{
      const {columns}=i?window.YZ_SEQ_SCHEMA:window.YZ_SCHEMA;
      return columns.flatMap((col,c)=>col.type==='staff' ? [[col.key,!window.YZ.check(0,c,operator),!window.YZ.check(0,c,checker)]] : []);
    },{i,operator,checker});
    assert.deepEqual(checked,i?[['seqop',true,false],['seqChk',false,true]]:
      [['ampop',true,false],['ampChk',false,true],['libop',true,false],['libChk',false,true]]);
    const col=await page.evaluate(i=>(i?window.YZ_SEQ_SCHEMA:window.YZ_SCHEMA).columns.findIndex(c=>c.key===(i?'seqChk':'ampop')),i);
    await $(`#cellsLayer .cell[data-row="0"][data-col="${col}"]`).dblclick();
    const items=$('.yz-picker .yz-opt:not(.yz-opt-clear)');await items.first().waitFor();
    assert.deepEqual(await items.allTextContents(),[i?checker:operator]);
    await page.keyboard.press('Escape');
  }
  await page.goto(base+'/settings');
  await $('[name=operatorNames]').fill('手工操作甲');
  await $('[name=checkerNames]').fill('手工复核乙');
  await save();
  await page.goto(base+'/gridsheet/d/demo');
  for(const i of [0,1]){
    await $('#sheetTabs .sheet-tab').nth(i).click();await $(i?'#yzSeqBand':'#yzBand').waitFor();
    const options=await page.evaluate(i=>(i?window.YZ_SEQ_SCHEMA:window.YZ_SCHEMA).columns
      .filter(col=>col.type==='staff').map(col=>[col.key,col.memberOptions]),i);
    assert.ok(options.length);
    for(const [key,values] of options)assert.deepEqual(values,/chk$/i.test(key)?[checker,'手工复核乙']:[operator,'手工操作甲']);
  }
  await page.goto(base+'/settings');
  await $('[name=operatorNames]').fill('');await $('[name=checkerNames]').fill('');await save();
  members[0].active=false;
  await open();await stage(1);
  assert.deepEqual(await choices('op'),['其他']);assert.deepEqual(await selected('op'),[operator]);
  assert.deepEqual(await selected('chk'),['其他']);assert.equal(await $('[data-oth-for=chk]').inputValue(),'虚构外协乙');
  await $('[data-batch-sk=recv]').click();
  assert.equal(await $('#bcShared select[data-bk=op]').inputValue(),operator);
  assert.deepEqual(await options('#bcShared select[data-bk=op]'),['','其他']);
  viewer={id:'fixture-reader'};await page.goto(base+'/settings');await page.getByText('无成员管理权限').waitFor();
  assert.ok(await $('button[type=submit]').isDisabled());assert.equal(await $('input').count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS 成员名单独立保存、默认回退、表单与批填、两张云表、停用后的旧值和其他、无权拒绝');
}finally{await browser.close();server.closeAllConnections();server.close();}
