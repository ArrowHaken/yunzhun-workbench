import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const agent='澄明代收服务有限公司',buyer='远山代付技术有限公司';
async function verify(browser,width){
  let store=staffFixtures(),queue=Promise.resolve();
  store.orders=store.orders.filter(o=>o.customerId==='C02');
  Object.assign(store.orders[0].sign.snapshot,{total:40000,unitPrice:40000});
  for(const key of ['openingBalances','advances','payments','collectionTransfers','invoiceDocs'])store[key]=[];
  const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>queue=queue.then(fn,fn)}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`,endpoint=origin+'/staff/api/settlement';
  const page=await browser.newPage({viewport:{width,height:width>800?910:820},locale:'zh-CN',reducedMotion:'reduce'});
  const $=selector=>page.locator(selector),go=hash=>page.goto(origin+'/staff/#'+hash),errors=[];
  const read=async()=>await (await page.request.get(endpoint)).json();
  page.setDefaultTimeout(5500);page.on('pageerror',e=>errors.push(e.message));
  async function save(action){
    const posted=page.waitForResponse(r=>r.url()===endpoint+'/'+action && r.request().method()==='POST');
    await $('#bkSave').click();const r=await posted;
    if(action.endsWith('invoice'))assert.ok(!Object.keys(r.request().postDataJSON()).some(k=>/contract/i.test(k)));
    assert.equal(r.status(),200,await r.text());await $('#moneyForm').waitFor({state:'detached'});
    await $('.book-controls,#backAccounts').first().waitFor();
  }
  async function inspect(name){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('#view,.book-controls,.due-list .bookscroll,.account-flow .bookscroll,.modal-in,.modal-b,.ov-money')]
      .filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>[e.className,e.clientWidth,e.scrollWidth]));
    assert.deepEqual(spill,[],`${name} ${width}: ${JSON.stringify(spill)}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/collection-${name}-${width}.png`,animations:'disabled'});
    assert.deepEqual(errors,[]);
  }
  try{
    if(width<600)await page.addInitScript(()=>Object.defineProperty(crypto,'randomUUID',{value:undefined}));
    await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
    await go('summary/client/C02');await $('[data-post="invoice"]').click();assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);
    await $('#lgAt').fill('2026-12-08');await $('#lgAmt').fill('40000');await $('#issuerType').selectOption('partner');
    await $('#partnerName').fill(agent);await $('#invoiceTitle').fill(buyer);await $('#lgInvNo').fill('FP-40000');
    await $('#taxCategory').selectOption('咨询服务费');
    await $('#bkSave').click();assert.ok(await $('#partnerTax').evaluate(e=>e.validity.valueMissing));
    await $('#partnerTax').fill('913000000000000023');
    await inspect('project');await save('invoice');await $('.account-flow').filter({hasText:buyer}).waitFor();
    assert.equal(store.financePartners[0].taxNo,'913000000000000023');assert.equal(store.invoiceDocs.at(-1).title,buyer);
    await $('#backAccounts').click();await $('[data-s="receivables"]').click();
    assert.match(await $('.due-list').innerText(),/林老师[\s\S]*FP-40000[\s\S]*咨询服务费[\s\S]*远山代付/);
    await $('[data-client-receipt]').click();assert.equal(await $('#bkAmount').inputValue(),'40000');
    assert.equal(await $('#bkChannel').inputValue(),'agency');assert.equal(await $('#bkPartner').inputValue(),'id:'+store.financePartners[0].id);
    await $('#bkAt').fill('2026-12-10');await save('payment');
    await $('#view .empty').filter({hasText:'待回款'}).waitFor();await $('[data-s="flow"]').click();
    await $('[data-collection-invoice]').click();assert.match(await $('#moneyForm').innerText(),/销方 云准 · 购方 澄明代收/);
    assert.doesNotMatch(await $('#moneyForm').innerText(),/合同/);assert.equal(await $('#ciContract').count(),0);
    await $('#ciAt').fill('2026-12-12');await $('#ciAmount').fill('39000');await $('#ciNo').fill('YZ-39000');
    assert.equal(await $('#ciItem,#buyerPick,#buyerNew').count(),0);
    await $('#bkSave').click();assert.ok(await $('#taxCategory').evaluate(e=>e.validity.valueMissing));
    await $('#taxCategory').selectOption('其他');assert.equal(await $('#taxCategoryOther').inputValue(),'');
    await inspect('bill');await save('collection-invoice');await $('.flow-badge.collection').waitFor();
    assert.equal(store.collectionInvoices.at(-1).taxCategory,'其他');
    assert.equal(store.invoiceContracts.length,0);assert.equal(store.collectionInvoices.at(-1).paymentId,store.payments[0].id);
    assert.equal(await $('.summary .s').filter({hasText:'代收待转回'}).locator('b').innerText(),'39,000.00');
    assert.equal(await $('.account-flow [data-transfer],.account-flow [data-agency-receipt]').count(),1);
    await inspect('ledger');await $('#bookKind').selectOption('pending');await $('[data-transfer]').click();
    assert.equal(await $('#trAmount').inputValue(),'39000');await $('#mCancel').click();
    await $('#bookKind').selectOption('self');assert.equal(await $('.account-flow tbody tr').count(),1);
    await $('[data-ledger]').click();await $('#originalPayment').click();
    assert.equal(await $('#modal .ledger-facts > div').filter({hasText:'流水号'}).textContent(),'流水号'+store.payments[0].id);
    assert.match(await $('#modal .collection-origin').innerText(),/YZ-39000/);
    await $('#mX').click();await $('[data-s="receivables"]').click();await $('#bookKind').selectOption('collection');
    await $('#bookQ').fill('咨询服务费');assert.equal(await $('.due-list tbody tr').count(),0);
    await $('#bookQ').fill('其他');assert.equal(await $('.due-list tbody tr').count(),1);
    await $('#bookQ').fill('YZ-39000');assert.equal(await $('.due-list tbody tr').count(),1);
    assert.equal(await $('#bookFrom').evaluate(e=>e.offsetTop===document.getElementById('bookTo').offsetTop),true);
    assert.match(await $('.due-list').innerText(),/代收方[\s\S]*澄明代收[\s\S]*39,000\.00/);await inspect('due');
    const before=await read();assert.deepEqual([before.totals.collectionDue,before.totals.netReceived,before.totals.issued],[39000,0,40000]);
    await $('[data-s="flow"]').click();await $('#bookKind').selectOption('payment');await $('#bookQ').fill('无关筛选');
    await go('overview');await $('.ov-bar.invoice').waitFor();
    await go('summary/receivables');await $('[data-agency-receipt]').click();
    assert.equal(await $('#trAmount').inputValue(),'39000');assert.match(await $('#trPending').innerText(),/税费\/损耗 1,000.00/);
    await $('#trAmount').fill('30000');assert.match(await $('#trPending').innerText(),/选择分次到账/);
    assert.ok(await $('#trAmount').evaluate(e=>!e.validity.valid));
    await $('#trPartial').check();assert.equal(await $('#trPending').innerText(),'待转回 9,000.00 元');
    await $('#trAmount').fill('39001');assert.match(await $('#trPending').innerText(),/超过结算票/);
    await $('#trAmount').fill('39000');await $('#trSettle').check();
    await $('#trAt').fill('2026-12-18');await inspect('return');await save('transfer');
    await $('#view .empty').filter({hasText:'待回款'}).waitFor();
    const b=await read();assert.deepEqual([b.totals.issued,b.totals.selfIssued,b.totals.received,b.totals.netReceived,b.totals.agencyFee,b.totals.collectionDue],[40000,39000,40000,39000,1000,0]);
    await go('overview');await $('.ov-bar.invoice').waitFor();assert.equal(await $('.ov-bar.invoice strong').innerText(),'39,000.00');
    assert.match(await $('.ov-item').innerText(),/其他[\s\S]*100\.00%/);
    assert.equal(await $('.ov-bar.business strong').innerText(),'40,000.00');await inspect('overview');
    await $('.ov-invoices [data-s="invoice"]').click();assert.equal(await $('.ov-bar.invoice strong').innerText(),'40,000.00');
    assert.match(await $('.ov-item').innerText(),/咨询服务费[\s\S]*100\.00%/);
    await $('.ov-invoices [data-s="self"]').click();await $('#ovFrom').fill('2026-12-12');await $('#ovTo').fill('2026-12-12');
    assert.equal(await $('.ov-bar.invoice strong').innerText(),'39,000.00');assert.equal((await $('.ov-money dd').allTextContents())[1],'0.00');
    await $('#ovFrom').fill('2026-12-18');await $('#ovTo').fill('2026-12-18');
    assert.equal(await $('.ov-bar.invoice strong').innerText(),'0.00');assert.equal((await $('.ov-money dd').allTextContents())[1],'39,000.00');
    assert.deepEqual(errors,[]);console.log('PASS',width,'无合同代开、代收结算、追款、转回与概览');
  }finally{await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{for(const width of [1366,375])await verify(browser,width);}finally{await browser.close();}
