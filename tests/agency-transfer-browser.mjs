import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const oldName='青禾联测（虚构）',newName='代收合作方（虚构）';
function example(){
  const s=staffFixtures();
  for(const id of ['C02','C04'])s.orders.find(o=>o.customerId===id).sign.snapshot.total=7000;
  s.advances=[];s.invoiceDocs=[];
  s.financePartners=[{id:'old',name:oldName}];
  s.payments=[{id:'old-payment',customerId:'C03',amount:7000,agent:oldName,channel:'agency',partnerId:'old',at:'2026-12-12',evidence:'OLD-01'}];
  s.collectionTransfers=[{id:'old-net',paymentId:'old-payment',customerId:'C03',at:'2026-12-14',amount:6860,fee:0,by:'原经办'}];
  return s;
}

async function verify(browser,width,legacy=false){
  let store=example(),queue=Promise.resolve();
  const original=structuredClone(store);
  const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:s=>{store=s;},serial:fn=>queue=queue.then(fn,fn)}}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=`http://127.0.0.1:${server.address().port}`,endpoint=origin+'/staff/api/settlement';
  const page=await browser.newPage({viewport:{width,height:width>800?900:812},locale:'zh-CN',timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  const $=s=>page.locator(s),go=hash=>page.goto(origin+'/staff/#'+hash),errors=[],posts=[];
  const read=async()=>await (await page.request.get(endpoint)).json();
  async function check(name){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('.modal-in,.book-form .modal-b,.return-modes,.return-result,.partner-table,.partner-note')]
      .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(spill,[],`${width} ${name}: ${JSON.stringify(spill)}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/agency-${name}-${width}.png`,animations:'disabled'});
    assert.deepEqual(errors,[]);
  }
  async function save(action,mode){
    const response=page.waitForResponse(r=>r.url()===endpoint+'/'+action && r.request().method()==='POST');
    await $('#bkSave').click();const r=await response;
    assert.equal(r.status(),200,await r.text());await $('#moneyForm').waitFor({state:'detached'});
    const body=posts.at(-1);assert.equal(body.transferMode,mode);
    if(action==='payment')assert.ok(!('evidence' in body));
    assert.ok(!('fee' in body) && !('transferFee' in body));
  }
  async function newPayment(id,partner){
    await go('summary/client/'+id);await $(`[data-post="payment"][data-customer="${id}"]`).click();
    await $('#bkChannel').selectOption('agency');
    assert.equal(await $('#bkEvidence').count(),0);
    assert.doesNotMatch(await $('#moneyForm').innerText(),/授权或付款凭据编号/);
    assert.ok(await $('#bkPartner').evaluate(e=>e.validity.valueMissing));
    if(!partner){
      await $('#partnerNew').click();await $('#partnerName').fill(newName);
      assert.ok(await $('#partnerTax').isVisible());assert.ok(await $('#partnerTax').evaluate(e=>e.validity.valueMissing));
      await $('#partnerTax').fill('913000000000000001');
    }else{
      await $('#bkPartner').selectOption('id:'+partner);assert.equal(await $('#partnerTax').count(),0);
    }
    await $('#bkAt').fill('2026-12-15');await $('#bkAmount').fill('7000');
  }
  try{
    page.setDefaultTimeout(4500);page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    page.on('request',r=>{if(r.method()==='POST' && r.url().startsWith(endpoint+'/'))posts.push(r.postDataJSON());});
    assert.equal((await read()).supportsAgencySettlement,true);
    if(legacy){
      let flag;
      await page.route(endpoint,async route=>{
        const data=await (await route.fetch()).json();
        if(flag===undefined)delete data.supportsAgencySettlement;
        else data.supportsAgencySettlement=flag;
        await route.fulfill({json:data});
      });
      for(const [hash,trigger] of [['summary/client/C03','[data-transfer]'],['customers/partners','[data-partner-transfer]']]){
        await go(hash);
        if(hash==='customers/partners')await $('[data-flow-partner]').click();
        await $(trigger).click();assert.match(await $('#modal [role="alert"]').innerText(),/新版财务服务/);
        assert.equal(await $('#bkSave,#moneyForm').count(),0);await $('#mX').click();
      }
      await newPayment('C02','old');await $('#bkReceived').check();await check('upgrade');
      assert.match(await $('#bkLeft').innerText(),/新版财务服务/);assert.ok(await $('#bkSave').isDisabled());
      assert.ok(await $('#bkLeft').evaluate(el=>{
        const hint=el.getBoundingClientRect(),body=el.closest('.modal-b').getBoundingClientRect();
        return hint.top>=body.top && hint.bottom<=body.bottom;
      }),'旧服务提示应完整可见');
      assert.ok(await $('#bkReturnAmount').isDisabled());await $('#moneyForm').evaluate(f=>f.requestSubmit());
      assert.deepEqual(store,original);assert.equal(posts.length,0);
      await $('#bkChannel').selectOption('direct');await save('payment');
      assert.equal(store.payments.at(-1).channel,'direct');await $('.account-flow').filter({hasText:'7,000.00'}).waitFor();
      flag='true';await newPayment('C04','old');await $('#bkReceived').check();
      assert.match(await $('#bkLeft').innerText(),/新版财务服务/);assert.ok(await $('#bkSave').isDisabled());
      await $('#bkReceived').uncheck();await save('payment');await $('[data-transfer]').waitFor();
      assert.equal(store.payments.at(-1).channel,'agency');assert.equal((await read()).totals.agencyPending,7140);
      assert.equal(store.advances.length,0);
      await $('[data-post="invoice"]').click();await $('#lgAmt').fill('7000');
      await $('#taxCategory').selectOption('研发和技术服务');await $('#lgInvNo').fill('FP-OLD-001');await save('invoice');
      await $('.account-flow').filter({hasText:'FP-OLD-001'}).waitFor();
      assert.equal(store.invoiceDocs.length,1);assert.equal(posts.length,3);
      assert.deepEqual(store.collectionTransfers,original.collectionTransfers);assert.deepEqual(errors,[]);
      console.log('PASS',width,'旧服务拦截到账及尾差；直收、未转回代收和开票正常，随机端口',server.address().port);
      return;
    }
    await newPayment('C02');await $('#bkReceived').check();assert.ok(await $('#bkSettle').isChecked());
    await $('#bkReturnAt').fill('2026-12-16');await $('#bkReturnAmount').fill('7000.01');
    assert.match(await $('#bkLeft').innerText(),/不能超过/);await $('#bkSave').click();assert.equal(posts.length,0);
    await $('#bkReturnAmount').fill('6860');await $('#bkPartial').check();assert.equal(await $('#bkLeft').innerText(),'待转回 140.00 元');
    await $('#bkSettle').check();const preview='税费/损耗 140.00 元 · 待转回 0.00 元';
    assert.equal(await $('#bkLeft').innerText(),preview);await $('#bkLeft').scrollIntoViewIfNeeded();await check('combined');
    await save('payment','settle');await $('.account-flow').filter({hasText:'税费/损耗 140.00'}).waitFor();
    assert.equal(await $('[data-transfer]').count(),0);await $('#accountAudit').click();
    assert.match(await $('.balance-facts').textContent(),/云准实收6,860.00 元代收待转回0.00 元税费\/损耗140.00 元/);
    assert.equal(store.financeRevision,1);assert.equal(store.collectionTransfers.length,2);

    const partner=store.financePartners.find(p=>p.name===newName);
    assert.equal(partner.taxNo,'913000000000000001');assert.equal(store.financePartners.find(p=>p.id==='old').taxNo,undefined);
    await newPayment('C04',partner.id);assert.equal(await $('#bkLeft').innerText(),'待转回 7,000.00 元');
    await save('payment',undefined);await $('[data-transfer]').click();
    assert.equal(await $('#trFee,#trReason,#trFeeOnly').count(),0);assert.ok(await $('#trSettle').isChecked());
    await $('#trAt').fill('2026-12-17');await $('#trAmount').fill('6860');assert.equal(await $('#trPending').innerText(),preview);
    await $('#trPartial').check();await $('#trAmount').fill('2690.11');assert.equal(await $('#trPending').innerText(),'待转回 4,309.89 元');
    await save('transfer','partial');await $('.account-flow').filter({hasText:'待转回 4,309.89'}).waitFor();
    await $('[data-transfer]').click();assert.ok(await $('#trSettle').isChecked());
    await $('#trAt').fill('2026-12-18');await $('#trAmount').fill('4169.89');
    assert.equal(await $('#trPending').innerText(),preview);await check('later');await save('transfer','settle');
    await $('.account-flow').filter({hasText:'税费/损耗 140.00'}).waitFor();assert.equal(await $('[data-transfer]').count(),0);

    await go('customers/partners');await $('#partnerSearch').fill(oldName);
    await $('.partner-row [data-flow-partner]').click();assert.equal(await $('.partner-row .pending').innerText(),'140 元');
    const tail=$('[data-partner-transfer="old-payment"]');await tail.click();await $('#trFeeOnly').check();
    assert.ok(await $('#trAmount').isDisabled());assert.equal(await $('#trPending').innerText(),'本次不新增到账 · '+preview);
    await $('#mCancel').click();assert.deepEqual(store.collectionTransfers[0],original.collectionTransfers[0]);
    assert.equal((await read()).totals.agencyPending,140);await check('partner');
    await tail.click();await $('#trFeeOnly').check();await $('#trAt').fill('2026-12-19');await check('tail');
    await save('transfer','feeOnly');await $('.partner-row').filter({hasText:'已结清'}).waitFor();
    assert.equal(await $('#partnerSearch').inputValue(),oldName);assert.equal(await tail.count(),0);
    const detail=await $('.partner-detail:visible').innerText();
    assert.match(detail,/云准到账 6,860 元[\s\S]*税费\/损耗 140 元/);assert.doesNotMatch(detail,/到账 0|待转回/);
    assert.equal(posts.at(-1).amount,0);assert.deepEqual(store.collectionTransfers[0],original.collectionTransfers[0]);
    assert.deepEqual(store.payments[0],original.payments[0]);await check('closed');

    const b=await read();assert.equal(b.entries.length,3);assert.equal(b.commissions.changes.length,0);
    for(const e of b.entries)assert.deepEqual([e.amount,e.netReceived,e.agencyFee,e.agencyPending],[7000,6860,140,0]);
    assert.deepEqual([b.totals.received,b.totals.netReceived,b.totals.agencyFee,b.totals.agencyPending],[21000,20580,420,0]);
    await go('summary/business');await $('[data-agent]').first().waitFor();
    assert.equal(await $('td.cash').filter({hasText:'2.00%'}).count(),2);
    await $('[data-agent]').filter({hasText:oldName}).click();assert.match(await $('.agency-lines:visible').innerText(),/税费\/损耗 140 元/);
    await $('[data-s="flow"]').click();await $('#bookKind').selectOption('pending');assert.equal(await $('[data-transfer]').count(),0);
    await $('#bookKind').selectOption('transfer');await $('#bookFrom').fill('2026-12-19');
    assert.match(await $('.bookscroll').innerText(),/140\.00[\s\S]*尾差结清/);
    await go('overview');await $('.ov-money dd').first().waitFor();
    assert.deepEqual(await $('.ov-money dd').allTextContents(),['21,000.00','20,580.00','0.00','20,580.00','21,000.00','20,580.00','0.00','420.00']);
    assert.match(await $('.ov-money').innerText(),/税费\/损耗（2.00%）/);
    await $('#ovFrom').fill('2026-12-19');await $('#ovTo').fill('2026-12-19');
    assert.ok((await $('.ov-money dd').allTextContents()).every(v=>v==='0.00'));
    assert.equal(posts.length,5);assert.deepEqual(errors,[]);
    console.log('PASS',width,'同笔、分次、历史尾差、合作方、总表及概览，随机端口',server.address().port);
  }finally{await page.unrouteAll({behavior:'wait'});await page.close();server.closeAllConnections();server.close();}
}

const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  for(const width of [1366,375]){
    await verify(browser,width);await verify(browser,width,true);
  }
}finally{await browser.close();}
