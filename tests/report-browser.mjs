// A separate server for each viewport. Never post fixture actions to the shared workbench.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';
import {reviewAccount,loginReview} from './review-login.mjs';
import {photoPreview} from '../demo/photos.mjs';
import {createHash} from 'node:crypto';
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const launch=async options=>{
  const server=demo({monthly:true,original:true,...options}).listen(0,'127.0.0.1');
  await once(server,'listening');
  return {origin:'http://127.0.0.1:'+server.address().port,close(){server.closeAllConnections();server.close();}};
};
async function check(width){
  const server=await launch({reviewAccount});
  const {origin}=server;
  const context=await browser.newContext({viewport:{width,height:850},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  const errors=[];
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>{window.copied=t;}}}));
  const page=await context.newPage();
  context.setDefaultTimeout(5000);
  const get=async (path,headers={},host=origin)=>{
    const response=await fetch(host+path,{headers});
    assert.equal(response.status,200,path);
    return response.json();
  };
  const post=async (path,body,headers={})=>fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const state=async()=> (await get('/lab/api/state')).state;
  const b={'x-demo-seller':'2'};
  const list=async (headers={},host=origin)=>(await get('/sales/api/orders',headers,host)).orders;
  const id='lab-PO-1221-01',order=async()=> (await list(b)).find(o=>o.id===id);
  const action='/sales/api/orders/'+id;
  const frame=page.frameLocator('#stage iframe:not([hidden])');
  const $=s=>frame.locator(s);
  const tab=key=>page.locator('#tab-'+key).click();
  const shot=async (target,name)=>{
    if(process.env.SHOTS)await target.screenshot({path:process.env.SHOTS+'/report-'+name+'-'+width+'.png',animations:'disabled'});
    assert.ok(await target.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    if(target===page)assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  };
  try{
    const finance=await get('/staff/api/settlement');
    const original=(await list()).map(o=>o.no);
    assert.equal(new Set(original).size,original.length);
    assert.ok(!original.includes('PO-20261221-01'));
    assert.equal((await order()).qc.ready,false);
    assert.equal((await order()).code,undefined);
    assert.equal((await post(action+'/report-sent',{},b)).status,409);
    await page.goto(origin+'/console/#/lab-oa');
    await $('[data-open="lab-PO-1221-02"] .oc-open').click();
    await $('.top-prog [data-si="2"]').click();
    const field=$('input[data-k="kit"]:visible').first();
    await field.click();await $('#pickPanel.on .pk-c').first().waitFor();
    assert.equal(await $('.suglist.on').count(),0);
    await shot(page,'picker');
    await page.keyboard.press('Escape');await $('#pickPanel.on').waitFor({state:'hidden'});
    await field.press('ArrowDown');await $('#pickPanel.on .pk-c:focus').waitFor();
    await page.keyboard.press('Escape');
    await field.fill('模拟选项');assert.equal(await field.inputValue(),'模拟选项');
    await field.click();const choice=$('#pickPanel .pk-c').first();const picked=await choice.textContent();
    await choice.click();assert.equal(await field.inputValue(),picked);
    await $('#railBack').click();await $('#orderQuery').waitFor();
    await tab('sales');await $('#sectOrders .ord').first().waitFor();
    if(await $('#whoName').innerText()!=='周明远') {await $('#who').click();await $('[data-n="周明远"]').click();}
    await $('#ord-'+id).filter({hasText:'待审核'}).waitFor();
    assert.equal(await $('#ord-'+id+' [data-act=report]').count(),0);
    await tab('lab-oa');await loginReview($);await $('[data-rv-sid="entry-TEST-20"]').click();
    await $('[data-grade-set=B]').click();await $('[data-grade-review]').click();await $('.ok-rev').waitFor();
    await $('[data-review-account]').click();await $('#orderQuery').waitFor();
    await tab('sales');await $('#salesTasks [data-jump="'+id+'"][data-task="report"]').click();
    await $('#rpCopy').click();
    const url=await $('#rpPreview').getAttribute('href');
    const copied=await $('#rpTxt').evaluate(()=>window.copied);
    assert.equal(copied,await $('#rpTxt').inputValue());
    assert.ok(copied.endsWith('\n'+url));
    assert.match(copied,/方雅琴，您好！我是云准的周明远。.*1 份样本.*PO-20261221-01/s);
    assert.doesNotMatch(copied,/老师老师|price|待生成/);
    assert.equal(new URL(url).origin,origin);
    assert.equal((await order()).reportSentAt,undefined);
    await shot(page,'modal');
    const [customer]=await Promise.all([context.waitForEvent('page'),$('#rpPreview').click()]);
    await customer.locator('.qc-one-n').filter({hasText:'CL-21'}).waitFor();
    assert.equal(await customer.locator('.qc-hero .qc-badge').textContent(),'B');
    assert.equal(await customer.locator('.qc-hero .qc-counts').count(),0);
    assert.equal(await customer.locator('.qc-one-d').textContent(),'低风险');
    await shot(customer,'customer');
    await customer.reload();await customer.locator('.qc-one-n').filter({hasText:'CL-21'}).waitFor();
    assert.equal(await customer.locator('.qc-one-n').count(),1);
    const code=new URL(url).searchParams.get('code');
    const session=await (await post('/customer/api/lookup',{code})).json();
    const token={'x-view-token':session.token};
    assert.deepEqual(session.orders.map(o=>o.id),[id]);
    assert.ok(!session.orders[0].code && !session.orders[0].salesId);
    for(const p of ['orders/lab-PO-1219-02','qc-report/lab-PO-1219-02','profile','settlement']){
      assert.equal((await fetch(origin+'/customer/api/'+p,{headers:token})).status,403,p);
    }
    await customer.close();
    assert.equal((await post(action+'/report-sent',{code})).status,403);
    assert.equal((await post(action+'/report-sent',{code:'expired'},b)).status,409);
    assert.equal((await post(action+'/load-plan',{code,samples:[]},b)).status,409);
    await $('#rpSent').click();await $('#ord-'+id+' [data-act=plan]').waitFor();
    const receipt=(await order()).reportSentAt;
    assert.ok(receipt);
    assert.equal((await (await post(action+'/report-sent',{code},b)).json()).reportSentAt,receipt);
    await $('#ord-'+id+' [data-act=report]').click();
    assert.equal(await $('#rpPreview').getAttribute('href'),url);assert.equal(await $('#rpSent').count(),0);
    await $('#rpX').click();
    assert.equal((await post(action+'/load-plan',{code,samples:[]},b)).status,400);
    await $('#salesTasks [data-task=plan]').click();await $('#pbOk').click();
    await $('#ord-'+id).filter({hasText:'已送达'}).waitFor();
    await tab('lab-oa');await $('[data-open="'+id+'"] .oc-open').click();
    await $('.top-prog [data-si="3"]').click();
    await $('body').filter({hasText:'销售已确认上机计划'}).waitFor();
    const current=await state();
    assert.equal(current.LOADPLAN.filter(p=>p.orderId===id).length,1);
    const snapshot=[...await list(),...await list(b)].filter(o=>o.labPreview);
    const restored=await launch({initialLab:current,initialReports:JSON.parse(JSON.stringify(snapshot))});
    try {
      const result=(await list(b,restored.origin)).find(o=>o.id===id);
      assert.equal(result.code,code);assert.equal(result.reportSentAt,receipt);assert.equal(result.planDelivery.delivered,true);
      assert.deepEqual((await get('/lab/api/state',{},restored.origin)).state.LOADPLAN,current.LOADPLAN);
    } finally {restored.close();}
    assert.deepEqual(await get('/staff/api/settlement'),finance);
    assert.deepEqual(errors,[]);
    console.log('PASS',width,'整框点选、身份隔离、切回待办、报告预览和刷新、确认重发、计划回传、重启恢复、财务不变');
  }catch(err){console.error('页面',width,page.url(),errors,(await $('body').innerText().catch(()=>'' )).slice(0,330));throw err;}
  finally{await context.close();server.close();}
}
async function customerReport(width){
  const seed=await launch({reportExamples:false});
  let populated,example;
  const page=await browser.newPage({viewport:{width,height:860},locale:'zh-CN',hasTouch:width<500,serviceWorkers:'block'});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if([seed.origin,populated?.origin,example?.origin].includes(url.origin) && !url.pathname.includes('/lab/'))return route.continue();
    errors.push(url.pathname);return route.abort();
  });
  const no='PO-20261222-03',id='lab-PO-1222-03',seller={'x-demo-seller':'1'},secondSeller={'x-demo-seller':'2'};
  const get=async (url,headers)=>{
    const r=await fetch(url,{headers});assert.equal(r.status,200,url);return r.json();
  };
  const order=async server=>(await get(server.origin+'/sales/api/orders',seller)).orders.find(o=>o.no===no);
  const $=s=>page.locator(s);
  const shot=async name=>{
    if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/qc-'+name+'-'+width+'.png',animations:'disabled'});
    assert.ok(await $('.pg, .qc-report, .qc-head, .qc-counts, .qc-info dd, .qc-note, .qc-sample, .qc-tb, .qc-tb th, .qc-tb td, .qc-guide, .qclb.on').evaluateAll(els=>
      els.every(el=>el.scrollWidth<=el.clientWidth+1)));
  };
  const checkSummary=async (root,grades)=>{
    const expected=['A','B','C','D'].map(g=>g+' '+grades.filter(x=>x===g).length+' 份');
    assert.deepEqual(await $(root+' .qc-count').allTextContents(),expected);
    assert.doesNotMatch(await $(root+' .qc-head').innerText(),/混合/);
  };
  try{
    // The customer report comes from the authorized data projection.
    example=await launch({reportExamples:true});
    const getTriple=async()=>(await get(example.origin+'/sales/api/orders',secondSeller)).orders.find(o=>o.no==='PO-20261222-04');
    const triple=await getTriple();
    const templates=example.origin+'/staff/api/templates', {revision}=await get(templates);
    const value={title:'样品质检报告',note:'本报告仅对应本批送样。\n<备注> 以本单记录为准。'};
    const save=await fetch(templates,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:'report',revision,value})});
    assert.equal(save.status,400);
    const reportURL=example.origin+'/customer/api/qc-report/'+triple.id;
    const guestHeaders={'x-view-token':'qc:'+triple.code};
    const {report:view}=await get(reportURL,guestHeaders);
    const tripleOwner=(await get(example.origin+'/sales/api/ct/list',secondSeller)).customers.find(c=>c.id===triple.customerId);
    const session=await fetch(example.origin+'/customer/api/lookup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code:tripleOwner.code})});
    const ownerHeaders={'x-view-token':(await session.json()).token};
    assert.deepEqual((await get(reportURL,ownerHeaders)).report,view);
    assert.equal(view.title,'质检报告');assert.equal(view.note,'');
    assert.doesNotMatch(JSON.stringify(view),/油包水图/);
    assert.deepEqual(view.gradeCounts,{A:1,B:1,C:1,D:0});
    assert.deepEqual(triple.qc.report.samples.map(s=>s.grade),['B','B','B']);
    assert.deepEqual(await getTriple(),triple);
    await page.goto(example.origin+'/customer/?code='+triple.code+'&to=qc&no=PO-1222-04');
    await $('.qc-sample').first().waitFor();
    const grades=view.samples.map(s=>s.grade);
    assert.deepEqual(grades,['A','B','C']);
    assert.deepEqual(await $('.qc-one-n').allTextContents(),['NL-07-1','NL-07-2','NL-07-3']);
    assert.deepEqual(await $('.qc-one-h .qc-badge').allTextContents(),grades);
    assert.deepEqual(await $('.qc-one-d').allTextContents(),view.samples.map(s=>s.gradeDesc));
    assert.equal(await $('.qc-report h2').textContent(),view.title || '质检报告');
    assert.equal(await $('.qc-note').count(),0);
    assert.equal(await $('.qc-risk').count(),2);
    assert.equal(await $('.qc-tb .none').count(),0);
    assert.equal(await $('.qc-guide li').count(),3);
    assert.equal(await $('.qc-shot').count(),9);
    await page.waitForFunction(()=>document.querySelectorAll('.qc-shot img, .qc-shot-tip.missing, .qc-shot-tip.bad').length===9);
    assert.equal(await $('.qc-shot-tip.bad').count(),0);
    const unavailable=await $('.qc-shot-tip.missing').count();
    if(unavailable && process.env.YZ_REPORT_IMAGES!=='1'){
      assert.equal(unavailable,9,'示例图片应按整套接入');
      console.log('SKIP',width,'宿主未提供示例图片文件，已验证缺图提示；完整图片验收请设置 YZ_REPORT_IMAGES=1');
    }else{
      assert.equal(unavailable,0,'缺少宿主示例图片');
      assert.ok(await $('.qc-shot img').evaluateAll(images=>images.every(im=>im.complete && im.naturalWidth>0)));
      const photo=example.origin+'/customer/'+view.samples[0].photos.find(p=>p.label==='细胞计数图').url;
      const guestImage=await fetch(photo,{headers:guestHeaders}),ownerImage=await fetch(photo,{headers:ownerHeaders});
      assert.equal(guestImage.status,200);assert.equal(ownerImage.status,200);
      assert.equal(guestImage.headers.get('content-type'),'image/webp');
      assert.deepEqual(Buffer.from(await guestImage.arrayBuffer()),Buffer.from(await ownerImage.arrayBuffer()));
    }
    assert.deepEqual(await $('.qc-guide dt').allTextContents(),['A 级','B 级','C 级','D 级']);
    assert.deepEqual(await $('.qc-sample').first().locator('th').allTextContents(),['活细胞总数','活细胞浓度','活率','结团率','碎片率']);
    const info=await $('.qc-info').evaluate(el=>Object.fromEntries([...el.children].map(row=>[row.firstChild.textContent,row.lastChild.textContent])));
    assert.equal(info['送样日期'],'2026-12-22');assert.equal(info['样品接收状态'],'合格');
    assert.equal(info['上机试剂盒类型'],view.kit);assert.equal(info['测序数据量'],'主库 50 G');
    await checkSummary('.qc-hero',grades);
    await shot('summary');
    await $('.qc-sample').first().evaluate(el=>el.scrollIntoView());await shot('template');
    await $('.qc-guide').evaluate(el=>el.scrollIntoView());await shot('guide');
    await $('#qcBack').click();await $('#qcOpen').waitFor();
    assert.equal(await $('#qcEntry .cf-t').textContent(),view.title);
    await checkSummary('#qcEntry',grades);
    await $('#qcEntry').evaluate(el=>el.scrollIntoView({block:'center'}));await shot('entry');

    // A different order keeps missing-data and attachment coverage independent of the template.
    const original=await order(seed);
    await page.goto(seed.origin+'/customer/?code='+original.code+'&to=qc&no=PO-1222-03');
    await $('.qc-sample').first().waitFor();
    assert.deepEqual(await $('.qc-one-n').allTextContents(),['HT-061-A','HT-061-B','HT-062-A','HT-062-B']);
    await checkSummary('.qc-hero',['B','B','B','B']);
    assert.equal(await $('.qc-tb .none').count(),20);
    assert.equal(await $('.qc-missing').filter({hasText:'照片未上传'}).count(),4);
    assert.equal(await $('[data-shot]').count(),0);
    assert.doesNotMatch(await $('body').innerText(),/模拟|演示/);
    await shot('missing');

    // Use screenshots of this UI as transport test bytes only, never sample imagery or saved records.
    const first=await $('.qc-hero').screenshot(),second=await $('.qc-sample').first().screenshot();
    const file='local-11111111-1111-1111-1111-111111111111.png';
    const {state}=await get(seed.origin+'/lab/api/state');
    const [a,b,c]=state.SAMPLES.filter(s=>s.oid===id);
    Object.assign(state.D[a.id].dissoc,{fviab:0,fclump:'0',fconc:0,countimg__t:file,countimg__abs:'private-path'});
    state.D[b.id].dissoc.microimg__t='data:image/png;base64,'+second.toString('base64');
    state.D[b.id].load.oilimg__t='data:image/png;base64,'+Buffer.from('legacy-attachment').toString('base64');
    state.D[c.id].sort={sortimg__t:file}; // not a flow order
    populated=await launch({initialLab:state,initialPhotos:{[file]:first.toString('base64')}});
    const base=populated.origin+'/customer/',item=await order(populated);
    const account=(await get(populated.origin+'/sales/api/ct/list',seller)).customers.find(c=>c.id===item.customerId);
    const login=async code=>{
      const r=await fetch(base+'api/lookup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})});
      assert.equal(r.status,200);return {'x-view-token':(await r.json()).token};
    };
    const secondAccount=(await get(populated.origin+'/sales/api/ct/list',secondSeller)).customers.find(c=>c.id===triple.customerId);
    const guest=await login(item.code),owner=await login(account.code),other=await login(secondAccount.code);
    const path=base+'api/qc-report/'+id;
    const {report}=await get(path,guest);
    assert.deepEqual((await get(path,owner)).report,report);
    assert.equal((await get(base+'api/qc-report/PO-1115-02',owner)).report.no,'PO-20261115-02');
    assert.doesNotMatch(JSON.stringify(report),/local-|data:image|__abs|private-path|entry-TEST|YQ-|\/lab\/|流式分选图/);
    const links=report.samples.flatMap(s=>s.photos.filter(p=>p.url));
    assert.deepEqual(links.map(p=>p.label),['细胞计数图','显微镜下图']);
    const previousKey=createHash('sha256').update(JSON.stringify([item.code,b.id,'gem'])).update(state.D[b.id].load.oilimg__t).digest('base64url');
    for(const headers of [owner,guest])assert.equal((await fetch(path+'?photo=1.'+previousKey,{headers})).status,404);
    for(const [i,link] of links.entries()){
      const url=base+link.url;
      for(const headers of [guest,owner]){
        const r=await fetch(url,{headers});assert.equal(r.status,200);
        assert.match(r.headers.get('cache-control'),/no-store/);assert.equal(r.headers.get('content-type'),'image/png');
        assert.deepEqual(Buffer.from(await r.arrayBuffer()),[first,second][i]);
      }
      for(const headers of [other,{}, {'x-view-token':'qc:expired'}])assert.ok([401,403,404].includes((await fetch(url,{headers})).status));
      assert.equal((await fetch(url.replace(id,triple.id),{headers:guest})).status,403);
    }
    assert.equal((await fetch(path+'?photo='+file,{headers:guest})).status,404);
    assert.equal((await fetch(base+links[0].url.replace('photo=0.','photo=1.'),{headers:guest})).status,404);
    assert.equal((await fetch(base+'api/photo/'+file,{headers:guest})).status,403);
    for(const headers of [guest,owner])for(const route of ['photo-needs','photo/'+file]){
      assert.equal((await fetch(populated.origin+'/lab/api/'+route,{headers})).status,403);
    }
    await page.route(base+links[0].url,r=>r.abort(),{times:1});
    await page.goto(base+'?code='+item.code);
    await $('.qc-shot.failed').click();
    await $('.qc-shot img').nth(1).waitFor();
    assert.deepEqual(await $('.qc-sample').first().locator('td').allTextContents(),['未记录','0 个/mL','0%','0%','未记录']);
    assert.equal(await $('.qc-guide li').count(),2);
    assert.equal(await $('.qc-sample').last().locator('[data-shot]').count(),0);
    await $('.qc-sample').first().evaluate(el=>el.scrollIntoView());
    await shot('details');
    const firstShot=$('.qc-shot').first();
    if(width<500)await firstShot.tap();else await firstShot.press('Enter');
    await $('.qclb.on img').waitFor();
    assert.match(await $('.qclb-cap').innerText(),/HT-061-A.*细胞计数图/);
    await $('.qclb-n').click();
    assert.match(await $('.qclb-cap').innerText(),/HT-061-B.*显微镜下图/);
    assert.ok(await $('.qclb.on img').evaluate(async el=>{await el.decode();return el.naturalWidth>0 && el.clientHeight>0;}));
    await shot('lightbox');
    await page.keyboard.press('Escape');await $('.qclb.on').waitFor({state:'hidden'});
    await $('#switchAccount').click();await $('#gatePhone').fill(account.code);await $('#gateGo').click();
    await $('[data-open="'+id+'"]').click();await $('#qcOpen').waitFor();
    await checkSummary('#qcEntry',['B','B','B','B']);await $('#qcOpen').click();
    await $('.qc-shot img').nth(1).waitFor();
    assert.equal(await $('.qc-sample').count(),4);
    assert.equal((await order(populated)).reportSentAt,undefined);
    assert.deepEqual(errors,[]);

    const photos=photoPreview({initialPhotos:{[file]:first.toString('base64')}});
    const removed={sample:{id:'received',oid:id},data:{recv:{recvimg__t:file},dissoc:{microimg__t:file}}};
    const split={...state,sampleLists:{[id]:{received:[{id:'received'}],removed:{received:removed}}}};
    const slots=()=>photos.reportSlots(split,{...c,sourceId:'received'},'无',item.code);
    assert.deepEqual(slots().filter(s=>s.key).map(s=>s.label),['收样图']);
    assert.deepEqual(slots()[0].read().bytes,first);
    removed.sample.oid='other';assert.ok(slots().every(s=>!s.key));

    state.D[a.id].dissoc.countimg__t=state.D[b.id].dissoc.microimg__t;
    const restored=await launch({initialLab:state,initialPhotos:{[file]:first.toString('base64')},
      initialReports:[{...item,reportSentAt:'2026-12-23',reportSentBy:seller['x-demo-seller']}]});
    try{
      const current=await order(restored),portal=restored.origin+'/customer/';
      assert.equal(current.code,item.code);assert.equal(current.reportSentAt,'2026-12-23');
      const historical=await get(portal+'api/qc-report/'+id,guest);
      assert.doesNotMatch(JSON.stringify(historical),/油包水图/);
      assert.equal((await fetch(portal+'api/qc-report/'+id+'?photo=1.'+previousKey,{headers:guest})).status,404);
      assert.equal((await fetch(portal+links[0].url,{headers:guest})).status,404);
      const updated=(await get(portal+'api/qc-report/'+id,guest)).report.samples[0].photos.find(p=>p.url);
      const fresh=await fetch(portal+updated.url,{headers:guest});
      assert.equal(fresh.status,200);assert.deepEqual(Buffer.from(await fresh.arrayBuffer()),second);
    } finally {restored.close();}
    console.log('PASS',width,'入口与报告等级份数、五项读数、送样与风险说明、缺项和零值、原图字节、单份与本人授权、失败重试、放大翻图和切换账号');
  } finally {await page.close();example?.close();populated?.close();seed.close();}
}
try {for(const width of [1366,375]){await customerReport(width);await check(width);}} finally {await browser.close();}
