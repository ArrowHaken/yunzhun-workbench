import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const categories=['研发和技术服务','生物化学制剂','咨询服务费','会展会议费','劳务维修费','光学仪器','其他'];
const custom='生物化学制品';

function fixture(){
  const s=staffFixtures();
  s.customers.find(c=>c.id==='C03').taxNo='A000000000000003';
  s.customers.find(c=>c.id==='C06').taxNo='B000000000000006';
  s.customers.push({id:'C08',name:'个人购方甲',companyId:'U08',company:'',taxNo:'P000000000000088'});
  s.companies=[{id:'U03',name:s.customers[2].company,tax:'A000000000000008'},
    {id:'U09',name:s.customers[2].company,tax:'A000000000000009'},
    {id:'U08',name:'个人购方甲',kind:'personal',tax:'P000000000000088',bill:'历史错误抬头'},
    {id:'U99',name:'代付单位',bill:'代付单位开票全称',tax:'T000000000000999'}];
  s.financePartners=[{id:'test',name:'开票合作方',taxNo:'P000000000000001'}];
  const base={at:'2026-12-14',issuerType:'self',issuer:'云准',title:'虚构购方',invoiceItem:'仪器维护'};
  s.invoiceDocs=[
    {...base,id:'old',customerId:'C01',invNo:'OLD',amount:1000,invoiceItem:'光学仪器'},
    {...base,id:'partner',customerId:'C02',invNo:'PARTNER',amount:2000,taxCategory:'咨询服务费',issuerType:'partner',issuer:'示例合作方甲'},
    {...base,id:'self',customerId:'C03',invNo:'SELF',amount:3000,taxCategory:'咨询服务费'}
  ];
  s.collectionInvoices=[{...base,id:'collect',customerId:'C04',paymentId:'HK-1212',title:'示例合作方乙',
    at:'2026-12-19',invNo:'COLLECT',amount:12000,taxCategory:'光学仪器'}];
  return s;
}

