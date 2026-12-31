import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const name='同名示例单位',taxA='91'+'W'.repeat(18),taxB='91000000000000002B';
const history=['91000000000000003C','91000000000000004D'];
let store={orders:[],intakes:[],contracts:[],invoiceContracts:[],payments:[],companies:[
  {id:'A',name,tax:taxA},{id:'B',name},{id:'empty',name:'未填单位',code:history[0]},
  {id:'multi',name:'待核单位',legacyTaxNos:history},{id:'P',name:'个人甲',type:'个人',tax:taxB}
],customers:[
  {id:'a',name:'甲老师',companyId:'A',company:name,groupName:'示例组',taxNo:taxB},
  {id:'b',name:'乙老师',companyId:'B',company:name,taxNo:taxB},
  {id:'p',name:'个人甲',companyId:'P',taxNo:taxA},
  {id:'temp',name:'临时客户',company:name,pending:true,taxNo:taxA}
]};
const server=demo({persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>fn()}}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
  browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
  const page=await browser.newPage({viewport:{width:1366,height:850},locale:'zh-CN',reducedMotion:'reduce'});
  const errors=[],$=selector=>page.locator(selector),heading=$('.dir-heading'),tax=heading.locator('.dir-tax');
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await page.goto(origin+'/staff/#customers');
  await tax.waitFor();
  assert.deepEqual(await $('.dir-tools [data-kind]').allTextContents(),['全部','单位','个人']);
  assert.doesNotMatch(await $('#view').innerText(),/按单位|按客户/);
  assert.deepEqual(await heading.locator('button').allTextContents(),['编辑单位','新增组别','直接新增客户']);
  assert.equal(await $('.dir-main details[open]').count(),0);
  assert.equal(await tax.innerText(),'单位税号：'+taxA);
  assert.ok(await $('.dir-team [data-person="a"]').isVisible());

  for(const width of [1366,900,375,320]){
    await page.setViewportSize({width,height:850});
    await $(width<=860?'.dir-item[aria-current] + .dir-main':'.dir-rail + .dir-main').waitFor();
    await tax.scrollIntoViewIfNeeded();
    const [edit,number,group,add]=await heading.locator('button,.dir-tax').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().toJSON()));
    assert.ok(edit.right<=group.left && group.right<=add.left && edit.top===group.top && group.top===add.top,`${width} 按钮错位`);
    if(width===1366)assert.ok(edit.right<=number.left && number.right<=group.left && number.top<edit.bottom && number.bottom>edit.top);
    else assert.ok(number.bottom<=edit.top,`${width} 税号应独占一行`);
    assert.deepEqual(await $('#view,.dir-main,.dir-heading,.dir-tax').evaluateAll(els=>els.filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[],`${width} 横向溢出`);
  }

  await $('[data-unit="B"]').click();assert.equal(await tax.innerText(),'单位税号：'+taxB);
  await $('[data-person="b"]').click();assert.doesNotMatch(await $('.dir-person').innerText(),/税号|910000/);
  await $('[data-unit="empty"]').click();assert.equal(await tax.innerText(),'单位税号：未填写');
  await $('#cuQ').fill(history[1]);assert.equal(await $('.dir-item[aria-current]').getAttribute('data-unit'),'multi');
  assert.equal(await tax.innerText(),'单位税号：有多个历史税号，待核对');
  await $('#cuQ').fill('');await $('[data-unit="multi"]').click();
  await $('[data-editco="multi"]').click();assert.equal(await $('#cTax').inputValue(),'');
  await $('#cTax').fill(history[1]);await $('#mSave').click();await $('#dirEditor').waitFor({state:'detached'});
  assert.equal(await tax.innerText(),'单位税号：'+history[1]);
  await $('.dir-main summary').click();assert.equal(await $('.dir-profile dd').filter({hasText:history[1]}).count(),1);

  await $('[data-kind="company"]').click();await $('#cuQ').fill(taxA);
  assert.equal(await $('.dir-item').count(),1);assert.equal(await tax.innerText(),'单位税号：'+taxA);
  await $('#cuQ').fill('');await $('[data-kind="personal"]').click();
  assert.ok(await $('[data-editco="P"]').isVisible());assert.doesNotMatch(await $('.dir-main').innerText(),/税号|910000/);
  await $('[data-kind="all"]').click();await $('#dirStatus').selectOption('orphan');
  assert.ok(await $('[data-reviewcu="temp"]').isVisible());assert.equal(await heading.count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS 往来档案单位税号：同名隔离、历史待核与更新、未填、搜索过滤、个人和未归单位、宽窄屏布局');
}finally{await browser?.close();server.closeAllConnections();server.close();}
