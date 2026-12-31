// Each run owns a fresh in-memory store. Never use a caller-provided server or the OS clipboard.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

// Synthetic transparent pen strokes and a photo-sized, high-entropy PNG. No personal images.
async function fixture(page,type,large=false){
  const url=await page.evaluate(({type,large})=>{
    const c=document.createElement('canvas'),ctx=c.getContext('2d');
    c.width=large?2080:520;c.height=large?720:180;
    if(large){
      const image=ctx.createImageData(c.width,c.height);
      let seed=31;
      for(let i=0;i<image.data.length;i+=4){
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        for(let j=0;j<3;j++)image.data[i+j]=200+((seed>>>(8*j))&55);
        image.data[i+3]=255;
      }
      ctx.putImageData(image,0,0);ctx.scale(4,4);
    }else if(type==='jpeg'){ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);}
    ctx.lineWidth=6;ctx.lineCap='round';ctx.strokeStyle=large?'#192d48':'#204a3a';
    ctx.beginPath();ctx.moveTo(55,118);ctx.bezierCurveTo(195,70,172,10,130,48);
    ctx.bezierCurveTo(68,105,132,169,240,61);ctx.quadraticCurveTo(174,156,311,77);
    ctx.bezierCurveTo(224,162,343,108,454,85);ctx.stroke();
    return c.toDataURL('image/'+type);
  },{type,large});
  return {name:'stroke.'+type,mimeType:'image/'+type,buffer:Buffer.from(url.split(',')[1],'base64')};
}

