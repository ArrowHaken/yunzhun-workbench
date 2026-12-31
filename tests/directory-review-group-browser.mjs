import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function run(width){
  let store={directoryRevision:10,orders:[],intakes:[],
    companies:[{id:'A',name:'同名单位',short:'甲区'},{id:'B',name:'同名单位',short:'乙区'},{id:'C',name:'已有单位'}],
    groups:[{id:'GA',name:'甲组',companyId:'A'},{id:'GC',name:'原有组',companyId:'C'}],
    customers:['新单位','已有单位','不建单位','已有单位','过期单位'].map((company,i)=>
      ({id:'T'+i,name:'老师'+i,company,code:'TEMP'+i,pending:true}))};
  let tail=Promise.resolve(),writes=0;
  const server=demo({persistence:{readStore:()=>store,writeStore:s=>{store=s;writes++;},serial:fn=>tail=tail.then(fn,fn)}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,base=origin+'/staff/',requests=[],errors=[];
  const page=await browser.newPage({viewport:{width,height:850},hasTouch:width<600,locale:'zh-CN',reducedMotion:'reduce',serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()!=='GET')requests.push(r);});
  const $=selector=>page.locator(selector),unit=$('#rvCo'),group=$('#rvGroup'),name=$('#rvNewGroupName');
  async function open(id){
    await $('#dirStatus').selectOption('pending');await $(`[data-reviewcu="${id}"]`).click();
    await $(`#dirEditor[data-review-id="${id}"]`).waitFor();
  }
  async function add(value){await group.selectOption({label:'新增组别'});await name.fill(value);}
  async function cleared(){
    assert.equal(await group.inputValue(),'');assert.ok(await name.isHidden());assert.equal(await name.inputValue(),'');
  }
  async function submit(error){
    await $('#mOk').click();
    if(error)await $('#dirError').filter({hasText:error}).waitFor();
    else await $('#dirEditor').waitFor({state:'detached'});
  }
  try{
    await page.goto(base+'#customers');await open('T0');
    const before=structuredClone(store);
    assert.equal(await $('#rvUnitNote').innerText(),'保存时新建单位');
    await add('　 ');await submit('请填写组名');await name.fill('组'.repeat(41));await submit('最多 40 字');
    await name.fill('取消组');await $('#mCancel').click();
    assert.deepEqual(store,before);assert.equal(requests.length,0);

    await open('T0');await cleared();await add('  新组 <一>  ');
    assert.ok(await $('#dirEditor').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await $('#rvPhone').fill('123');await submit('联系电话');
    assert.deepEqual(store,before);assert.equal(writes,0);assert.equal(await name.inputValue(),'  新组 <一>  ');
    await $('#rvPhone').fill('');await submit();await $('.dir-team [data-person="T0"]').waitFor();
    assert.equal(await $('.dir-team h4').innerText(),'新组 <一>');
    assert.equal(requests.length,2);assert.equal(requests.at(-1).headers()['x-directory-revision'],'10');
    assert.equal(requests.at(-1).postDataJSON().newGroupName,'新组 <一>');
    assert.deepEqual([writes,store.directoryRevision,store.customers[0].groupId,store.customers[0].code],
      [1,11,store.groups.at(-1).id,'TEMP0']);

    await open('T1');await add(' 原有组 ');await submit('已有同名组别');
    await group.selectOption('GC');assert.ok(await name.isHidden());assert.equal(await name.inputValue(),'');
    await add('不跨单位');await unit.fill('同名单位');await unit.press('Tab');await cleared();assert.ok(await group.isDisabled());
    await unit.click();await $('#combop .ci').filter({hasText:'甲区'}).click();await add('不跨编号');
    await unit.click();await $('#combop .ci').filter({hasText:'乙区'}).click();await cleared();
    assert.deepEqual(await $('#rvGroup option').allTextContents(),['未分组','新增组别']);
    await add('甲组');await submit();await $('.dir-team [data-person="T1"]').waitFor();
    assert.deepEqual([store.groups.at(-1).companyId,store.groups.at(-1).name,store.customers[1].companyId],['B','甲组','B']);

    await open('T2');await add('个人不建组');await $('#cuPersonal').click();await cleared();
    await $('#cuUnit').click();await cleared();await add('也不建组');await $('#cuPersonal').click();await submit();
    assert.equal(store.customers[2].company,'');assert.ok(!store.companies.some(c=>c.name==='不建单位'));
    assert.ok(!('newGroupName' in requests.at(-1).postDataJSON()));
    await open('T3');await add('撤回组');await group.selectOption('');await cleared();await submit();
    assert.ok(!('newGroupName' in requests.at(-1).postDataJSON()));assert.equal(store.customers[3].groupId,'');
    assert.equal(store.groups.length,4);assert.equal(writes,4);

    await open('T4');await add('过期组');
    const other=await page.request.post(base+'api/groups',{data:{companyId:'C',name:'另建组'}});
    assert.ok(other.ok());const latest=structuredClone(store);
    await submit('档案已更新');assert.deepEqual(store,latest);assert.equal(await name.inputValue(),'过期组');
    assert.deepEqual(requests.map(r=>r.url()),Array(6).fill(base+'api/ct/customer-review'));
    await $('#mCancel').click();
    await page.route(base+'api/companies',async route=>{
      const data=await (await route.fetch()).json();delete data.supportsReviewGroup;await route.fulfill({json:data});
    });
    await page.reload();await open('T4');assert.equal(await name.count(),0);assert.ok(await group.isDisabled());
    assert.deepEqual(errors,[]);console.log(`PASS ${width} 补档建组、取消、切换清理、单次提交、版本冲突及旧宿主`);
  }finally{await page.close();server.closeAllConnections();server.close();}
}

try{for(const width of [1366,375])await run(width);}finally{await browser.close();}
