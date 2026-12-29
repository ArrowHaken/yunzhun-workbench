import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {financeRoutes} from '../yunzhun-staff-desk/finance.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const html=name=>readFileSync(new URL('../yunzhun-staff-desk/'+name,import.meta.url));
const pages=new Map([['/',html('index.html')],['/contracts.html',html('contracts.html')]]);
const staff={role:'staff',id:'finance',name:'内勤甲',canReadFinance:true,canWriteFinance:true,canReassignFinance:true};
function example(){
  return {customers:[{id:'a',name:'甲老师',companyId:'u',company:'甲单位',groupName:'一组',taxNo:'910000000000000012'}],
    companies:[{id:'u',name:'甲单位',tax:'910000000000000011'}],groups:[{id:'g',companyId:'u',name:'一组'},{id:'x',companyId:'v',name:'外单位组'}],
    orders:[{id:'p',no:'PO-01',customerId:'a',customerName:'甲老师',companyId:'u',salesId:'sales-1',data:{salesname:'销售甲'},
      at:'2026-12-01',actualStartedAt:'2026-12-01',sign:{signedAt:'2026-12-03',snapshot:{total:1000,serviceType:'组合服务',items:[
        {category:'实验',serviceType:'建库',quantity:6,unitPrice:100,total:600},
        {category:'分析',serviceType:'基础分析',quantity:5,unitPrice:60,total:300},
        {category:'测序',serviceType:'加测',quantity:1.25,unit:'G',unitPrice:80,total:100}]}}}],invoiceContracts:[],invoiceDocs:[]};
}

