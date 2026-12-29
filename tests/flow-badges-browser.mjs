import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {demo,staffFixtures} from './preview.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const partner='示例代收方',longName='示例财务结算服务有限公司（虚构）华南业务部';

function example(){
  const s=staffFixtures();
  const base={customerId:'C06',at:'2026-12-18',by:'内勤甲',amount:3000};
  s.invoiceDocs.push({...base,id:'bill',invNo:'FP-0001',issuer:'云准',title:'示例医科大学',invoiceItem:'技术服务费',
    contractId:'ctr-old',invoiceContractId:'ic-old',invContractNo:'HT-0001'});
  s.payments.push({...base,id:'cash',channel:'direct',method:'银行转账',amount:1000},
    {...base,id:'collect',channel:'agency',agent:partner,method:'银行转账',evidence:'DS-0001',note:'原凭据'});
  Object.assign(s.advances.find(e=>e.customerId==='C06'),{customerId:'C03',agent:longName,channel:'agency'});
  s.advanceDeductions.push({id:'deduct',customerId:'C01',paymentId:'YF-1202',projectId:s.orders[0].id,
    at:'2026-12-10',amount:500,by:'内勤甲'});
  s.payments.find(e=>e.customerId==='C03').contractId='ctr2';
  delete s.payments.find(e=>e.customerId==='C04').channel;
  Object.assign(s.openingBalances[0],{advance:100,issued:32100});
  const original=s.collectionTransfers[0];
  s.collectionTransfers.push({...original,id:'fee',amount:0,at:'2026-12-20',reason:'尾差结清'});
  original.fee=0;original.reason='';
  return s;
}

