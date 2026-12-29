// One in-memory store per viewport. No shared workbench or remote requests.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
const today='2026-12-24',yesterday='2026-12-23';

async function check(width){
  let store;
  const server=demo({monthly:true,original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,base=origin+'/customer/';
  const context=await browser.newContext({viewport:{width,height:825},locale:'zh-CN',timezoneId:'America/Los_Angeles',
    hasTouch:width<700,isMobile:width<700,serviceWorkers:'block'});
  context.setDefaultTimeout(5500);
  const errors=[],confirms=[],submissions=[];
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage(),$=selector=>page.locator(selector);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',req=>{
    if(req.url()===base+'api/intake/confirm')confirms.push(req.postDataJSON());
    if(req.url()===base+'api/intake')submissions.push(req.postDataJSON());
  });
  async function sales(path,body){
    const r=await fetch(origin+'/sales/api/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},
      body:body && JSON.stringify({...body,requestId:crypto.randomUUID()})});
    const data=await r.json();assert.ok(r.ok && data.ok,`${path}: ${r.status} ${data.error || ''}`);return data;
  }
  async function layout(name){
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await $('#pager .pg').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.doesNotMatch(await $('#pager').innerText(),/内部报价|8432|8,432|单价|总价|签署|￥|金额/);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/intake-${name}-${width}.png`,scale:'css',animations:'disabled'});
  }
  const receipt=()=>$('.cf-row').evaluateAll(rows=>Object.fromEntries(rows.map(r=>[r.firstChild.textContent,r.lastChild.textContent])));
  const quick=(key,word)=>$(`[data-qfor="${key}"] button[data-v="${word}"]`);
  const date=key=>$(`[data-pick="${key}"] .pv`).textContent();
  const visit=word=>$(`[data-k=visit] [data-v="${word}"]`).click();
  try{
    await page.clock.setFixedTime(new Date('2026-12-23T16:30:00Z'));
    const [customer,other]=(await sales('ct/list')).customers;
    const link=(params,c=customer)=>base+'?'+new URLSearchParams({code:c.code,...params});
    const fields={customerId:customer.id,agent:'送样经办人',phone:'00000000000',send:today,visit:false,collect:yesterday,
      ship:'常温',kit:'分析服务',seq:false,unitPrice:'8432.21',remark:'内部报价'};
    const first=await sales('intake',{...fields,names:['另一张'],count:1});
    const second=await sales('intake',{...fields,names:['A-1','B-2'],count:2});
    const saved=id=>store.intakes.find(it=>it.id===id);
    const count=store.orders.length,target=link({intakeId:second.id});
    assert.equal(saved(second.id).status,'pending');
    await assert.rejects(sales(`intakes/${second.id}/convert`,{}),/403/);
    const response=page.waitForResponse(base+'api/lookup');
    await page.goto(target);await $('#cfOk').waitFor();
    const lookup=await (await response).json();
    const projected=(lookup.intakes || [lookup.intake]).find(i=>i.id===second.id);
    assert.ok(projected && !('unitPrice' in projected) && !('remark' in projected));
    assert.equal(page.url(),base);assert.equal(await $('#cfEdit').textContent(),'返回列表');
    assert.deepEqual(await $('.cfsam-i .t').allTextContents(),['A-1','B-2']);
    assert.equal(await $('.yz-intake .yz-lines th').count(),8);
    assert.deepEqual(await $('.yz-lines tbody td:nth-child(6)').allTextContents(),['','']);
    assert.equal(await $('.yz-list [data-paragraph]').count(),5);
    if(process.env.SHOTS && width>1000)await page.pdf({path:process.env.SHOTS+'/intake.pdf',preferCSSPageSize:true,printBackground:true});
    const direct=await receipt();
    assert.equal(direct.登记编号,second.no);assert.equal(direct.送样日期,today);assert.equal(direct.样本采集日期,yesterday);
    assert.equal(direct.上门日期,undefined);assert.equal(direct.送样人,fields.agent);assert.equal(direct.运输方式,fields.ship);
    assert.equal(await $('#ocOk,#projectSignForm,#advanceBalance').count(),0);
    await layout('direct');await $('#cfEdit').click();await $('[data-ik]').first().waitFor();
    assert.equal(await $('[data-ik]').count(),2);
    await $(`[data-ik="${second.id}"]`).click();assert.deepEqual(await receipt(),direct);
    await page.goto(link({to:'confirm',no:first.no}));await $('#cfOk').waitFor();assert.equal((await receipt()).登记编号,first.no);
    // A forged, ambiguous or already consumed target must never open the remaining draft.
    const missing=async url=>{
      await page.goto(url);await $('#linkExit').waitFor();
      assert.equal(await $('#cfOk,#ocOk,#fCount,[data-open],.cfbox').count(),0);
    };
    for(const url of [link({intakeId:''}),target+'&intakeId='+first.id,target+'&no='+first.no,
      link({intakeId:second.id},other),link({intakeId:'absent',to:'confirm'}),target+'&to=new'])await missing(url);
    // Older single-intake sessions return intake instead of intakes.
    const scoped=()=>page.route(base+'api/lookup',r=>r.fulfill({json:{ok:true,scope:'intake',token:'intake-only',intake:projected}}),{times:1});
    await scoped();await missing(link({intakeId:first.id}));
    await scoped();await page.goto(target);await $('#cfOk').waitFor();assert.deepEqual(await receipt(),direct);
    assert.equal(await $('[data-go=profile]').count(),0);
    assert.deepEqual(confirms,[]);assert.equal(store.orders.length,count);assert.ok(!saved(second.id).orderId);
    await page.goto(target);await $('#cfOk').waitFor();
    await $('#cfOk').evaluate(b=>{b.click();b.click();});await $('.done-no b').waitFor();
    assert.deepEqual(confirms,[{id:second.id,no:second.no}]);assert.equal(store.orders.length,count+1);
    assert.ok(!saved(first.id).orderId);assert.equal(store.orders.find(o=>o.id===saved(second.id).orderId).no,await $('.done-no b').textContent());
    await missing(target);

    const {inviteId}=await sales('invites',{customerId:customer.id,serviceName:fields.kit,unitPrice:fields.unitPrice});
    await page.goto(link({to:'new',invite:inviteId}));await $('#fCount').waitFor();
    for(const key of ['send','collect']){
      assert.equal(await date(key),today);assert.equal(await quick(key,'今天').getAttribute('aria-pressed'),'true');
      assert.deepEqual(await $(`[data-qfor=${key}] button`).allTextContents(),['今天','昨天']);
      await quick(key,'昨天').click();assert.equal(await date(key),yesterday);
    }
    await visit('上门');assert.equal(await date('send'),'选择日期');assert.ok(await $('[data-field=send]').isHidden());
    assert.equal(await date('visitDate'),today);assert.equal(await date('collect'),yesterday);
    await visit('不上门');assert.equal(await date('send'),today);await visit('上门');
    await $('input[data-k=addr]').fill('校区 2 号楼 <东门>');await $('input[data-k=phone]').fill(fields.phone);
    await $('[data-k=type] button').first().click();await $('[data-k=species] button').first().click();
    await $('select[data-sel=ship]').selectOption(fields.ship);
    assert.equal(await $('[data-k=seqMode]').count(),0,'分析服务无需再选不测序');
    await $('[data-name-in="0"]').fill('C-3');await $('input[data-k=remark]').fill('客户备注 <确认>');
    assert.equal(await quick('collect','昨天').getAttribute('aria-pressed'),'true');
    await $('[data-pick=collect]').click();await $('#calPanel.on').waitFor();
    assert.ok(await $('#calPanel').evaluate(el=>el.getBoundingClientRect().left>=0 && el.getBoundingClientRect().right<=innerWidth));
    await $('#calPanel [data-d="2026-12-22"]').click();assert.equal(await date('collect'),'2026-12-22');
    assert.equal(await $('[data-qfor=collect] .on').count(),0);await quick('collect','昨天').click();
    await $('[data-field=visit]').scrollIntoViewIfNeeded();await layout('form');
    await $('#bAct').click();await $('#cfOk').waitFor();
    assert.equal(submissions.length,1);
    for(const [k,v] of Object.entries({send:'',visit:true,visitDate:today,collect:yesterday,ship:fields.ship}))assert.equal(submissions[0][k],v,k);
    assert.ok(!('unitPrice' in submissions[0]));assert.equal(store.orders.length,count+1);
    const self=await receipt();assert.equal(self.送样日期,undefined);assert.equal(self.上门日期,today);
    assert.equal(self.上门地址,'校区 2 号楼 <东门>');assert.equal(self.运输方式,fields.ship);assert.equal(self.样本采集日期,yesterday);
    assert.equal(self.备注,'客户备注 <确认>');await layout('self');
    await $('#cfEdit').click();await $('#fCount').waitFor();assert.equal(await date('collect'),yesterday);
    assert.equal(await date('send'),'选择日期');assert.equal(await $('select[data-sel=ship]').inputValue(),fields.ship);
    await $('#bAct').click();await $('#cfOk').waitFor();await $('#cfOk').click();await $('.done-no b').waitFor();
    assert.equal(confirms.length,2);assert.equal(store.orders.length,count+2);assert.deepEqual(errors,[]);
    console.log('PASS',width,'代填待核对、精确定位、授权与过期、客户确认转单、无报价、日期和运输方式、自填编辑后确认');
  }finally{await context.close();server.closeAllConnections();server.close();}
}

try{
  for(const width of [1366,375,320])await check(width);
}finally{await browser.close();}
