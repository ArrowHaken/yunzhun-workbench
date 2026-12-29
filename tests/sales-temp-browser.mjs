// Exercise both customer links against a disposable loopback store only.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});

async function run(width){
  let store;
  const server=demo({original:true,liveUI:true,financeExamples:false,checkpoint:s=>{store=s;}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,errors=[],writes=[];
  const unit={id:'review-unit',kind:'company',name:'核实单位',tax:'91000000000000001A'};
  const oldTax='91000000000000002B';
  function noTax(data,where){
    for(const key of ['taxNo','tax','taxNoOptions','taxId'])assert.ok(!Object.hasOwn(data,key),`${where} 不应有 ${key}`);
    const text=JSON.stringify(data);
    assert.ok(!text.includes(unit.tax) && !text.includes(oldTax),`${where} 不应带出税号`);
  }
  async function noTaxUI(root){
    const text=await root.innerText();
    assert.doesNotMatch(text,/税号|纳税人识别号|统一社会信用代码/);
    assert.ok(!text.includes(unit.tax) && !text.includes(oldTax));
    assert.equal(await root.locator('input[id*="tax" i],input[name*="tax" i],input[placeholder*="税号"]').count(),0);
  }
  const context=await browser.newContext({viewport:{width,height:850},locale:'zh-CN',timezoneId:'Asia/Shanghai',
    hasTouch:width<600,isMobile:width<600,serviceWorkers:'block'});
  context.setDefaultTimeout(6000);
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await context.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.clip=t;}}}));
  if(width<600)await context.addInitScript(()=>{
    if(['/sales/','/customer/'].includes(location.pathname))Object.defineProperty(crypto,'randomUUID',{value:undefined});
  });
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
  context.on('request',r=>{if(r.method()==='POST')writes.push(new URL(r.url()).pathname);});
  const page=await context.newPage(),portal=await context.newPage(),p=s=>portal.locator(s);
  const sales=page.frameLocator('#stage iframe:not([hidden])'),$=s=>sales.locator(s);
  const copied=async()=>new URL((await $('#say').evaluate(()=>window.clip)).split('\n').at(-1));
  const refresh=async()=>{await $('#refreshOrders').click();await $('#refreshOrders:enabled').waitFor();};
  const seller='周明远',other='许嘉宁';
  async function reload(){
    const [list]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/sales/api/ct/list' &&
      r.request().headers()['x-demo-seller']==='2'),page.reload()]);
    const {customers}=await list.json();
    for(const c of customers)noTax(c,'销售客户名单');
    await $('#ordList .ord').first().waitFor();
    assert.equal(await $('#whoName').innerText(),seller,'刷新后销售身份');
    return customers;
  }
  async function change(name){
    if(await $('#whoName').innerText()!==name){
      await $('#who').click();await $(`[data-n="${name}"]`).click();
      await $('#list .item').first().waitFor({state:'attached'});await refresh();
    }
  }
  async function post(tab,path,button){
    const [r]=await Promise.all([tab.waitForResponse(res=>res.url()===origin+path && res.request().method()==='POST'),button.click()]);
    noTax(r.request().postDataJSON(),path);
    const j=await r.json();assert.ok(r.ok() && j.ok,`${path}: ${j.error}`);
    if(j.customer)noTax(j.customer,path+' 回执');
    return j;
  }
  async function create(name,company,phone){
    await $('[data-sect=new]').click();await $('#btnNewCu').click();
    await noTaxUI($('#newcuForm'));
    assert.equal(await $('#ncCo').evaluate(input=>input.required),false);
    await $('#ncName').fill(name);await $('#ncCo').fill(company);await $('#ncPhone').fill(phone);
    const {customer:c}=await post(page,'/sales/api/ct/customer',$('#ncSave'));
    assert.ok(c.pending && c.code);assert.equal(c.createdById,'sales-demo-b');
    assert.equal(c.company,company);assert.deepEqual(c.phones,phone?[phone.replace(/\D/g,'')]:[]);
    await $('#pkName').filter({hasText:name}).waitFor();
    assert.ok((await $('#pkCo').innerText()).includes(company || '单位待补'));
    await $('#toast').filter({hasText:'可直接'}).waitFor();
    assert.ok(await $('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    return c;
  }
  async function route(c,delegated){
    const before=store.orders.length,sample=delegated?'TEMP-B':'TEMP-A';
    let link;
    if(delegated){
      await $('[data-mode=fill]').click();await $('#kit2').selectOption('分析服务');
      await $('#typePick button').first().click();await $('#speciesPick button').first().click();
      await $('#names input').fill(sample);await $('#price2').fill('7138.25');
      await noTaxUI($('#panelFill'));
      const saved=await post(page,'/sales/api/intake',$('#btnSubmit'));
      await $('#copyIntake').click();link=await copied();assert.equal(link.searchParams.get('intakeId'),saved.id);
    }else{
      await $('[data-mode=link]').click();
      await $('#kit').selectOption('分析服务');await $('#price1').fill('7138.25');
      // Revoke access in this store between selection and save, then retry the same draft.
      const previous=await $('#say').evaluate(()=>window.clip);
      const client=store.customers.find(x=>x.id===c.id);client.disabled=true;
      const [denied]=await Promise.all([page.waitForRequest(r=>r.url()===origin+'/sales/api/invites' && r.method()==='POST'),$('#btnCopy:enabled').click()]);
      await $('#toast.bad').filter({hasText:/未复制链接.*(归属|权限|无权)/}).waitFor();
      assert.equal(await $('#say').evaluate(()=>window.clip),previous);assert.ok(await $('#btnOpen').isHidden());
      delete client.disabled;
      const saved=await post(page,'/sales/api/invites',$('#btnCopy:enabled'));
      await $('#btnNextInvite').waitFor();link=await copied();assert.equal(link.searchParams.get('invite'),saved.inviteId);
      await noTaxUI($('#panelLink'));noTax({message:await $('#say').evaluate(()=>window.clip)},'销售邀约话术');
      assert.equal(store.invites.find(x=>x.id===saved.inviteId).requestId,denied.postDataJSON().requestId);
      const again=await post(page,'/sales/api/invites',$('#btnCopy:enabled'));assert.equal(again.inviteId,saved.inviteId);
      assert.equal(store.invites.filter(x=>x.customerId===c.id).length,1);
    }
    assert.equal(link.origin,origin);assert.equal(link.searchParams.get('code'),c.code);
    noTax(Object.fromEntries(link.searchParams),'客户链接');
    assert.doesNotMatch(link.href,/price|7138\.25/i);
    await reload();await $('[data-scope=invites]').click();await refresh();
    const pending=$('.invite-row').filter({hasText:c.name});
    await pending.filter({hasText:delegated?'待客户确认':'待客户填写'}).waitFor();
    await pending.locator(delegated?'[data-copy-intake]':'[data-copy-invite]').click();assert.equal((await copied()).href,link.href);
    await portal.goto(link.href);
    if(!delegated){
      await p('#fCount').waitFor();await p('[data-qfor=send] button').first().click();
      await noTaxUI(p('#pager'));
      assert.equal(await p('[data-k=seqMode],[data-k=platform]').count(),0,'分析服务无需再选不测序');
      await p('[data-k=type] button').first().click();await p('[data-k=species] button').first().click();
      await p('[data-name-in="0"]').fill(sample);await post(portal,'/customer/api/intake',p('#bAct'));
    }
    await p('#cfOk').waitFor();assert.deepEqual(await p('.cfsam-i .t').allTextContents(),[sample]);
    await noTaxUI(p('#pager'));
    assert.doesNotMatch(await p('#pager').innerText(),/7138|7,138/);
    await refresh();await pending.filter({hasText:'待客户确认'}).waitFor();
    assert.equal(store.orders.length,before);assert.ok(!store.intakes.at(-1).orderId);
    assert.equal(store.intakes.at(-1).customerId,c.id);assert.equal(store.intakes.at(-1).company,c.company);
    assert.equal(store.intakes.at(-1).seq,false);
    const result=await post(portal,'/customer/api/intake/confirm',p('#cfOk'));
    const order=store.orders.find(o=>o.id===result.orderId);
    assert.equal(store.orders.length,before+1);assert.equal(order.customerId,c.id);assert.equal(order.salesId,c.createdById);
    assert.equal(order.companyName,c.company);assert.ok(store.customers.find(x=>x.id===c.id).pending);
    await refresh();assert.equal(await pending.count(),0);await $('[data-scope=all]').click();
    const row=$('#ord-'+order.id);await row.filter({hasText:c.name}).waitFor();
    assert.ok((await row.innerText()).includes(order.no));
    console.log('PASS',width,c.company?'有单位':'无单位',delegated?'代填核对':'发链接自填','未审核档仅在客户确认后转单，归属创建销售');
    return order;
  }
  async function review(c,order){
    const staff=await context.newPage(),s=sel=>staff.locator(sel);
    const personal=!c.company,kind=personal?'personal':'company',name=c.name+'核实';
    await staff.goto(origin+'/staff/#customers');await s('#cuQ').waitFor();
    const notice=s(`[data-pending-customer="${c.id}"]`);
    await notice.waitFor({state:'attached'});if(!await notice.isVisible())await s('#dirMore').click();
    await notice.click();const editor=s(`#dirEditor[data-review-id="${c.id}"]`);await editor.waitFor();
    assert.equal(await s('#rvName').inputValue(),c.name);await noTaxUI(editor);
    await s('#rvName').fill(name);
    if(personal)await s('#cuPersonal').click();
    else{
      await s('#rvCo').fill(unit.name);await s('#rvCo').press('Tab');
      assert.equal(await s('#rvUnitNote').innerText(),'已匹配单位');
    }
    await noTaxUI(editor);
    const {customer:saved}=await post(staff,'/staff/api/ct/customer-review',s('#mOk'));
    await editor.waitFor({state:'detached'});await staff.close();
    assert.deepEqual([saved.id,saved.code,saved.createdById,saved.pending,saved.name],[c.id,c.code,c.createdById,false,name]);
    const company=store.companies.find(x=>x.id===saved.companyId);
    assert.equal(company.kind,kind);
    if(personal)noTax(company,'个人档案');
    else assert.deepEqual([company.id,company.tax],[unit.id,unit.tax]);
    const rows=store.customers.filter(x=>x.id===c.id);assert.equal(rows.length,1);noTax(rows[0],'转正客户');
    assert.deepEqual(store.orders.filter(o=>o.customerId===c.id).map(o=>[o.id,o.no,o.salesId]),[[order.id,order.no,c.createdById]]);
    assert.equal(store.intakes.find(i=>i.orderId===order.id).customerId,c.id);
    const list=await reload(),mine=list.filter(x=>x.id===c.id);
    assert.deepEqual(mine.map(x=>[x.name,x.code,x.companyId,x.pending,x.orderCount]),[[name,c.code,company.id,false,1]]);
    const row=$('#ord-'+order.id);await row.filter({hasText:order.no}).waitFor();await noTaxUI(row);
    await $('[data-sect=new]').click();await $('#q').fill(name);
    const item=$(`#list [data-id="${c.id}"]`);await item.waitFor();await noTaxUI($('#list'));
    assert.equal(await item.locator('.co').innerText(),personal?'':unit.name);
    await item.click();assert.equal(await $('#pkName').innerText(),name);await noTaxUI($('#picked'));
    // 已确认的代填核对链接不再有效，原专属码仍须能查到同一张订单。
    await portal.goto(origin+'/customer/?code='+encodeURIComponent(c.code));
    await p(`[data-open="${order.id}"]`).filter({hasText:order.no}).waitFor();
    assert.equal(await p('[data-open]').count(),1);await noTaxUI(p('#pager'));
    console.log('PASS',width,personal?'个人':'单位联系人','无客户税号、补档保留原 ID 和专属码、销售与客户仍可查原单');
  }
  try{
    (store.companies??=[]).push({...unit});
    const legacy={id:'old-temp',code:'TMPA2568',name:width<600?'李若兰':'林若宁',company:'',phones:['13800000003'],pending:true,taxNo:oldTax,
      createdById:'sales-demo-b',createdBy:seller,at:'2026-01-01T00:00:00Z'};
    // The directory returns older entries first; without prioritization new ones fall outside the initial 40.
    for(let i=0;i<43;i++)store.customers.push({id:'existing-'+i,name:'既有客户'+i,createdById:legacy.createdById});
    store.customers.push(legacy,{...legacy,id:'no-code',code:'',name:'缺码核对'});
    await page.goto(origin+'/console/#/sales');await $('#ordList .ord').first().waitFor();await change(seller);
    const c=await create('林若宁',width<600?'临时单位':'','+86 13800000001');
    const a=await route(c,false);
    const d=await create('李若兰',width<600?'':'新单位',width<600?'':'13800000002');
    for(const x of [c,d]){assert.notEqual(x.id,legacy.id);assert.notEqual(x.code,legacy.code);}
    const b=await route(d,true);
    await $('[data-sect=new]').click();await $('#list .item[data-id="old-temp"]').click();
    assert.match(await $('#pkCo').innerText(),/单位待补.*0003/);
    const old=await route(legacy,width<600);
    await reload();
    for(const o of [a,b,old])await $('#ord-'+o.id).waitFor();
    await $('[data-sect=new]').click();await $('#list .item[data-id="'+d.id+'"]').waitFor();
    assert.equal(await $('#list .item').count(),40);
    await $('#list .item[data-id="no-code"]').click();assert.ok(await $('#sayBox').isHidden());
    const before=writes.length;
    await $('[data-mode=fill]').click();await $('#btnSubmit').click();
    await $('#toast.bad').filter({hasText:'客户码'}).waitFor();assert.equal(writes.length,before);
    await review(c,a);await review(d,b);
    await $('[data-sect=orders]').click();await change(other);
    for(const o of [a,b,old])assert.equal(await $('#ord-'+o.id).count(),0);
    for(const x of [c,d,legacy])assert.equal(await $('#list .item[data-id="'+x.id+'"]').count(),0);
    assert.equal(writes.filter(path=>path.endsWith('/confirm')).length,3);
    assert.ok(!writes.some(path=>path.endsWith('/convert')));assert.deepEqual(errors,[]);
    console.log('PASS',width,'拒绝后重试、缺单位旧档、缺码保护、刷新保留本人临时档与订单、其他销售隔离');
  }finally{
    await context.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}

try{for(const width of [1366,375])await run(width);}finally{await browser.close();}