async function verify(browser,origin,width){
  const page=await browser.newPage({viewport:{width,height:width>800?900:812},locale:'zh-CN',reducedMotion:'reduce'});
  const $=selector=>page.locator(selector),errors=[],writes=[];
  const rows=$('.account-flow tbody tr'),byKind=(kind,scope=rows)=>scope.filter({has:page.getByText(kind,{exact:true})});
  const byClient=id=>rows.filter({has:$(`[data-client="${id}"]`)});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const r=route.request();
    if(new URL(r.url()).origin!==origin)return route.abort();
    if(r.method()!=='GET')writes.push(r.url());
    return route.continue();
  });
  async function checkThree(scope){
    assert.deepEqual((await scope.locator('.flow-badge').allTextContents()).sort(),['代收','发票','直收'].sort());
    assert.equal(await byKind('直收',scope).locator('.flow-badge + small').innerText(),'银行转账');
    assert.equal(await byKind('直收',scope).locator('.cash').innerText(),'1,000.00');
    assert.equal(await byKind('代收',scope).locator('.flow-badge + small').innerText(),partner);
    assert.match(await byKind('代收',scope).innerText(),/待转回 3,000\.00/);
    assert.match(await byKind('发票',scope).innerText(),/FP-0001 · 销方 云准[\s\S]*购方 示例医科大学[\s\S]*税则号类别：未登记[\s\S]*HT-0001/);
    assert.doesNotMatch(await byKind('发票',scope).innerText(),/技术服务费/);
    assert.equal(await byKind('发票',scope).locator('[data-edit-bill],[data-delete-bill]').count(),0);
    assert.equal(await byKind('代收',scope).locator('[data-transfer]').count(),1);
    assert.equal(await scope.locator('[data-transfer]').count(),1);
    assert.equal(await scope.locator('[data-ledger]').count(),3);
  }
  async function fit(name){
    const spill=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
      '#view,.account-flow .bookscroll,.flow-badge,.flow-badge+small,table.flow-facts')]
      .filter(el=>el.clientWidth && (el.scrollWidth>el.clientWidth+1 ||
        (el.classList.contains('flow-badge') && el.offsetWidth>el.parentElement.clientWidth)))
      .map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(spill,[],`${width} ${name}: ${JSON.stringify(spill)}`);
    if(process.env.SHOTS)await page.screenshot({path:`${process.env.SHOTS}/flow-${name}-${width}.png`,animations:'disabled'});
  }
  try{
    await page.goto(origin+'/staff/#summary/client/C06');await rows.first().waitFor();
    await checkThree(rows);await rows.last().scrollIntoViewIfNeeded();await fit('client');
    const colors=await rows.locator('.flow-badge').evaluateAll(es=>es.map(e=>getComputedStyle(e).backgroundColor));
    assert.equal(new Set(colors).size,3);
    await $('#accountAudit').click();await checkThree(rows);
    assert.match(await byKind('代收').innerText(),/内勤甲[\s\S]*原凭据/);
    for(const kind of ['发票','代收','直收']){
      await byKind(kind).locator('[data-ledger]').click();
      assert.equal(await $('#modal .modal-h .flow-badge').innerText(),kind);
      if(kind==='代收')assert.match(await $('.ledger-facts').innerText(),/DS-0001/);
      if(kind==='发票'){
        assert.match(await $('#modal').innerText(),/税则号类别\s*未登记/);
        assert.match(await $('.ledger-facts').first().innerText(),/开票合同\s*HT-0001/);
      }
      await $('#modal summary').click();
      assert.equal(await $('#modal details .flow-badge').innerText(),kind);await $('#mX').click();
    }
    await $('#backAccounts').click();await $('[data-s="flow"]').click();
    await checkThree(byClient('C06'));await fit('all');
    assert.match(await byKind('发票',byClient('C02')).innerText(),/示例合作方甲/);
    assert.match(await byKind('代收',byClient('C02')).innerText(),/税费\/损耗 1,000\.00/);
    assert.equal(await byClient('C02').locator('[data-transfer]').count(),0);
    assert.equal(await byKind('直收',byClient('C03')).locator('[data-edit-bill],[data-delete-bill]').count(),2);
    assert.match(await byKind('代收',byClient('C04')).innerText(),/待转回 4,600\.00/);
    await $('#bookKind').selectOption('advance');
    assert.match(await byKind('直收',byClient('C05')).innerText(),/超额留存 1,800\.00/);
    assert.equal(await byKind('代收余额').locator('.flow-badge+small').innerText(),longName);
    assert.equal(await byKind('直收余额').locator('[data-redeem]').count(),1);
    await byKind('直收余额').locator('[data-ledger]').click();await $('#modal summary').click();
    assert.equal(await $('#modal details .flow-badge').innerText(),'余额抵扣');await $('#mX').click();
    assert.equal(await byKind('期初余额').count(),1);await fit('advance');
    await $('#bookKind').selectOption('payment');
    for(const label of ['代收余额','直收余额','直收','代收'])assert.ok(await byKind(label).count());
    assert.equal(await byKind('发票').count(),0);
    await $('#bookKind').selectOption('invoice');assert.equal(await byKind('期初预开').count(),1);
    await $('#bookKind').selectOption('pending');await byClient('C06').locator('[data-transfer]').click();
    assert.match(await $('#moneyForm').innerText(),/示例代收方[\s\S]*待转回 3,000 元/);await $('#mCancel').click();
    await $('#bookKind').selectOption('transfer');
    assert.equal(await $('#view .flow-badge').filter({hasText:'转回'}).count(),2);
    const tail=$('#view tbody tr').filter({hasText:'尾差转损耗'});
    assert.match(await tail.innerText(),/2026-12-20[\s\S]*1,000\.00[\s\S]*尾差结清/);
    await fit('transfer');assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log('PASS',width,'客户详情、对账明细、票款流水、余额、期初及转回类别');
  }finally{await page.close();}
}

const store=example(),before=structuredClone(store);
const server=demo({accounts:true,persistence:{readStore:()=>store,writeStore:()=>assert.fail('意外写入'),serial:fn=>fn()}});
const browser=await chromium.launch(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  for(const width of [1366,375,320])await verify(browser,'http://127.0.0.1:'+server.address().port,width);
  assert.deepEqual(store,before);
}finally{server.closeAllConnections();server.close();await browser.close();}