async function verify(browser,width){
  let store=fixture(),queue=Promise.resolve();
  const initial=structuredClone(store),server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},
    serial:fn=>queue=queue.then(fn,fn)}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`,base=origin+'/staff/';
  const page=await browser.newPage({viewport:{width,height:width>800?900:812},isMobile:width<600,hasTouch:width<600,locale:'zh-CN',reducedMotion:'reduce'});
  const $=s=>page.locator(s),posts=[],errors=[],rows=$('.account-flow tbody tr');
  page.setDefaultTimeout(5000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const r=route.request();if(new URL(r.url()).origin!==origin)return route.abort();
    if(r.method()==='POST')posts.push(r.postDataJSON());return route.continue();
  });
  async function fit(){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#view,.modal-b,.invoice-category,.invoice-category-stats .bookscroll,.ov-bills,.ov-item,.account-flow .bookscroll')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(spill,[]);assert.deepEqual(errors,[]);
  }
  async function stats(){
    return $('.invoice-category-stats tbody tr').evaluateAll(list=>Object.fromEntries(list.map(r=>{
      const [name,...cells]=r.cells;
      return [name.textContent,cells.map(c=>[c.firstChild.textContent,c.querySelector('small')?.textContent || ''])];
    })));
  }
  try{
    await page.goto(base+'#summary/flow');await $('#top [data-post="invoice"]').click();
    const choice=$('#taxCategory'),other=$('#taxCategoryOther');
    assert.deepEqual(await choice.locator('option').evaluateAll(list=>list.map(o=>o.value)),['',...categories]);
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同|票面项目|合作方单据号/);
    assert.equal(await $('#invoiceItem,#invoiceOptions,#invoiceEvidence').count(),0);
    await $('#buyerNew').click();await $('#invoiceTitle').fill('放弃建档');await $('#mCancel').click();
    assert.deepEqual(store,initial);await $('#top [data-post="invoice"]').click();
    for(const [id,tax] of [['C03','A000000000000008'],['C08',''],['C06','B000000000000006']]){
      const client=store.customers.find(c=>c.id===id);await $('#bkCustomer').selectOption(id);
      assert.equal(await $('#invoiceTitle').inputValue(),client.company || client.name);assert.equal(await $('#titleTaxId').inputValue(),tax);
      assert.equal(await $('#titleTaxId').isVisible(),id!=='C08');
    }
    await $('#buyerPick').click();const choices=$('#combop .ci[data-i]');
    await choices.filter({hasText:'代付单位开票全称'}).waitFor();await fit();
    assert.equal(await choices.filter({hasText:store.customers[2].company}).count(),2);
    assert.equal(await choices.filter({hasText:/A000000000000003|P000000000000088|历史错误抬头/}).count(),0);
    await choices.filter({hasText:'个人购方甲'}).click();assert.equal(await $('#invoiceTitle').inputValue(),'个人购方甲');
    assert.equal(await $('#titleTaxId').inputValue(),'');assert.ok(await $('#titleTaxId').isHidden());
    await $('#buyerNew').click();assert.ok(await $('#titleTaxId').isVisible());await $('#buyerNew').click();
    assert.ok(await $('#titleTaxId').isHidden());await $('#buyerPick').click();
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/buyers-${width}.png`});
    await choices.filter({hasText:'A000000000000008'}).click();
    assert.equal(await $('#titleTaxId').inputValue(),'A000000000000008');assert.equal(await $('#bkCustomer').inputValue(),'C06');
    await $('#invoiceTitle').fill('p000000000000001');await $('#invoiceTitle').press('ArrowDown');await $('#invoiceTitle').press('Enter');
    assert.equal(await $('#invoiceTitle').inputValue(),'开票合作方');assert.equal(await $('#titleTaxId').inputValue(),'P000000000000001');
    await $('#buyerPick').click();await choices.filter({hasText:'代付单位开票全称'}).click();
    assert.equal(await $('#titleTaxId').inputValue(),'T000000000000999');
    await $('#buyerNew').click();await $('#buyerNew').click();assert.equal(await $('#invoiceTitle').inputValue(),'代付单位开票全称');
    await $('#buyerDefault').click();assert.equal(await $('#titleTaxId').inputValue(),'B000000000000006');
    await $('#buyerNew').click();assert.equal(await $('#invoiceTitle').inputValue(),'');assert.ok(await $('#titleTaxId').evaluate(e=>e.required));
    await $('#invoiceTitle').fill('另行付款的虚构单位');assert.equal(await $('#titleTaxId').inputValue(),'');
    await $('#titleTaxId').fill('X000000000000007');await $('#bkCustomer').selectOption('C03');await $('#bkCustomer').selectOption('C06');
    assert.equal(await $('#invoiceTitle').inputValue(),'另行付款的虚构单位');assert.equal(await $('#titleTaxId').inputValue(),'X000000000000007');
    await $('#lgAt').fill('2026-12-20');await $('#lgAmt').fill('4000');await $('#lgInvNo').fill('OLD');
    await $('#bkSave').click();assert.ok(await choice.evaluate(e=>e.validity.valueMissing));
    await choice.selectOption('其他');assert.equal(await other.getAttribute('maxlength'),'80');
    for(const invalid of ['*类别*','全角＊','甲\u0001乙','甲'.repeat(81)]){
      await other.evaluate((e,value)=>{e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));},invalid);
      await $('#bkSave').click();assert.match(await $('#invoiceTaxError').innerText(),/税则号类别/);
    }
    assert.equal(posts.length,0);await other.fill(custom);await fit();
    assert.deepEqual(await $('#invoiceTaxError,#bkError').allTextContents(),['','']);assert.ok(await other.evaluate(e=>e.checkValidity()));
    await $('#bkSave').click();await $('#bkError').filter({hasText:'发票号码已登记'}).waitFor();
    assert.deepEqual(store,initial);assert.equal(await other.inputValue(),custom);
    await $('#lgInvNo').fill('NEW');assert.equal(await $('#bkError').textContent(),'');
    await $('#bkSave').click();await $('#moneyForm').waitFor({state:'detached'});
    await rows.filter({hasText:'NEW'}).waitFor();assert.equal(posts.length,2);
    assert.notEqual(posts[0].requestId,posts[1].requestId);assert.equal(posts[1].taxCategory,custom);
    assert.deepEqual([posts[1].customerId,posts[1].title,posts[1].titleTaxId],['C06','另行付款的虚构单位','X000000000000007']);
    assert.deepEqual(store.invoiceContracts,initial.invoiceContracts);
    assert.ok(posts.every(p=>!Object.keys(p).some(k=>/contract/i.test(k))));
    assert.deepEqual(store.invoiceDocs.slice(0,-1),initial.invoiceDocs);assert.deepEqual(store.orders,initial.orders);
    assert.equal(store.invoiceDocs.at(-1).taxCategory,custom);assert.ok(!('invoiceItem' in store.invoiceDocs.at(-1)));
    assert.ok(posts[1].createBuyer && !('invoiceItem' in posts[1]) && !('evidence' in posts[1]));
    assert.equal(store.companies.length,initial.companies.length+1);assert.deepEqual(store.customers,initial.customers);
    await $('#top [data-post="invoice"]').click();await $('#bkCustomer').selectOption('C03');await $('#buyerPick').click();
    await choices.filter({hasText:'另行付款的虚构单位'}).click();assert.equal(await $('#titleTaxId').inputValue(),'X000000000000007');
    assert.equal(await $('#bkCustomer').inputValue(),'C03');await $('#mCancel').click();
    for(const [term,no] of [[custom,'NEW'],['未登记','OLD'],['另行付款','NEW']]){
      await $('#bookQ').fill(term);assert.equal(await rows.count(),1);assert.ok((await rows.innerText()).includes(no));
    }
    await $('#bookQ').fill('咨询服务费');assert.equal(await rows.count(),2);
    await $('#bookKind').selectOption('self');assert.equal(await rows.count(),1);assert.match(await rows.innerText(),/SELF/);await fit();
    await $('[data-s="business"]').click();await $('.invoice-category-stats').waitFor();
    const none=['—',''];
    assert.deepEqual(await stats(),{
      '未登记':[['1,000.00','1 张 · 10.00%'],['1,000.00','1 张 · 5.00%']],
      '咨询服务费':[['5,000.00','2 张 · 50.00%'],['3,000.00','1 张 · 15.00%']],
      [custom]:[['4,000.00','1 张 · 40.00%'],['4,000.00','1 张 · 20.00%']],
      '光学仪器':[none,['12,000.00','1 张 · 60.00%']]
    });
    await fit();await $('#bookFrom').fill('2026-12-19');await $('#bookTo').fill('2026-12-19');
    assert.deepEqual(await stats(),{'光学仪器':[none,['12,000.00','1 张 · 100.00%']]});
    await page.goto(base+'#overview');await $('.ov-item').first().waitFor();
    assert.equal(await $('.ov-bar.invoice strong').innerText(),'20,000.00');
    assert.match(await $('.ov-item').filter({hasText:'光学仪器'}).innerText(),/12,000\.00[\s\S]*60\.00%/);
    await $('.ov-invoices [data-s="invoice"]').click();assert.equal(await $('.ov-bar.invoice strong').innerText(),'10,000.00');
    assert.equal(await $('.ov-item').filter({hasText:'光学仪器'}).count(),0);
    await $('.ov-item').filter({hasText:'未登记'}).click();assert.match(await $('.ov-bills details[open]').innerText(),/OLD/);
    assert.doesNotMatch(await $('.ov-bills details[open]').innerText(),/票面项目|光学仪器/);
    assert.match(await $('.ov-item').filter({hasText:'咨询服务费'}).innerText(),/5,000\.00[\s\S]*50\.00%/);
    assert.doesNotMatch(await $('.ov-services').textContent(),/咨询服务费|生物化学制品|光学仪器|纯生信|普通测序/);
    assert.match(await $('.ov-services').textContent(),/测序服务/);assert.match(await $('.ov-services').textContent(),/分析服务/);
    await fit();console.log('PASS',width,'税则号必选、其他校验、查重与修订、旧票、流水检索、项目开票及实开分类占比');
  }finally{await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{for(const width of [1366,375,320])await verify(browser,width);}finally{await browser.close();}