async function verify(browser,width){
  let store=example(),legacy=false;
  const original=structuredClone(store.orders),errors=[],writes=[];
  const json=(res,status,data)=>{
    if(data.entries){delete data.supportsInvoiceContracts;delete data.invoiceContracts;}
    if(legacy)delete data.supportsDirectInvoice;
    res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));
  };
  const finance=financeRoutes({readStore:()=>structuredClone(store),writeStore:s=>{store=s;},json,
    financeNow:()=>new Date('2026-12-24'),projectRows:s=>s.orders.map(o=>({orderId:o.id})),
    readBody:async req=>{let t='';for await(const part of req)t+=part;return t;}});
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/confirmation-forms.js'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});
      return res.end(readFileSync(new URL('../yunzhun-customer-view/confirmation-forms.js',import.meta.url)));
    }
    if(pages.has(path)){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(pages.get(path));}
    if(path.startsWith('/api/settlement')){
      if(req.method==='POST')writes.push(path);
      return finance(req,res,path,staff);
    }
    if(path==='/api/ct/list')return json(res,200,{ok:true,customers:store.customers,groups:store.groups,contracts:[],
      invoiceContracts:store.invoiceContracts,invoiceDocs:width>800?store.invoiceDocs:undefined,payments:[],salesOptions:[],orders:[]});
    return json(res,200,{ok:true,orders:[],alerts:[],companies:store.companies});
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const page=await browser.newPage({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width,height:850},reducedMotion:'reduce'});
  const $=selector=>page.locator(selector),go=hash=>page.goto(origin+'/#'+hash);
  page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  async function fit(){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.modal-in,.modal-b,.ov-money,.ov-line,.ov-service,.ov-item')]
      .filter(el=>el.clientWidth>0 && el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
    assert.deepEqual(spill,[]);assert.deepEqual(errors,[]);
  }
  async function save(action){
    const done=page.waitForResponse(r=>r.url()===origin+'/api/settlement/'+action && r.request().method()==='POST');
    await $('#bkSave').click();const res=await done;
    assert.equal(res.status(),200,await res.text());await $('#moneyForm').waitFor({state:'detached'});
    if(action==='invoice'){
      const body=res.request().postDataJSON();
      assert.equal(body.customerId,'group:g');assert.ok(!Object.keys(body).some(k=>/contract/i.test(k)));
    }
  }
  try{
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await go('project');await $('[data-pje]').click();await $('#bkMove').click();
    assert.equal(await $('#bkTarget option[data-group]').count(),1);
    await $('#bkTarget').selectOption('group:g');await $('#bkReason').fill('课题经费报销');await fit();await save('reassign');
    await $('[data-account="group:g"]').waitFor();assert.match(await $('#view').innerText(),/下单：甲老师/);
    const old={id:'ic-old',no:'KP-OLD',customerId:'group:g',billingGroupId:'g',customer:'课题组报销 · 一组',
      title:'甲单位',total:1000,at:'2026-11-15',issuerType:'partner',issuer:'旧合作方',contractIds:[]};
    const bill={id:'bill-old',customerId:old.customerId,at:old.at,invoiceContractId:old.id,invContractNo:old.no,
      issuerType:'partner',issuer:old.issuer,title:old.title,amount:100,invNo:'FP-OLD',taxCategory:'咨询服务费',invoiceItem:'历史技术服务'};
    store.invoiceContracts.push(structuredClone(old));store.invoiceDocs.push(structuredClone(bill));
    await go('summary/client/group%3Ag');await $('[data-post="invoice"][data-customer="group:g"]').click();
    assert.equal(await $('#invoiceContract,#newInvoiceContract,#invoiceContractNo').count(),0);
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);
    assert.equal(await $('#invoiceTitle').inputValue(),'甲单位');assert.equal(await $('#titleTaxId').inputValue(),store.companies[0].tax);
    await $('#taxCategory').selectOption('研发和技术服务');
    await $('#lgAmt').fill('400');await $('#lgInvNo').fill('FP-001');
    await fit();await save('invoice');await $('.account-flow').filter({hasText:'FP-001'}).waitFor();
    await go('summary/flow');await $('[data-post="invoice"]').click();await $('#bkCustomer').selectOption('group:g');
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);
    await $('#bkCustomer').selectOption('a');assert.equal(await $('#titleTaxId').inputValue(),store.companies[0].tax);
    await $('#invoiceTitle').fill('另行报销单位');assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#titleTaxId').fill('910000000000000013');await $('#bkCustomer').selectOption('group:g');
    assert.equal(await $('#invoiceTitle').inputValue(),'另行报销单位');assert.equal(await $('#titleTaxId').inputValue(),'910000000000000013');
    assert.equal(await $('#taxCategory').inputValue(),'');await $('#taxCategory').selectOption('研发和技术服务');
    assert.equal(await $('#invoiceItem,#invoiceEvidence').count(),0);
    await $('#lgAmt').fill('500');await $('#lgInvNo').fill('FP-002');await fit();await save('invoice');
    await $('.bookscroll').filter({hasText:'FP-002'}).waitFor();assert.match(await $('.bookscroll').innerText(),/KP-OLD/);
    assert.deepEqual(store.invoiceContracts,[old]);assert.deepEqual(store.invoiceDocs[0],bill);
    assert.deepEqual(store.invoiceDocs.slice(1).map(d=>[d.invNo,d.title,d.titleTaxId,d.taxCategory,d.invoiceItem,d.amount,d.invoiceContractId]),[
      ['FP-001','甲单位',store.companies[0].tax,'研发和技术服务',undefined,400,undefined],
      ['FP-002','另行报销单位','910000000000000013','研发和技术服务',undefined,500,undefined]]);
    await go('invoiceContracts');const frame=page.frameLocator('#contractFrame');
    await frame.locator('#icBody .code.inv').click();assert.match(await frame.locator('#icdSub').innerText(),/课题组报销.*一组/);
    assert.equal(await frame.locator('#icdInvoiceRows tr').count(),1);assert.ok(await frame.locator('#icdEdit').isHidden());
    const records=frame.locator('#icdInvoiceRows');
    assert.deepEqual(await records.evaluate(t=>Array.from(t.parentElement.tHead.rows[0].cells,c=>c.textContent).slice(4)),['税则号类别','金额（元）']);
    assert.deepEqual((await records.locator('td').allTextContents()).slice(2),['FP-OLD','甲单位','咨询服务费','100.00']);
    await go('overview');await $('.ov-service').first().waitFor();
    assert.deepEqual(await $('.ov-service strong').allTextContents(),['600.00','100.00','300.00']);
    assert.deepEqual(await $('.ov-service span:last-child').allTextContents(),['60.00%','10.00%','30.00%']);
    assert.equal(await $('.ov-item strong').innerText(),'900.00');assert.match(await $('.ov-item').innerText(),/研发和技术服务\s*2 张/);
    for(const title of ['实验','测序','分析'])await $('.ov-service').filter({hasText:title}).click();
    assert.match(await $('.ov-services').innerText(),/建库\s+6 × 100\.00[\s\S]*加测\s+1\.25G × 80\.00[\s\S]*基础分析\s+5 × 60\.00/);
    await $('.ov-item').click();await fit();
    assert.doesNotMatch(await $('.ov-bills .ov-line').filter({hasText:'FP-002'}).innerText(),/票面项目/);
    await $('#ovFrom').fill('2026-12-04');
    assert.equal(await $('.ov-service').count(),0);assert.equal(await $('.ov-item strong').innerText(),'900.00');
    legacy=true;await go('summary/client/group%3Ag');await $('[data-post="invoice"]').click();
    assert.match(await $('#toast').innerText(),/新版财务服务/);assert.equal(await $('#moneyForm').count(),0);
    await $('[data-post="payment"]').click();await $('#bkAmount').fill('300');await save('payment');
    await go('project');await $('[data-pje]').click();assert.equal(await $('#bkMove').count(),0);
    await $('#moneyForm summary').filter({hasText:'改挂历史'}).click();assert.match(await $('#moneyForm').innerText(),/内勤甲.*甲老师.*一组[\s\S]*课题经费报销/);
    assert.deepEqual(store.orders,original);assert.equal(writes.length,4);await fit();
    console.log('PASS',width,'归组、总表和流水无合同开票、购方覆盖、旧合同明细、概览和旧服务拦截，隔离端口',server.address().port);
  }finally{await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{for(const width of [1366,375])await verify(browser,width);}finally{await browser.close();}