async function run(width,height){
  let store;
  const server=demo({original:true,monthly:true,liveUI:true,reportExamples:true,
    checkpoint:state=>{store=state;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<600,isMobile:width<600,
    locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block'});
  const errors=[],requests=[];
  context.setDefaultTimeout(6000);
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}}));
  context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
  context.on('request',r=>{if(r.url().startsWith(origin+'/sales/api/'))requests.push(r);});
  const page=await context.newPage(),frame=page.frameLocator('#stage iframe:not([hidden])');
  const $=selector=>frame.locator(selector);
  const templates=origin+'/sales/api/notification-templates';
  const configure=async (key,value)=>{
    const api=origin+'/staff/api/templates';
    const {revision}=await fetch(api).then(r=>r.json());
    const saved=await fetch(api,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key,value,revision})});
    assert.equal(saved.status,200,await saved.text());
  };
  const resume=()=>page.evaluate(()=>document.querySelector('#stage iframe:not([hidden])').contentWindow
    .postMessage({type:'yunzhun-resume'},location.origin));
  const copied=()=>$('body').evaluate(()=>window.copied);
  const salesApi=async (path,second=false,body)=>{
    const response=await fetch(origin+'/sales/api/'+path,{method:body?'POST':'GET',
      headers:{'content-type':'application/json',...(second?{'x-demo-seller':'2'}:{})},body:JSON.stringify(body)});
    assert.ok(response.ok,`${path} ${response.status}`);
    return response.json();
  };
  const customerPost=async (path,body,token='')=>{
    const response=await fetch(origin+'/customer/api/'+path,{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json','x-view-token':token}});
    const data=await response.json();assert.ok(response.ok && data.ok,`${path}: ${data.error}`);return data;
  };
  const posts=path=>requests.filter(r=>r.method()==='POST' && r.url().endsWith('/'+path));
  const profileUrl=origin+'/sales/api/my-signature';
  const profileReads=()=>requests.filter(r=>r.method()==='GET' && r.url()===profileUrl).length;
  const switchTo=async name=>{
    if(await $('#whoName').innerText()!==name){await $('#who').click();await $(`[data-n="${name}"]`).click();}
    await $('#whoName').filter({hasText:name}).waitFor();await $('#ordList .ord').first().waitFor();
  };
  const refresh=async()=>{await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();};
  const checkLayout=async name=>{
    const overflow=await $('html').evaluate(root=>[root,...root.querySelectorAll('.order-tools,.order-scopes,.ord,.ord-act,.invite-row,dialog[open],dialog[open] .pb-b,.pb-f,button,.mine-head,.mine-range,.mine-totals,#mineResults summary,#mineResults dl')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.id || e.className,e.scrollWidth,e.clientWidth]));
    assert.deepEqual(overflow,[],`${width} ${name}: ${JSON.stringify(overflow)}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/sales-${name}-${width}.png`,animations:'disabled'});
  };
  async function checkArchiveFollowUp(salesId){
    const followedUpAt='2026-02-28T17:15:00.000Z';
    const archived=(id,time)=>({id,no:id,salesId,lifecycle:'done',customerName:'林知远',
      archive:{at:'2026-02-27T06:00:00Z',reason:'客户确认结案',delivered:'已交付',followedUpAt:time}});
    const cases=[archived('history',followedUpAt),archived('legacy'),archived('bad-day','2026-02-30T08:00:00Z'),
      archived('bad-time','2026-02-28T27:00:00Z'),archived('date-only','2026-02-28'),
      {...archived('lab'),labPreview:true},
      {id:'quote',no:'quote',salesId,quotePending:true,archive:{followedUpAt}}];
    await page.route(origin+'/sales/api/orders',r=>r.fulfill({json:{ok:true,orders:cases}}),{times:1});
    await refresh();assert.equal(await $('#allCount').innerText(),String(cases.length));
    assert.match(await $('#ord-history .ord-follow').innerText(),/归档原因：客户确认结案.*交付说明：已交付.*已跟进：2026-03-01/s);
    await $('#ord-history .ord-no').click();
    assert.match(await $('#detailBody').innerText(),/归档日期.*2026-02-27.*客户确认结案.*交付说明.*已交付.*已跟进.*2026-03-01/s);
    await checkLayout('archive');await page.keyboard.press('Escape');
    await $('[data-scope=todo]').click();
    const pending=['bad-day','bad-time','date-only','legacy','quote'];
    assert.deepEqual((await $('.ord-no').allTextContents()).sort(),pending);
    assert.equal(await $('#pendingCount').innerText(),String(pending.length));
    assert.equal(await $('#taskCount').textContent(),'0');
    assert.equal(await $('#todoCount').textContent(),'');assert.ok(await $('#taskBar').isHidden());
    assert.doesNotMatch(await $('#ordList').innerText(),/已跟进/);
    await $('#ord-legacy .ord-no').click();
    assert.match(await $('#detailBody').innerText(),/客户确认结案.*交付说明.*已交付/s);
    assert.doesNotMatch(await $('#detailBody').innerText(),/已跟进/);await page.keyboard.press('Escape');
    await $('[data-scope=all]').click();await refresh();
    console.log('PASS',width,'归档已跟进日期、旧单及无效时间、实验投影、其他待办与计数');
  }
  async function checkSignMounts(order){
    // Replay the two gateway paths entirely on this run's loopback origin.
    const html=await (await fetch(origin+'/sales/')).text(),key='?sign='+'a'.repeat(64);
    const mounts=['/yunzhun-console/app/','/yunzhun-console-preview/app/'];
    for(const [index,mount] of mounts.entries()){
      const desk=await context.newPage(),sales=origin+mount+'sales/',portal=mount+'customer-portal/';
      const urls=[portal+key,origin+portal+key,'https://other.invalid'+portal+key,mounts[1-index]+'customer-portal/'+key,
        '/customer/'+key,portal+key+'&code=123456',portal+'?sign=bad',mount+'sales/sign.html?t=old'];
      const rows=urls.map((signLink,i)=>({...order,id:'test-'+i,signLink}));
      try{
        await desk.route(sales+'**',route=>{
          const path=route.request().url().slice(sales.length);
          if(!path)return route.fulfill({contentType:'text/html',body:html});
          if(path==='api/ct/list')return route.fulfill({json:{ok:true,salesIdentity:'许嘉宁',salesId:order.salesId,customers:[],portalUrl:origin+portal}});
          if(path==='api/orders')return route.fulfill({json:{ok:true,orders:rows}});
          if(path==='api/invites')return route.fulfill({json:{ok:true,invites:[]}});
          if(path==='api/notification-templates')return route.fulfill({json:{ok:true,messages:{sign:'请核对并签署。'}}});
          return route.abort();
        });
        await desk.goto(sales);await desk.locator('#ord-test-0').waitFor({state:'attached'});
        await desk.locator('[data-sect=orders]').click();
        const actions=desk.locator('.ord [data-act=sign]');
        assert.deepEqual((await actions.evaluateAll(buttons=>buttons.map(b=>b.dataset.id))).sort(),['test-0','test-1']);
        await actions.first().click();await desk.locator('#sfCopy:enabled').waitFor();
        assert.equal(await desk.locator('#sfTxt').inputValue(),'请核对并签署。\n\n'+origin+portal+key);
      }finally{await desk.close();}
    }
    console.log('PASS',width,'工作台两入口签署链接，拒绝跨域、跨挂载、旧地址及附码链接');
  }
  async function checkOldSignatureService(order,profile){
    const button=$('#ord-'+order.id+' [data-act=sign]'),before=store;
    const old={...profile};delete old.phone;
    assert.equal(profileReads(),0);
    await page.route(profileUrl,r=>r.fulfill({json:old}),{times:2});
    await button.evaluate(b=>{b.click();b.click();});
    await $('#toast.on.bad').filter({hasText:'请使用新版工作台'}).waitFor();
    assert.equal(profileReads(),1);assert.ok(await button.isEnabled());
    await $('#mySignature').click();await $('#signatureMessage.error').filter({hasText:'请使用新版工作台'}).waitFor();
    assert.ok(await $('#signaturePhone').isDisabled());assert.ok(await $('#signatureSave').isHidden());
    assert.ok(await $('#signatureChoose').isHidden());await $('#signatureClose').click();
    // A failed read must not be interpreted as permission to issue either.
    await page.route(profileUrl,r=>r.abort(),{times:1});
    await button.click();await $('#toast.on.bad').filter({hasText:'尚未发起签署'}).waitFor();
    assert.equal(posts('sign-link').length,0);assert.equal(posts('my-signature').length,0);
    assert.ok(store===before);assert.equal(await $('#sfTxt').count(),0);
    console.log('PASS',width,'旧服务提示使用新版工作台，签名、电话和签发零写入，读取失败不签发');
  }
  const signature=async()=>{await $('#mySignature').click();await $('#signatureChoose').waitFor();};
  const choose=async file=>{await $('#signatureFile').setInputFiles(file);await $('#signatureCancel').waitFor();};
  const save=async()=>{
    const before=posts('my-signature').length;
    await $('#signatureSave').evaluate(b=>{b.click();b.click();});
    await $('#signatureDialog').waitFor({state:'hidden'});
    assert.equal(posts('my-signature').length,before+1);
    const sent=posts('my-signature').at(-1).postDataJSON();
    assert.ok(Object.keys(sent).every(k=>['phone','revision','sellerId','signature'].includes(k)));
    return sent;
  };
  try{
    await page.goto(origin+'/console/#/sales');await $('#ordList .ord').first().waitFor();
    await switchTo('许嘉宁');
    const {orders}=await salesApi('orders'),previouslySigned=orders.filter(o=>o.signed);
    assert.equal(await $('#ordList .ord').count(),orders.length);
    assert.equal(new Set(await $('.ord .ord-no').allTextContents()).size,orders.length);
    assert.equal(await $('#salesTasks [data-jump]:not(.ord [data-act])').count(),0);
    assert.doesNotMatch(await $('body').innerText(),/模拟|演示|内部账号|sales-demo|公司章|公司公章/);
    await checkLayout('list');
    await checkArchiveFollowUp(orders[0].salesId);
    const query=$('#orderQuery'),stage=$('#orderStage');
    await query.fill('吴静 sl-28');await stage.selectOption('待收样');
    assert.deepEqual(await $('.ord-no').allTextContents(),['PO-20261223-03']);
    await $('.sample-list summary').click();assert.equal(await $('.sample-list li').count(),6);
    await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();
    assert.equal(await $('.sample-list[open] li').count(),6);
    await $('.ord-act [data-detail]').click();
    assert.equal(await $('#detailBody tbody tr').count(),6);
    assert.doesNotMatch(await $('#detailBody').innerText(),/质检等级|上机计划/);
    assert.match(await $('#detailBody').innerText(),/吴静.*PO-20261223-03.*SL-28/s);
    await $('#copyOrder').click();await $('#detailResult').filter({hasText:'已复制'}).waitFor();
    assert.match(await $('body').evaluate(()=>window.copied),/SL-23.*SL-28/);
    await checkLayout('detail');await page.keyboard.press('Escape');
    assert.equal(await query.inputValue(),'吴静 sl-28');assert.equal(await stage.inputValue(),'待收样');
    await query.fill('PO-1223-03');assert.equal(await $('.ord').count(),1);
    await query.fill('没有此单');await $('#ordEmpty').filter({hasText:'没有符合'}).waitFor();
    await $('#resetOrders').click();await $('[data-scope=todo]').click();
    const pending=Number(await $('#pendingCount').innerText());
    assert.ok(pending>1 && pending<orders.length);assert.equal(await $('.ord').count(),pending);
    await stage.selectOption('待发质检报告');assert.ok(await $('.ord').count()>0);
    await $('[data-scope=all]').click();assert.equal(await stage.inputValue(),'待发质检报告');
    await $('[data-scope=todo]').click();assert.equal(await stage.inputValue(),'待发质检报告');
    assert.equal(await $('.ord:not(:has([data-act=report]))').count(),0);
    await query.fill('海棠医学中心');await $('.ord [data-act=report]').click();
    await $('#rpCopy:enabled').waitFor();
    const reportUrl=await $('#rpPreview').getAttribute('href');
    assert.equal(new URL(reportUrl).origin,origin);
    assert.ok((await $('#rpTxt').inputValue()).endsWith('\n\n'+reportUrl));
    // Change real templates in the isolated staff fixture, including while a dialog is open.
    const literal='</textarea><b id="not-markup">正文</b>';
    await configure('reportMessage','{客户} / {订单号} / {样本数} / {销售}\n'+literal);
    await Promise.all([page.waitForResponse(templates),resume()]);await $('#rpCopy:enabled').waitFor();
    assert.equal(await $('#rpTxt').inputValue(),`林知远 / PO-20261222-03 / 4 / 许嘉宁\n${literal}\n\n${reportUrl}`);
    assert.equal(await $('#not-markup').count(),0);
    await $('#rpTxt').fill('我改过的报告正文');
    await Promise.all([page.waitForResponse(origin+'/sales/api/invites'),resume()]);
    assert.equal(await $('#rpTxt').inputValue(),'我改过的报告正文');
    await $('#rpCopy').click();assert.equal(posts('report-sent').length,0);
    assert.equal(await copied(),'我改过的报告正文\n\n'+reportUrl);
    await $('#rpSent').click();await $('#rpSent').waitFor({state:'detached'});
    await $('#ordEmpty').waitFor();assert.equal(posts('report-sent').length,1);
    await $('#resetOrders').click();await $('.ord [data-act=plan]').waitFor();
    await checkLayout('todo');
    await $('.ord [data-act=plan]').click();await $('#pbOk').click();
    await $('#pendingCount').getByText(String(pending-1),{exact:true}).waitFor();
    await $('[data-scope=all]').click();await query.fill('PO-20261222-03');
    assert.match(await $('.ord').innerText(),/已送达/);await $('.ord .ord-no').click();
    assert.match(await $('#detailBody').innerText(),/质检等级.*上机计划.*1 次/s);await page.keyboard.press('Escape');
    await page.route(templates,r=>r.fulfill({json:{ok:true,messages:{report:'   '}}}),{times:1});
    await $('.ord [data-act=report]').click();await $('#rpCopy:enabled').waitFor();
    assert.match(await $('#rpTxt').inputValue(),/林知远，您好！.*麻烦您点开链接看一下/s);
    assert.equal(await $('#rpSent').count(),0);await $('#rpX').click();await $('#resetOrders').click();
    await configure('invite','{客户}，请登记{服务}。\n{销售} · {客户}');
    await $('[data-sect=new]').click();await $('#list .item').filter({hasText:'海棠医学中心'}).click();
    await $('#btnCopy:enabled').waitFor();assert.match(await $('#say').inputValue(),/由客户选择/);
    await $('#kit').selectOption('10X 3端 v4（GEMX）');await $('#price1').fill('8192.15');
    assert.equal(await $('#say').inputValue(),'林知远，请登记10X 3端 v4（GEMX）单细胞测序服务。\n许嘉宁 · 林知远');
    await page.route(templates,r=>r.fulfill({json:{ok:true,messages:{invite:''}}}),{times:1});
    await Promise.all([page.waitForResponse(templates),resume()]);await $('#btnCopy:enabled').waitFor();
    assert.match(await $('#say').inputValue(),/林知远，您好！.*服务按咱们说好的选了「10X 3端 v4（GEMX）单细胞测序服务」/s);
    assert.doesNotMatch(await $('#say').inputValue(),/8192|unitPrice/);
    await configure('invite','更新后的正文，{客户}');
    await $('[data-mode=fill]').click();await $('[data-mode=link]').click();await $('#btnCopy:enabled').waitFor();
    assert.equal(await $('#say').inputValue(),'更新后的正文，林知远');
    const delayed=Promise.withResolvers();
    await page.route(templates,async route=>{await delayed.promise;await route.fulfill({json:{ok:true,messages:{invite:'不应覆盖的旧回复'}}});},{times:1});
    await Promise.all([page.waitForRequest(templates),resume()]);
    await $('#say').fill('登记前手改');delayed.resolve();await $('#btnCopy:enabled').waitFor();
    assert.equal(await $('#say').inputValue(),'登记前手改');
    await $('[data-sect=orders]').click();await $('[data-sect=new]').click();
    await $('#btnCopy').click();await $('#btnOpen').waitFor();await $('#btnCopy:enabled').waitFor();
    assert.doesNotMatch(await $('#say').inputValue(),/8192|unitPrice/);
    const invitation=new URL((await $('#say').inputValue()).split('\n').at(-1));
    assert.equal(invitation.origin,origin);
    assert.equal(await copied(),'登记前手改\n\n'+invitation.href);
    await $('#say').fill('再次转发'+invitation.href);await $('#btnCopy').click();await $('#btnCopy:enabled').waitFor();
    assert.equal(await copied(),'再次转发\n\n'+invitation.href);
    await $('#btnNextInvite').click();await $('#btnCopy:enabled').waitFor();
    assert.equal(await $('#say').inputValue(),'更新后的正文，林知远');
    // Two invitations for the same customer must keep their own service, id and link.
    const secondService='10X 5端 v3（GEMX）+TCR';
    await $('#kit').selectOption(secondService);await $('#btnCopy').click();await $('#btnOpen').waitFor();
    await $('#btnCopy:enabled').waitFor();
    const otherLink=new URL((await copied()).split('\n').at(-1));
    const inviteId=invitation.searchParams.get('invite');
    assert.notEqual(otherLink.searchParams.get('invite'),inviteId);
    const invites=$('[data-scope=invites]'),invRows=$('.invite-row'),invCount=$('#invCount');
    const stages=()=>$('#orderStage option').evaluateAll(options=>options.map(o=>o.value));
    const firstRow=invRows.filter({hasText:'10X 3端'}),otherRow=invRows.filter({hasText:secondService});
    await $('[data-sect=orders]').click();await invites.click();await invCount.getByText('2',{exact:true}).waitFor();
    assert.match(await invites.innerText(),/待转单/);assert.equal(await invRows.count(),2);
    assert.deepEqual(await stages(),['','待客户填写']);
    assert.doesNotMatch(await $('#invList').innerText(),/8192|单价|已转订单|报价待核/);
    const beforeCopy=posts('invites').length;
    await firstRow.getByRole('button',{name:'复制链接'}).click();assert.equal(await copied(),invitation.href);
    await otherRow.getByRole('button',{name:'复制链接'}).click();assert.equal(await copied(),otherLink.href);
    assert.equal(posts('invites').length,beforeCopy);
    assert.equal((await salesApi('invites')).invites.length,2);
    await query.fill('林知远 3端');assert.equal(await invRows.count(),1);
    assert.match(await firstRow.innerText(),/待客户填写/);
    const beforeOrders=Number(await $('#allCount').innerText()),beforeTodo=Number(await $('#pendingCount').innerText());
    const {token}=await customerPost('lookup',{inviteId,code:invitation.searchParams.get('code')});
    const {id,no:intakeNo}=await customerPost('intake',{inviteId,requestId:'sales-c-quotation',kit:'分析服务',species:'人',
      type:'血液',send:'2026-12-23',names:['CP-112'],count:1},token);
    await resume();await firstRow.filter({hasText:'待客户确认'}).waitFor();
    assert.equal(await invCount.innerText(),'2');assert.equal(await $('#pendingCount').innerText(),String(beforeTodo));
    assert.ok((await firstRow.innerText()).includes(intakeNo));assert.equal(await firstRow.locator('button').count(),0);
    assert.doesNotMatch(await firstRow.innerText(),/报价待核|核对报价/);
    await query.fill('');await checkLayout('invites');
    assert.equal(await invRows.count(),2);assert.equal(await otherRow.locator('[data-copy-invite]').count(),1);
    await stage.selectOption('待客户确认');await query.fill(intakeNo);assert.equal(await invRows.count(),1);
    const {orderId,orderNo}=await customerPost('intake/confirm',{id},token);
    await refresh();
    assert.equal(await invCount.innerText(),'1');assert.equal(await invRows.count(),0);
    assert.deepEqual(await stages(),['','待客户填写']);assert.equal(await stage.inputValue(),'');
    assert.equal(await $('#allCount').innerText(),String(beforeOrders+1));
    assert.equal(await $('#pendingCount').innerText(),String(beforeTodo+1));
    assert.equal(store.invites.length,2);assert.equal(store.invites.find(x=>x.id===inviteId).orderNo,orderNo);
    const visible=(await salesApi('invites')).invites;
    assert.deepEqual(visible.map(x=>x.id),[otherLink.searchParams.get('invite')]);
    assert.equal(visible[0].serviceName,secondService);assert.ok(!Object.hasOwn(visible[0],'unitPrice'));
    for(const word of [orderNo,'3端','报价待核','已转订单']){
      await query.fill(word);assert.equal(await invRows.count(),0);assert.match(await $('#orderMatches').innerText(),/找到 0 条/);
    }
    await $('#resetOrders').click();assert.equal(await invRows.count(),1);assert.equal(await otherRow.count(),1);
    // Legacy replies can keep an old status on a converted invite, even without a matching order projection.
    await page.route(origin+'/sales/api/invites',r=>r.fulfill({json:{ok:true,invites:[
      {id:'old-1',status:'sent',orderNo:'PO-OLD',customerName:'已转旧单'},
      {id:'old-2',status:'filled',orderNo:'PO-OTHER',intakeNo:'OLD-IK'},
      {id:'old-3',status:'converted'},{id:'old-4',status:'revoked'},
      {id:inviteId,status:'filled',intakeNo}
    ]}}),{times:1});
    await refresh();assert.equal(await invCount.innerText(),'0');assert.equal(await invRows.count(),0);
    assert.deepEqual(await stages(),['']);assert.equal(await $('#ordEmpty').innerText(),'暂无待转单');
    // The customer portal only opens saved links, not legacy sent records.
    await page.route(origin+'/sales/api/invites',r=>r.fulfill({json:{ok:true,invites:[{...visible[0],status:'sent'}]}}),{times:1});
    await refresh();assert.equal(await invCount.innerText(),'1');assert.match(await otherRow.innerText(),/待客户填写/);
    assert.equal(await otherRow.locator('[data-copy-invite]').count(),0);
    await refresh();assert.equal(await invCount.innerText(),'1');
    assert.equal(await otherRow.locator('[data-copy-invite]').count(),1);
    await $('[data-scope=todo]').click();await stage.selectOption('报价待核');await query.fill(orderNo);
    assert.equal(await $('.ord').count(),1);assert.equal(await $('#invList').innerText(),'');
    await $('#ord-'+orderId+' [data-act=quote]').click();await $('#quotePrice').fill('500.666');
    await $('#quoteReason').fill('改为分析服务');await $('#quoteSave').click();
    await $('#quoteError').filter({hasText:'请核对单价'}).waitFor();assert.equal(posts('confirm-quote').length,0);
    await $('#quotePrice').fill('500.66');await $('#quoteSave').click();await $('#quoteSave').waitFor({state:'detached'});
    await $('#ord-'+orderId).waitFor({state:'detached'});await $('#resetOrders').click();
    assert.equal(await invCount.innerText(),'1');
    assert.equal(posts('confirm-quote')[0].url(),origin+'/sales/api/orders/'+orderId+'/confirm-quote');
    const quoted=(await salesApi('orders')).orders.find(o=>o.id===orderId);
    assert.equal(quoted.unitPrice,'500.66');assert.equal(quoted.requiresLoad,false);
    assert.ok(!quoted.labOrderId);assert.equal(quoted.canIssueProject,true);
    await $('[data-scope=todo]').click();await $('#ord-'+orderId+' [data-act=sign]').waitFor();
    assert.match(await $('#ord-'+orderId).innerText(),/无上机环节.*业务已确认/s);
    await $('[data-scope=all]').click();await $('#ord-'+orderId).waitFor();
    assert.equal(await query.inputValue(),'');
    console.log('PASS',width,'订单与报告、待转单分状态、原链接复制、转单后数量/搜索/筛选同步、订单待跟进核价');

    const huge=await fixture(page,'png',true),jpeg=await fixture(page,'jpeg'),webp=await fixture(page,'webp');
    assert.ok(huge.buffer.length>350*1024);
    const first=await salesApi('my-signature'),phone=$('#signaturePhone');
    const number='020-00009161',nextNumber='020-00009162';
    assert.equal(typeof first.phone,'string');assert.ok(!Object.hasOwn(first,'companySeal'));
    await checkOldSignatureService(quoted,first);
    await context.setOffline(true);await $('#mySignature').click();await $('#signatureRetry').waitFor();
    assert.ok(await $('#signatureChoose').isHidden());await context.setOffline(false);
    await $('#signatureRetry').click();await $('#signatureChoose').waitFor();
    assert.equal(await phone.inputValue(),first.phone);
    await phone.fill('123abc');await $('#signatureSave').click();
    assert.equal(await phone.getAttribute('aria-invalid'),'true');assert.equal(posts('my-signature').length,0);
    await phone.fill(first.phone);assert.ok(await $('#signatureSave').isHidden());
    const invalidPhone=await fetch(profileUrl,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({sellerId:first.sellerId,revision:first.revision,phone:'123abc'})});
    assert.equal(invalidPhone.status,400);
    await $('#signatureFile').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('broken')});
    await $('#signatureMessage.error').waitFor();assert.equal(posts('my-signature').length,0);
    await choose(jpeg);await $('#signatureCancel').click();assert.equal(posts('my-signature').length,0);
    await choose(huge);await $('#signaturePreview img').waitFor();
    const prepared=await $('#signaturePreview img').getAttribute('src');
    assert.ok(Buffer.from(prepared.split(',')[1],'base64').length<=350*1024);
    await phone.fill(number);assert.deepEqual(await salesApi('my-signature'),first);
    await $('[data-n="周明远"]').evaluate(b=>b.click());assert.equal(await $('#whoName').innerText(),first.name);
    await checkLayout('signature');
    assert.deepEqual(await save(),{sellerId:first.sellerId,revision:first.revision,signature:prepared,phone:number});
    const stored=await salesApi('my-signature');assert.equal(stored.signature,prepared);assert.equal(stored.phone,number);
    await signature();assert.equal(await $('#signaturePreview img').getAttribute('src'),prepared);
    assert.equal(await phone.inputValue(),number);await $('#signatureClose').click();
    const seal='data:image/png;base64,'+(await fixture(page,'png')).buffer.toString('base64');
    await configure('companySeal',seal);
    await configure('sign','{销售}请{客户}核对{订单号}。');
    const completed=orders.find(o=>o.no==='PO-20261231-03');
    assert.equal(completed.requiresLoad,true);assert.equal(completed.canIssueProject,true);
    // A fresh identity needs one check; an already verified profile needs no second image download.
    if(width===320){await switchTo('周明远');await switchTo('许嘉宁');}
    const readsBeforeIssue=profileReads();
    const projectAction=$('#ord-'+completed.id+' [data-act=sign]');
    const actionPath='orders/'+completed.id+'/sign-link';
    const [issuedResponse]=await Promise.all([page.waitForResponse(origin+'/sales/api/'+actionPath),projectAction.click()]);
    const issued=await issuedResponse.json();
    assert.equal(profileReads(),readsBeforeIssue+(width===320?1:0));
    assert.equal(issued.orderId,completed.id);assert.ok(issued.version);assert.ok(!Object.hasOwn(issued,'code'));
    assert.deepEqual(posts('sign-link')[0].postDataJSON(),{orderNo:completed.no});
    await $('#sfCopy:enabled').waitFor();const text=await $('#sfTxt').inputValue();
    const link=new URL(issued.url,origin);
    assert.equal(link.origin,origin);assert.equal(link.pathname,'/customer/');
    assert.match(link.search,/^\?sign=[a-f0-9]{64}$/);
    assert.doesNotMatch(text,/sales-demo|data:image|sellerId|签名码|签认码|sign\.html/);
    const signTail=`\n\n${link.href}`;
    assert.equal(text,'许嘉宁请周景然核对PO-20261231-03。'+signTail);
    await checkLayout('forward');
    await $('#sfX').click();await $('#sfTxt').waitFor({state:'detached'});
    assert.equal(await projectAction.innerText(),'重发确认单');
    const afterIssueCount=await $('#taskCount').textContent();
    await projectAction.click();await $('#sfCopy:enabled').waitFor();
    assert.equal(await $('#sfTxt').inputValue(),text);
    assert.equal(posts('sign-link').length,1);
    await $('#sfTxt').fill('重新核对确认单');
    await $('#sfCopy').click();await $('#sfTxt').waitFor({state:'detached'});
    assert.equal(await copied(),'重新核对确认单'+signTail);
    const originalSign=()=>store.orders.find(o=>o.id===completed.id).sign;
    const frozen=structuredClone(originalSign());
    const readProject=async()=>{
      const response=await fetch(new URL('api/project-sign',link),{headers:{'x-view-token':link.searchParams.get('sign')}});
      assert.ok(response.ok);return response.json();
    };
    const project=await readProject(),doc=project.document;
    assert.equal(project.version,issued.version);assert.equal(doc.displayNo,completed.no);
    assert.equal(doc.serviceType,'追加测序');assert.equal(doc.total,4000);assert.equal(doc.uppercaseYuan,'肆仟元整');
    assert.equal(doc.sellerSignature.name,first.name);assert.equal(doc.sellerSignature.phone,number);
    assert.equal(doc.providerPhone,number);assert.equal(doc.sellerSignature.signature,prepared);assert.equal(doc.companySeal,seal);
    assert.equal(doc.providerDate,new Date(frozen.requestedAt).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}));
    assert.equal(frozen.draft.sellerSignature.sellerId,first.sellerId);
    const verifyOriginal=async()=>{
      assert.deepEqual(originalSign(),frozen);assert.deepEqual(await readProject(),project);
    };
    await signature();await phone.fill(nextNumber);await checkLayout('phone');
    assert.deepEqual(await save(),{sellerId:first.sellerId,revision:stored.revision,phone:nextNumber});
    const phoneUpdate=await salesApi('my-signature');assert.equal(phoneUpdate.phone,nextNumber);assert.equal(phoneUpdate.signature,prepared);
    await configure('companySeal','');await configure('sign','请再次核对。');
    await refresh();const listed=(await salesApi('orders')).orders.find(o=>o.id===completed.id);
    assert.equal(new URL(listed.signLink,origin).href,link.href);
    assert.ok(!Object.hasOwn(listed,'signCode') && !Object.hasOwn(listed.sign,'code'));
    assert.doesNotMatch(JSON.stringify(listed),/data:image|sellerSignature|providerPhone|companySeal/);
    const readsBeforeForward=profileReads();
    assert.equal(await projectAction.innerText(),'重发确认单');
    assert.equal(await $('#taskCount').textContent(),afterIssueCount);
    await $('#ord-'+completed.id+' .ord-no').click();
    assert.doesNotMatch(await $('#detailBody').innerText(),/请核对原单和签认链接/);
    const resend=$('#detailActions [data-act=sign]');
    assert.equal(await resend.innerText(),'重发确认单');await checkLayout('resend');
    await resend.click();await $('#sfCopy:enabled').waitFor();
    assert.ok(await $('#orderDetail').isHidden());
    assert.equal(profileReads(),readsBeforeForward);
    assert.equal(await $('#sfTxt').inputValue(),'请再次核对。'+signTail);
    await page.route(templates,r=>r.abort(),{times:1});
    await Promise.all([page.waitForEvent('requestfailed',r=>r.url()===templates),resume()]);
    await $('#sfCopy:enabled').waitFor();assert.match(await $('#sfTxt').inputValue(),/这是您这次的项目服务确认单/);
    assert.ok((await $('#sfTxt').inputValue()).endsWith(signTail));await $('#sfCopy').click();await $('#sfTxt').waitFor({state:'detached'});
    assert.doesNotMatch(await copied(),/签名码|签认码|sign\.html/);assert.ok((await copied()).endsWith(signTail));
    assert.equal(posts('sign-link').length,1);
    console.log('PASS',width,'三类话术、手改保护、模板回退、签发与刷新重发仅附同一客户签署链接');
    await checkSignMounts(listed);
    await verifyOriginal();
    await signature();await choose(webp);
    const updated=await save();assert.equal(updated.revision,phoneUpdate.revision);assert.notEqual(updated.signature,prepared);
    assert.equal((await salesApi('my-signature')).phone,nextNumber);
    await verifyOriginal();
    await signature();await $('#signatureClear').click();await $('#signatureCancel').click();
    assert.equal((await salesApi('my-signature')).signature,updated.signature);
    await $('#signatureClear').click();
    const otherTab=await salesApi('my-signature',false,{sellerId:first.sellerId,revision:(await salesApi('my-signature')).revision,signature:prepared});
    assert.equal(otherTab.phone,nextNumber);
    await $('#signatureSave').click();await $('#signatureRetry').waitFor();
    assert.match(await $('#signatureMessage').innerText(),/更新|版本/);assert.ok(await $('#signatureSave').isHidden());
    await $('#signatureRetry').click();await $('#signatureClear').click();
    assert.deepEqual(await save(),{sellerId:first.sellerId,revision:otherTab.revision,signature:''});
    assert.equal((await salesApi('my-signature')).phone,nextNumber);
    const beforeResend=store;
    assert.deepEqual(await salesApi(actionPath,false,{orderNo:completed.no}),issued);assert.ok(store===beforeResend);
    await verifyOriginal();assert.deepEqual((await salesApi('orders')).orders.filter(o=>o.signed),previouslySigned);
    const original=await context.newPage();
    try{
      await original.goto((await copied()).split('\n').at(-1));
      await original.locator('#projectSignForm').waitFor();
      await original.locator('.ps-extra summary').click();
      const content=await original.locator('#projectSign').textContent();
      assert.match(content,/检测\/分析服务项目确认单.*送样单位.*追加测序.*肆仟元整.*4,000\.00.*甲方（送样方）签章.*乙方（收样方）签章/s);
      assert.doesNotMatch(content,/签名码|签认码/);assert.ok(content.includes(number) && content.includes(doc.providerDate));
      assert.ok(!content.includes(nextNumber));
      for(const [name,source] of [['销售签名',prepared],['公司电子章',seal]]){
        const image=original.getByAltText(name);await image.waitFor();
        assert.equal(await image.getAttribute('src'),source);await image.evaluate(img=>img.decode());
      }
      assert.ok(await original.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }finally{await original.close();}
    await query.fill('海棠');await switchTo('周明远');assert.equal(await query.inputValue(),'');
    await invites.click();await invCount.getByText('0',{exact:true}).waitFor();
    assert.equal(await invRows.count(),0);assert.equal(await $('#ordEmpty').innerText(),'暂无待转单');
    await $('[data-scope=all]').click();
    const otherOrders=(await salesApi('orders',true)).orders;
    assert.deepEqual((await $('#ordList .ord').evaluateAll(list=>list.map(el=>el.id))).sort(),otherOrders.map(o=>'ord-'+o.id).sort());
    assert.doesNotMatch(await $('#ordList').innerText(),/林知远|PO-20261222-03/);
    const example='lab-PO-1222-04',grades=['A','B','C'];
    await $('#ord-'+example+' [data-act=report]').click();await $('#rpCopy:enabled').waitFor();
    assert.deepEqual(await $('.report-box tbody tr td:last-child').allTextContents(),grades);
    const preview=await context.newPage();
    try{
      await preview.goto(await $('#rpPreview').getAttribute('href'));
      const badges=preview.locator('.qc-one-h .qc-badge');await badges.first().waitFor();
      assert.deepEqual(await badges.allTextContents(),grades);
    }finally{await preview.close();}
    await $('#rpX').click();
    const raw=(await salesApi('orders',true)).orders.find(o=>o.id===example);
    assert.deepEqual(raw.qc.report.samples.map(s=>s.grade),['B','B','B']);
    assert.deepEqual(raw,otherOrders.find(o=>o.id===example));
    await stage.selectOption('已归档');await $('.ord .ord-no').first().click();
    assert.match(await $('#detailBody').innerText(),/客户确认结案.*交付说明/s);
    assert.equal(await $('#detailActions [data-act]').count(),0);await page.keyboard.press('Escape');
    await $('[data-sect=new]').click();await $('#list .item').first().click();await $('#btnCopy:enabled').waitFor();
    assert.equal(requests.filter(r=>r.url()===templates).at(-1).headers()['x-demo-seller'],'2');
    assert.doesNotMatch(await $('#say').inputValue(),/许嘉宁|林知远|登记前手改|再次转发/);
    await $('[data-sect=orders]').click();
    const second=await salesApi('my-signature',true);
    await signature();assert.equal(await phone.inputValue(),second.phone);assert.notEqual(second.phone,nextNumber);
    assert.equal(await $('#signaturePreview img').count(),second.signature?1:0);await choose(jpeg);
    const newImage=await save();
    assert.equal(newImage.sellerId,second.sellerId);assert.notEqual(first.sellerId,second.sellerId);
    assert.equal(posts('my-signature').at(-1).headers()['x-demo-seller'],'2');
    assert.equal((await salesApi('my-signature')).signature,'');
    assert.equal((await salesApi('my-signature',true)).signature,newImage.signature);
    // Close during GET, change identity and reopen. Late callbacks must not restore the previous image.
    await $('#mySignature').evaluate(b=>{b.click();document.getElementById('signatureClose').click();});
    await switchTo('许嘉宁');await signature();assert.equal(await $('#signaturePreview img').count(),0);assert.equal(await phone.inputValue(),nextNumber);
    assert.equal(await $('#signatureFile').evaluate(f=>f.files.length),0);await $('#signatureClose').click();
    const orderReads=requests.filter(r=>r.url()===origin+'/sales/api/orders' && r.method()==='GET');
    assert.ok(orderReads.some(r=>r.headers()['x-demo-seller']==='2'));
    assert.ok(orderReads.every(r=>r.headers()['x-report-view']==='display'));
    assert.ok(!requests.some(r=>!orderReads.includes(r) && r.headers()['x-report-view']));
    assert.ok(!requests.some(r=>r.url().includes('/seals')));assert.deepEqual(errors,[]);
    console.log('PASS',width,'电话与签名独立维护、压缩与版本冲突、身份切换、签发时签章及乙方资料冻结、重发不写原件');

    const mine=await salesApi('settlement/mine'),from=$('#mineFrom'),to=$('#mineTo');
    const rows=$('#mineResults details'),november=rows.filter({hasText:'2026-11-18'});
    await $('[data-sect=commission]').click();await from.waitFor();
    assert.equal(await from.inputValue(),'2026-12-01');assert.equal(await to.inputValue(),'2026-12-31');
    await from.fill('2026-11-18');await to.fill('2026-12-21');
    const expected=mine.items.filter(r=>r.kind==='payment' && r.receivedAt>='2026-11-18' && r.receivedAt<='2026-12-21');
    assert.equal(await rows.count(),expected.length);
    assert.doesNotMatch(await $('#mineResults').innerText(),/余额抵扣|已锁账|当月预计/);
    const total=expected.reduce((n,r)=>n+Math.round(100*(r.estimate || 0)),0)/100;
    assert.equal(await $('.mine-totals b').first().innerText(),total.toLocaleString('zh-CN',{minimumFractionDigits:2}));
    assert.match(await november.locator('summary').innerText(),/已审核 · 未发放/);
    await november.locator('summary').click();assert.match(await november.innerText(),/入库日.*审核日/s);
    assert.doesNotMatch(await november.innerText(),/发放日|开工/);

    // Record payment in the isolated staff fixture, never through the sales session.
    const staff=origin+'/staff/api/settlement/';
    const ledger=await fetch(staff+'commissions').then(r=>r.json());
    const approved=ledger.items.find(r=>r.status==='confirmed' && r.receivedAt==='2026-11-18');
    const paid=await fetch(staff+'review',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({operation:'pay',paidAt:'2027-01-04',ids:[approved.id],revision:ledger.revision,requestId:'sales-test-payment'})});
    assert.equal(paid.status,200,await paid.text());
    await Promise.all([page.waitForResponse(origin+'/sales/api/settlement/mine'),resume()]);
    await november.locator('summary').filter({hasText:'已审核 · 已发放'}).waitFor();
    assert.equal(await from.inputValue(),'2026-11-18');assert.equal(await to.inputValue(),'2026-12-21');
    assert.equal(await rows.count(),expected.length);assert.match(await $('.mine-breakdown').innerText(),/已发放 300\.00 元/);
    await november.locator('summary').click();assert.match(await november.innerText(),/发放日\s*2027-01-04/);
    await checkLayout('commission');
    await from.fill('2026-12-28');await $('#mineResults [role=alert]').waitFor();assert.equal(await rows.count(),0);
    await to.fill('2026-12-28');assert.equal(await rows.count(),1);
    assert.match(await rows.innerText(),/2026-12-28 · 余额抵扣.*420\.00.*待审核 · 未发放/s);
    await from.fill('2026-12-27');await to.fill('2026-12-27');await $('#mineResults').filter({hasText:'暂无提成记录'}).waitFor();
    await to.fill('');assert.equal(await rows.count(),2);
    await $('#mineAll').click();assert.equal(await rows.count(),mine.items.length);
    assert.equal(await from.inputValue(),'');assert.equal(await to.inputValue(),'');
    await $('#who').click();await $('[data-n="周明远"]').click();await from.waitFor();
    assert.equal(await from.inputValue(),'2026-12-01');assert.equal(await november.count(),0);
    assert.equal(await rows.count(),(await salesApi('settlement/mine',true)).items.length);
    assert.ok(!requests.some(r=>r.method()!=='GET' && r.url().includes('/settlement/')));assert.deepEqual(errors,[]);
    console.log('PASS',width,'提成跨月与单日归属、无效和空区间、发放前后与审核分离、切换身份、订单显示头');
  }catch(error){console.error('销售验收失败',width,errors);throw error;}
  finally{await context.close();server.closeAllConnections();server.close();}
}
try{for(const [w,h] of [[1366,850],[375,812],[320,660]])await run(w,h);}
finally{await browser.close();}
